/* Décibels. Le test qui résume l'outil tient en une ligne : deux sources à
   60 dB font 63 dB, pas 120. Le reste vérifie les références des échelles, qui
   sont la seule partie où une constante fausse passe inaperçue. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  sumLevels, averageLevels, subtractLevels, distanceAttenuation,
  powerRatio, voltageRatio, fromDb, convertScale, LANDMARKS, SCALES,
  DBU_REF_VOLTS,
} from '../public/js/lib/decibels.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);

test('deux sources à 60 dB font 63 dB, et c’est tout l’outil', () => {
  const r = sumLevels([60, 60]);
  assert.equal(r.ok, true);
  near(r.level, 63.0103, 1e-4);
  near(r.gainOverLoudest, 3.0103, 1e-4);
  assert.equal(r.loudest, 60);
  // Dix sources identiques : exactement 10 dB de plus.
  near(sumLevels(Array(10).fill(70)).level, 80, 1e-9);
  // Une source 20 dB sous l'autre n'ajoute presque rien.
  near(sumLevels([80, 60]).gainOverLoudest, 0.0432, 1e-4);
});

test('moyenne énergétique : ce n’est pas la moyenne arithmétique', () => {
  const r = averageLevels([60, 80]);
  // La moyenne arithmétique dirait 70 ; l'énergie dit 77.
  near(r.level, 77.0329, 1e-3);
  assert.equal(r.count, 2);
  near(averageLevels([70, 70, 70]).level, 70, 1e-9);
});

test('soustraction d’un bruit de fond, et l’aveu quand la mesure ne dit plus rien', () => {
  const r = subtractLevels({ total: 63.0103, background: 60 });
  near(r.level, 60, 1e-3);
  assert.equal(r.unreliable, false);
  const tight = subtractLevels({ total: 61, background: 60 });
  assert.equal(tight.unreliable, true);
  assert.equal(subtractLevels({ total: 60, background: 60 }).reason, 'backgroundLouder');
  assert.equal(subtractLevels({ total: 50, background: 60 }).reason, 'backgroundLouder');
  assert.equal(subtractLevels({ total: NaN, background: 60 }).reason, 'range');
});

test('champ libre : 6 dB par doublement de distance', () => {
  const r = distanceAttenuation({ level: 90, from: 1, to: 2 });
  near(r.attenuation, 6.0206, 1e-4);
  near(r.level, 83.9794, 1e-4);
  assert.equal(r.doublings, 1);
  near(distanceAttenuation({ level: 90, from: 1, to: 10 }).attenuation, 20, 1e-9);
  // Se rapprocher fait gagner du niveau : l'atténuation est signée.
  assert.ok(distanceAttenuation({ level: 90, from: 10, to: 1 }).level > 90);
  assert.equal(distanceAttenuation({ level: 90, from: 0, to: 1 }).reason, 'distance');
  assert.equal(distanceAttenuation({ level: 90, from: 1, to: -2 }).reason, 'distance');
});

test('rapports de puissances et de tensions : 10 log ou 20 log', () => {
  near(powerRatio(1, 2).db, 3.0103, 1e-4);
  near(voltageRatio(1, 2).db, 6.0206, 1e-4);
  near(powerRatio(1, 100).db, 20, 1e-9);
  near(voltageRatio(1, 10).db, 20, 1e-9);
  assert.equal(powerRatio(0, 2).reason, 'positive');
  assert.equal(voltageRatio(1, -2).reason, 'positive');
  const f = fromDb(6.0206);
  near(f.amplitude, 2, 1e-4);
  near(f.power, 4, 1e-3);
  assert.equal(fromDb(NaN).ok, false);
});

test('les échelles à référence se convertissent, et reviennent', () => {
  // 0 dBu ≈ 0,7746 V ≈ −2,218 dBV.
  near(DBU_REF_VOLTS, 0.7745967, 1e-6);
  near(convertScale({ value: 0, from: 'dBu', to: 'dBV' }).value, -2.2185, 1e-4);
  near(convertScale({ value: 0, from: 'dBV', to: 'dBu' }).value, 2.2185, 1e-4);
  // Sur 600 Ω, 0 dBu vaut exactement 0 dBm — c'est d'où vient la référence.
  near(convertScale({ value: 0, from: 'dBu', to: 'dBm', impedance: 600 }).value, 0, 1e-9);
  // La réserve numérique relie le dBFS aux échelles analogiques.
  near(convertScale({ value: -18, from: 'dBFS', to: 'dBu', headroomDbu: 18 }).value, 0, 1e-9);
  // Aller-retour : on retrouve la valeur de départ.
  for (const from of SCALES) {
    for (const to of SCALES) {
      const there = convertScale({ value: 4, from, to });
      const back = convertScale({ value: there.value, from: to, to: from });
      near(back.value, 4, 1e-9);
    }
  }
  assert.equal(convertScale({ value: 0, from: 'dBx', to: 'dBu' }).reason, 'scale');
  assert.equal(convertScale({ value: 0, from: 'dBm', to: 'dBu', impedance: 0 }).reason, 'impedance');
  assert.equal(convertScale({ value: 1e9, from: 'dBu', to: 'dBV' }).reason, 'range');
});

test('bornes de liste et repères', () => {
  assert.equal(sumLevels([]).reason, 'levels');
  assert.equal(sumLevels(Array(65).fill(60)).reason, 'levels');
  assert.equal(sumLevels([60, 'x']).reason, 'range');
  assert.equal(sumLevels([60, 1e6]).reason, 'range');
  assert.equal(sumLevels('60').reason, 'levels');
  // Les repères sont des identifiants, jamais du texte figé.
  assert.ok(LANDMARKS.every((l) => typeof l.id === 'string' && Number.isFinite(l.level)));
  assert.ok(LANDMARKS.every((l, i, all) => i === 0 || l.level > all[i - 1].level), 'repères non ordonnés');
});
