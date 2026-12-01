/* Combinatoire. L'enjeu est double : l'exactitude, donc `BigInt` — `170!` ne
   tient pas dans un flottant — et la probabilité, qui est un rapport de deux
   entiers énormes et passe donc par les logarithmes. Les deux voies doivent
   se rejoindre. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  factorial, permutations, combinations, permutationsRepeat, combinationsRepeat,
  lnFactorial, lnCombinations, lottery, atLeastOne, collision, bigText,
  MAX_FACTORIAL,
} from '../public/js/lib/combinatorics.js';

test('factorielle — exacte là où un flottant a déjà rendu Infinity', () => {
  assert.equal(factorial(0), 1n);
  assert.equal(factorial(5), 120n);
  assert.equal(factorial(20), 2432902008176640000n);
  // 170! est le dernier qui tient dans un double ; 171! y vaut Infinity.
  assert.equal(String(factorial(171)).length, 310);
  assert.ok(factorial(1000) > 0n);
  assert.equal(factorial(MAX_FACTORIAL + 1), null);
  assert.equal(factorial(-1), null);
  assert.equal(factorial(2.5), null);
});

test('arrangements et combinaisons, avec et sans remise', () => {
  assert.equal(permutations(10, 3), 720n);
  assert.equal(permutations(5, 5), 120n);
  assert.equal(permutations(3, 5), null);
  assert.equal(combinations(49, 6), 13983816n);        // le Loto français
  assert.equal(combinations(52, 5), 2598960n);         // les mains de poker
  assert.equal(combinations(10, 0), 1n);
  assert.equal(combinations(5, 9), 0n);
  assert.equal(permutationsRepeat(6, 3), 216n);
  assert.equal(combinationsRepeat(5, 3), 35n);
  assert.equal(combinationsRepeat(0, 0), 1n);
  assert.equal(combinationsRepeat(0, 3), 0n);
});

test('les logarithmes rejoignent l’exact, sur toute la plage', () => {
  for (const [n, k] of [[10, 3], [49, 6], [52, 5], [200, 100], [5000, 17]]) {
    const exact = Number(combinations(n, k));
    const approx = Math.exp(lnCombinations(n, k));
    if (Number.isFinite(exact) && exact > 0) {
      assert.ok(Math.abs(approx / exact - 1) < 1e-9, `C(${n},${k}) : ${approx} vs ${exact}`);
    }
  }
  assert.ok(Math.abs(lnFactorial(20) - Math.log(2432902008176640000)) < 1e-9);
  assert.equal(lnFactorial(0), 0);
  assert.equal(lnCombinations(3, 5), -Infinity);
});

test('loterie — les rangs, et le « une chance sur »', () => {
  const r = lottery({ n: 49, k: 6 });
  assert.equal(r.ok, true);
  assert.equal(r.total, 13983816n);
  const six = r.ranks.find((x) => x.matched === 6);
  assert.equal(six.ways, 1n);
  assert.ok(Math.abs(six.oneIn - 13983816) < 1, `une chance sur ${six.oneIn}`);
  // La somme des probabilités de tous les rangs vaut un.
  const total = r.ranks.reduce((a, x) => a + x.probability, 0);
  assert.ok(Math.abs(total - 1) < 1e-9, `somme = ${total}`);
  const three = r.ranks.find((x) => x.matched === 3);
  assert.equal(three.ways, combinations(6, 3) * combinations(43, 3));

  assert.equal(lottery({ n: 5, k: 9 }).ok, false);
  assert.equal(lottery({ n: 49, k: 0 }).ok, false);
  assert.equal(lottery({ n: 1000, k: 6 }).reason, 'tooLarge');
});

test('au moins un succès — écrit pour ne pas perdre ses chiffres', () => {
  const r = atLeastOne({ p: 1 / 13983816, trials: 13983816 });
  assert.ok(Math.abs(r.probability - (1 - Math.exp(-1))) < 1e-6, `p = ${r.probability}`);
  assert.ok(Math.abs(r.expected - 1) < 1e-9);
  // Une probabilité minuscule : la forme naïve rendrait exactement 0.
  const tiny = atLeastOne({ p: 1e-17, trials: 10 });
  assert.ok(tiny.probability > 0, `p = ${tiny.probability}`);
  assert.ok(Math.abs(tiny.probability - 1e-16) < 1e-25);
  assert.equal(atLeastOne({ p: 0.5, trials: 0 }).probability, 0);
  assert.equal(atLeastOne({ p: 1, trials: 3 }).probability, 1);
  assert.equal(atLeastOne({ p: 1.5, trials: 3 }).ok, false);
  assert.equal(atLeastOne({ p: 0.5, trials: 2.5 }).ok, false);
  // Le nombre d'essais pour dépasser une chance sur deux.
  assert.equal(atLeastOne({ p: 1 / 6, trials: 1 }).trialsForHalf, 4);
});

test('collision — le paradoxe des anniversaires, et sa version pour identifiants', () => {
  const b = collision({ n: 365, k: 23 });
  assert.ok(b.probability > 0.5 && b.probability < 0.51, `p = ${b.probability}`);
  assert.equal(collision({ n: 365, k: 366 }).probability, 1);
  assert.equal(collision({ n: 365, k: 0 }).probability, 0);
  // Au-delà de la boucle, l'approximation prend le relais sans exploser.
  const big = collision({ n: 2 ** 32, k: 200_000 });
  assert.ok(big.probability > 0 && big.probability < 1, `p = ${big.probability}`);
  assert.equal(collision({ n: 0, k: 3 }).ok, false);
});

test('bigText — un entier énorme reste lisible', () => {
  assert.equal(bigText(13983816n), '13983816');
  assert.equal(bigText(-42n), '−42');
  assert.match(bigText(factorial(100)), /^9\.332 × 10\^157$/);
  assert.equal(bigText(3), '-');
});
