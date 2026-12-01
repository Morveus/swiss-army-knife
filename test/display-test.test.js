/* Test de dalle d'écran.

   L'outil a besoin d'un écran ; ce qui se teste ici est la couche du dessous,
   et c'est là que les fautes coûteraient cher. Trois affirmations de l'outil
   sont clouées ici plutôt que jugées à l'œil sur une dalle :

   - qu'un dégradé « 6 bits + tramage » est bien tramé, c'est-à-dire qu'à
     valeur d'entrée constante deux pixels voisins ne rendent pas toujours la
     même sortie — sans quoi la simulation ne montre rien de plus que le
     dégradé 8 bits d'à côté ;
   - que la durée du test de rémanence est bornée quoi qu'on lui donne, parce
     que c'est la seule chose de cette application qui puisse marquer le
     matériel qui l'exécute ;
   - que la résolution physique est calculée et non devinée, sans quoi la
     grille d'un pixel sur deux est un mensonge sur la dalle.

   Le reste couvre l'entrée hostile habituelle : un réglage relu depuis un
   `localStorage` que n'importe qui peut modifier, une touche pressée avec un
   modificateur, un `devicePixelRatio` absurde. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  BAYER4, BURN_DURATIONS, CURSOR_IDLE_MS, DEFAULTS, GREY_STEPS, GROUPS, NAME_MS,
  PATTERNS, PATTERN_IDS, SEQUENCE, SPEEDS, SUBPIXEL_ORDERS,
  bayerThreshold, bounded, burnPhase, displayFacts, formatClock, greyHex, keyAction,
  luminance, normalizeBurn, normalizeSettings, parseHex, patternById, patternKey,
  patternsOf, quantise, rampLevel, readableInk, rgbHex, step, stepSpeed, stripeColors,
  sweepX,
} from '../public/js/lib/display-test.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS, byId, search } from '../public/js/registry.js';
import { ICON_NAMES } from '../public/js/icons.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/* --------------------------------- Bornes --------------------------------- */

test('bounded — un nombre fini ramené dans l’intervalle, sinon le repli', () => {
  assert.equal(bounded(5, 0, 10, 1), 5);
  assert.equal(bounded(-3, 0, 10, 1), 0);
  assert.equal(bounded(30, 0, 10, 1), 10);
  // Pas de coercition : une chaîne qui ressemble à un nombre n’en est pas un.
  assert.equal(bounded('5', 0, 10, 1), 1);
  assert.equal(bounded(null, 0, 10, 1), 1);
  assert.equal(bounded(NaN, 0, 10, 1), 1);
  assert.equal(bounded(Infinity, 0, 10, 1), 1);
});

/* -------------------------------- Couleurs -------------------------------- */

test('les aplats sont les valeurs de code attendues, en toutes lettres', () => {
  assert.equal(rgbHex(255, 0, 0), '#ff0000');
  assert.equal(rgbHex(0, 255, 0), '#00ff00');
  // Les canaux sont bornés plutôt que repliés : 300 est du blanc, pas du 44.
  assert.equal(rgbHex(300, -20, 128), '#ff0080');
  assert.equal(greyHex(0), '#000000');
  assert.equal(greyHex(100), '#ffffff');
  assert.equal(greyHex(50), '#808080');
});

