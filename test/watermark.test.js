/* Filigrane : la géométrie du placement, et ce qu'une bibliothèque de logos a
   le droit de contenir.

   Deux natures de test ici. Les premiers vérifient l'arithmétique — un ancrage,
   une marge et une échelle en pourcentage doivent donner le même résultat
   relatif sur une photo de 1 000 px et sur une de 6 000 px, sans quoi le
   traitement par lot n'a aucun sens. Les seconds vérifient le refus : ce qui
   entre par un fichier déposé est réputé hostile, et un `data:text/html`, un
   `javascript:` ou un `__proto__` glissé dans un import doivent ressortir
   refusés, pas nettoyés à moitié. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LIMITS, ANCHORS, BLEND_MODES, OUTPUT_FORMATS,
  isAnchor, isBlendMode, clampNumber, clampOpacity, clampQuality, normalizeAngle,
  placeLogo, placeAtOffset, pointToOffset, tilePositions,
  parseHexColor, recolorPixels, parseImageDataUri,
  normalizeLogo, normalizeLibrary, serializeLibrary, parseLibrary, LIBRARY_FORMAT,
  cleanName, newId, outputName,
} from '../public/js/lib/watermark.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

/** Un logo minuscule mais réel : 1×1 PNG transparent. */
const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/* ------------------------------- la géométrie ------------------------------ */

test('placeLogo — les neuf ancrages tombent où ils le disent', () => {
  const base = { imageWidth: 1000, imageHeight: 800, logoWidth: 200, logoHeight: 100, marginPct: 5, scalePct: 20 };
  // 5 % du petit côté (800) = 40 px de marge ; 20 % de la largeur = 200 px de logo.
  const tl = placeLogo({ ...base, anchor: 'top-left' });
  assert.equal(tl.x, 40);
  assert.equal(tl.y, 40);
  assert.equal(tl.width, 200);
  assert.equal(tl.height, 100);

  const br = placeLogo({ ...base, anchor: 'bottom-right' });
  assert.equal(br.x, 1000 - 200 - 40);
  assert.equal(br.y, 800 - 100 - 40);

  const c = placeLogo({ ...base, anchor: 'middle-center' });
  assert.equal(c.cx, 500);
  assert.equal(c.cy, 400);

  // Le centre d'un ancrage de bord est bien sur l'axe correspondant.
  assert.equal(placeLogo({ ...base, anchor: 'top-center' }).cx, 500);
  assert.equal(placeLogo({ ...base, anchor: 'middle-left' }).cy, 400);
  assert.equal(placeLogo({ ...base, anchor: 'bottom-center' }).cx, 500);
  assert.equal(placeLogo({ ...base, anchor: 'middle-right' }).cy, 400);
});

test('placeLogo — le même réglage tient sur une photo six fois plus grande', () => {
  const setting = { logoWidth: 300, logoHeight: 120, anchor: 'bottom-right', marginPct: 4, scalePct: 18 };
  const small = placeLogo({ ...setting, imageWidth: 1000, imageHeight: 750 });
  const big = placeLogo({ ...setting, imageWidth: 6000, imageHeight: 4500 });

  // Tout est homothétique d'un facteur six : c'est ce qui rend le traitement
  // par lot correct sur des photos de tailles différentes.
  for (const key of ['x', 'y', 'width', 'height', 'cx', 'cy']) {
    assert.ok(Math.abs(big[key] - small[key] * 6) < 1e-9, `${key} n'a pas suivi l'échelle`);
  }
  // Et le ratio du logo n'a pas bougé.
  assert.ok(Math.abs(small.width / small.height - 300 / 120) < 1e-9);
});

test('placeLogo — les proportions sont gardées, quel que soit le format du logo', () => {
  const tall = placeLogo({ imageWidth: 1000, imageHeight: 1000, logoWidth: 100, logoHeight: 400, scalePct: 30 });
  assert.ok(Math.abs(tall.width / tall.height - 100 / 400) < 1e-9);
  // Un logo très haut demandé très large est borné en hauteur, mais toujours
  // sans déformation.
  const huge = placeLogo({ imageWidth: 1000, imageHeight: 200, logoWidth: 10, logoHeight: 400, scalePct: 200 });
  assert.ok(Math.abs(huge.width / huge.height - 10 / 400) < 1e-9);
  assert.ok(huge.height <= 400 + 1e-9);
});

