/* Escalier et formule de Blondel. Ce qui se vérifie ici n'est pas la division
   — c'est le classement des répartitions, et la distinction entre ce qui est
   inconfortable et ce qui ne se monte pas. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  stairSolutions, grade, blondelFormula, riseFormula,
  BLONDEL_IDEAL, MAX_STEPS,
} from '../public/js/lib/stairs.js';

test('Blondel — la volée idéale sort en tête', () => {
  const r = stairSolutions({ totalRise: 280 });
  assert.equal(r.ok, true);
  assert.equal(r.best.grade, 'comfort');
  // 280 cm en 16 marches : 17,5 cm de hauteur, 28 cm de giron, 2h + g = 63.
  assert.equal(r.best.steps, 16);
  assert.equal(r.best.rise, 17.5);
  assert.equal(r.best.going, 28);
  assert.equal(r.best.blondel, BLONDEL_IDEAL);
});

test('le recul disponible impose le giron, et le confort s’en ressent', () => {
  // 280 cm à franchir mais seulement 300 cm de recul : les girons rétrécissent.
  const r = stairSolutions({ totalRise: 280, run: 300 });
  assert.equal(r.ok, true);
  const s16 = r.solutions.find((x) => x.steps === 16);
  assert.equal(s16.treads, 15);
  assert.equal(s16.going, 20);
  assert.equal(s16.totalRun, 300);
  assert.ok(s16.angle > 40 && s16.angle < 42);
  // 2 × 17,5 + 20 = 55 : hors Blondel, donc inconfortable, mais franchissable.
  assert.equal(s16.blondel, 55);
  assert.equal(s16.grade, 'uncomfortable');
});

test('grade — l’échelle est distinguée de l’escalier pénible', () => {
  assert.equal(grade({ rise: 17.5, going: 28, angle: 32 }), 'comfort');
  assert.equal(grade({ rise: 17.5, going: 20, angle: 41 }), 'uncomfortable');
  assert.equal(grade({ rise: 24, going: 18, angle: 53 }), 'impassable');   // marche trop haute
  assert.equal(grade({ rise: 18, going: 12, angle: 56 }), 'impassable');   // giron trop court
  assert.equal(grade({ rise: NaN, going: 28, angle: 30 }), 'impassable');
});

test('les répartitions sont classées : confortable, puis inconfortable, puis infranchissable', () => {
  const { solutions } = stairSolutions({ totalRise: 280, run: 240 });
  const order = solutions.map((s) => s.grade);
  const rank = { comfort: 0, uncomfortable: 1, impassable: 2 };
  for (let i = 1; i < order.length; i++) {
    assert.ok(rank[order[i]] >= rank[order[i - 1]], `classement rompu à l’indice ${i}`);
  }
  assert.ok(solutions.length > 0 && solutions.length <= MAX_STEPS);
});

test('échappée : donnée par la trémie, sinon retournée en trémie nécessaire', () => {
  const r = stairSolutions({ totalRise: 280, tremie: 250, floorThickness: 25 });
  const s = r.solutions.find((x) => x.steps === 16);
  // (250 / 28) × 17,5 − 25 = 131,25 cm : trémie beaucoup trop courte.
  assert.equal(s.headroom, 131.25);
  const free = stairSolutions({ totalRise: 280, floorThickness: 25 }).solutions.find((x) => x.steps === 16);
  assert.equal(free.headroom, null);
  // 28 × (190 + 25) / 17,5 = 344 cm de trémie pour 1,90 m d'échappée.
  assert.equal(free.tremieNeeded, 344);
});

test('entrées hostiles : refus franc, jamais un NaN qui s’échappe', () => {
  for (const bad of [
    { totalRise: 0 }, { totalRise: -3 }, { totalRise: 1e9 },
    { totalRise: NaN }, { totalRise: Infinity },
  ]) {
    const r = stairSolutions(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.equal(r.reason, 'rise');
    assert.deepEqual(r.solutions, []);
  }
  assert.equal(stairSolutions({ totalRise: 280, run: -1 }).reason, 'run');
  assert.equal(stairSolutions({ totalRise: 280, tremie: 1e9 }).reason, 'tremie');
  // Aucune solution ne porte de NaN, quelle que soit la donnée acceptée.
  for (const s of stairSolutions({ totalRise: 12, run: 1 }).solutions) {
    for (const v of Object.values(s)) {
      assert.ok(typeof v !== 'number' || Number.isFinite(v), `valeur non finie : ${JSON.stringify(s)}`);
    }
  }
});

test('les formules citent les nombres réellement employés', () => {
  const r = stairSolutions({ totalRise: 280 });
  assert.equal(blondelFormula(r.best), '2 × 17.5 + 28 = 63 cm');
  assert.equal(riseFormula(280, r.best), '280 ÷ 16 = 17.5 cm');
});