test('parseHex et luminance — et l’encre lisible sur chaque aplat', () => {
  assert.deepEqual(parseHex('#ff8000'), { r: 255, g: 128, b: 0 });
  assert.equal(parseHex('ff8000'), null);
  assert.equal(parseHex('#xyzxyz'), null);
  assert.equal(parseHex(null), null);

  assert.ok(luminance('#ffffff') > 0.99);
  assert.ok(luminance('#000000') < 0.01);

  // Le nom de la mire est écrit sur la mire : sur le jaune il doit être noir,
  // sur le bleu il doit être blanc. Un seuil naïf sur un seul canal se
  // tromperait précisément sur ces deux-là.
  assert.equal(readableInk('#ffffff'), '#000000');
  assert.equal(readableInk('#ffff00'), '#000000');
  assert.equal(readableInk('#00ffff'), '#000000');
  assert.equal(readableInk('#0000ff'), '#ffffff');
  assert.equal(readableInk('#000000'), '#ffffff');
  assert.equal(readableInk('#ff0000'), '#ffffff');
  for (const p of PATTERNS.filter((x) => x.kind === 'solid')) {
    assert.match(readableInk(p.hex), /^#(000000|ffffff)$/, p.id);
  }
});

/* -------------------------------- Catalogue ------------------------------- */

test('le catalogue couvre les deux familles de pixels et toutes les mires du cahier des charges', () => {
  const ids = new Set(PATTERN_IDS);
  // Un pixel mort apparaît noir sur un aplat coloré, un pixel bloqué apparaît
  // coloré sur du noir : les deux familles doivent être là.
  for (const id of ['red', 'green', 'blue', 'cyan', 'magenta', 'yellow', 'white', 'black']) {
    assert.ok(ids.has(id), `aplat manquant : ${id}`);
  }
  assert.ok(GREY_STEPS.length >= 3, 'il faut plusieurs gris');
  for (const p of GREY_STEPS) assert.ok(ids.has(`grey${p}`), `gris manquant : ${p}`);
  for (const id of ['uniformity', 'gradient-h8', 'gradient-v8', 'gradient-h6', 'gradient-v6',
    'grid', 'checker', 'convergence', 'text', 'subpixel', 'motion', 'burn-in']) {
    assert.ok(ids.has(id), `mire manquante : ${id}`);
  }
  assert.equal(ids.size, PATTERNS.length, 'des identifiants en double');
  // Les dégradés existent dans les deux axes et dans les deux profondeurs.
  const grads = PATTERNS.filter((p) => p.kind === 'gradient');
  assert.deepEqual(grads.map((g) => `${g.axis}${g.bits}`).sort(), ['h6', 'h8', 'v6', 'v8']);
});

test('la rémanence n’est pas sur le chemin : elle ne s’atteint jamais par « suivant »', () => {
  // C'est la seule mire qui puisse marquer une dalle. Appuyer sur espace ne
  // doit pas pouvoir tomber dessus : elle est hors séquence, et le tour de la
  // séquence entière le vérifie plutôt que la seule lecture du drapeau.
  assert.ok(!SEQUENCE.includes('burn-in'));
  assert.equal(patternById('burn-in').optIn, true);
  let at = SEQUENCE[0];
  for (let i = 0; i < SEQUENCE.length * 2 + 3; i += 1) {
    at = step(at, 1);
    assert.notEqual(at, 'burn-in');
  }
});

test('step — la séquence tourne dans les deux sens, et rattrape un identifiant inconnu', () => {
  const first = SEQUENCE[0];
  const last = SEQUENCE[SEQUENCE.length - 1];
  assert.equal(step(first, 1), SEQUENCE[1]);
  assert.equal(step(first, -1), last);
  assert.equal(step(last, 1), first);
  assert.equal(step(first, SEQUENCE.length), first);
  assert.equal(step(first, -SEQUENCE.length * 3), first);
  // Une mire hors séquence, ou un identifiant trafiqué, ramène dans la liste
  // au lieu de rendre `undefined`.
  assert.equal(step('burn-in', 1), SEQUENCE[1 % SEQUENCE.length]);
  assert.equal(step('n’existe pas', 0), first);
  assert.equal(step(null, 1), SEQUENCE[1]);
  assert.equal(step(first, 1.7), SEQUENCE[1]);
  assert.equal(step(first, NaN), first);
});

test('patternById et patternsOf — un identifiant inconnu ne rend rien', () => {
  assert.equal(patternById('red').hex, '#ff0000');
  assert.equal(patternById('__proto__'), null);
  assert.equal(patternById('constructor'), null);
  assert.equal(patternById(null), null);
  assert.equal(patternsOf('gradient').length, 4);
  assert.equal(patternsOf('rien du tout').length, 0);
  const seen = GROUPS.flatMap((g) => patternsOf(g));
  assert.equal(seen.length, PATTERNS.length, 'une mire hors de toute famille');
});

/* -------------------------------- Clavier --------------------------------- */

test('keyAction — les touches du cahier des charges, et rien d’autre', () => {
  assert.equal(keyAction(' '), 'next');
  assert.equal(keyAction('ArrowRight'), 'next');
  assert.equal(keyAction('ArrowLeft'), 'prev');
  assert.equal(keyAction('ArrowUp'), 'prev');
  assert.equal(keyAction('Escape'), 'exit');
  assert.equal(keyAction('h'), 'help');
  assert.equal(keyAction('H'), 'help');
  assert.equal(keyAction('?'), 'help');
  assert.equal(keyAction('i'), 'info');
  assert.equal(keyAction('Home'), 'first');
  assert.equal(keyAction('End'), 'last');
  assert.equal(keyAction('+'), 'faster');
  assert.equal(keyAction('-'), 'slower');
  assert.equal(keyAction('z'), null);
  assert.equal(keyAction(''), null);
  assert.equal(keyAction(null), null);

  // Un modificateur n’est jamais à nous : `Ctrl+W` ferme l’onglet, `Cmd+H`
  // masque la fenêtre. Les intercepter en plein écran serait pire qu’inutile.
  assert.equal(keyAction(' ', { ctrlKey: true }), null);
  assert.equal(keyAction('h', { metaKey: true }), null);
  assert.equal(keyAction('ArrowRight', { altKey: true }), null);
  // La touche Majuscule, elle, ne change rien : `?` s’obtient avec.
  assert.equal(keyAction('?', { shiftKey: true }), 'help');
});

/* ------------------------------- Géométrie -------------------------------- */

test('displayFacts — la résolution physique est calculée, pas devinée', () => {
  const hidpi = displayFacts({ dpr: 2, cssWidth: 1440, cssHeight: 900 });
  assert.deepEqual(hidpi, {
    dpr: 2, cssWidth: 1440, cssHeight: 900, deviceWidth: 2880, deviceHeight: 1800,
    scaled: true, fractional: false,
  });

  const native = displayFacts({ dpr: 1, cssWidth: 1920, cssHeight: 1080 });
  assert.equal(native.scaled, false);
  assert.equal(native.deviceWidth, 1920);

  // Un rapport fractionnaire est la vraie mauvaise nouvelle : aucun trait
  // d'un pixel ne peut alors tomber sur un pixel, et le moiré de la grille
  // est celui de la mise à l'échelle, pas celui de la dalle.
  const scaled = displayFacts({ dpr: 1.5, cssWidth: 1280, cssHeight: 720 });
  assert.equal(scaled.fractional, true);
  assert.equal(scaled.deviceWidth, 1920);

  // Entrée hostile : un rapport absurde dimensionnerait un canvas que le
  // navigateur refuserait d'allouer.
  assert.equal(displayFacts({ dpr: 0, cssWidth: 100, cssHeight: 100 }).dpr, 0.25);
  assert.equal(displayFacts({ dpr: 1e9, cssWidth: 100, cssHeight: 100 }).dpr, 8);
  assert.equal(displayFacts({ dpr: '2', cssWidth: 100, cssHeight: 100 }).dpr, 1);
  assert.equal(displayFacts().dpr, 1);
  assert.equal(displayFacts().deviceWidth, 0);
});

/* -------------------------------- Dégradés -------------------------------- */

test('rampLevel — une rampe complète de 0 à 255, quelle que soit la largeur', () => {
  assert.equal(rampLevel(0, 256), 0);
  assert.equal(rampLevel(255, 256), 255);
  assert.equal(rampLevel(0, 1920), 0);
  assert.equal(rampLevel(1919, 1920), 255);
  assert.equal(rampLevel(960, 1920), 128);
  // Hors bornes : ramené dans l'image, jamais `NaN`.
  assert.equal(rampLevel(-5, 100), 0);
  assert.equal(rampLevel(1e6, 100), 255);
  assert.equal(rampLevel(0, 1), 0);
  assert.equal(rampLevel(0, 0), 0);
});

test('la matrice de Bayer est bien celle qu’on croit, et ses seuils sont dans [0, 1[', () => {
  assert.equal(BAYER4.length, 4);
  const flat = BAYER4.flat();
  assert.deepEqual([...flat].sort((a, b) => a - b), [...Array(16).keys()]);
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const th = bayerThreshold(x, y);
      assert.ok(th > 0 && th < 1, `seuil hors bornes en ${x},${y}`);
      // La matrice se répète tous les quatre pixels, dans les deux sens.
      assert.equal(th, bayerThreshold(x + 4, y + 4));
      assert.equal(th, bayerThreshold(x - 4, y - 4));
    }
  }
});

