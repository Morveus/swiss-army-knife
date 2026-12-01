/* Cercle et arc. Le test central est celui de l'atelier : corde et flèche
   mesurées au mètre ruban, rayon retrouvé. Le reste vérifie que le solveur
   générique rend bien les mêmes nombres que les formules fermées, et qu'il
   avoue les deux solutions quand il y en a deux. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  solveCircle, expand, radiusFromChordSagitta, chordSagittaFormula, QUANTITIES,
} from '../public/js/lib/circle.js';

const near = (a, b, eps = 1e-7) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);

test('le cas de l’atelier : corde et flèche donnent le rayon', () => {
  // Corde 120, flèche 20 : r = (120²/4 + 20²) / (2 × 20) = 100.
  assert.equal(radiusFromChordSagitta(120, 20), 100);
  const r = solveCircle({ chord: 120, sagitta: 20 });
  assert.equal(r.ok, true);
  assert.equal(r.solutions.length, 1);
  near(r.solutions[0].radius, 100, 1e-6);
  near(r.solutions[0].chord, 120, 1e-6);
  near(r.solutions[0].sagitta, 20, 1e-6);
  // Un demi-cercle : flèche égale au rayon, angle plat.
  near(radiusFromChordSagitta(200, 100), 100);
  assert.equal(radiusFromChordSagitta(0, 20), null);
  assert.equal(radiusFromChordSagitta(120, -1), null);
  assert.match(chordSagittaFormula(120, 20), /= 100$/);
  assert.equal(chordSagittaFormula(0, 0), '');
});

test('rayon et angle : toutes les grandeurs tombent', () => {
  const r = solveCircle({ radius: 10, angle: 90 });
  const s = r.solutions[0];
  near(s.arc, 10 * Math.PI / 2);
  near(s.chord, 10 * Math.SQRT2);
  near(s.sagitta, 10 * (1 - Math.cos(Math.PI / 4)));
  near(s.sectorArea, Math.PI * 100 / 4);
  near(s.segmentArea, 100 * (Math.PI / 2 - 1) / 2);
  near(s.area, Math.PI * 100);
  near(s.circumference, 2 * Math.PI * 10);
  near(s.diameter, 20);
});

test('le diamètre et la circonférence valent le rayon', () => {
  near(solveCircle({ diameter: 20, angle: 90 }).solutions[0].radius, 10);
  near(solveCircle({ circumference: 2 * Math.PI * 10, angle: 90 }).solutions[0].radius, 10, 1e-6);
  // Deux grandeurs de la même famille ne disent rien de l'angle.
  assert.equal(solveCircle({ radius: 10, diameter: 20 }).reason, 'sameFamily');
});

test('une corde connue avec son rayon a deux arcs, et l’outil les rend tous les deux', () => {
  const r = solveCircle({ radius: 10, chord: 10 });
  assert.equal(r.ok, true);
  assert.equal(r.solutions.length, 2);
  const angles = r.solutions.map((s) => s.angle).sort((a, b) => a - b);
  near(angles[0], 60, 1e-4);
  near(angles[1], 300, 1e-4);
  for (const s of r.solutions) near(s.chord, 10, 1e-6);
});

test('le solveur générique retrouve les formules fermées', () => {
  // Un cercle de référence, décrit par n'importe quelle paire.
  const ref = expand(7, 1.1);
  const pairs = [
    ['arc', 'chord'], ['arc', 'sagitta'], ['chord', 'sectorArea'],
    ['sagitta', 'segmentArea'], ['arc', 'sectorArea'], ['radius', 'arc'],
    ['angle', 'segmentArea'], ['circumference', 'chord'],
  ];
  for (const [k1, k2] of pairs) {
    const known = { [k1]: k1 === 'angle' ? ref.angle : ref[k1], [k2]: k2 === 'angle' ? ref.angle : ref[k2] };
    const r = solveCircle(known);
    assert.equal(r.ok, true, `${k1} + ${k2}`);
    const found = r.solutions.some((s) => Math.abs(s.radius - 7) < 1e-4 && Math.abs(s.angleRad - 1.1) < 1e-4);
    assert.ok(found, `${k1} + ${k2} : ${JSON.stringify(r.solutions.map((s) => [s.radius, s.angleRad]))}`);
  }
});

test('entrées hostiles et incomplètes : refus motivés, jamais un NaN', () => {
  assert.equal(solveCircle({ radius: 10 }).reason, 'needTwo');
  assert.equal(solveCircle({}).reason, 'needTwo');
  assert.equal(solveCircle(null).reason, 'needTwo');
  assert.equal(solveCircle({ radius: 10, angle: 90, chord: 3 }).reason, 'tooMany');
  assert.equal(solveCircle({ radius: -1, angle: 90 }).reason, 'positive');
  assert.equal(solveCircle({ radius: 10, angle: 400 }).reason, 'angleRange');
  // Les clés inconnues ne comptent pas, et rien n'est recopié depuis l'entrée.
  assert.equal(solveCircle({ radius: 10, __proto__: 3, constructor: 4 }).reason, 'needTwo');
  const injected = solveCircle({ radius: 10, angle: 90, evil: 'x' });
  assert.equal(injected.ok, true);
  assert.ok(!('evil' in injected.solutions[0]));
  // Une corde plus longue que le diamètre n'existe pas : aucune solution.
  assert.equal(solveCircle({ radius: 10, chord: 30 }).ok, false);
  for (const s of solveCircle({ radius: 10, angle: 90 }).solutions) {
    for (const v of Object.values(s)) assert.ok(Number.isFinite(v), `valeur non finie : ${v}`);
  }
  assert.equal(QUANTITIES.length, 9);
});
