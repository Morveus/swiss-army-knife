/* Le noyau de la famille « Maths utiles », et les quatre outils de géométrie
   qui s'appuient dessus : triangle rectangle, aires et volumes, règle de trois
   et échelles, répartition régulière, pente.

   Ce que ces tests cherchent en priorité, ce n'est pas que 3² + 4² fasse 5² :
   c'est que les cas limites soient refusés proprement et nommément, et qu'une
   entrée hostile ne fasse ni planter, ni tourner, ni polluer. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseNum, parsePositive, parseCount, plain, round, build, bisect,
  safeMap, safeSet, MAX_INPUT_LENGTH,
} from '../public/js/lib/mathcore.js';
import { solveTriangle, squaringTriple } from '../public/js/lib/triangle.js';
import { solveShape, toLitres, paint, concreteBags, bulkMass, SHAPES } from '../public/js/lib/geometry.js';
import { solveProportion, drawnToReal, realToDrawn, scaleFromPair } from '../public/js/lib/proportion.js';
import { distribute, countForPitch, MAX_ITEMS } from '../public/js/lib/spacing.js';
import { fromUnit, fromLengths, nearestBenchmark, BENCHMARKS } from '../public/js/lib/slope.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);

/* ---------------------------------- Noyau ---------------------------------- */

test('parseNum — lit un nombre, n’évalue jamais une expression', () => {
  assert.equal(parseNum('42'), 42);
  assert.equal(parseNum('3,5'), 3.5);
  assert.equal(parseNum('1 234,5'), 1234.5);
  assert.equal(parseNum("1'000"), 1000);
  assert.equal(parseNum('-0.25'), -0.25);
  assert.equal(parseNum('.5'), 0.5);

  // Tout ce qui ressemble à du code, ou à un nombre qui n'en est pas un.
  for (const hostile of ['1+1', '2*3', 'alert(1)', '0x10', '1e3', 'Infinity', 'NaN',
    '__proto__', '1/0', '', '   ', '12 34 56 78 90 12 34 56 78 90']) {
    assert.equal(parseNum(hostile), null, `accepté à tort : ${hostile}`);
  }

  // Une saisie trop longue est refusée avant même d'être analysée.
  assert.equal(parseNum('1'.repeat(MAX_INPUT_LENGTH + 1)), null);
  assert.equal(parseNum(1e16), null, 'au-delà de la borne de magnitude');
  assert.equal(parseNum(Number.NaN), null);
  assert.equal(parseNum({ toString: () => '5' }), null, 'seulement une chaîne ou un nombre');
});

test('parsePositive et parseCount — domaines tenus', () => {
  assert.equal(parsePositive('3'), 3);
  assert.equal(parsePositive('0'), null);
  assert.equal(parsePositive('-2'), null);
  assert.equal(parseCount('7', { min: 1, max: 10 }), 7);
  assert.equal(parseCount('0', { min: 1, max: 10 }), null);
  assert.equal(parseCount('11', { min: 1, max: 10 }), null);
  assert.equal(parseCount('2.5', { min: 1, max: 10 }), null);
});

test('plain et round — jamais de −0 qui s’échappe', () => {
  assert.equal(plain(1 / 3), '0.333333');
  assert.equal(plain(-0.0000001), '0');
  assert.equal(plain(Number.POSITIVE_INFINITY), '-');
  assert.equal(round(-0.0000001, 3), 0);
  assert.ok(!Object.is(round(-0.0000001, 3), -0));
});

test('build — recolle la ponctuation, laisse l’appelant formater', () => {
  assert.equal(build(plain, ['(', 1, '+', 2, ')', '=', 3]), '(1 + 2) = 3');
  assert.equal(build(plain, [2, '^', 8]), '2 ^8');
});

test('bisect — un nombre d’itérations fixé, jamais dérivé de l’entrée', () => {
  const root = bisect((x) => x * x - 2, 0, 2);
  close(root, Math.SQRT2, 1e-9);
  assert.equal(bisect((x) => x * x + 1, 0, 2), null, 'aucun changement de signe');
});

test('safeMap — les clés qui polluent ne sont jamais posées', () => {
  const m = safeMap();
  safeSet(m, '__proto__', 'x');
  safeSet(m, 'constructor', 'x');
  safeSet(m, 'ok', 1);
  assert.equal(m.ok, 1);
  assert.equal(Object.keys(m).length, 1);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.getPrototypeOf(m), null);
});

/* ---------------------------- Triangle rectangle ---------------------------- */