test('quantise — huit bits ne change rien, six bits fait un escalier de 64 marches', () => {
  for (const v of [0, 1, 17, 128, 254, 255]) assert.equal(quantise(v, 8), v);
  assert.equal(quantise(0, 6), 0);
  assert.equal(quantise(255, 6), 255);
  const levels = new Set();
  for (let v = 0; v <= 255; v += 1) levels.add(quantise(v, 6));
  assert.equal(levels.size, 64, 'six bits, c’est 64 nuances et pas une de plus');
  for (const v of levels) assert.ok(Number.isInteger(v) && v >= 0 && v <= 255);
  // Entrée hostile : rien ne sort de [0, 255], jamais de `NaN`.
  assert.equal(quantise(-40, 6), 0);
  assert.equal(quantise(1e9, 6), 255);
  assert.equal(quantise('128', 6), 0);
  assert.equal(quantise(128, 99), quantise(128, 8));
});

test('le tramage tramé : à valeur constante, les pixels voisins ne rendent pas tous la même chose', () => {
  // C'est toute la raison d'être de la mire « 6 bits + tramage ». Sans cela
  // elle serait le dégradé 8 bits d'à côté avec un autre nom, et l'outil
  // montrerait deux fois la même chose en prétendant le contraire.
  const value = 130;                       // entre deux marches de six bits
  const out = new Set();
  for (let y = 0; y < 4; y += 1) for (let x = 0; x < 4; x += 1) out.add(quantise(value, 6, x, y));
  assert.equal(out.size, 2, 'le tramage doit alterner entre deux marches voisines');

  // Et la moyenne du bloc reste proche de la valeur demandée : c'est ce que
  // l'œil intègre, et c'est ce qui fait passer une dalle 6 bits pour une 8.
  let sum = 0;
  for (let y = 0; y < 4; y += 1) for (let x = 0; x < 4; x += 1) sum += quantise(value, 6, x, y);
  assert.ok(Math.abs(sum / 16 - value) < 3, `moyenne trop loin : ${sum / 16}`);

  // Une valeur qui tombe pile sur une marche n'est pas tramée du tout.
  const exact = quantise(0, 6);
  for (let y = 0; y < 4; y += 1) for (let x = 0; x < 4; x += 1) assert.equal(quantise(0, 6, x, y), exact);
});

