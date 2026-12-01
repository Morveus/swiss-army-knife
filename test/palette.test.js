/* Extraction de palette : la quantification, les exports, et le verdict WCAG.

   Tout ce qui est vérifié ici tourne sous Node : `js/lib/palette.js` ne touche
   ni au DOM ni à `localStorage`, précisément parce qu'il tourne aussi dans un
   Web Worker. Le seul emprunt au navigateur est `parseColor()` de
   `js/lib/color.js`, que ce module n'appelle pas.

   L'entrée hostile a une forme particulière ici : ce n'est pas du texte, ce
   sont des pixels. Un tableau tronqué, une image entièrement transparente, un
   préfixe d'export qui tente de sortir de la syntaxe CSS ou d'atteindre
   `Object.prototype` — chacun doit être refusé ou neutralisé, jamais figer la
   boucle de découpe. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LIMITS, FORMATS, samplePlan, buildHistogram, quantize, wcag, bestInk,
  describeSwatch, describePalette, aaPairs, safePrefix, toCssVars, toScssVars,
  toTokens, toJson, formatPalette, WHITE, BLACK,
} from '../public/js/lib/palette.js';
import { contrast } from '../public/js/lib/color.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

/** Construit un tampon RGBA : une suite de blocs [r, g, b, nombre de pixels]. */
const pixelsOf = (...blocks) => {
  const out = [];
  for (const [r, g, b, n, a = 255] of blocks) {
    for (let i = 0; i < n; i++) out.push(r, g, b, a);
  }
  return new Uint8ClampedArray(out);
};

/* ------------------------------ Sous-échantillon --------------------------- */

test('samplePlan — une image sous le plafond n’est pas touchée', () => {
  assert.deepEqual(samplePlan(400, 300), { width: 400, height: 300, scale: 1 });
});

test('samplePlan — au-delà du plafond, le rapport est conservé', () => {
  const plan = samplePlan(6000, 4000);
  assert.ok(plan.width * plan.height <= LIMITS.maxPixels, 'le plafond doit être tenu');
  // 6000/4000 = 1.5 ; l'arrondi à l'entier inférieur ne doit pas déformer.
  assert.ok(Math.abs(plan.width / plan.height - 1.5) < 0.01);
  assert.ok(plan.scale < 1);
});

test('samplePlan — une image d’un seul pixel de large reste analysable', () => {
  const plan = samplePlan(1, 10_000_000);
  assert.ok(plan.width >= 1 && plan.height >= 1);
  assert.ok(plan.width * plan.height <= LIMITS.maxPixels);
});

test('samplePlan — des dimensions absurdes sont refusées, pas devinées', () => {
  for (const bad of [[0, 10], [10, 0], [-4, 4], [NaN, 10], ['x', 'y'], [Infinity, 2]]) {
    assert.throws(() => samplePlan(bad[0], bad[1]), (e) => e.code === 'badSize', `${bad} aurait dû être refusé`);
  }
});

/* -------------------------------- Histogramme ------------------------------ */

test('buildHistogram — compte les pixels et regroupe les couleurs voisines', () => {
  // 0x10 et 0x11 tombent dans le même seau de 5 bits : une couleur distincte.
  const px = pixelsOf([0x10, 0x10, 0x10, 3], [0x11, 0x11, 0x11, 2], [200, 30, 30, 5]);
  const hist = buildHistogram(px);
  assert.equal(hist.pixels, 10);
  assert.equal(hist.keys.length, 2);
});

test('buildHistogram — un pixel trop transparent ne dit rien de l’image', () => {
  const px = pixelsOf([255, 0, 0, 4, 255], [0, 0, 255, 6, 10]);
  const hist = buildHistogram(px);
  assert.equal(hist.pixels, 4, 'seuls les pixels opaques sont comptés');
});

test('buildHistogram — un tampon tronqué est lu jusqu’au dernier pixel entier', () => {
  const px = new Uint8ClampedArray([255, 0, 0, 255, 0, 255]);   // 1 pixel + 2 octets
  assert.equal(buildHistogram(px).pixels, 1);
});

/* ------------------------------ Quantification ----------------------------- */

