/* Théorème de Bayes. Le calcul est court ; ce qui compte est que le tableau de
   contingence dise exactement la même chose que la valeur prédictive, sur une
   population entière, sans que les arrondis fassent perdre une personne. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  bayes, bayesFormula, naturalFrequencies, PRESETS, DEFAULT_POPULATION,
} from '../public/js/lib/bayes.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);

test('le résultat qui surprend : test à 99 %, maladie à 1 pour 1000', () => {
  const r = bayes({ prevalence: 0.001, sensitivity: 0.99, specificity: 0.99 });
  assert.equal(r.ok, true);
  // 0,001 × 0,99 / (0,001 × 0,99 + 0,999 × 0,01) = 9,02 %
  near(r.ppv, 0.00099 / (0.00099 + 0.00999));
  assert.ok(r.ppv > 0.09 && r.ppv < 0.091, `VPP = ${r.ppv}`);
  assert.ok(r.npv > 0.9999);
  near(r.falsePositiveRate, 0.01);
  near(r.falseNegativeRate, 0.01);
});

test('le tableau de contingence dit la même chose, en effectifs', () => {
  const r = bayes({ prevalence: 0.001, sensitivity: 0.99, specificity: 0.99 });
  const tt = r.table;
  assert.equal(r.population, DEFAULT_POPULATION);
  near(tt.affected, 10);
  near(tt.truePositives, 9.9);
  near(tt.falsePositives, 99.9);
  near(tt.truePositives + tt.falseNegatives + tt.trueNegatives + tt.falsePositives, 10_000);
  // « Un positif sur onze est un vrai positif » : la même chose, en clair.
  near(r.oneIn, (9.9 + 99.9) / 9.9);
});

test('les préréglages pédagogiques sont valides et donnent une VPP faible', () => {
  for (const p of PRESETS) {
    const r = bayes(p);
    assert.equal(r.ok, true, p.id);
    assert.ok(r.ppv >= 0 && r.ppv <= 1, p.id);
  }
  assert.ok(bayes(PRESETS[1]).ppv < 0.01, 'l’alarme de sécurité doit surprendre');
});

test('bornes : hors [0, 1] est refusé, la population est ramenée dans son domaine', () => {
  for (const bad of [
    { prevalence: -0.1, sensitivity: 0.9, specificity: 0.9 },
    { prevalence: 1.2, sensitivity: 0.9, specificity: 0.9 },
    { prevalence: 0.1, sensitivity: NaN, specificity: 0.9 },
    { prevalence: 0.1, sensitivity: 0.9, specificity: '0.9' },
  ]) {
    assert.equal(bayes(bad).ok, false, JSON.stringify(bad));
  }
  assert.equal(bayes({ prevalence: 0.1, sensitivity: 0.9, specificity: 0.9, population: 1 }).population, 100);
  assert.equal(bayes({ prevalence: 0.1, sensitivity: 0.9, specificity: 0.9, population: 1e12 }).population, 1e8);
  assert.equal(bayes({ prevalence: 0.1, sensitivity: 0.9, specificity: 0.9, population: NaN }).population, DEFAULT_POPULATION);
});

test('cas dégénérés : aucun positif possible, aucun négatif possible', () => {
  const never = bayes({ prevalence: 0, sensitivity: 1, specificity: 1 });
  assert.equal(never.ok, true);
  assert.equal(never.ppv, null);            // aucun positif : la question ne se pose pas
  assert.equal(never.npv, 1);

  const always = bayes({ prevalence: 1, sensitivity: 1, specificity: 1 });
  assert.equal(always.ppv, 1);
  assert.equal(always.npv, null);
});

test('la visualisation en fréquences distribue exactement la population', () => {
  const r = bayes({ prevalence: 0.001, sensitivity: 0.99, specificity: 0.99 });
  for (const cells of [100, 400, 2500]) {
    const cellsOut = naturalFrequencies(r, cells);
    assert.equal(cellsOut.reduce((a, b) => a + b.count, 0), cells, `total pour ${cells}`);
    assert.deepEqual(cellsOut.map((c) => c.key),
      ['truePositives', 'falsePositives', 'falseNegatives', 'trueNegatives']);
  }
  // Le nombre de cases est plafonné, quoi qu'on demande.
  assert.equal(naturalFrequencies(r, 1e9).reduce((a, b) => a + b.count, 0), 2500);
  assert.deepEqual(naturalFrequencies({ ok: false }), []);
});

test('la formule est écrite avec les nombres réellement employés', () => {
  const r = bayes({ prevalence: 0.5, sensitivity: 0.8, specificity: 0.5 });
  assert.equal(bayesFormula(r, (n) => String(Number(n.toFixed(4)))),
    '(0.5 × 0.8) ÷ (0.5 × 0.8 + 0.5 × 0.5) = 0.6154');
});