/* ------------------------------- Sous-pixels ------------------------------- */

test('stripeColors — BGR est bien RGB à l’envers', () => {
  assert.deepEqual(stripeColors('rgb'), ['#ff0000', '#00ff00', '#0000ff']);
  assert.deepEqual(stripeColors('bgr'), ['#0000ff', '#00ff00', '#ff0000']);
  // Un ordre inconnu retombe sur le plus répandu plutôt que sur rien.
  assert.deepEqual(stripeColors('xyz'), stripeColors('rgb'));
  assert.deepEqual(SUBPIXEL_ORDERS, ['rgb', 'bgr']);
});

/* -------------------------------- Mouvement ------------------------------- */

test('sweepX — un aller-retour continu, fonction du temps et de rien d’autre', () => {
  const span = 1000 - 100;                 // largeur moins le carré
  const opts = { speed: 900, width: 1000, size: 100 };
  assert.equal(sweepX({ ...opts, elapsed: 0 }), 0);
  assert.equal(sweepX({ ...opts, elapsed: 500 }), span / 2);
  assert.equal(sweepX({ ...opts, elapsed: 1000 }), span);       // au bout
  assert.equal(sweepX({ ...opts, elapsed: 1500 }), span / 2);   // et retour
  assert.equal(sweepX({ ...opts, elapsed: 2000 }), 0);
  // La position ne dépend que du temps écoulé : une image sautée coûte une
  // image de fluidité, pas un décalage définitif.
  assert.equal(sweepX({ ...opts, elapsed: 200000 }), sweepX({ ...opts, elapsed: 0 }));

  // Le carré ne sort jamais de l'écran, quelles que soient les valeurs.
  for (const t of [0, 13, 137, 999, 12345, 1e6]) {
    const x = sweepX({ elapsed: t, speed: 1920, width: 800, size: 96 });
    assert.ok(x >= 0 && x <= 800 - 96, `hors écran à ${t} : ${x}`);
  }
  // Entrée hostile : un carré plus large que l'écran, un temps négatif.
  assert.equal(sweepX({ elapsed: -10, speed: 100, width: 100, size: 500 }), 0);
  assert.ok(Number.isFinite(sweepX({ elapsed: NaN, speed: NaN, width: NaN, size: NaN })));
});

