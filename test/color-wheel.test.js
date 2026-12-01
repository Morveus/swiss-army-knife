/* Roue chromatique façon Adobe Color.

   Ce qui compte ici : que chaque règle d'harmonie place les couleurs là où on
   l'attend sur la roue, que la poignée de base entraîne les autres, que les
   couleurs verrouillées ne bougent jamais, et que les conversions (RYB, HSB,
   CMYK, L*a*b*) fassent l'aller-retour sans dériver. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

import {
  RULES, WHEELS, LIMITS, wrap, angleDiff, wheelToHue, hueToWheel,
  hsbToRgb, rgbToHsb, rgbToHex, hexToRgb, rgbToCmyk, cmykToRgb, rgbToLab, labToRgb,
  colorValues, valuesToRgb, formatColor, MODE_CHANNELS,
  ruleColors, defaultSpread, hasSpread, createPalette, normalizePalette, paletteColors, paletteRgb,
  applyRule, moveColor, setBrightness, setBase, toggleLock, setSpread, setWheel, toCustom,
  addColor, duplicateColor, removeColor, moveItem, shuffle, simulateCvd, exportPalette,
} from '../public/js/lib/color-wheel.js';

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const hues = (cs) => cs.map((c) => Math.round(c.h));

/** A seeded generator, so that `shuffle` is reproducible. */
function seeded(seed) {
  let x = seed >>> 0;
  return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 2 ** 32; };
}

test('angles — repliés dans [0, 360) et différence signée', () => {
  assert.equal(wrap(-30), 330);
  assert.equal(wrap(720), 0);
  assert.equal(wrap(NaN), 0);
  assert.equal(angleDiff(10, 350), 20);
  assert.equal(angleDiff(350, 10), -20);
  assert.equal(angleDiff(180, 0), 180);
});

test('roue RYB — rouge face au vert, jaune face au violet, aller-retour exact', () => {
  assert.equal(wheelToHue(0), 0);
  assert.equal(wheelToHue(180), 120);          // l'opposé du rouge est le vert
  assert.equal(wheelToHue(120), 60);           // jaune
  assert.ok(wheelToHue(300) > 270 && wheelToHue(300) < 300);   // violet
  for (let a = 0; a < 360; a += 7.5) assert.ok(near(hueToWheel(wheelToHue(a)), a, 1e-9), `angle ${a}`);
  // La roue RGB, elle, est l'identité.
  assert.equal(wheelToHue(200, 'rgb'), 200);
  assert.equal(hueToWheel(200, 'rgb'), 200);
});

test('HSB ↔ RGB ↔ HEX', () => {
  assert.deepEqual(hsbToRgb({ h: 0, s: 1, b: 1 }), { r: 255, g: 0, b: 0 });
  assert.deepEqual(hsbToRgb({ h: 240, s: 1, b: 0.5 }), { r: 0, g: 0, b: 128 });
  assert.deepEqual(hsbToRgb({ h: 0, s: 0, b: 1 }), { r: 255, g: 255, b: 255 });
  const back = rgbToHsb({ r: 142, g: 185, b: 252 });
  assert.deepEqual(hsbToRgb(back), { r: 142, g: 185, b: 252 });
  assert.equal(rgbToHex({ r: 142, g: 185, b: 252 }), '#8EB9FC');
  assert.deepEqual(hexToRgb('#8eb9fc'), { r: 142, g: 185, b: 252 });
  assert.deepEqual(hexToRgb('fff'), { r: 255, g: 255, b: 255 });
  assert.equal(hexToRgb('#12345'), null);
  assert.equal(hexToRgb('url(x)'), null);
});

test('CMYK et L*a*b* — valeurs connues et aller-retour', () => {
  assert.deepEqual(rgbToCmyk({ r: 255, g: 0, b: 0 }), { c: 0, m: 100, y: 100, k: 0 });
  assert.deepEqual(rgbToCmyk({ r: 0, g: 0, b: 0 }), { c: 0, m: 0, y: 0, k: 100 });
  assert.deepEqual(cmykToRgb({ c: 0, m: 100, y: 100, k: 0 }), { r: 255, g: 0, b: 0 });
  assert.deepEqual(rgbToLab({ r: 255, g: 255, b: 255 }), { l: 100, a: 0, b: 0 });
  const red = rgbToLab({ r: 255, g: 0, b: 0 });
  assert.ok(near(red.l, 53.2, 0.2) && near(red.a, 80.1, 0.3) && near(red.b, 67.2, 0.3));
  for (const c of [{ r: 12, g: 200, b: 99 }, { r: 92, g: 105, b: 125 }, { r: 252, g: 216, b: 141 }]) {
    const back = labToRgb(rgbToLab(c));
    for (const k of ['r', 'g', 'b']) assert.ok(Math.abs(back[k] - c[k]) <= 1, `${k} de ${JSON.stringify(c)}`);
  }
});

