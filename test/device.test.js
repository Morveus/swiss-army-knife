/* Lecture de l'environnement du navigateur, et rien d'autre.

   Le module ne touche ni au DOM, ni au réseau, ni au stockage : il prend un
   objet qui ressemble à `window` et rend des primitives. Ces tests lui
   donnent donc des environnements fabriqués, dont plusieurs sont franchement
   hostiles — accesseurs qui lèvent, chaînes de plusieurs mégaoctets,
   pseudo-tableaux qui annoncent un milliard d'éléments, clés `__proto__`. Un
   test rouge ici veut dire qu'une valeur venue du navigateur peut désormais
   figer l'onglet, forger une colonne Markdown, ou atterrir en position de
   clé. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_VALUE, MAX_LIST,
  safe, cleanText, cleanList, cleanNumber, media,
  CAPABILITIES, detectCapabilities, readSnapshot, mdCell, toMarkdown,
} from '../public/js/lib/device.js';

/** Un environnement minimal : tout ce que le module lit, et rien de plus. */
function fakeEnv(overrides = {}) {
  const matched = new Set(overrides.matches || []);
  return {
    innerWidth: 1280,
    innerHeight: 720,
    outerWidth: 1290,
    outerHeight: 800,
    devicePixelRatio: 2,
    navigator: {
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0',
      languages: ['fr-FR', 'fr', 'en'],
      language: 'fr-FR',
      platform: 'Linux x86_64',
      hardwareConcurrency: 8,
      deviceMemory: 8,
      onLine: true,
      connection: { effectiveType: '4g', downlink: 10, rtt: 50, saveData: false },
    },
    screen: {
      width: 2560, height: 1440, availWidth: 2560, availHeight: 1400,
      colorDepth: 24, orientation: { type: 'landscape-primary' },
    },
    matchMedia: (q) => ({ matches: matched.has(q) }),
    ...overrides,
  };
}

/* --------------------------------- safe ---------------------------------- */

test('safe — un accesseur qui lève rend le repli, pas une exception', () => {
  assert.equal(safe(() => { throw new Error('boum'); }), null);
  assert.equal(safe(() => { throw new Error('boum'); }, 'repli'), 'repli');
  assert.equal(safe(() => undefined, 'repli'), 'repli');
  assert.equal(safe(() => 0), 0, 'zéro est une valeur, pas une absence');
  assert.equal(safe(() => false), false);
});

/* ------------------------------- cleanText -------------------------------- */

test('cleanText — une seule ligne, imprimable, bornée', () => {
  assert.equal(cleanText('  Mozilla/5.0  '), 'Mozilla/5.0');
  assert.equal(cleanText('a\nb\tc'), 'a b c', 'les retours à la ligne deviennent des espaces');
  assert.equal(cleanText(String.fromCharCode(7, 0x9b) + 'x'), 'x', 'C0 et C1 sont neutralisés');
  assert.equal(cleanText(''), null);
  assert.equal(cleanText('   '), null);
  assert.equal(cleanText(null), null);
  assert.equal(cleanText(undefined), null);
  assert.equal(cleanText(Symbol('x')), null);
  assert.equal(cleanText(() => 'x'), null);
  assert.equal(cleanText(42), '42');
});

test('cleanText — une chaîne démesurée est tronquée, pas parcourue', () => {
  const huge = 'A'.repeat(20 * 1024 * 1024);
  const started = Date.now();
  const out = cleanText(huge);
  assert.equal(out.length, MAX_VALUE);
  assert.ok(out.endsWith('…'));
  assert.ok(Date.now() - started < 2000, 'la découpe doit précéder toute expression régulière');
});

test('cleanText — un objet dont toString lève ne fait pas tomber la lecture', () => {
  assert.equal(cleanText({ toString() { throw new Error('non'); } }), null);
});

/* ------------------------------- cleanList -------------------------------- */