test('triangle — deux côtés, Pythagore dans les deux sens', () => {
  const r = solveTriangle({ a: 3, b: 4, c: null, A: null, B: null });
  assert.ok(r.ok);
  close(r.c, 5);
  close(r.A, 36.86989764584402, 1e-9);
  close(r.B, 53.13010235415598, 1e-9);
  close(r.area, 6);
  close(r.perimeter, 12);
  assert.match(r.formula, /√/);

  const back = solveTriangle({ a: 3, b: null, c: 5, A: null, B: null });
  assert.ok(back.ok);
  close(back.b, 4);
});

test('triangle — un côté et un angle, dans les trois configurations', () => {
  const fromHyp = solveTriangle({ a: null, b: null, c: 10, A: 30, B: null });
  assert.ok(fromHyp.ok);
  close(fromHyp.a, 5);
  close(fromHyp.b, 10 * Math.cos(Math.PI / 6));

  const fromOpposite = solveTriangle({ a: 5, b: null, c: null, A: 30, B: null });
  assert.ok(fromOpposite.ok);
  close(fromOpposite.c, 10);

  // L'angle B est l'angle complémentaire : le résultat doit être le même.
  const fromB = solveTriangle({ a: 5, b: null, c: null, A: null, B: 60 });
  assert.ok(fromB.ok);
  close(fromB.c, 10);
});

test('triangle — la rampe, la pente d’escalier et l’ombre', () => {
  // Rampe : 60 cm de haut à 5 % ⇒ 12 m de longueur horizontale.
  const ramp = solveTriangle({ a: 0.6, b: 12, c: null, A: null, B: null });
  close(ramp.A, Math.atan2(0.6, 12) * 180 / Math.PI, 1e-9);

  // Ombre : un mât dont l'ombre fait 8 m quand le soleil est à 35°.
  const shadow = solveTriangle({ a: null, b: 8, c: null, A: 35, B: null });
  assert.ok(shadow.ok);
  close(shadow.a, 8 * Math.tan(35 * Math.PI / 180));
});

test('triangle — chaque cas limite est refusé, et nommé', () => {
  assert.equal(solveTriangle({ a: 3, b: null, c: null, A: null, B: null }).reason, 'missing');
  assert.equal(solveTriangle({ a: 3, b: 4, c: 5, A: null, B: null }).reason, 'tooMany');
  assert.equal(solveTriangle({ a: null, b: null, c: null, A: 30, B: 60 }).reason, 'twoAngles');
  assert.equal(solveTriangle({ a: 0, b: 4, c: null, A: null, B: null }).reason, 'nonPositive');
  assert.equal(solveTriangle({ a: -3, b: 4, c: null, A: null, B: null }).reason, 'nonPositive');
  assert.equal(solveTriangle({ a: 5, b: null, c: 3, A: null, B: null }).reason, 'hypotenuse');
  assert.equal(solveTriangle({ a: 5, b: null, c: 5, A: null, B: null }).reason, 'hypotenuse');
  assert.equal(solveTriangle({ a: 5, b: null, c: null, A: 90, B: null }).reason, 'angleRange');
  assert.equal(solveTriangle({ a: 5, b: null, c: null, A: 0, B: null }).reason, 'nonPositive');
});

test('triangle — l’équerrage 3-4-5 mis à l’échelle', () => {
  const r = squaringTriple(1.2);
  assert.ok(r.ok);
  close(r.b, 1.6);
  close(r.c, 2);
  assert.equal(squaringTriple(0).reason, 'nonPositive');
});

/* ------------------------------ Aires et volumes ------------------------------ */

test('géométrie — les dix formes rendent ce qu’on attend', () => {
  close(solveShape('rectangle', { w: 3, h: 4 }).area, 12);
  close(solveShape('rectangle', { w: 3, h: 4 }).perimeter, 14);
  close(solveShape('triangle', { base: 6, height: 4 }).area, 12);
  close(solveShape('trapezoid', { a: 3, b: 5, height: 4 }).area, 16);
  close(solveShape('circle', { r: 2 }).area, Math.PI * 4);
  close(solveShape('annulus', { R: 3, r: 2 }).area, Math.PI * 5);
  close(solveShape('box', { w: 2, d: 3, h: 4 }).volume, 24);
  close(solveShape('box', { w: 2, d: 3, h: 4 }).surface, 52);
  close(solveShape('cylinder', { r: 1, h: 2 }).volume, Math.PI * 2);
  close(solveShape('cone', { r: 3, h: 4 }).slant, 5);
  close(solveShape('cone', { r: 3, h: 4 }).volume, Math.PI * 12);
  close(solveShape('sphere', { r: 3 }).volume, 4 / 3 * Math.PI * 27);
  close(solveShape('sphere', { r: 3 }).surface, 4 * Math.PI * 9);
  close(solveShape('pyramid', { w: 3, d: 3, h: 4 }).volume, 12);
  close(solveShape('pyramid', { w: 6, d: 6, h: 4 }).surface, 36 + 4 * 6 * 5 / 2);
  assert.equal(SHAPES.length, 10);
});