test('modes de couleur — valeurs affichées, retour vers RGB, texte copié', () => {
  const c = { r: 252, g: 216, b: 141 };
  for (const mode of Object.keys(MODE_CHANNELS)) {
    const back = valuesToRgb(colorValues(c, mode), mode);
    for (const k of ['r', 'g', 'b']) assert.ok(Math.abs(back[k] - c[k]) <= 3, `${mode} ${k}`);
  }
  assert.equal(formatColor(c, 'rgb'), 'rgb(252, 216, 141)');
  assert.match(formatColor(c, 'hsb'), /^hsb\(\d+, \d+%, \d+%\)$/);
  assert.match(formatColor(c, 'cmyk'), /^cmyk\(\d+%, \d+%, \d+%, \d+%\)$/);
  assert.match(formatColor(c, 'lab'), /^lab\([\d.]+% -?[\d.]+ -?[\d.]+\)$/);
  // Une saisie absurde ne fabrique jamais de NaN.
  assert.deepEqual(valuesToRgb({ r: 'x', g: 900, b: -4 }, 'rgb'), { r: 0, g: 255, b: 0 });
});

test('règles — dix règles, la base au milieu, les angles attendus', () => {
  assert.equal(RULES.length, 10);
  assert.deepEqual(WHEELS, ['ryb', 'rgb']);
  const base = { h: 100, s: 0.8, b: 0.8 };
  const at = (rule) => hues(ruleColors(rule, base));
  for (const rule of RULES.filter((r) => r !== 'custom')) {
    const cs = ruleColors(rule, base);
    assert.equal(cs.length, 5, rule);
    assert.deepEqual(cs[2], base, `${rule} : la base est au milieu`);
    for (const c of cs) assert.ok(c.s >= 0 && c.s <= 1 && c.b >= 0 && c.b <= 1, rule);
  }
  assert.deepEqual(at('analogous'), [140, 120, 100, 80, 60]);
  assert.deepEqual(at('complementary'), [100, 100, 100, 280, 280]);
  assert.deepEqual(at('triad'), [220, 220, 100, 100, 340]);
  assert.deepEqual(at('split-complementary'), [250, 250, 100, 310, 310]);
  assert.deepEqual(at('double-split-complementary'), [130, 250, 100, 310, 70]);
  assert.deepEqual(at('square'), [190, 280, 100, 10, 100]);
  assert.deepEqual(at('compound'), [130, 130, 100, 265, 265]);
  assert.deepEqual(new Set(at('monochromatic')), new Set([100]));
  assert.deepEqual(new Set(at('shades')), new Set([100]));
  // Les nuances : même teinte, même saturation, cinq luminosités distinctes.
  const shades = ruleColors('shades', base);
  assert.equal(new Set(shades.map((c) => c.s)).size, 1);
  assert.equal(new Set(shades.map((c) => c.b.toFixed(3))).size, 5);
  // Monochromatique : aucune couleur ne se confond avec une autre.
  assert.equal(new Set(ruleColors('monochromatic', base).map((c) => `${c.s.toFixed(2)}/${c.b.toFixed(2)}`)).size, 5);
  assert.ok(hasSpread('analogous') && !hasSpread('triad'));
  assert.equal(defaultSpread('split-complementary'), 30);
});

test('la poignée de base entraîne toutes les autres', () => {
  let p = createPalette('triad', { h: 0, s: 1, b: 1 }, 'rgb');
  assert.deepEqual(hues(paletteColors(p)), [120, 120, 0, 0, 240]);
  p = moveColor(p, 2, { h: 30, s: 1, b: 1 });
  assert.deepEqual(hues(paletteColors(p)), [150, 150, 30, 30, 270]);
});

test('une poignée secondaire élargit l’angle d’une règle, ou fait tourner la roue', () => {
  // Analogue : la couleur 1 (k = 1) tirée à +35° fixe l'écart à 35.
  let p = createPalette('analogous', { h: 100, s: 1, b: 1 }, 'rgb');
  p = moveColor(p, 1, { h: 135, s: 0.5, b: 1 });
  assert.equal(p.spread, 35);
  const cs = paletteColors(p);
  assert.deepEqual(hues(cs), [170, 135, 100, 65, 30]);
  assert.ok(near(cs[1].s, 0.5));                       // sa distance au centre est la sienne
  assert.ok(near(cs[0].s, 1) && near(cs[3].s, 1));     // celle des autres ne bouge pas
  // L'écart est borné.
  p = moveColor(p, 0, { h: 300, s: 1, b: 1 });
  assert.ok(p.spread >= 0 && p.spread <= 60);
  // Carré : pas d'angle réglable, toute la roue tourne.
  let q = createPalette('square', { h: 0, s: 1, b: 1 }, 'rgb');
  q = moveColor(q, 1, { h: 200, s: 1, b: 1 });         // l'opposé est tiré à 200
  assert.deepEqual(hues(paletteColors(q)), [110, 200, 20, 290, 20]);
});