test('placeLogo — une entrée absurde donne un rectangle, pas un NaN', () => {
  for (const bad of [
    {},
    { imageWidth: NaN, imageHeight: Infinity, logoWidth: 0, logoHeight: -5 },
    { imageWidth: '1000', imageHeight: '800', logoWidth: null, logoHeight: undefined, scalePct: 'beaucoup', marginPct: -40 },
    { imageWidth: 1000, imageHeight: 800, logoWidth: 100, logoHeight: 50, anchor: '__proto__' },
  ]) {
    const box = placeLogo(bad);
    for (const key of ['x', 'y', 'width', 'height', 'cx', 'cy']) {
      assert.ok(Number.isFinite(box[key]), `${key} n'est pas un nombre fini pour ${JSON.stringify(bad)}`);
    }
    assert.ok(box.width > 0 && box.height > 0);
    assert.ok(isAnchor(box.anchor));
  }
  // Un ancrage inconnu retombe sur le coin par défaut, il n'est pas interpolé.
  assert.equal(placeLogo({ anchor: 'nowhere' }).anchor, 'bottom-right');
});

test('placeAtOffset et pointToOffset — un aller-retour à travers l’aperçu', () => {
  const offset = pointToOffset({ pointX: 160, pointY: 60, imageWidth: 320, imageHeight: 240 });
  assert.equal(offset.xPct, 50);
  assert.equal(offset.yPct, 25);

  // Le même pourcentage, appliqué à la photo pleine résolution, retombe au
  // même endroit relatif : c'est la promesse de l'aperçu réduit.
  const box = placeAtOffset({
    imageWidth: 3200, imageHeight: 2400, logoWidth: 200, logoHeight: 100, ...offset, scalePct: 10,
  });
  assert.equal(box.cx, 1600);
  assert.equal(box.cy, 600);
  assert.equal(box.width, 320);
  assert.equal(box.height, 160);

  // Un pointeur sorti du cadre est ramené dedans, jamais laissé négatif.
  const out = pointToOffset({ pointX: -400, pointY: 9999, imageWidth: 320, imageHeight: 240 });
  assert.equal(out.xPct, 0);
  assert.equal(out.yPct, 100);
});

test('tilePositions — la mosaïque couvre l’image et reste bornée', () => {
  const flat = tilePositions({
    imageWidth: 1000, imageHeight: 800, tileWidth: 200, tileHeight: 100,
    spacingPct: 0, angleDeg: 0,
  });
  assert.ok(flat.length > 1);
  // Sans espacement ni angle, les tuiles pavent : chaque centre est à un pas
  // multiple du centre de l'image.
  for (const p of flat) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
    assert.ok(Math.abs(((p.x - 500) / 200) % 1) < 1e-9);
    assert.ok(Math.abs(((p.y - 400) / 100) % 1) < 1e-9);
  }
  // Les quatre coins de l'image sont couverts : une tuile a son centre à
  // moins d'un pas de chacun.
  for (const [cx, cy] of [[0, 0], [1000, 0], [0, 800], [1000, 800]]) {
    assert.ok(flat.some((p) => Math.abs(p.x - cx) <= 200 && Math.abs(p.y - cy) <= 100),
      `le coin ${cx},${cy} n'est pas couvert`);
  }

  // Un angle ne fait pas fuir la grille : le centre est toujours pavé.
  const tilted = tilePositions({
    imageWidth: 1000, imageHeight: 800, tileWidth: 150, tileHeight: 80,
    spacingPct: 20, angleDeg: 37,
  });
  assert.ok(tilted.some((p) => Math.hypot(p.x - 500, p.y - 400) < 1e-6));
  assert.ok(tilted.length > 4);

  // Un espacement plus grand donne strictement moins de tuiles.
  const sparse = tilePositions({
    imageWidth: 1000, imageHeight: 800, tileWidth: 200, tileHeight: 100,
    spacingPct: 200, angleDeg: 0,
  });
  assert.ok(sparse.length < flat.length);
});