test('stepSpeed — la liste sature aux deux bouts au lieu de reboucler', () => {
  assert.equal(stepSpeed(SPEEDS[0], -1), SPEEDS[0]);
  assert.equal(stepSpeed(SPEEDS[SPEEDS.length - 1], 1), SPEEDS[SPEEDS.length - 1]);
  assert.equal(stepSpeed(SPEEDS[1], 1), SPEEDS[2]);
  assert.equal(stepSpeed(SPEEDS[1], -1), SPEEDS[0]);
  // Une vitesse inconnue repart d'une valeur de la liste, jamais d'elle-même.
  assert.ok(SPEEDS.includes(stepSpeed(37, 0)));
  assert.ok(SPEEDS.includes(stepSpeed(null, 3)));
});

/* -------------------------------- Rémanence ------------------------------- */

test('la durée de rémanence est bornée quoi qu’on lui donne', () => {
  // C'est la seule chose de cette application qui puisse abîmer le matériel
  // qui l'exécute : la durée n'est pas un champ libre, et une valeur venue
  // d'un `localStorage` trafiqué retombe dans la liste.
  assert.deepEqual(BURN_DURATIONS, [30, 60, 120, 300]);
  assert.ok(Math.max(...BURN_DURATIONS) <= 300, 'cinq minutes est le plafond');
  for (const bad of [1e9, -1, 0, NaN, null, undefined, '600', Infinity, 86400]) {
    assert.ok(BURN_DURATIONS.includes(normalizeBurn(bad)), `durée non bornée : ${String(bad)}`);
  }
  assert.equal(normalizeBurn(58), 60);
  assert.equal(normalizeBurn(299), 300);
  assert.equal(normalizeBurn(1e9), 300);
});

test('burnPhase — le motif puis le gris, et le gris ne s’arrête pas tout seul', () => {
  const on = burnPhase(0, 60);
  assert.equal(on.phase, 'pattern');
  assert.equal(on.remaining, 60000);
  assert.equal(burnPhase(59999, 60).phase, 'pattern');
  assert.equal(burnPhase(60000, 60).phase, 'rest');
  // Ce qu'on cherche s'efface en secondes ou en minutes : le gris tient
  // jusqu'à ce qu'on décide, il n'a pas de fin.
  assert.equal(burnPhase(1e9, 60).phase, 'rest');
  assert.equal(burnPhase(1e9, 60).remaining, 0);
  // Une durée trafiquée est bornée avant d'être utilisée comme phase.
  assert.equal(burnPhase(400000, 1e9).phase, 'rest');
  assert.equal(burnPhase(-5, 60).phase, 'pattern');
});

test('formatClock — arrondi au-dessus, pour qu’un compte à rebours ne paraisse pas figé', () => {
  assert.equal(formatClock(0), '0:00');
  assert.equal(formatClock(1), '0:01');
  assert.equal(formatClock(999), '0:01');
  assert.equal(formatClock(1000), '0:01');
  assert.equal(formatClock(1001), '0:02');
  assert.equal(formatClock(60000), '1:00');
  assert.equal(formatClock(300000), '5:00');
  assert.equal(formatClock(-5), '0:00');
  assert.equal(formatClock(NaN), '0:00');
});

/* -------------------------------- Réglages -------------------------------- */

