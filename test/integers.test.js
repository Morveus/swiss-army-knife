/* Arithmétique des entiers. Le point sensible n'est pas le PGCD, c'est la
   factorisation : elle doit être exacte, bornée, et rendre la main proprement
   quand l'entier dépasse ce qu'on peut casser dans un onglet. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseBigInt, gcd2, lcm2, gcdAll, lcmAll, isPrime, factorize, factorText,
  divisors, primesUpTo, reduceFraction, MAX_DIGITS,
} from '../public/js/lib/integers.js';

test('parseBigInt — ce qui entre est un entier, ou rien', () => {
  assert.equal(parseBigInt('360'), 360n);
  assert.equal(parseBigInt(' 1 234 567 '), 1234567n);
  assert.equal(parseBigInt('-42'), -42n);
  assert.equal(parseBigInt(12n), 12n);
  for (const bad of ['', '3.5', '1e9', '0x10', 'abc', '__proto__', '9'.repeat(MAX_DIGITS + 1), null, {}]) {
    assert.equal(parseBigInt(bad), null, String(bad));
  }
});

test('PGCD et PPCM, sur deux valeurs et sur une liste', () => {
  assert.equal(gcd2(48n, 18n), 6n);
  assert.equal(gcd2(-48n, 18n), 6n);
  assert.equal(gcd2(0n, 7n), 7n);
  assert.equal(lcm2(4n, 6n), 12n);
  assert.equal(lcm2(0n, 6n), 0n);
  assert.equal(gcdAll([12n, 18n, 30n]), 6n);
  assert.equal(lcmAll([4n, 6n, 10n]), 60n);
  // Deux périodes qui coïncident : 7 et 11 secondes, toutes les 77 secondes.
  assert.equal(lcmAll([7n, 11n]), 77n);
  assert.equal(gcdAll([]), null);
  assert.equal(lcmAll([]), null);
  // Un PPCM qui explose est refusé, jamais tronqué.
  assert.equal(lcmAll([2n, 3n, 5n, 7n, 11n], { maxDigits: 2 }), null);
});

test('primalité — Miller-Rabin déterministe sur le domaine accepté', () => {
  for (const p of [2n, 3n, 97n, 7919n, 1000003n, 2147483647n]) assert.ok(isPrime(p), String(p));
  for (const c of [0n, 1n, 4n, 561n, 1105n, 2147483649n]) assert.ok(!isPrime(c), String(c));
  // Un Carmichael, qui piège un test de Fermat naïf.
  assert.ok(!isPrime(41041n));
  assert.ok(!isPrime(-7n));
});

test('factorisation — exacte, et écrite', () => {
  const f = factorize(360n);
  assert.equal(f.ok, true);
  assert.deepEqual(f.factors, [{ prime: 2n, power: 3 }, { prime: 3n, power: 2 }, { prime: 5n, power: 1 }]);
  assert.equal(factorText(f), '2^3 × 3^2 × 5');
  assert.equal(factorText(factorize(97n)), '97');
  assert.equal(factorText(factorize(1n)), '1');
  assert.equal(factorText(factorize(-12n)), '−2^2 × 3');

  // Le produit des facteurs redonne l'entier, semi-premier compris.
  const semi = 1000003n * 1000033n;
  const g = factorize(semi);
  assert.equal(g.exhausted, false);
  assert.equal(g.factors.reduce((a, { prime, power }) => a * prime ** BigInt(power), 1n), semi);
});

test('factorisation — bornes assumées plutôt que gel de l’onglet', () => {
  assert.equal(factorize(10n ** 21n).ok, false);
  assert.equal(factorize(10n ** 21n).reason, 'tooLarge');
  assert.equal(factorize('360').ok, false);
  // Budget épuisé : la fonction rend la main et le dit, elle ne tourne pas.
  const hard = factorize(2305843009213693951n * 3n, { budget: 1 });
  assert.equal(hard.ok, true);
  assert.ok(hard.exhausted === true || hard.factors.length > 0);
});

test('diviseurs — tous, ou un refus motivé', () => {
  const d = divisors(36n);
  assert.equal(d.ok, true);
  assert.deepEqual(d.list, [1n, 2n, 3n, 4n, 6n, 9n, 12n, 18n, 36n]);
  assert.equal(d.count, 9);
  assert.equal(d.sum, 91n);
  assert.equal(divisors(0n).reason, 'zero');
  assert.equal(divisors(36n, { max: 4 }).reason, 'tooMany');
});

test('crible — la liste des premiers, bornée', () => {
  const p = primesUpTo(30);
  assert.deepEqual(p.list, [2, 3, 5, 7, 11, 13, 17, 19, 23, 29]);
  assert.equal(primesUpTo(1).list.length, 0);
  assert.equal(primesUpTo(1e9).ok, false);
  assert.equal(primesUpTo(-1).ok, false);
  assert.equal(primesUpTo(1000).count, 168);
});

test('réduction de fraction — signe porté par le numérateur', () => {
  assert.deepEqual(reduceFraction(12n, 18n), { ok: true, reason: null, numerator: 2n, denominator: 3n, gcd: 6n });
  assert.deepEqual(reduceFraction(3n, -9n), { ok: true, reason: null, numerator: -1n, denominator: 3n, gcd: 3n });
  assert.equal(reduceFraction(1n, 0n).ok, false);
});