test('tilePositions — un réglage hostile ne peut pas figer l’onglet', () => {
  // Une image énorme, une tuile minuscule et zéro espacement : c'est la
  // combinaison qui produirait des dizaines de millions de tuiles. Le plafond
  // est ce qui garde le rendu fini.
  const flood = tilePositions({
    imageWidth: 20000, imageHeight: 20000, tileWidth: 1, tileHeight: 1,
    spacingPct: 0, angleDeg: 0,
  });
  assert.equal(flood.length, LIMITS.tiles);

  // Et un plafond demandé au-delà de la limite ne l'élève pas.
  assert.equal(tilePositions({
    imageWidth: 20000, imageHeight: 20000, tileWidth: 1, tileHeight: 1,
    spacingPct: 0, angleDeg: 0, maxTiles: 1e9,
  }).length, LIMITS.tiles);

  // Rien de tout cela ne produit un NaN, y compris avec des entrées non finies.
  const junk = tilePositions({
    imageWidth: NaN, imageHeight: Infinity, tileWidth: -3, tileHeight: 'x',
    spacingPct: NaN, angleDeg: 'nord', maxTiles: NaN,
  });
  assert.ok(Array.isArray(junk));
  for (const p of junk) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
});

test('les bornes numériques — angles, opacité, qualité', () => {
  assert.equal(normalizeAngle(-90), 270);
  assert.equal(normalizeAngle(450), 90);
  assert.equal(normalizeAngle(NaN), 0);
  assert.equal(normalizeAngle('oops'), 0);

  assert.equal(clampNumber(-5, 0, 100, 10), 0);
  assert.equal(clampNumber(500, 0, 100, 10), 100);
  assert.equal(clampNumber('abc', 0, 100, 10), 10);

  assert.equal(clampOpacity(0), 0);
  assert.equal(clampOpacity(100), 1);
  assert.equal(clampOpacity(NaN), 1);

  assert.equal(clampQuality(90), 0.9);
  assert.equal(clampQuality(0), 0.05);
  assert.equal(clampQuality(1000), 1);
  assert.equal(clampQuality('x'), 0.9);
});

/* ------------------------------ la recoloration ---------------------------- */

test('parseHexColor — les formes acceptées, et le refus du reste', () => {
  assert.deepEqual(parseHexColor('#fff'), { r: 255, g: 255, b: 255 });
  assert.deepEqual(parseHexColor('112233'), { r: 17, g: 34, b: 51 });
  assert.deepEqual(parseHexColor('#00FF7F'), { r: 0, g: 255, b: 127 });
  for (const bad of ['', 'rouge', '#12', '#12345', 'rgb(1,2,3)', 'url(#x)', null, undefined, {}]) {
    assert.equal(parseHexColor(bad), null, `${String(bad)} aurait dû être refusé`);
  }
});

test('recolorPixels — la couleur change, la transparence d’origine reste', () => {
  const data = new Uint8ClampedArray([
    0, 0, 0, 255,      // opaque noir
    9, 9, 9, 128,      // semi-transparent
    7, 7, 7, 0,        // entièrement transparent
  ]);
  recolorPixels(data, '#ff0000');
  assert.deepEqual([...data.slice(0, 4)], [255, 0, 0, 255]);
  assert.deepEqual([...data.slice(4, 8)], [255, 0, 0, 128]);
  // Le pixel entièrement transparent n'est pas touché : le recolorer
  // ressusciterait le rectangle autour du logo dès qu'un mode de fusion
  // regarde la couleur plutôt que l'alpha.
  assert.deepEqual([...data.slice(8, 12)], [7, 7, 7, 0]);

  // Une couleur invalide ne repeint rien, plutôt que de peindre du NaN.
  const kept = new Uint8ClampedArray([1, 2, 3, 255]);
  recolorPixels(kept, 'pas une couleur');
  assert.deepEqual([...kept], [1, 2, 3, 255]);
});

/* --------------------------- l’entrée réputée hostile ---------------------- */

test('parseImageDataUri — un schéma exécutable n’est jamais un logo', () => {
  assert.ok(parseImageDataUri(PNG_1PX));
  assert.equal(parseImageDataUri(PNG_1PX).mime, 'image/png');

  for (const hostile of [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'vbscript:msgbox(1)',
    'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
    'data:text/html,<script>alert(1)</script>',
    'data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Lz48L3N2Zz4=',   // un document, pas des pixels
    'data:application/javascript;base64,YWxlcnQoMSk=',
    'https://example.invalid/logo.png',
    '//example.invalid/logo.png',
    'data:image/png,notbase64',
    'data:image/png;base64,',
    '  data:image/png;base64,iVBORw0KGgo=',                     // une espace avant le schéma
    'data:image/png;base64,iVBORw0KGgo=<script>',
    null, undefined, 42, {},
  ]) {
    assert.equal(parseImageDataUri(hostile), null, `${String(hostile).slice(0, 40)} aurait dû être refusé`);
  }

  // La borne de taille est vraie, pas décorative.
  const big = `data:image/png;base64,${'A'.repeat(4000)}`;
  assert.equal(parseImageDataUri(big, { maxBytes: 100 }), null);
  assert.ok(parseImageDataUri(big, { maxBytes: 1_000_000 }));
});