test('normalizeSettings — un stockage trafiqué ne décide de rien', () => {
  assert.deepEqual(normalizeSettings(undefined), DEFAULTS);
  assert.deepEqual(normalizeSettings(null), DEFAULTS);
  assert.deepEqual(normalizeSettings('nope'), DEFAULTS);
  assert.deepEqual(normalizeSettings({}), DEFAULTS);

  const dirty = normalizeSettings({
    pattern: 'constructor', speed: 999999, order: 'gbr',
    burnSeconds: 1e9, burnAck: 'oui', wakeLock: 'non',
  });
  assert.equal(dirty.pattern, DEFAULTS.pattern);
  assert.equal(dirty.speed, DEFAULTS.speed);
  assert.equal(dirty.order, 'rgb');
  assert.equal(dirty.burnSeconds, 300);
  // L'acceptation du risque est une affirmation explicite : une chaîne
  // quelconque ne vaut pas un consentement.
  assert.equal(dirty.burnAck, false);
  // Le verrou d’écran, lui, n’est pas un consentement : une valeur illisible
  // laisse simplement le réglage par défaut.
  assert.equal(dirty.wakeLock, true);

  const clean = normalizeSettings({ pattern: 'grid', speed: SPEEDS[3], order: 'bgr', burnSeconds: 30, burnAck: true });
  assert.equal(clean.pattern, 'grid');
  assert.equal(clean.speed, SPEEDS[3]);
  assert.equal(clean.order, 'bgr');
  assert.equal(clean.burnAck, true);
  assert.equal(clean.wakeLock, true, 'le verrou d’écran est allumé par défaut');
  // Une mire hors séquence reste choisissable : elle est atteinte par son
  // bouton, pas par la barre d'espace.
  assert.equal(normalizeSettings({ pattern: 'burn-in' }).pattern, 'burn-in');
});

/* ------------------------------ Intégration ------------------------------- */

test('l’outil est inscrit dans la famille « Entrées et sorties », avec une icône connue', () => {
  const tool = byId('display-test');
  assert.ok(tool, 'l’outil n’est pas au catalogue');
  assert.equal(tool.category, 'io');
  assert.equal(tool.icon, 'monitor');
  assert.ok(ICON_NAMES.includes(tool.icon), 'icône inconnue');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
});