test('géométrie — dimension nulle, négative ou absurde : refus nommé', () => {
  assert.equal(solveShape('rectangle', { w: 0, h: 4 }).reason, 'nonPositive');
  assert.equal(solveShape('rectangle', { w: -1, h: 4 }).reason, 'nonPositive');
  assert.equal(solveShape('rectangle', { w: null, h: 4 }).reason, 'missing');
  assert.equal(solveShape('annulus', { R: 2, r: 3 }).reason, 'innerRadius');
  assert.equal(solveShape('annulus', { R: 2, r: 2 }).reason, 'innerRadius');
  assert.equal(solveShape('__proto__', { w: 1, h: 1 }).reason, 'unknownShape');
  assert.equal(solveShape('constructor', { w: 1, h: 1 }).reason, 'unknownShape');
});

test('géométrie — les sorties utiles nomment leur hypothèse', () => {
  close(toLitres(1.5).litres, 1500);

  const p = paint({ area: 40, coverage: 10, coats: 2, potSize: 2.5 });
  assert.ok(p.ok);
  close(p.litres, 8);
  assert.equal(p.pots, 4, 'un pot entamé reste un pot acheté');
  assert.equal(paint({ area: 40, coverage: 0, coats: 2, potSize: 2.5 }).reason, 'nonPositive');
  assert.equal(paint({ area: 40, coverage: 10, coats: 0, potSize: 2.5 }).reason, 'coats');
  assert.equal(paint({ area: 40, coverage: 10, coats: 2.5, potSize: 2.5 }).reason, 'coats');

  const b = concreteBags({ volume: 0.35, bagYield: 17.5 });
  assert.equal(b.bags, 20);
  assert.equal(concreteBags({ volume: 0.35, bagYield: 0 }).reason, 'nonPositive');

  close(bulkMass({ volume: 4, density: 1.3 }).tonnes, 5.2);
  assert.equal(bulkMass({ volume: 4, density: -1 }).reason, 'nonPositive');
});

/* --------------------------- Règle de trois, échelles --------------------------- */

test('proportion — la valeur manquante, quelle que soit sa place', () => {
  close(solveProportion({ a: 2, b: 3, c: 4, d: null }).value, 6);
  close(solveProportion({ a: null, b: 3, c: 4, d: 6 }).value, 2);
  close(solveProportion({ a: 2, b: null, c: 4, d: 6 }).value, 3);
  close(solveProportion({ a: 2, b: 3, c: null, d: 6 }).value, 4);
  assert.equal(solveProportion({ a: 2, b: 3, c: 4, d: null }).solvedFor, 'd');
});

test('proportion — trop ou trop peu d’inconnues, division par zéro', () => {
  assert.equal(solveProportion({ a: 2, b: 3, c: 4, d: 5 }).reason, 'nothingToSolve');
  assert.equal(solveProportion({ a: 2, b: null, c: null, d: 5 }).reason, 'missing');
  assert.equal(solveProportion({ a: 0, b: 3, c: 4, d: null }).reason, 'divideByZero');
});

test('échelles — les trois lectures d’un plan', () => {
  close(drawnToReal({ drawn: 3.4, ratio: 87 }).real, 295.8, 1e-9);
  close(realToDrawn({ real: 295.8, ratio: 87 }).drawn, 3.4, 1e-9);
  const s = scaleFromPair({ drawn: 2, real: 200 });
  close(s.ratio, 100);
  assert.equal(s.label, '1:100');
  assert.equal(scaleFromPair({ drawn: 0, real: 200 }).reason, 'nonPositive');
  assert.equal(drawnToReal({ drawn: 3, ratio: 0 }).reason, 'nonPositive');
});

/* ---------------------------- Répartition régulière ---------------------------- */

