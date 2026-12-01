/* Statistiques d'une liste de nombres : la lecture de ce qui est collé, les
   deux écarts-types nommés, les quartiles, Tukey, et l'histogramme.

   L'entrée est le vrai sujet : un tableur colle une colonne, un collègue une
   liste à virgules, un export une notation américaine — et il arrive qu'on y
   colle n'importe quoi. Ce qui n'est pas lu doit être signalé, jamais avalé. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseToken, parseList, stats, quantile, histogram,
  MAX_VALUES, MAX_REPORTED_ERRORS,
} from '../public/js/lib/numstats.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);

test('parseToken — le point, la virgule, et les séparateurs de milliers', () => {
  assert.equal(parseToken('42'), 42);
  assert.equal(parseToken('3.5'), 3.5);
  assert.equal(parseToken('3,5'), 3.5);
  assert.equal(parseToken('1 234'), 1234);
  assert.equal(parseToken('1.234,5'), 1234.5, 'milliers à l’européenne');
  assert.equal(parseToken('1,234.5'), 1234.5, 'milliers à l’américaine');
  assert.equal(parseToken('-12'), -12);
  assert.equal(parseToken('1e3'), 1000);
  assert.equal(parseToken('42%'), 42);
});

test('parseToken — ce qui n’est pas un nombre est refusé, pas deviné', () => {
  for (const bad of ['', 'abc', '1/2', '1+1', 'NaN', 'Infinity', '0x1f', '__proto__',
    '1.2.3', '--5', '1e999999', '9'.repeat(40)]) {
    assert.equal(parseToken(bad), null, `accepté à tort : ${bad}`);
  }
  assert.equal(parseToken(null), null);
  assert.equal(parseToken(12), null, 'seule une chaîne est un jeton');
});

test('parseList — colonne, virgules, points-virgules, et lignes refusées', () => {
  const column = parseList('1\n2\n3\n');
  assert.deepEqual(column.values, [1, 2, 3]);
  assert.equal(column.errorCount, 0);

  assert.deepEqual(parseList('1,2,3').values, [1, 2, 3]);
  assert.deepEqual(parseList('1;2;3').values, [1, 2, 3]);
  assert.deepEqual(parseList('1 2\t3').values, [1, 2, 3]);

  // Ambiguïté de la virgule tranchée par la forme : séparés par un espace,
  // les décimaux à la française restent des décimaux.
  assert.deepEqual(parseList('1,5 2,5').values, [1.5, 2.5]);

  const mixed = parseList('1\nzéro\n3\n');
  assert.deepEqual(mixed.values, [1, 3]);
  assert.equal(mixed.errorCount, 1);
  assert.deepEqual(mixed.errors, [{ line: 2, token: 'zéro' }]);
});

test('parseList — entrée hostile : bornée, signalée, jamais avalée', () => {
  const huge = parseList('1 '.repeat(80000));
  assert.ok(huge.truncated, 'une entrée démesurée est tronquée, pas absorbée');
  assert.ok(huge.values.length <= MAX_VALUES);

  const junk = parseList(Array.from({ length: 100 }, (_, i) => `oups${i}`).join('\n'));
  assert.equal(junk.values.length, 0);
  assert.equal(junk.errorCount, 100);
  assert.equal(junk.errors.length, MAX_REPORTED_ERRORS, 'les refus listés sont bornés, le compte non');

  // Ce qui viendrait polluer un objet reste du texte refusé.
  const poison = parseList('__proto__\nconstructor\nprototype\n7');
  assert.deepEqual(poison.values, [7]);
  assert.equal({}.polluted, undefined);

  assert.deepEqual(parseList(null).values, []);
  assert.deepEqual(parseList(undefined).values, []);
});

test('quantile — interpolation linéaire, la convention des tableurs', () => {
  const s = [1, 2, 3, 4];
  close(quantile(s, 0.25), 1.75);
  close(quantile(s, 0.5), 2.5);
  close(quantile(s, 0.75), 3.25);
  assert.equal(quantile([5], 0.5), 5);
  assert.equal(quantile([], 0.5), null);
});

test('stats — les deux écarts-types, nommés tous les deux', () => {
  const r = stats([2, 4, 4, 4, 5, 5, 7, 9]);
  assert.ok(r.ok);
  assert.equal(r.n, 8);
  close(r.sum, 40);
  close(r.mean, 5);
  close(r.median, 4.5);
  close(r.populationStdDev, 2, 1e-12);
  close(r.populationVariance, 4, 1e-12);
  close(r.sampleVariance, 32 / 7, 1e-12);
  close(r.sampleStdDev, Math.sqrt(32 / 7), 1e-12);
  assert.deepEqual(r.modes, [4]);
  assert.equal(r.modeCount, 3);
  assert.equal(r.min, 2);
  assert.equal(r.max, 9);
  close(r.range, 7);
});

test('stats — quartiles, écart interquartile et valeurs aberrantes de Tukey', () => {
  const r = stats([1, 2, 3, 4, 5, 6, 7, 8, 9, 100]);
  close(r.q1, 3.25);
  close(r.q3, 7.75);
  close(r.iqr, 4.5);
  close(r.lowFence, -3.5);
  close(r.highFence, 14.5);
  assert.deepEqual(r.outliers, [100]);

  // Sans valeur extrême, personne n'est déclaré aberrant.
  assert.deepEqual(stats([1, 2, 3, 4, 5]).outliers, []);
});

test('stats — un seul point : pas d’écart-type d’échantillon, et on le dit', () => {
  const r = stats([42]);
  assert.ok(r.ok);
  assert.equal(r.sampleVariance, null);
  assert.equal(r.sampleStdDev, null);
  close(r.populationStdDev, 0);
  assert.deepEqual(r.modes, [], 'une valeur unique n’est pas un mode');
});

test('stats — refus nommés', () => {
  assert.equal(stats([]).reason, 'empty');
  assert.equal(stats(null).reason, 'empty');
  assert.equal(stats([1, Number.NaN]).reason, 'nonFinite');
  assert.equal(stats([1, Number.POSITIVE_INFINITY]).reason, 'nonFinite');
  assert.equal(stats(new Array(MAX_VALUES + 1).fill(1)).reason, 'tooMany');
});

test('histogramme — classes bornées, effectifs conservés', () => {
  const values = [1, 2, 2, 3, 3, 3, 4, 4, 5];
  const bins = histogram(values, 5);
  assert.equal(bins.length, 5);
  assert.equal(bins.reduce((a, b) => a + b.count, 0), values.length);

  // Une seule valeur répétée : une classe de largeur nulle, pas une division
  // par zéro.
  const flat = histogram([7, 7, 7], 4);
  assert.equal(flat.reduce((a, b) => a + b.count, 0), 3);

  assert.deepEqual(histogram([], 5), []);
  assert.ok(histogram(values, 10000).length <= 60, 'le nombre de classes est borné');
  assert.ok(histogram(values, -3).length >= 1);
});