test('luminosité — un curseur par couleur', () => {
  let p = createPalette('analogous', { h: 100, s: 1, b: 1 }, 'rgb');
  p = setBrightness(p, 4, 0.25);
  assert.ok(near(paletteColors(p)[4].b, 0.25));
  assert.ok(near(paletteColors(p)[3].b, 1));
  p = moveColor(p, 2, { h: 150, s: 1, b: 1 });          // le réglage suit la base
  assert.ok(near(paletteColors(p)[4].b, 0.25));
  assert.equal(Math.round(paletteColors(p)[4].h), 110);
});

test('verrou — une couleur verrouillée ne bouge plus, et la base ne se verrouille pas', () => {
  let p = createPalette('analogous', { h: 100, s: 1, b: 1 }, 'rgb');
  const before = paletteColors(p)[0];
  p = toggleLock(p, 0);
  assert.equal(toggleLock(p, 2), p);
  p = moveColor(p, 2, { h: 250, s: 0.5, b: 0.5 });
  p = shuffle(p, seeded(3));
  p = applyRule(p, 'triad');
  assert.deepEqual(paletteColors(p)[0], before);
  assert.equal(moveColor(p, 0, { h: 1, s: 1, b: 1 }), p);
  // Déverrouillée, elle reste où elle est.
  const q = toggleLock(p, 0);
  for (const k of ['h', 's', 'b']) assert.ok(near(paletteColors(q)[0][k], before[k], 1e-9), k);
});

test('couleur de base — sous une règle la palette se reconstruit autour d’elle', () => {
  let p = createPalette('complementary', { h: 0, s: 1, b: 1 }, 'rgb');
  const target = paletteColors(p)[3];                   // le complémentaire
  p = setBase(p, 3);
  assert.equal(p.baseIndex, 2);
  assert.deepEqual(paletteColors(p)[2], target);
  assert.equal(Math.round(paletteColors(p)[3].h), 0);
  // En personnalisé, rien ne bouge : seule la base change de main.
  let c = toCustom(createPalette('triad', { h: 0, s: 1, b: 1 }, 'rgb'));
  const colors = paletteColors(c);
  c = setBase(c, 4);
  assert.equal(c.baseIndex, 4);
  paletteColors(c).forEach((x, i) => assert.ok(near(x.h, colors[i].h, 1e-9) && near(x.s, colors[i].s, 1e-9)));
  // Et c'est elle qui entraîne les autres désormais.
  c = moveColor(c, 4, { ...colors[4], h: wrap(colors[4].h + 10) });
  assert.equal(Math.round(paletteColors(c)[0].h), 130);
});

test('personnalisé — chaque poignée bouge seule, la base déplace tout', () => {
  let p = applyRule(createPalette('analogous', { h: 100, s: 1, b: 1 }, 'rgb'), 'custom');
  assert.equal(p.rule, 'custom');
  p = moveColor(p, 0, { h: 10, s: 0.2, b: 0.9 });
  assert.deepEqual(hues(paletteColors(p)), [10, 120, 100, 80, 60]);
  p = moveColor(p, 2, { h: 110, s: 1, b: 1 });
  assert.deepEqual(hues(paletteColors(p)), [20, 130, 110, 90, 70]);
});

test('ajouter, dupliquer, supprimer, réordonner : la palette passe en personnalisé', () => {
  let p = createPalette('triad', { h: 0, s: 1, b: 1 }, 'rgb');
  const colors = paletteRgb(p);
  p = duplicateColor(p, 4);
  assert.equal(p.rule, 'custom');
  assert.equal(p.items.length, 6);
  assert.deepEqual(paletteRgb(p)[5], colors[4]);
  p = moveItem(p, 5, 0);
  assert.deepEqual(paletteRgb(p)[0], colors[4]);
  assert.equal(p.baseIndex, 3);                          // la base a suivi le décalage
  p = removeColor(p, 3);                                 // on retire la base
  assert.equal(p.items.length, 5);
  assert.ok(p.baseIndex >= 0 && p.baseIndex < 5);
  for (let i = 0; i < 10; i++) p = addColor(p);
  assert.equal(p.items.length, LIMITS.maxColors);
  for (let i = 0; i < 20; i++) p = removeColor(p, 0);
  assert.equal(p.items.length, LIMITS.minColors);
});

