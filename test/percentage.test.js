/* Pourcentages : l'arithmétique, la formule affichée, et ce que le module
   refuse. Ce qui entre vient d'un champ de saisie ou du `localStorage` : les
   cas limites et les entrées hostiles comptent autant que les bons calculs. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_MAGNITUDE, MAX_INPUT_LENGTH, MAX_PERIODS, DIRECTIONS, VAT_MODES,
  parseNumber, parsePeriods, plain,
  percentOf, valueFromPercent, shareOf,
  change, applyChange, originalBefore, vat, compound,
} from '../public/js/lib/percentage.js';

const near = (actual, expected, epsilon = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < epsilon, `${actual} ≉ ${expected}`);

test('parseNumber — ce qui passe', () => {
  assert.equal(parseNumber('80'), 80);
  assert.equal(parseNumber(' 1 234,5 '), 1234.5);          // espace et virgule
  assert.equal(parseNumber('1 234 567'), 1234567);         // espace insécable
  assert.equal(parseNumber("1'000"), 1000);                // apostrophe suisse
  assert.equal(parseNumber('-12.75'), -12.75);
  assert.equal(parseNumber('+5'), 5);
  assert.equal(parseNumber('.5'), 0.5);
  assert.equal(parseNumber('0'), 0);
  assert.equal(parseNumber(42.5), 42.5);
});

test('parseNumber — ce qui ne passe pas', () => {
  for (const hostile of [
    '1e5', '0x10', 'Infinity', '-Infinity', 'NaN', '1/0', '2**64',
    'alert(1)', '__proto__', 'constructor', 'prototype', '8; drop table',
    '', '   ', '--5', '1.2.3', '1,2,3', '½', '1_0e3',
    null, undefined, {}, [], true, () => 1, Symbol.iterator,
  ]) {
    assert.equal(parseNumber(hostile), null, `accepté à tort : ${String(hostile)}`);
  }
  // Une saisie trop longue est refusée avant toute analyse.
  assert.equal(parseNumber('1'.repeat(MAX_INPUT_LENGTH + 1)), null);
  assert.equal(parseNumber('9'.repeat(16)), null);          // au-delà de la borne
  assert.equal(parseNumber(MAX_MAGNITUDE * 10), null);
  assert.equal(parseNumber(Number.NaN), null);
});

test('parseNumber — aucune pollution de prototype', () => {
  parseNumber('__proto__');
  parseNumber('constructor');
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

test('parsePeriods — un entier positif borné, rien d’autre', () => {
  assert.equal(parsePeriods('10'), 10);
  assert.equal(parsePeriods('0'), 0);
  assert.equal(parsePeriods(String(MAX_PERIODS)), MAX_PERIODS);
  assert.equal(parsePeriods(String(MAX_PERIODS + 1)), null);
  assert.equal(parsePeriods('-1'), null);
  assert.equal(parsePeriods('2,5'), null);
  assert.equal(parsePeriods('1e9'), null);
});

test('pourcentage d’une valeur, et la formule qui va avec', () => {
  const r = percentOf({ percent: 15, value: 80 });
  assert.equal(r.ok, true);
  assert.equal(r.value, 12);
  assert.equal(r.formula, '15 % × 80 = 12');
  assert.equal(percentOf({ percent: 0, value: 80 }).value, 0);
  assert.equal(percentOf({ percent: 200, value: 80 }).value, 160);
  assert.equal(percentOf({ percent: -10, value: 80 }).value, -8);
  assert.equal(percentOf({ percent: null, value: 80 }).ok, false);
  assert.equal(percentOf({ percent: 15, value: null }).reason, 'missing');
});

test('valeur depuis un pourcentage — et le zéro qui la rend impossible', () => {
  const r = valueFromPercent({ part: 12, percent: 15 });
  assert.equal(r.value, 80);
  assert.equal(r.formula, '12 × 100 ÷ 15 = 80');
  assert.equal(valueFromPercent({ part: 12, percent: 0 }).reason, 'zeroPercent');
  assert.equal(valueFromPercent({ part: 12, percent: 0 }).value, null);
});

test('part d’une valeur dans une autre', () => {
  const r = shareOf({ part: 12, whole: 80 });
  assert.equal(r.value, 15);
  assert.equal(r.formula, '12 ÷ 80 × 100 = 15 %');
  assert.equal(shareOf({ part: 3, whole: 0 }).reason, 'zeroWhole');
  near(shareOf({ part: 1, whole: 3 }).value, 33.333333333333336);
});

test('variation entre deux valeurs, dans les deux sens', () => {
  const up = change({ from: 80, to: 90 });
  assert.equal(up.value, 12.5);
  assert.equal(up.delta, 10);
  assert.equal(up.formula, '(90 − 80) ÷ 80 × 100 = 12.5 %');
  assert.equal(change({ from: 90, to: 80 }).value, -100 / 9 * 1);
  near(change({ from: 90, to: 80 }).value, -11.111111111);
  // Depuis un négatif, c'est la valeur absolue qui sert de référence : passer
  // de −80 à −40 est bien une hausse de 50 %.
  assert.equal(change({ from: -80, to: -40 }).value, 50);
  assert.equal(change({ from: 0, to: 10 }).reason, 'zeroFrom');
});

test('augmentation et diminution', () => {
  assert.equal(applyChange({ value: 80, percent: 15, direction: 'increase' }).value, 92);
  assert.equal(applyChange({ value: 80, percent: 15, direction: 'increase' }).formula,
    '80 × (1 + 15 ÷ 100) = 92');
  assert.equal(applyChange({ value: 80, percent: 15, direction: 'decrease' }).value, 68);
  assert.equal(applyChange({ value: 80, percent: 100, direction: 'decrease' }).value, 0);
  assert.equal(applyChange({ value: 80, percent: 150, direction: 'decrease' }).value, -40);
  assert.equal(applyChange({ value: 80, percent: 15, direction: 'decrease' }).delta, -12);
  // Un sens inconnu — venu d'un stockage trafiqué — vaut « augmentation ».
  assert.equal(applyChange({ value: 80, percent: 15, direction: 'toString' }).value, 92);
});

test('valeur d’origine avant variation — l’aller-retour se referme', () => {
  for (const direction of DIRECTIONS) {
    const after = applyChange({ value: 249.99, percent: 17.5, direction });
    const back = originalBefore({ final: after.value, percent: 17.5, direction });
    near(back.value, 249.99, 1e-9);
  }
  assert.equal(originalBefore({ final: 92, percent: 15, direction: 'increase' }).value, 80);
  assert.equal(originalBefore({ final: 92, percent: 15, direction: 'increase' }).formula,
    '92 ÷ (1 + 15 ÷ 100) = 80');
  // Une valeur nulle après une baisse de 100 % : l'origine est indéterminée.
  assert.equal(originalBefore({ final: 0, percent: 100, direction: 'decrease' }).reason, 'zeroFactor');
});

test('TVA — ajout, retrait, et le triangle des trois montants', () => {
  const add = vat({ amount: 100, rate: 20, mode: 'add' });
  assert.equal(add.value, 120);
  assert.equal(add.net, 100);
  assert.equal(add.tax, 20);
  assert.equal(add.gross, 120);
  assert.equal(add.formula, '100 × (1 + 20 ÷ 100) = 120');

  const remove = vat({ amount: 120, rate: 20, mode: 'remove' });
  assert.equal(remove.value, 100);
  assert.equal(remove.net, 100);
  assert.equal(remove.tax, 20);
  assert.equal(remove.gross, 120);
  assert.equal(remove.formula, '120 ÷ (1 + 20 ÷ 100) = 100');

  // Taux réduit français, et retour à l'identique.
  const reduced = vat({ amount: 19.99, rate: 5.5, mode: 'add' });
  near(vat({ amount: reduced.gross, rate: 5.5, mode: 'remove' }).net, 19.99, 1e-9);

  // Un mode inconnu vaut « ajouter » : c'est le défaut du sélecteur.
  assert.equal(vat({ amount: 100, rate: 20, mode: '__proto__' }).value, 120);
  assert.equal(vat({ amount: 100, rate: -100, mode: 'remove' }).reason, 'zeroFactor');
  assert.equal(vat({ amount: null, rate: 20, mode: 'add' }).reason, 'missing');
  assert.deepEqual(VAT_MODES, ['add', 'remove']);
});

test('intérêts composés — la puissance, jamais une boucle', () => {
  const r = compound({ principal: 1000, rate: 5, periods: 10 });
  near(r.value, 1628.894626777442, 1e-9);
  near(r.interest, 628.894626777442, 1e-9);
  assert.equal(r.formula.startsWith('1000 × (1 + 5 ÷ 100)^10 ='), true);
  // Zéro période : le capital, et pas un centime d'intérêt.
  assert.equal(compound({ principal: 1000, rate: 5, periods: 0 }).value, 1000);
  assert.equal(compound({ principal: 1000, rate: 5, periods: 0 }).interest, 0);
  // Un taux négatif décroît, un capital nul reste nul.
  near(compound({ principal: 1000, rate: -10, periods: 3 }).value, 729);
  assert.equal(compound({ principal: 0, rate: 5, periods: 10 }).value, 0);
});

test('intérêts composés — les refus, et aucune explosion', () => {
  assert.equal(compound({ principal: 1000, rate: 5, periods: 2.5 }).reason, 'periods');
  assert.equal(compound({ principal: 1000, rate: 5, periods: -1 }).reason, 'periods');
  assert.equal(compound({ principal: 1000, rate: 5, periods: MAX_PERIODS + 1 }).reason, 'periods');
  assert.equal(compound({ principal: 1000, rate: 5, periods: null }).reason, 'missing');
  // Le maximum autorisé déborde des nombres représentables : refus franc,
  // instantané, plutôt qu'un `Infinity` qui remonterait jusqu'à l'affichage.
  const started = Date.now();
  const huge = compound({ principal: 1000, rate: 5, periods: MAX_PERIODS });
  assert.equal(huge.ok, false);
  assert.equal(huge.reason, 'unrepresentable');
  assert.equal(huge.value, null);
  assert.ok(Date.now() - started < 500, 'le calcul doit être immédiat');
});

test('entrée hostile de bout en bout — saisie, analyse, calcul', () => {
  // Ce que l'outil fait vraiment : lire des chaînes, puis calculer. Une
  // expression n'est jamais évaluée, elle est simplement refusée.
  const hostile = ['15*80', '(1,2)', 'process.exit(1)', '<img src=x onerror=1>'];
  for (const raw of hostile) {
    assert.equal(parseNumber(raw), null);
    const r = percentOf({ percent: parseNumber(raw), value: parseNumber('80') });
    assert.equal(r.ok, false);
    assert.equal(r.formula, '');
  }
});

test('le formateur est injecté : la formule suit la locale de l’appelant', () => {
  const french = (n) => n.toLocaleString('fr-FR', { maximumFractionDigits: 6 });
  // `fr-FR` sépare les milliers par une espace fine insécable : la formule
  // porte donc exactement ce que le formateur a écrit, pas une approximation.
  assert.equal(percentOf({ percent: 15, value: 2000 }, french).formula,
    `15 % × ${french(2000)} = 300`);
  assert.match(percentOf({ percent: 15, value: 2000 }, french).formula, / | /);
  assert.equal(plain(1 / 3), '0.333333');
  assert.equal(plain(Number.POSITIVE_INFINITY), '-');
});