test('cleanList — borne le nombre d’éléments et nettoie chacun', () => {
  assert.deepEqual(cleanList(['fr-FR', ' en ', '']), ['fr-FR', 'en']);
  assert.deepEqual(cleanList(null), []);
  assert.deepEqual(cleanList('fr-FR'), [], 'une chaîne n’est pas une liste');
  assert.equal(cleanList(Array.from({ length: 500 }, (_, i) => `l${i}`)).length, MAX_LIST);
});

test('cleanList — un pseudo-tableau qui annonce un milliard ne fige rien', () => {
  let reads = 0;
  const hostile = new Proxy({ length: 1e9 }, {
    get(target, key) {
      if (key === 'length') return 1e9;
      reads++;
      return 'x';
    },
  });
  const started = Date.now();
  assert.equal(cleanList(hostile).length, MAX_LIST);
  assert.ok(reads <= MAX_LIST, `lectures bornées, ${reads} effectuées`);
  assert.ok(Date.now() - started < 2000);
});

test('cleanList — un élément qui lève est ignoré, les suivants sont lus', () => {
  const hostile = { length: 3, 0: 'fr', 2: 'en' };
  Object.defineProperty(hostile, '1', { get() { throw new Error('non'); }, enumerable: true });
  assert.deepEqual(cleanList(hostile), ['fr', 'en']);
});

/* ------------------------------ cleanNumber ------------------------------- */

test('cleanNumber — l’absurde est refusé, pas ramené dans les clous', () => {
  assert.equal(cleanNumber(8), 8);
  assert.equal(cleanNumber('8'), 8);
  assert.equal(cleanNumber(null), null, 'Number(null) vaut 0 : une absence n’est pas une mesure');
  assert.equal(cleanNumber(undefined), null);
  assert.equal(cleanNumber(true), null);
  assert.equal(cleanNumber(''), null);
  assert.equal(cleanNumber(NaN), null);
  assert.equal(cleanNumber(Infinity), null);
  assert.equal(cleanNumber(-1), null);
  assert.equal(cleanNumber(Number.MAX_SAFE_INTEGER, { max: 1e6 }), null);
  assert.equal(cleanNumber(0.5, { min: 1 }), null);
  assert.equal(cleanNumber({ valueOf() { throw new Error('non'); } }), null);
});

/* --------------------------------- media ---------------------------------- */

test('media — trois états : oui, non, et « je ne sais pas »', () => {
  const env = fakeEnv({ matches: ['(prefers-color-scheme: dark)'] });
  assert.equal(media(env, '(prefers-color-scheme: dark)'), true);
  assert.equal(media(env, '(prefers-color-scheme: light)'), false);
  assert.equal(media({}, '(prefers-color-scheme: dark)'), null, 'sans matchMedia, on ne sait pas');
  assert.equal(media({ matchMedia: () => { throw new Error('non'); } }, '(x)'), null);
  assert.equal(media({ matchMedia: () => ({}) }, '(x)'), null, 'un résultat sans matches ne dit rien');
});

/* ------------------------------ Capacités --------------------------------- */

test('detectCapabilities — un oui ou un non par ligne, jamais autre chose', () => {
  const caps = detectCapabilities({});
  assert.deepEqual(caps.map((c) => c.id), CAPABILITIES.map((c) => c.id));
  for (const c of caps) assert.equal(typeof c.ok, 'boolean');
  assert.ok(caps.every((c) => c.ok === false), 'un environnement vide n’expose rien');
});

test('detectCapabilities — une détection qui lève vaut non', () => {
  const env = {};
  Object.defineProperty(env, 'CompressionStream', { get() { throw new Error('non'); } });
  const caps = detectCapabilities(env);
  assert.equal(caps.find((c) => c.id === 'compressionStream').ok, false);
});

