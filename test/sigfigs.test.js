/* Chiffres significatifs et propagation d'incertitude. Le test qui compte est
   celui de l'écriture : `55,35 ± 1,03` n'est pas un résultat, c'est un aveu de
   n'avoir pas arrondi. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  significantDigits, roundSig, scientific, engineering, exponentOf,
  uncertaintyPlace, formatMeasure, propagate, SI_PREFIX,
} from '../public/js/lib/sigfigs.js';

test('compter les chiffres significatifs', () => {
  assert.equal(significantDigits('12.3'), 3);
  assert.equal(significantDigits('0.00450'), 3);
  assert.equal(significantDigits('1200'), 2);       // les zéros finaux d'un entier sont ambigus
  assert.equal(significantDigits('1200.'), 4);      // le point final lève l'ambiguïté
  assert.equal(significantDigits('1200.0'), 5);
  assert.equal(significantDigits('4,50'), 3);       // virgule décimale acceptée
  assert.equal(significantDigits('1.5e3'), 2);
  assert.equal(significantDigits('0'), 1);
  assert.equal(significantDigits('abc'), null);
  assert.equal(significantDigits(12.3), null);
});

test('arrondir à un nombre de chiffres significatifs', () => {
  assert.equal(roundSig(123456, 3), 123000);
  assert.equal(roundSig(0.00123456, 2), 0.0012);
  assert.equal(roundSig(-9.87654, 4), -9.877);
  assert.equal(roundSig(0, 3), 0);
  assert.equal(roundSig(1, 0), null);
  assert.equal(roundSig(1, 99), null);
  assert.equal(roundSig(Infinity, 3), null);
});

test('notations scientifique et d’ingénieur', () => {
  assert.deepEqual(scientific(12345, 4), { mantissa: 1.234, exponent: 4, text: '1.234 × 10^4' });
  assert.deepEqual(scientific(0.00042, 2), { mantissa: 4.2, exponent: -4, text: '4.2 × 10^-4' });
  assert.equal(scientific(0).text, '0');

  const e = engineering(12345, 4);
  assert.equal(e.exponent, 3);
  assert.equal(e.mantissa, 12.35);
  assert.equal(e.prefix, 'k');
  assert.equal(engineering(0.00042, 3).prefix, 'µ');
  assert.equal(engineering(0).prefix, '');
  assert.equal(SI_PREFIX.get(9), 'G');
  assert.equal(exponentOf(0), 0);
  assert.equal(scientific(NaN), null);
});

test('l’incertitude fixe le rang d’arrondi, un chiffre — deux si c’est un 1 ou un 2', () => {
  assert.equal(uncertaintyPlace(0.37), -1);
  assert.equal(uncertaintyPlace(0.12), -2);
  assert.equal(uncertaintyPlace(23), 0);
  assert.equal(uncertaintyPlace(70), 1);
  assert.equal(uncertaintyPlace(0), null);
  assert.equal(uncertaintyPlace(-1), null);
});

test('l’écriture du couple : on n’écrit pas 55,35 ± 1,03', () => {
  assert.equal(formatMeasure(55.35, 1.0301).text, '55.4 ± 1.0');
  assert.equal(formatMeasure(9.81234, 0.037).text, '9.81 ± 0.04');
  assert.equal(formatMeasure(1234.5, 70).text, '1230 ± 70');
  assert.equal(formatMeasure(12.3, 0).text, '12.3');
  assert.equal(formatMeasure(NaN, 1), null);
});

test('propagation — somme, produit, quotient, puissance', () => {
  // 12,3 ± 0,2 multiplié par 4,50 ± 0,05.
  const mul = propagate({ a: 12.3, ua: 0.2, b: 4.5, ub: 0.05, operation: 'mul' });
  assert.equal(mul.ok, true);
  assert.ok(Math.abs(mul.value - 55.35) < 1e-9);
  assert.ok(Math.abs(mul.uncertainty - 1.0901) < 1e-3, `Δ = ${mul.uncertainty}`);
  assert.equal(mul.formatted.text, '55.4 ± 1.1');

  const add = propagate({ a: 10, ua: 0.3, b: 5, ub: 0.4, operation: 'add' });
  assert.ok(Math.abs(add.uncertainty - 0.5) < 1e-12);   // 3-4-5, en quadrature
  assert.equal(add.value, 15);

  const sub = propagate({ a: 10, ua: 0.3, b: 5, ub: 0.4, operation: 'sub' });
  assert.equal(sub.value, 5);
  assert.ok(Math.abs(sub.uncertainty - 0.5) < 1e-12);   // l'incertitude ne se soustrait pas

  const div = propagate({ a: 10, ua: 0.1, b: 4, ub: 0.02, operation: 'div' });
  assert.equal(div.value, 2.5);
  assert.ok(Math.abs(div.relative - Math.hypot(0.01, 0.005)) < 1e-12);

  const pow = propagate({ a: 3, ua: 0.1, b: 2, operation: 'pow' });
  assert.equal(pow.value, 9);
  assert.ok(Math.abs(pow.uncertainty - 0.6) < 1e-12);   // 2 × 3,33 % de 9
});

test('propagation — refus francs plutôt que NaN', () => {
  assert.equal(propagate({ a: 1, ua: 0.1, b: 0, ub: 0, operation: 'div' }).reason, 'divideByZero');
  assert.equal(propagate({ a: 1, ua: -0.1, b: 1, ub: 0, operation: 'add' }).reason, 'negativeUncertainty');
  assert.equal(propagate({ a: 1, ua: 0.1, b: 1, ub: 0, operation: 'root' }).reason, 'operation');
  assert.equal(propagate({ a: 1, ua: 0.1, operation: 'mul' }).reason, 'missing');
  assert.equal(propagate({ a: NaN, ua: 0.1, b: 1, ub: 0, operation: 'add' }).reason, 'missing');
  assert.equal(propagate({ a: 1e300, ua: 1, b: 1e300, ub: 1, operation: 'mul' }).reason, 'unrepresentable');
  assert.equal(propagate({ a: 0, ua: 0.1, b: -2, operation: 'pow' }).reason, 'divideByZero');
});