test('quantize — les couleurs sortent par surface décroissante', () => {
  const px = pixelsOf([0, 0, 255, 60], [255, 0, 0, 100], [0, 255, 0, 30]);
  const { colors, pixels, distinct } = quantize(px, 3);
  assert.equal(pixels, 190);
  assert.equal(distinct, 3);
  assert.deepEqual(colors.map((c) => [c.r, c.g, c.b]), [[255, 0, 0], [0, 0, 255], [0, 255, 0]]);
  assert.deepEqual(colors.map((c) => c.count), [100, 60, 30]);
  assert.ok(Math.abs(colors[0].share - 100 / 190) < 1e-12);
});

test('quantize — une image unie rend une seule couleur, sans tourner en rond', () => {
  const { colors } = quantize(pixelsOf([18, 200, 90, 500]), 16);
  assert.equal(colors.length, 1);
  assert.deepEqual([colors[0].r, colors[0].g, colors[0].b], [18, 200, 90]);
  assert.equal(colors[0].share, 1);
});

test('quantize — la couleur rendue est la moyenne des vrais pixels, pas du seau', () => {
  // 100 et 102 partagent le seau 5 bits ; la moyenne exacte est 101.
  const { colors } = quantize(pixelsOf([100, 100, 100, 1], [102, 102, 102, 1]), 2);
  assert.equal(colors.length, 1);
  assert.deepEqual([colors[0].r, colors[0].g, colors[0].b], [101, 101, 101]);
});

test('quantize — le nombre demandé est borné des deux côtés', () => {
  const px = pixelsOf(...Array.from({ length: 40 }, (_, i) => [i * 6, 255 - i * 6, (i * 13) % 256, 10]));
  assert.equal(quantize(px, 1).colors.length, LIMITS.minColors);
  assert.ok(quantize(px, 999).colors.length <= LIMITS.maxColors);
  assert.ok(quantize(px, 'beaucoup').colors.length <= LIMITS.maxColors, 'une demande illisible retombe sur le défaut');
});

test('quantize — jamais plus de couleurs qu’il n’y en a dans l’image', () => {
  const { colors } = quantize(pixelsOf([255, 0, 0, 50], [0, 0, 255, 50]), 12);
  assert.equal(colors.length, 2);
});

test('quantize — les parts couvrent l’image entière', () => {
  const px = pixelsOf([12, 34, 56, 70], [200, 10, 90, 30], [255, 255, 255, 100]);
  const { colors } = quantize(px, 8);
  const sum = colors.reduce((n, c) => n + c.count, 0);
  assert.equal(sum, 200);
  assert.ok(Math.abs(colors.reduce((n, c) => n + c.share, 0) - 1) < 1e-9);
});

/* ------------------------------ Entrée hostile ----------------------------- */

test('entrée hostile — une image entièrement transparente est refusée proprement', () => {
  assert.throws(() => quantize(pixelsOf([255, 0, 0, 100, 0]), 5), (e) => e.code === 'noPixels');
});

test('entrée hostile — un tampon vide ou absurde est refusé, pas deviné', () => {
  assert.throws(() => quantize(new Uint8ClampedArray(0), 4), (e) => e.code === 'noPixels');
  for (const bad of [null, undefined, 42, { r: 1 }]) {
    assert.throws(() => quantize(bad, 4), (e) => e.code === 'badPixels', `${String(bad)} aurait dû être refusé`);
  }
});

test('entrée hostile — un bruit de 200 000 pixels reste borné et rapide', () => {
  // Le pire cas de la découpe : le plus de couleurs distinctes possible.
  const n = 200_000;
  const px = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    px[i * 4] = (i * 7) & 255;
    px[i * 4 + 1] = (i * 31) & 255;
    px[i * 4 + 2] = (i * 131) & 255;
    px[i * 4 + 3] = 255;
  }
  const started = Date.now();
  const { colors } = quantize(px, LIMITS.maxColors);
  assert.equal(colors.length, LIMITS.maxColors);
  assert.ok(Date.now() - started < 5000, 'la découpe ne doit pas s’emballer sur du bruit');
});

