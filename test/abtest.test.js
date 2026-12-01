/* Significativité d'un test A/B. Les approximations de la loi normale sont
   vérifiées contre des valeurs publiées, parce qu'une valeur `p` fausse d'un
   centième est une décision prise à l'envers. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  erf, normalCdf, normalQuantile, compare, sampleSize, durationDays, CONFIDENCE_LEVELS,
} from '../public/js/lib/abtest.js';

const near = (a, b, eps) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b} (± ${eps})`);

test('loi normale — répartition et quantile, contre les valeurs publiées', () => {
  near(normalCdf(0), 0.5, 1e-9);
  near(normalCdf(1), 0.8413447, 1e-6);
  near(normalCdf(1.96), 0.9750021, 1e-6);
  near(normalCdf(-2.5758), 0.005, 1e-5);
  assert.equal(normalCdf(Infinity), 1);
  assert.equal(normalCdf(-Infinity), 0);

  near(normalQuantile(0.975), 1.959964, 1e-6);
  near(normalQuantile(0.95), 1.644854, 1e-6);
  near(normalQuantile(0.8), 0.841621, 1e-6);
  near(normalQuantile(1e-8), -5.612001, 1e-5);
  near(erf(1), 0.8427007929497149, 1e-14);
  near(erf(-0.5), -0.5204998778130465, 1e-14);
  assert.ok(Number.isNaN(normalQuantile(0)));
  assert.ok(Number.isNaN(normalQuantile(1.5)));
  // Les deux fonctions sont bien réciproques.
  for (const p of [0.01, 0.3, 0.5, 0.77, 0.999]) near(normalCdf(normalQuantile(p)), p, 1e-9);
});

test('comparaison — un écart net est déclaré significatif', () => {
  const r = compare({
    a: { visitors: 10_000, conversions: 500 },
    b: { visitors: 10_000, conversions: 600 },
  });
  assert.equal(r.ok, true);
  assert.equal(r.rateA, 0.05);
  assert.equal(r.rateB, 0.06);
  near(r.diff, 0.01, 1e-12);
  near(r.relative, 0.2, 1e-12);
  near(r.z, 3.1016, 1e-3);
  assert.ok(r.pValue < 0.01, `p = ${r.pValue}`);
  assert.equal(r.significant, true);
  // L'intervalle porte sur l'écart, et ne contient pas zéro quand c'est net.
  assert.ok(r.interval.low > 0, `IC = [${r.interval.low}, ${r.interval.high}]`);
  near((r.interval.low + r.interval.high) / 2, r.diff, 1e-12);
});

test('comparaison — le bruit reste du bruit', () => {
  const r = compare({
    a: { visitors: 200, conversions: 20 },
    b: { visitors: 200, conversions: 24 },
  });
  assert.equal(r.significant, false);
  assert.ok(r.pValue > 0.4, `p = ${r.pValue}`);
  assert.ok(r.interval.low < 0 && r.interval.high > 0, 'l’intervalle doit contenir zéro');
});

test('comparaison — refus francs sur les entrées impossibles', () => {
  assert.equal(compare({ a: { visitors: 0, conversions: 0 }, b: { visitors: 10, conversions: 1 } }).reason, 'emptyGroup');
  assert.equal(compare({ a: { visitors: 10, conversions: 11 }, b: { visitors: 10, conversions: 1 } }).reason, 'moreThanVisitors');
  assert.equal(compare({ a: { visitors: 10.5, conversions: 1 }, b: { visitors: 10, conversions: 1 } }).reason, 'counts');
  assert.equal(compare({ a: { visitors: -1, conversions: 1 }, b: { visitors: 10, conversions: 1 } }).reason, 'counts');
  assert.equal(compare({ a: null, b: null }).reason, 'counts');
  assert.equal(compare({
    a: { visitors: 10, conversions: 1 }, b: { visitors: 10, conversions: 2 }, confidence: 0.42,
  }).reason, 'confidence');
  // Deux groupes identiques : z nul, p égal à un, aucun NaN.
  const flat = compare({ a: { visitors: 100, conversions: 0 }, b: { visitors: 100, conversions: 0 } });
  assert.equal(flat.z, 0);
  assert.equal(flat.pValue, 1);
  assert.equal(flat.significant, false);
});

test('le niveau de confiance élargit l’intervalle, sans changer p', () => {
  const args = { a: { visitors: 5000, conversions: 250 }, b: { visitors: 5000, conversions: 285 } };
  const c95 = compare({ ...args, confidence: 0.95 });
  const c99 = compare({ ...args, confidence: 0.99 });
  assert.ok(c99.interval.margin > c95.interval.margin);
  near(c95.pValue, c99.pValue, 1e-15);
  assert.deepEqual(CONFIDENCE_LEVELS, [0.9, 0.95, 0.99]);
});

test('effectif nécessaire — le calcul qu’on oublie de faire avant', () => {
  // Base 5 %, détecter un point de pourcentage, puissance 80 %, α = 5 %.
  const s = sampleSize({ baseline: 0.05, mde: 0.01, power: 0.8, confidence: 0.95 });
  assert.equal(s.ok, true);
  assert.ok(s.perVariant > 7500 && s.perVariant < 8500, `n = ${s.perVariant}`);
  assert.equal(s.total, s.perVariant * 2);
  near(s.relativeMde, 0.2, 1e-12);
  // Un écart deux fois plus petit demande environ quatre fois plus de monde.
  const half = sampleSize({ baseline: 0.05, mde: 0.005 });
  assert.ok(half.perVariant / s.perVariant > 3.5 && half.perVariant / s.perVariant < 4.5);

  assert.equal(sampleSize({ baseline: 0, mde: 0.01 }).reason, 'baseline');
  assert.equal(sampleSize({ baseline: 0.05, mde: 0 }).reason, 'mde');
  assert.equal(sampleSize({ baseline: 0.99, mde: 0.02 }).reason, 'mde');
  assert.equal(sampleSize({ baseline: 0.05, mde: 0.01, power: 1 }).reason, 'power');

  assert.equal(durationDays(16_000, 800), 20);
  assert.equal(durationDays(16_000, 0), null);
  assert.equal(durationDays(NaN, 800), null);
});