test('detectCapabilities — présence reconnue, y compris WebGL par le contexte', () => {
  let lost = 0;
  const env = {
    crypto: { subtle: {} },
    CompressionStream: function CompressionStream() {},
    OffscreenCanvas: function OffscreenCanvas() {},
    WebAssembly: { instantiate() {} },
    SharedArrayBuffer: function SharedArrayBuffer() {},
    document: {
      createElement: () => ({
        getContext: (kind) => (kind === 'webgl2'
          ? { getExtension: () => ({ loseContext: () => { lost++; } }) }
          : null),
      }),
    },
  };
  const caps = Object.fromEntries(detectCapabilities(env).map((c) => [c.id, c.ok]));
  assert.deepEqual(caps, {
    webcrypto: true,
    compressionStream: true,
    offscreenCanvas: true,
    webgl: true,
    webassembly: true,
    sharedArrayBuffer: true,
  });
  assert.equal(lost, 1, 'le contexte de sonde est relâché');
});

test('detectCapabilities — un constructeur WebGL sans contexte reste un non', () => {
  const env = { document: { createElement: () => ({ getContext: () => null }) } };
  assert.equal(detectCapabilities(env).find((c) => c.id === 'webgl').ok, false);
});

/* ------------------------------- readSnapshot ------------------------------ */

test('readSnapshot — un environnement ordinaire est lu tel quel', () => {
  const snap = readSnapshot(fakeEnv({
    matches: ['(prefers-color-scheme: dark)', '(prefers-reduced-motion: reduce)', '(dynamic-range: high)'],
  }));
  assert.deepEqual(snap.screen, {
    width: 2560, height: 1440, availWidth: 2560, availHeight: 1400,
    pixelRatio: 2, orientation: 'landscape-primary', colorDepth: 24, dynamicRange: 'high',
  });
  assert.deepEqual(snap.window, { innerWidth: 1280, innerHeight: 720, outerWidth: 1290, outerHeight: 800 });
  assert.deepEqual(snap.browser.languages, ['fr-FR', 'fr', 'en']);
  assert.equal(snap.browser.cores, 8);
  assert.equal(snap.browser.memoryGb, 8);
  assert.equal(snap.browser.online, true);
  assert.equal(snap.browser.effectiveType, '4g');
  assert.equal(snap.prefs.colorScheme, 'dark');
  assert.equal(snap.prefs.reducedMotion, true);
  assert.equal(snap.prefs.reducedData, false);
  assert.equal(snap.prefs.saveData, false);
});

test('readSnapshot — l’orientation retombe sur la requête média', () => {
  const env = fakeEnv({ matches: ['(orientation: portrait)'] });
  delete env.screen.orientation;
  assert.equal(readSnapshot(env).screen.orientation, 'portrait');
});

test('readSnapshot — le contraste distingue « aucune préférence » de « inconnu »', () => {
  assert.equal(readSnapshot(fakeEnv({ matches: ['(prefers-contrast: more)'] })).prefs.contrast, 'more');
  assert.equal(readSnapshot(fakeEnv({ matches: ['(forced-colors: active)'] })).prefs.contrast, 'forced');
  assert.equal(readSnapshot(fakeEnv({ matches: ['(prefers-contrast: no-preference)'] })).prefs.contrast, 'none');
  assert.equal(readSnapshot(fakeEnv()).prefs.contrast, null);
});

test('readSnapshot — un environnement vide rend des trous, pas des exceptions', () => {
  for (const env of [undefined, null, {}, { navigator: null, screen: null }]) {
    const snap = readSnapshot(env);
    assert.equal(snap.browser.userAgent, null);
    assert.deepEqual(snap.browser.languages, []);
    assert.equal(snap.screen.width, null);
    assert.equal(snap.prefs.colorScheme, null);
    assert.equal(snap.capabilities.length, CAPABILITIES.length);
  }
});