test('roue RYB ↔ RGB — les couleurs ne changent pas, seule leur place change', () => {
  const p = createPalette('split-complementary', { h: 40, s: 0.7, b: 0.9 }, 'ryb');
  const q = setWheel(p, 'rgb');
  assert.equal(q.wheel, 'rgb');
  assert.deepEqual(paletteRgb(q), paletteRgb(p));
  assert.deepEqual(paletteRgb(setWheel(q, 'ryb')), paletteRgb(p));
});

test('aléatoire — reproductible avec une graine, borné, verrous respectés', () => {
  const p = toggleLock(createPalette('analogous'), 4);
  const a = shuffle(p, seeded(7)), b = shuffle(p, seeded(7));
  assert.deepEqual(a, b);
  assert.deepEqual(paletteColors(a)[4], paletteColors(p)[4]);
  assert.ok(a.spread >= 0 && a.spread <= 60);
  const c = shuffle(toCustom(p), seeded(9));
  assert.equal(c.items.length, 5);
});

test('écart — réglable seulement pour les règles qui en ont un', () => {
  const p = createPalette('analogous');
  assert.equal(setSpread(p, 45).spread, 45);
  assert.equal(setSpread(p, 999).spread, 60);
  const t = createPalette('triad');
  assert.equal(setSpread(t, 45), t);
});

test('normalizePalette — un état stocké abîmé redevient utilisable', () => {
  for (const raw of [null, 'x', {}, { rule: 'nope', items: 'x' }, { rule: 'custom', items: [] },
    { rule: 'custom', items: [{ dh: 'a', locked: true }], base: { h: 'x' } }]) {
    const p = normalizePalette(raw);
    assert.ok(RULES.includes(p.rule));
    assert.ok(p.items.length >= 1 && p.items.length <= LIMITS.maxColors);
    for (const c of paletteColors(p)) for (const k of ['h', 's', 'b']) assert.ok(Number.isFinite(c[k]));
  }
  const p = toggleLock(createPalette('compound'), 0);
  assert.deepEqual(normalizePalette(JSON.parse(JSON.stringify(p))), p);
});

test('daltonismes — un gris reste gris, le rouge et le vert se rapprochent', () => {
  for (const type of ['protanopia', 'deuteranopia', 'tritanopia', 'achromatopsia']) {
    const g = simulateCvd({ r: 128, g: 128, b: 128 }, type);
    assert.ok(Math.abs(g.r - 128) <= 2 && Math.abs(g.g - 128) <= 2 && Math.abs(g.b - 128) <= 2, type);
  }
  const red = simulateCvd({ r: 220, g: 40, b: 40 }, 'deuteranopia');
  const green = simulateCvd({ r: 40, g: 160, b: 40 }, 'deuteranopia');
  const dist = (a, b) => Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
  assert.ok(dist(red, green) < dist({ r: 220, g: 40, b: 40 }, { r: 40, g: 160, b: 40 }));
  const a = simulateCvd({ r: 255, g: 0, b: 0 }, 'achromatopsia');
  assert.ok(a.r === a.g && a.g === a.b);
});

test('export — HEX, variables CSS, SCSS et JSON', () => {
  const list = [{ r: 255, g: 0, b: 0 }, { r: 0, g: 128, b: 255 }];
  assert.equal(exportPalette(list, 'hex'), '#FF0000\n#0080FF\n');
  assert.equal(exportPalette(list, 'css'), ':root {\n  --color-1: #FF0000;\n  --color-2: #0080FF;\n}\n');
  assert.equal(exportPalette(list, 'scss'), '$color-1: #FF0000;\n$color-2: #0080FF;\n');
  assert.deepEqual(JSON.parse(exportPalette(list, 'json')), ['#FF0000', '#0080FF']);
});

test('le module de l’outil se lit sans erreur de syntaxe', () => {
  // Il touche au DOM et ne s'importe pas sous Node ; on vérifie au moins qu'il
  // se compile, une parenthèse oubliée rendant l'outil entier inchargeable.
  const check = (source) => spawnSync(process.execPath, ['--input-type=module', '--check'], { input: source, encoding: 'utf8' });
  assert.notEqual(check('export default { a: f(( };').status, 0, 'le contrôle laisse passer une erreur');
  const result = check(readFileSync(new URL('../public/js/tools/color-wheel.js', import.meta.url), 'utf8'));
  assert.equal(result.status, 0, result.stderr);
});