test('normalizeLogo — l’entrée est reconstruite champ par champ', () => {
  const logo = normalizeLogo({
    id: 'abc123', name: '  Mon   logo  ', uri: PNG_1PX, width: 64, height: 64,
    // Tout ce qui suit n'est pas dans le modèle : rien n'en doit ressortir.
    onerror: 'alert(1)', href: 'javascript:alert(1)', extra: { deep: true },
  });
  assert.deepEqual(Object.keys(logo).sort(), ['height', 'id', 'mime', 'name', 'uri', 'width']);
  assert.equal(logo.name, 'Mon logo');
  assert.equal(logo.id, 'abc123');
  assert.equal(logo.mime, 'image/png');

  // Un id exotique est remplacé par un id à nous, jamais recopié.
  assert.notEqual(normalizeLogo({ id: '../../etc/passwd', uri: PNG_1PX }).id, '../../etc/passwd');
  assert.notEqual(normalizeLogo({ id: '__proto__', uri: PNG_1PX }).id, '__proto__');
  assert.match(normalizeLogo({ id: 5, uri: PNG_1PX }).id, /^[0-9a-f]{18}$/);

  // Sans URI exploitable, il n'y a pas d'entrée du tout.
  for (const bad of [null, 'texte', [], { uri: 'javascript:alert(1)' }, { uri: 'data:text/html,x' }]) {
    assert.equal(normalizeLogo(bad), null);
  }
});

test('cleanName — un nom ne peut ni déborder ni réordonner ce qui l’entoure', () => {
  assert.equal(cleanName('logo.png'), 'logo.png');
  assert.equal(cleanName(''), 'logo');
  assert.equal(cleanName('   '), 'logo');
  assert.equal(cleanName(null, 'repli'), 'repli');
  assert.equal(cleanName('a'.repeat(500)).length, LIMITS.nameChars);
  // Les caractères de contrôle et les surcharges bidi partent : le nom est
  // affiché à côté d'un bouton « supprimer ».
  assert.equal(cleanName('a\u202eb\u200bc\u0000d'), 'a b c d');
  assert.ok(!/[\u0000-\u001f\u202a-\u202e]/.test(cleanName('x\u0007\u202dy')));
});

test('parseLibrary — un fichier hostile est refusé, pas interprété', () => {
  const good = serializeLibrary([{ id: 'aaa', name: 'A', uri: PNG_1PX, width: 8, height: 8 }]);
  const back = parseLibrary(good);
  assert.equal(back.length, 1);
  assert.equal(back[0].name, 'A');
  assert.equal(back[0].uri, PNG_1PX);

  for (const bad of ['', '   ', 'pas du json', '[]', 'null', '"texte"', '{}',
    JSON.stringify({ format: 'autre chose', logos: [] }),
    JSON.stringify({ format: LIBRARY_FORMAT, logos: [] }),
    JSON.stringify({ format: LIBRARY_FORMAT, logos: 'des logos' }),
    JSON.stringify({ format: LIBRARY_FORMAT, logos: [{ uri: 'javascript:alert(1)' }] }),
  ]) {
    assert.throws(() => parseLibrary(bad), Error, `${bad.slice(0, 40)} aurait dû être refusé`);
  }

  // Un fichier gigantesque est refusé avant d'être analysé : la borne existe
  // pour que l'onglet ne parte pas dans un JSON.parse de 200 Mo.
  assert.throws(() => parseLibrary(`${'x'.repeat(50)}`.padEnd(200, 'y'), { maxChars: 10 }), /volumineux|large/i);
});