test('entrée hostile — un préfixe forgé ne sort jamais de la syntaxe', () => {
  assert.equal(safePrefix('brand'), 'brand');
  assert.equal(safePrefix('Ma Couleur'), 'ma-couleur');
  // Rien de ce qui suit ne doit se retrouver tel quel dans la sortie.
  assert.equal(safePrefix('--x: red; } body { display: none'), 'x-red-body-display-none');
  assert.equal(safePrefix('__proto__'), 'proto');
  assert.equal(safePrefix('123'), 'color', 'un identifiant CSS ne commence pas par un chiffre');
  assert.equal(safePrefix(''), 'color');
  assert.equal(safePrefix(null), 'color');
  assert.equal(safePrefix('-'.repeat(200)), 'color');
  assert.ok(safePrefix('a'.repeat(200)).length <= 32);
});

test('entrée hostile — un préfixe forgé ne pollue pas Object.prototype', () => {
  const swatches = describePalette([{ r: 1, g: 2, b: 3, count: 1, share: 1 }]);
  for (const hostile of ['__proto__', 'constructor', 'prototype']) {
    const tokens = toTokens(swatches, hostile);
    assert.equal(Object.getPrototypeOf(tokens.color), null, 'le sac de jetons n’a pas de prototype');
    JSON.parse(toJson(swatches, hostile));
  }
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

/* --------------------------------- WCAG ----------------------------------- */

test('wcag — les quatre seuils tombent où la norme les met', () => {
  assert.deepEqual(wcag(4.5), { ratio: 4.5, aaNormal: true, aaLarge: true, aaaNormal: false, aaaLarge: true });
  assert.deepEqual(wcag(4.49), { ratio: 4.49, aaNormal: false, aaLarge: true, aaaNormal: false, aaaLarge: false });
  assert.deepEqual(wcag(7), { ratio: 7, aaNormal: true, aaLarge: true, aaaNormal: true, aaaLarge: true });
  assert.deepEqual(wcag(2.9), { ratio: 2.9, aaNormal: false, aaLarge: false, aaaNormal: false, aaaLarge: false });
});

test('bestInk — l’encre lisible sur un fond est celle qui contraste le plus', () => {
  assert.deepEqual(bestInk({ r: 255, g: 255, b: 255 }).ink, BLACK);
  assert.deepEqual(bestInk({ r: 0, g: 0, b: 0 }).ink, WHITE);
  const mid = bestInk({ r: 128, g: 128, b: 128 });
  assert.equal(mid.ratio, contrast({ r: 128, g: 128, b: 128 }, mid.ink));
});

test('describeSwatch — le contraste est bien celui de js/lib/color.js', () => {
  const sw = describeSwatch({ r: 124, g: 92, b: 255, count: 3, share: 0.25 });
  assert.equal(sw.hex, '#7c5cff');
  assert.equal(sw.rgbText, 'rgb(124 92 255)');
  assert.equal(sw.hslText, 'hsl(252 100% 68%)');
  assert.equal(sw.share, 0.25);
  assert.equal(sw.onWhite.ratio, contrast({ r: 124, g: 92, b: 255 }, WHITE));
  assert.equal(sw.onBlack.ratio, contrast({ r: 124, g: 92, b: 255 }, BLACK));
  // Le blanc lui-même : 21:1 sur noir, 1:1 sur blanc.
  const white = describeSwatch(WHITE);
  assert.equal(Math.round(white.onBlack.ratio), 21);
  assert.equal(white.onWhite.ratio, 1);
});

test('aaPairs — ne propose que des paires qui passent réellement AA', () => {
  const swatches = describePalette([
    { r: 255, g: 255, b: 255, count: 1, share: 0.5 },
    { r: 250, g: 250, b: 250, count: 1, share: 0.5 },
  ]);
  const pairs = aaPairs(swatches);
  assert.ok(pairs.length > 0, 'le noir et le blanc rejoignent toujours les candidats');
  for (const p of pairs) assert.ok(p.ratio >= 4.5, `${p.fg} sur ${p.bg} ne passe pas AA`);
  // Deux blancs quasi identiques ne peuvent pas se lire l'un sur l'autre.
  assert.equal(pairs.some((p) => p.fg === '#fafafa' && p.bg === '#ffffff'), false);
  // Le classement est décroissant, et une paire ne sort pas deux fois.
  const ratios = pairs.map((p) => p.ratio);
  assert.deepEqual(ratios, [...ratios].sort((a, b) => b - a));
  assert.equal(new Set(pairs.map((p) => `${p.fg}>${p.bg}`)).size, pairs.length);
});

test('aaPairs — les deux sens d’une paire sont proposés, et AAA est signalé', () => {
  const swatches = describePalette([{ r: 0, g: 0, b: 0, count: 1, share: 1 }]);
  const pairs = aaPairs(swatches);
  assert.ok(pairs.some((p) => p.fg === '#000000' && p.bg === '#ffffff' && p.aaaNormal));
  assert.ok(pairs.some((p) => p.fg === '#ffffff' && p.bg === '#000000' && p.aaaNormal));
});

test('aaPairs — une palette sans aucune paire lisible rend une liste vide', () => {
  const swatches = describePalette([{ r: 255, g: 255, b: 255, count: 1, share: 1 }]);
  assert.deepEqual(aaPairs(swatches, { min: 22 }), []);
});

/* -------------------------------- Exports --------------------------------- */

const SW = describePalette([
  { r: 255, g: 0, b: 0, count: 3, share: 0.6 },
  { r: 0, g: 0, b: 255, count: 2, share: 0.4 },
]);

test('exports — hexadécimal, RGB et HSL, une couleur par ligne', () => {
  assert.equal(formatPalette(SW, 'hex'), '#ff0000\n#0000ff');
  assert.equal(formatPalette(SW, 'rgb'), 'rgb(255 0 0)\nrgb(0 0 255)');
  assert.equal(formatPalette(SW, 'hsl'), 'hsl(0 100% 50%)\nhsl(240 100% 50%)');
});

test('exports — variables CSS et SCSS, numérotées à partir de 1', () => {
  assert.equal(toCssVars(SW, 'brand'), ':root {\n  --brand-1: #ff0000;\n  --brand-2: #0000ff;\n}');
  assert.equal(toScssVars(SW, 'brand'), '$brand-1: #ff0000;\n$brand-2: #0000ff;');
});

test('exports — jetons JSON relisibles, avec part et contrastes', () => {
  const tokens = JSON.parse(toJson(SW, 'brand'));
  assert.deepEqual(Object.keys(tokens.color), ['brand-1', 'brand-2']);
  assert.equal(tokens.color['brand-1'].value, '#ff0000');
  assert.deepEqual(tokens.color['brand-1'].rgb, [255, 0, 0]);
  assert.deepEqual(tokens.color['brand-1'].hsl, [0, 100, 50]);
  assert.equal(tokens.color['brand-1'].share, 0.6);
  assert.equal(tokens.color['brand-1'].contrast.black, Math.round(contrast({ r: 255, g: 0, b: 0 }, BLACK) * 100) / 100);
});

test('exports — un format inconnu retombe sur l’hexadécimal, sans exception', () => {
  assert.equal(formatPalette(SW, 'inexistant'), formatPalette(SW, 'hex'));
  assert.equal(formatPalette([], 'css', 'x'), ':root {\n\n}');
  for (const f of FORMATS) assert.equal(typeof formatPalette(SW, f), 'string');
});

/* -------------------------------- Catalogue -------------------------------- */

test('l’outil est inscrit au catalogue, dans les deux langues', () => {
  const tool = TOOLS.find((x) => x.id === 'palette');
  assert.ok(tool, 'l’entrée « palette » manque au registre');
  assert.equal(tool.category, 'web');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.palette.${suffix}`], `tool.palette.${suffix} manque en anglais`);
    assert.ok(FR[`tool.palette.${suffix}`], `tool.palette.${suffix} manque en français`);
  }
  // Chaque format proposé par la bibliothèque a son libellé traduit.
  for (const f of FORMATS) {
    assert.ok(EN[`pal.fmt.${f}`] && FR[`pal.fmt.${f}`], `libellé manquant pour le format ${f}`);
  }
  // Chaque refus de la bibliothèque a son message.
  for (const code of ['noPixels', 'badPixels', 'badSize', 'failed', 'notImage', 'tooBig', 'decode']) {
    assert.ok(EN[`pal.err.${code}`] && FR[`pal.err.${code}`], `message manquant pour ${code}`);
  }
});
