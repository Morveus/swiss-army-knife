/* Fractions : lecture, simplification, opérations, approximation d'un décimal,
   et les pouces au seizième et au trente-deuxième — le cas qui justifie
   l'outil à lui seul. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  gcd, simplify, parseFraction, formatFraction, formatMixed, approximate,
  operate, describe, inchToMm, mmToInchFraction, MM_PER_INCH, INCH_DENOMINATORS,
} from '../public/js/lib/fraction.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);

test('gcd et simplify — itératifs, jamais récursifs', () => {
  assert.equal(gcd(12, 18), 6);
  assert.equal(gcd(7, 13), 1);
  assert.equal(gcd(0, 5), 5);
  assert.deepEqual(simplify(6, 8), { n: 3, d: 4 });
  assert.deepEqual(simplify(-6, 8), { n: -3, d: 4 });
  assert.deepEqual(simplify(6, -8), { n: -3, d: 4 }, 'le signe est porté par le numérateur');
  assert.equal(simplify(1, 0), null);
  assert.equal(simplify(1.5, 2), null);
  assert.equal(simplify(1e13, 3), null, 'au-delà de la borne des termes');
});

test('parseFraction — les trois écritures, et le refus du reste', () => {
  assert.deepEqual(parseFraction('3/4'), { n: 3, d: 4 });
  assert.deepEqual(parseFraction('1 3/4'), { n: 7, d: 4 });
  assert.deepEqual(parseFraction('-2 1/2'), { n: -5, d: 2 });
  assert.deepEqual(parseFraction('7'), { n: 7, d: 1 });
  assert.deepEqual(parseFraction('0,75'), { n: 3, d: 4 });
  assert.deepEqual(parseFraction('6/8'), { n: 3, d: 4 }, 'le résultat sort réduit');

  for (const bad of ['', '1/0', 'a/b', '1/2/3', '__proto__', '1+1', 'Infinity',
    '9'.repeat(40), '1 2', '/', '--1/2']) {
    assert.equal(parseFraction(bad), null, `accepté à tort : ${bad}`);
  }
  assert.equal(parseFraction(null), null);
  assert.equal(parseFraction(0.75), null, 'seule une chaîne est lue');
});

test('formatFraction et formatMixed — l’écriture des catalogues de visserie', () => {
  assert.equal(formatFraction({ n: 3, d: 4 }), '3/4');
  assert.equal(formatFraction({ n: 7, d: 1 }), '7');
  assert.equal(formatMixed({ n: 7, d: 4 }), '1 3/4');
  assert.equal(formatMixed({ n: -7, d: 4 }), '-1 3/4');
  assert.equal(formatMixed({ n: 3, d: 4 }), '3/4');
  assert.equal(formatMixed(null), '-');
});

test('approximate — la meilleure approximation à dénominateur borné', () => {
  assert.deepEqual(approximate(0.75, 64), { n: 3, d: 4 });
  assert.deepEqual(approximate(Math.PI, 113), { n: 355, d: 113 });
  assert.deepEqual(approximate(Math.PI, 10), { n: 22, d: 7 });
  assert.deepEqual(approximate(-0.5, 16), { n: -1, d: 2 });
  assert.deepEqual(approximate(3, 16), { n: 3, d: 1 });
  assert.equal(approximate(Number.NaN, 16), null);
  assert.equal(approximate(0.5, 0), null);
  assert.equal(approximate(0.5, 2.5), null);
});

test('opérations — résultat toujours réduit, division par zéro refusée', () => {
  const a = { n: 1, d: 2 };
  const b = { n: 1, d: 3 };
  assert.deepEqual(operate(a, b, 'add').result, { n: 5, d: 6 });
  assert.deepEqual(operate(a, b, 'sub').result, { n: 1, d: 6 });
  assert.deepEqual(operate(a, b, 'mul').result, { n: 1, d: 6 });
  assert.deepEqual(operate(a, b, 'div').result, { n: 3, d: 2 });
  assert.equal(operate(a, { n: 0, d: 5 }, 'div').reason, 'divideByZero');
  assert.equal(operate(a, b, '__proto__').reason, 'unknownOperation');
  assert.equal(operate(null, b, 'add').reason, 'missing');
  assert.match(operate(a, b, 'add').formula, /1\/2 \+ 1\/3 = 5\/6/);
});

test('describe — décimal, pourcentage et écriture mixte', () => {
  const r = describe({ n: 7, d: 4 });
  close(r.decimal, 1.75);
  close(r.percent, 175);
  assert.equal(r.mixed, '1 3/4');
  assert.equal(describe(null).reason, 'missing');
});

test('pouces — une fraction vers des millimètres', () => {
  close(inchToMm({ n: 1, d: 2 }).mm, 12.7);
  close(inchToMm({ n: 3, d: 8 }).mm, 9.525);
  close(inchToMm({ n: 1, d: 1 }).mm, MM_PER_INCH);
  assert.match(inchToMm({ n: 7, d: 4 }).formula, /1 3\/4″/);
  assert.equal(inchToMm(null).reason, 'missing');
});

test('pouces — la fraction la plus proche d’une mesure métrique, avec l’écart', () => {
  const r = mmToInchFraction({ mm: 10, denominator: 16 });
  assert.deepEqual(r.fraction, { n: 3, d: 8 });
  close(r.mm, 9.525);
  close(r.delta, -0.475, 1e-6);

  // Au trente-deuxième, l'approximation est meilleure : c'est tout l'intérêt.
  const finer = mmToInchFraction({ mm: 10, denominator: 32 });
  assert.deepEqual(finer.fraction, { n: 13, d: 32 });
  assert.ok(Math.abs(finer.delta) < Math.abs(r.delta));

  close(mmToInchFraction({ mm: 12.7, denominator: 16 }).mm, 12.7);
  assert.equal(mmToInchFraction({ mm: 10, denominator: 7 }).reason, 'denominator');
  assert.equal(mmToInchFraction({ mm: Number.NaN, denominator: 16 }).reason, 'missing');
  assert.deepEqual(INCH_DENOMINATORS, [2, 4, 8, 16, 32, 64]);
});