test('parseLibrary — la pollution de prototype n’atteint pas Object.prototype', () => {
  const payload = `{
    "format": "${LIBRARY_FORMAT}",
    "logos": [
      { "id": "aaa", "name": "A", "uri": "${PNG_1PX}", "__proto__": { "pollue": "oui" } },
      { "__proto__": { "pollue": "oui" }, "uri": "${PNG_1PX}", "id": "bbb" }
    ],
    "__proto__": { "polluéAussi": "oui" }
  }`;
  const logos = parseLibrary(payload);
  assert.equal(logos.length, 2);
  assert.equal({}.pollue, undefined);
  assert.equal({}.polluéAussi, undefined);
  assert.equal(Object.prototype.pollue, undefined);
  for (const logo of logos) assert.equal(logo.pollue, undefined);
});

test('normalizeLibrary — bornée en nombre, dédoublonnée par identifiant', () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ id: `id${i}`, name: `n${i}`, uri: PNG_1PX }));
  assert.equal(normalizeLibrary(many).length, LIMITS.logos);

  const dup = [
    { id: 'same', name: 'premier', uri: PNG_1PX },
    { id: 'same', name: 'second', uri: PNG_1PX },
  ];
  const kept = normalizeLibrary(dup);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].name, 'premier');

  assert.deepEqual(normalizeLibrary(null), []);
  assert.deepEqual(normalizeLibrary('des logos'), []);
  assert.deepEqual(normalizeLibrary([null, 3, 'x', { uri: 'javascript:1' }]), []);
});

test('serializeLibrary — ce qui ressort est ce qui pourra rentrer', () => {
  const json = serializeLibrary([
    { id: 'aaa', name: 'A', uri: PNG_1PX },
    { id: 'bbb', name: 'B', uri: 'javascript:alert(1)' },   // n'a rien à faire dans un export
  ]);
  const parsed = JSON.parse(json);
  assert.equal(parsed.format, LIBRARY_FORMAT);
  assert.equal(parsed.logos.length, 1);
  assert.doesNotMatch(json, /javascript:/);
  // Et l'aller-retour complet tient.
  assert.equal(parseLibrary(json).length, 1);
});

test('newId — de l’aléa cryptographique, et jamais deux fois le même', () => {
  const ids = new Set(Array.from({ length: 500 }, () => newId()));
  assert.equal(ids.size, 500);
  for (const id of ids) assert.match(id, /^[0-9a-f]{18}$/);
});

/* -------------------------------- l’export -------------------------------- */

test('outputName — le chemin tombe, l’extension suit le format', () => {
  assert.equal(outputName('photo.jpg', 'png'), 'photo-watermark.png');
  assert.equal(outputName('photo.HEIC', 'jpeg'), 'photo-watermark.jpg');
  assert.equal(outputName('vacances/été 2026.jpeg', 'jpeg'), 'été 2026-watermark.jpg');
  assert.equal(outputName('C:\\photos\\x.png', 'png'), 'x-watermark.png');
  assert.equal(outputName('', 'png'), 'image-watermark.png');
  assert.equal(outputName(null, 'inconnu'), 'image-watermark.png');
  // Ni séparateur de chemin, ni caractère de contrôle, ni guillemet ne
  // survivent : ce nom part dans un attribut `download`.
  const nasty = outputName('a"b:c<d>e|f?g*h\u0000i.png', 'png');
  assert.doesNotMatch(nasty, /["*:<>?|\u0000/\\]/);
});

/* ------------------------------ le catalogue ------------------------------ */

test('l’outil est inscrit au registre, dans la famille média', () => {
  const tool = byId('watermark');
  assert.ok(tool, 'watermark absent du registre');
  assert.equal(tool.category, 'media');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
});

test('les listes fermées le sont vraiment', () => {
  assert.equal(ANCHORS.length, 9);
  for (const a of ANCHORS) assert.ok(isAnchor(a));
  assert.ok(!isAnchor('ailleurs'));
  assert.ok(!isAnchor('__proto__'));
  assert.ok(!isAnchor('constructor'));

  // Les modes de fusion utiles au filigrane, et rien d'inventé.
  assert.deepEqual(BLEND_MODES, ['source-over', 'multiply', 'screen', 'overlay', 'luminosity']);
  for (const m of BLEND_MODES) assert.ok(isBlendMode(m));
  assert.ok(!isBlendMode('destination-out'));
  assert.ok(!isBlendMode('toString'));

  assert.deepEqual(OUTPUT_FORMATS, ['png', 'jpeg']);
});
