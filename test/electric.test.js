/* Loi d'Ohm, chute de tension et consommation.

   Les six couples du triangle `U · I · R · P` sont tous couverts : c'est
   précisément le tableau qu'on ne retient jamais, donc c'est celui qu'il faut
   vérifier en entier. Les repères de section restent des ordres de grandeur,
   ce que le code dit en ne rendant qu'une section calculée et la valeur
   normalisée au-dessus, jamais un verdict. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ohm, voltageDrop, minimumSection, consumption,
  RESISTIVITY, SECTIONS, DAYS_PER_MONTH, DAYS_PER_YEAR,
} from '../public/js/lib/electric.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);
const none = { U: null, I: null, R: null, P: null };

test('Ohm — les six couples rendent les quatre grandeurs', () => {
  const ui = ohm({ ...none, U: 12, I: 2 });
  close(ui.R, 6); close(ui.P, 24);

  const ur = ohm({ ...none, U: 12, R: 6 });
  close(ur.I, 2); close(ur.P, 24);

  const up = ohm({ ...none, U: 12, P: 24 });
  close(up.I, 2); close(up.R, 6);

  const ir = ohm({ ...none, I: 2, R: 6 });
  close(ir.U, 12); close(ir.P, 24);

  const ip = ohm({ ...none, I: 2, P: 24 });
  close(ip.U, 12); close(ip.R, 6);

  const pr = ohm({ ...none, P: 24, R: 6 });
  close(pr.U, 12); close(pr.I, 2);
});

test('Ohm — deux valeurs, pas une, pas trois, et les divisions par zéro', () => {
  assert.equal(ohm({ ...none, U: 12 }).reason, 'missing');
  assert.equal(ohm({ ...none, U: 12, I: 2, R: 6 }).reason, 'tooMany');
  assert.equal(ohm({ ...none, U: 12, I: 0 }).reason, 'zeroCurrent');
  assert.equal(ohm({ ...none, U: 12, R: 0 }).reason, 'zeroResistance');
  assert.equal(ohm({ ...none, U: 0, P: 24 }).reason, 'zeroVoltage');
  assert.equal(ohm({ ...none, I: 0, P: 24 }).reason, 'zeroCurrent');
  assert.equal(ohm({ ...none, P: 24, R: 0 }).reason, 'zeroResistance');
  assert.equal(ohm({ ...none, U: -12, I: 2 }).reason, 'negative');
  assert.equal(ohm({ ...none, U: Number.NaN, I: 2 }).reason, 'missing');
});

test('chute de tension — monophasé, triphasé, cuivre et aluminium', () => {
  // 2 × 0,01724 × 30 × 16 ÷ 2,5 = 6,62 V sur 230 V, soit 2,88 %.
  const r = voltageDrop({ length: 30, section: 2.5, current: 16, voltage: 230 });
  close(r.drop, 2 * RESISTIVITY.copper * 30 * 16 / 2.5, 1e-9);
  close(r.percent, r.drop / 230 * 100, 1e-9);

  const three = voltageDrop({ length: 30, section: 2.5, current: 16, voltage: 400, phases: 'three' });
  close(three.drop / r.drop, Math.sqrt(3) / 2, 1e-9);

  const alu = voltageDrop({ length: 30, section: 2.5, current: 16, voltage: 230, material: 'aluminium' });
  assert.ok(alu.drop > r.drop, 'l’aluminium chute plus que le cuivre');

  assert.equal(voltageDrop({ length: 30, section: 0, current: 16, voltage: 230 }).reason, 'nonPositive');
  assert.equal(voltageDrop({ length: 30, section: 2.5, current: 16, voltage: 230, material: '__proto__' }).reason, 'material');
  assert.equal(voltageDrop({ length: 30, section: 2.5, current: 16, voltage: 230, phases: 'constructor' }).reason, 'phases');
  assert.equal(voltageDrop({ length: 30, section: 2.5, current: -1, voltage: 230 }).reason, 'negative');
});

test('section minimale — la section calculée, puis la normalisée au-dessus', () => {
  const r = minimumSection({ length: 30, current: 16, voltage: 230, maxPercent: 3 });
  close(r.maxDrop, 6.9);
  close(r.section, 2 * RESISTIVITY.copper * 30 * 16 / 6.9, 1e-9);
  assert.ok(SECTIONS.includes(r.standard));
  assert.ok(r.standard >= r.section);
  assert.equal(r.standard, 2.5);

  // Un cas volontairement démesuré : au-delà de la plus grosse section
  // proposée, on ne rend rien plutôt que d'inventer un câble.
  const huge = minimumSection({ length: 500, current: 200, voltage: 230, maxPercent: 1 });
  assert.equal(huge.standard, null);

  assert.equal(minimumSection({ length: 30, current: 0, voltage: 230, maxPercent: 3 }).reason, 'nonPositive');
  assert.equal(minimumSection({ length: 30, current: 16, voltage: 230, maxPercent: 0 }).reason, 'nonPositive');
});

test('consommation — jour, mois, année, et le coût qui va avec', () => {
  const r = consumption({ power: 100, hoursPerDay: 24, price: 0.2 });
  close(r.dailyKwh, 2.4);
  close(r.dailyCost, 0.48);
  close(r.monthlyKwh, 2.4 * DAYS_PER_MONTH);
  close(r.yearlyKwh, 2.4 * DAYS_PER_YEAR);
  close(r.yearlyCost, 2.4 * DAYS_PER_YEAR * 0.2);

  assert.equal(consumption({ power: 100, hoursPerDay: 25, price: 0.2 }).reason, 'hours');
  assert.equal(consumption({ power: 100, hoursPerDay: -1, price: 0.2 }).reason, 'hours');
  assert.equal(consumption({ power: -100, hoursPerDay: 1, price: 0.2 }).reason, 'negative');
  assert.equal(consumption({ power: 100, hoursPerDay: 1, price: Number.NaN }).reason, 'missing');

  // Un appareil éteint coûte zéro, et ce n'est pas une erreur.
  const off = consumption({ power: 0, hoursPerDay: 24, price: 0.2 });
  assert.ok(off.ok);
  close(off.yearlyCost, 0);
});