test('readSnapshot — environnement hostile : accesseurs qui lèvent et valeurs démesurées', () => {
  const navigator = {
    languages: { length: 1e9 },
    hardwareConcurrency: Number.MAX_SAFE_INTEGER,
    deviceMemory: -3,
    onLine: 'peut-être',
    connection: { effectiveType: 'x'.repeat(10000), downlink: NaN, rtt: Infinity, saveData: 1 },
  };
  Object.defineProperty(navigator, 'userAgent', { get() { throw new Error('non'); } });
  Object.defineProperty(navigator, 'platform', { get() { return { toString() { throw new Error('non'); } }; } });
  const env = {
    navigator,
    get screen() { throw new Error('non'); },
    devicePixelRatio: 1e300,
    innerWidth: '1280',
    matchMedia: () => { throw new Error('non'); },
  };

  const snap = readSnapshot(env);
  assert.equal(snap.browser.userAgent, null);
  assert.equal(snap.browser.platform, null);
  assert.equal(snap.browser.cores, null, 'un compte de cœurs invraisemblable est refusé');
  assert.equal(snap.browser.memoryGb, null);
  assert.equal(snap.browser.online, null, 'une chaîne n’est pas un booléen');
  assert.equal(snap.browser.effectiveType.length, 20);
  assert.equal(snap.browser.downlink, null);
  assert.equal(snap.browser.rtt, null);
  assert.equal(snap.prefs.saveData, null);
  assert.equal(snap.screen.pixelRatio, null);
  assert.equal(snap.window.innerWidth, 1280);
  assert.equal(snap.prefs.colorScheme, null);
  assert.deepEqual(snap.browser.languages, [], 'une longueur mensongere ne fabrique pas des langues');
});

test('readSnapshot — rien venu de l’environnement n’atterrit en position de clé', () => {
  const env = {
    navigator: JSON.parse('{"__proto__": {"pollué": true}, "userAgent": "UA", "constructor": {"prototype": {"x": 1}}}'),
    screen: JSON.parse('{"__proto__": {"polluéAussi": true}, "width": 800, "height": 600}'),
  };
  const snap = readSnapshot(env);
  assert.equal(snap.browser.userAgent, 'UA');
  assert.equal(snap.screen.width, 800);
  assert.equal({}.pollué, undefined);
  assert.equal({}.polluéAussi, undefined);
  assert.equal(Object.prototype.pollué, undefined);
  assert.deepEqual(Object.keys(snap).sort(), ['browser', 'capabilities', 'prefs', 'screen', 'window']);
});

/* --------------------------------- Markdown -------------------------------- */

test('mdCell — un tuyau ne peut pas forger une colonne', () => {
  assert.equal(mdCell('a|b'), 'a\\|b');
  assert.equal(mdCell('a\nb'), 'a b');
  assert.equal(mdCell(null), '-');
  assert.equal(mdCell(''), '-');
});

test('toMarkdown — un tableau par section, dans l’ordre donné', () => {
  const md = toMarkdown([
    { title: 'Écran', rows: [['Définition', '2560 × 1440'], ['Densité', 2]] },
    { title: 'Vide', rows: [] },
    { title: 'Capacités', rows: [['WebGL', 'Oui']] },
  ], { title: 'Appareil' });

  assert.equal(md, [
    '# Appareil',
    '',
    '## Écran',
    '',
    '| | |',
    '|---|---|',
    '| Définition | 2560 × 1440 |',
    '| Densité | 2 |',
    '',
    '## Capacités',
    '',
    '| | |',
    '|---|---|',
    '| WebGL | Oui |',
  ].join('\n'));
});

test('toMarkdown — entrée dégénérée : ni exception, ni sortie non bornée', () => {
  assert.equal(toMarkdown(null), '');
  assert.equal(toMarkdown([]), '');
  assert.equal(toMarkdown([{ rows: null }, null, 'texte']), '');
  const many = toMarkdown([{ title: 'S', rows: Array.from({ length: 500 }, (_, i) => [`k${i}`, i]) }]);
  assert.equal(many.split('\n').filter((l) => l.startsWith('| k')).length, 128);
  assert.equal(toMarkdown([{ title: 'S', rows: [[undefined, undefined]] }]), '## S\n\n| | |\n|---|---|\n| - | - |');
});