test('répartition — les trois modes de bord, et le piège du « n − 1 »', () => {
  const ends = distribute({ length: 100, count: 5, mode: 'ends' });
  close(ends.pitch, 25);
  assert.deepEqual(ends.positions, [0, 25, 50, 75, 100]);

  const half = distribute({ length: 100, count: 5, mode: 'half' });
  close(half.pitch, 20);
  assert.deepEqual(half.positions, [10, 30, 50, 70, 90]);

  const margin = distribute({ length: 100, count: 5, mode: 'margin', margin: 10 });
  close(margin.pitch, 20);
  assert.deepEqual(margin.positions, [10, 30, 50, 70, 90]);
  close(margin.tail, 10);
});

test('répartition — l’élément unique est centré, pas collé au bord', () => {
  const one = distribute({ length: 80, count: 1, mode: 'ends' });
  assert.deepEqual(one.positions, [40]);
  assert.equal(one.pitch, 0);
});

test('répartition — cas limites refusés, et borne du nombre d’éléments', () => {
  assert.equal(distribute({ length: 0, count: 3 }).reason, 'nonPositive');
  assert.equal(distribute({ length: 100, count: 0 }).reason, 'count');
  assert.equal(distribute({ length: 100, count: 2.5 }).reason, 'count');
  assert.equal(distribute({ length: 100, count: MAX_ITEMS + 1 }).reason, 'count');
  assert.equal(distribute({ length: 100, count: 3, mode: '__proto__' }).reason, 'unknownMode');
  assert.equal(distribute({ length: 100, count: 3, mode: 'margin', margin: -1 }).reason, 'margin');
  assert.equal(distribute({ length: 100, count: 3, mode: 'margin', margin: 60 }).reason, 'marginTooLarge');
});

test('répartition — entraxe maximal imposé : combien d’éléments au minimum', () => {
  const r = countForPitch({ length: 100, maxPitch: 30, mode: 'ends' });
  assert.equal(r.count, 5);
  assert.ok(r.pitch <= 30);
  close(r.pitch, 25);

  const h = countForPitch({ length: 100, maxPitch: 30, mode: 'half' });
  assert.equal(h.count, 4);
  assert.ok(h.pitch <= 30);

  assert.equal(countForPitch({ length: 100, maxPitch: 0 }).reason, 'nonPositive');
  assert.equal(countForPitch({ length: 1e6, maxPitch: 0.001 }).reason, 'count');
});

/* --------------------------------- Pente --------------------------------- */

test('pente — les quatre écritures disent la même chose', () => {
  const p = fromUnit({ unit: 'percent', value: 100 });
  close(p.degrees, 45);
  close(p.ratio, 1);
  close(p.mmPerM, 1000);

  const d = fromUnit({ unit: 'degrees', value: 45 });
  close(d.percent, 100, 1e-9);

  const r = fromUnit({ unit: 'ratio', value: 12 });
  close(r.percent, 100 / 12);

  const m = fromUnit({ unit: 'mmPerM', value: 10 });
  close(m.percent, 1);

  // Une pente nulle n'a pas de ratio `1:x` : il n'est pas rendu.
  assert.equal(fromUnit({ unit: 'percent', value: 0 }).ratio, null);
});

test('pente — refus francs sur les valeurs impossibles', () => {
  assert.equal(fromUnit({ unit: 'degrees', value: 90 }).reason, 'vertical');
  assert.equal(fromUnit({ unit: 'ratio', value: 0 }).reason, 'nonPositive');
  assert.equal(fromUnit({ unit: 'percent', value: -5 }).reason, 'negative');
  assert.equal(fromUnit({ unit: '__proto__', value: 5 }).reason, 'unknownUnit');
});

test('pente — deux longueurs, la troisième et la pente', () => {
  const rr = fromLengths({ rise: 3, run: 4 });
  close(rr.slant, 5);
  close(rr.percent, 75);

  const rs = fromLengths({ rise: 3, slant: 5 });
  close(rs.run, 4);

  const us = fromLengths({ run: 4, slant: 5 });
  close(us.rise, 3);

  assert.equal(fromLengths({ rise: 5, slant: 3 }).reason, 'slantTooShort');
  assert.equal(fromLengths({ rise: 3 }).reason, 'missing');
  assert.equal(fromLengths({ rise: 3, run: 4, slant: 5 }).reason, 'tooMany');
  assert.equal(fromLengths({ rise: 0, run: 4 }).reason, 'nonPositive');
});

test('pente — le repère le plus proche situe, sans normer', () => {
  assert.equal(nearestBenchmark(5.1).id, 'ramp');
  assert.equal(nearestBenchmark(1.05).id, 'wasteWater');
  assert.equal(nearestBenchmark(Number.NaN), null);
  assert.ok(BENCHMARKS.every((b) => Number.isFinite(b.percent)));
});