test('toutes les chaînes visibles existent dans les deux catalogues', () => {
  for (const catalogue of [EN, FR]) {
    for (const id of PATTERN_IDS) assert.ok(catalogue[patternKey(id)], `nom manquant : ${id}`);
    for (const group of GROUPS) {
      assert.ok(catalogue[`disp.group.${group}`], `famille manquante : ${group}`);
      assert.ok(catalogue[`disp.groupHint.${group}`], `explication manquante : ${group}`);
    }
  }
  // Les clés citées par le module existent : une clé absente s'affiche telle
  // quelle à l'écran, et le plein écran est le pire endroit pour ça.
  const source = read('public/js/tools/display-test.js');
  for (const m of source.matchAll(/t\('(disp\.[\w.-]+)'/g)) {
    assert.ok(EN[m[1]], `${m[1]} manque en anglais`);
    assert.ok(FR[m[1]], `${m[1]} manque en français`);
  }
});

test('la recherche mène à l’outil, dans les deux langues et par ce qu’on cherche vraiment', () => {
  for (const query of ['dalle', 'pixel mort', 'dead pixel', 'banding', 'rémanence', 'burn-in', 'mire']) {
    assert.ok(search(query).some((x) => x.id === 'display-test'), `« ${query} » ne trouve pas l’outil`);
  }
});

test('l’avertissement OLED est explicite, dans les deux langues', () => {
  // Le cahier des charges le demande nommément, et c'est la seule mire capable de laisser
  // une trace : l'avertissement doit nommer la technologie concernée.
  for (const catalogue of [EN, FR]) {
    assert.match(catalogue['disp.burnWarn'], /OLED/);
    assert.ok(catalogue['disp.burnAck'], 'aucune case à cocher d’acceptation');
    assert.ok(catalogue['disp.burnNeedsAck'], 'aucun refus expliqué');
  }
  const source = read('public/js/tools/display-test.js');
  // Le test ne part pas sans consentement, et il est le seul à demander le
  // verrou d'écran.
  assert.match(source, /if \(!s\.burnAck\)[^\n]*return;/, 'le test part sans acceptation');
  assert.match(source, /takeWakeLock\(\)/, 'aucun verrou d’écran pendant le test');
  // Et une mire volontaire relue du stockage — l'outil quitté pendant un test
  // — ne revient pas comme une mire ordinaire.
  assert.match(source, /!wanted\.optIn \|\| burning/, 'la mire volontaire pourrait revenir seule');
});

test('l’outil dit ce qu’il ne fait pas : il montre, il ne mesure pas', () => {
  for (const catalogue of [EN, FR]) {
    assert.ok(catalogue['disp.noMeasure'].length > 40);
  }
  assert.match(FR['disp.noMeasure'], /mesur/i);
  assert.match(EN['disp.noMeasure'], /measur/i);
});

test('le plein écran est le mode, et la scène survit à son refus', () => {
  const source = read('public/js/tools/display-test.js');
  assert.match(source, /requestFullscreen/, 'le plein écran n’est pas demandé');
  // Demandé par-dessus une surcouche qui couvre déjà l'écran : un refus
  // (iPhone, kiosque) coûte les barres du navigateur, pas l'outil.
  assert.match(source, /\.catch\(\(\) => \{ \/\* the overlay is enough \*\/ \}\)/);
  // Et la sortie du plein écran par le système referme la scène plutôt que de
  // laisser une surcouche que personne n'a demandée.
  assert.match(source, /fullscreenchange/);
  assert.match(source, /if \(open && !document\.fullscreenElement\) closeStage\(\)/);
  // Tout est relâché en quittant l'outil : image, écouteurs, verrou d'écran.
  assert.match(source, /sak:unmount/);
  assert.match(source, /dropWakeLock\(\)/);
});

test('les mires fines sont dessinées sur la grille physique', () => {
  const source = read('public/js/tools/display-test.js');
  // Pas de `setTransform` : une grille d'un pixel sur deux mise à l'échelle
  // par le navigateur n'est plus une grille, c'est une moyenne.
  assert.doesNotMatch(source, /setTransform/, 'le canvas ne doit pas être remis à l’échelle');
  assert.match(source, /canvas\.width = Math\.max\(1, f\.deviceWidth\)/);
  assert.match(source, /canvas\.style\.width = `\$\{f\.cssWidth\}px`/);
  // Et le rapport de pixels est affiché, comme le demande le cahier des charges.
  for (const key of ['disp.factDpr', 'disp.factCss', 'disp.factDevice']) {
    assert.ok(EN[key] && FR[key], `${key} manquant`);
  }
});

test('la scène ne suit pas le thème, et le nom de la mire s’efface', () => {
  const css = read('public/css/app.css');
  const stage = /\.disp-stage \{[^}]*\}/.exec(css);
  assert.ok(stage, 'la scène n’a pas de style');
  assert.match(stage[0], /position: fixed/);
  assert.match(stage[0], /background: #000/, 'une mire jugée sur un fond de thème ne vaut rien');
  assert.doesNotMatch(stage[0], /var\(--surface/, 'la scène ne doit pas suivre le thème');
  assert.match(css, /\.disp-stage\[data-idle="1"\] \{ cursor: none; \}/, 'le curseur ne se masque pas');
  assert.match(css, /\.disp-canvas\b/);

  assert.equal(NAME_MS, 2000, 'le cahier des charges demande deux secondes');
  assert.ok(CURSOR_IDLE_MS > 0 && CURSOR_IDLE_MS <= 3000);
});

test('rien n’est écrit dans le DOM en HTML, et rien ne sort de l’onglet', () => {
  for (const path of ['public/js/tools/display-test.js', 'public/js/lib/display-test.js']) {
    const source = read(path);
    assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML/, `puits HTML dans ${path}`);
    assert.doesNotMatch(source, /\bfetch\(|XMLHttpRequest|WebSocket|navigator\.sendBeacon/, `réseau dans ${path}`);
  }
});
