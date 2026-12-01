/* Calculateur de câble : tension et intensité selon la section et la longueur.

   Le chiffre de référence est celui qu'on connaît par cœur : 30 m de 2,5 mm²
   cuivre sous 16 A en monophasé 230 V, c'est 6,6 V de chute, 2,9 %. Tout le
   reste s'en déduit et se vérifie contre lui : la tension à l'arrivée, les
   pertes, le courant maximal sous la chute admise, la longueur maximale, et
   le triphasé qui divise la chute par 2 ÷ √3. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  cable, sectionTable, currentFromPower, ampacityOf, loopFactor,
  AMPACITY, SECTIONS, SYSTEMS, LOADS, RESISTIVITY,
} from '../public/js/lib/cable.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);

const ref = { length: 30, section: 2.5, voltage: 230, current: 16, maxPercent: 3 };

test('monophasé 230 V : le cas de référence, dans toutes ses lectures', () => {
  const r = cable(ref);
  assert.equal(r.ok, true);
  close(r.conductor, RESISTIVITY.copper * 30 / 2.5);
  close(r.loop, 2 * r.conductor);
  close(r.drop, 2 * 0.01724 * 30 * 16 / 2.5);          // 6,62 V
  close(r.percent, r.drop / 230 * 100);                 // 2,88 %
  close(r.arrival, 230 - r.drop);
  close(r.loss, r.drop * 16);                           // 105,9 W dans le câble
  close(r.efficiency, r.arrival / 230 * 100);
  close(r.maxCurrent, 230 * 0.03 / r.loop);             // 16,7 A sous 3 %
  close(r.maxLength, 230 * 0.03 * 2.5 / (2 * 0.01724 * 16));
  assert.equal(r.ampacity, 27);
  assert.match(r.formula, /ΔU = 2 × 0\.01724 × 30 ÷ 2\.5 × 16 = /);
  assert.match(r.formula, /I max = /);
});

test('la longueur et le courant maximaux referment la boucle', () => {
  const r = cable(ref);
  // À la longueur maximale, la chute est exactement la chute admise.
  close(cable({ ...ref, length: r.maxLength }).percent, 3);
  // Au courant maximal aussi.
  close(cable({ ...ref, current: r.maxCurrent }).percent, 3);
});

test('continu, monophasé, triphasé : les facteurs 2, 2 et √3', () => {
  assert.equal(loopFactor('dc'), 2);
  assert.equal(loopFactor('single'), 2);
  close(loopFactor('three'), Math.sqrt(3));
  assert.equal(loopFactor('__proto__'), null);
  assert.equal(loopFactor(''), null);

  const single = cable(ref);
  const dc = cable({ ...ref, system: 'dc' });
  const three = cable({ ...ref, voltage: 400, system: 'three' });
  close(dc.drop, single.drop);
  close(three.drop / single.drop, Math.sqrt(3) / 2);
  assert.deepEqual(SYSTEMS, ['dc', 'single', 'three']);
  assert.deepEqual(LOADS, ['current', 'power']);
});

test('cuivre et aluminium, et un matériau qui ne passe pas', () => {
  const cu = cable(ref);
  const al = cable({ ...ref, material: 'aluminium' });
  close(al.drop / cu.drop, RESISTIVITY.aluminium / RESISTIVITY.copper);
  assert.equal(cable({ ...ref, material: 'gold' }).reason, 'material');
  assert.equal(cable({ ...ref, material: '__proto__' }).reason, 'material');
  assert.equal(cable({ ...ref, material: 'constructor' }).reason, 'material');
  assert.equal(cable({ ...ref, material: 42 }).reason, 'material');
});

test('un courant nul : pas de chute, pas de longueur maximale, et rien qui explose', () => {
  const r = cable({ ...ref, current: 0 });
  assert.equal(r.ok, true);
  close(r.drop, 0);
  close(r.arrival, 230);
  close(r.efficiency, 100);
  assert.equal(r.maxLength, null);
  assert.equal('maxLength' in r, true);
  assert.ok(Number.isFinite(r.maxCurrent));
});

test('les refus nommés', () => {
  assert.equal(cable({ ...ref, system: 'split' }).reason, 'system');
  assert.equal(cable({ ...ref, length: Number.NaN }).reason, 'missing');
  assert.equal(cable({ ...ref, maxPercent: undefined }).reason, 'missing');
  assert.equal(cable({ ...ref, length: 0 }).reason, 'nonPositive');
  assert.equal(cable({ ...ref, section: -1 }).reason, 'nonPositive');
  assert.equal(cable({ ...ref, voltage: 0 }).reason, 'nonPositive');
  assert.equal(cable({ ...ref, maxPercent: 0 }).reason, 'nonPositive');
  assert.equal(cable({ ...ref, current: -1 }).reason, 'negative');
  assert.equal(cable({ ...ref, section: 1e-300 }).reason, 'unrepresentable');
});

test('depuis la puissance : P ÷ U, et P ÷ (√3 × U) en triphasé', () => {
  close(currentFromPower({ power: 2300, voltage: 230 }).current, 10);
  close(currentFromPower({ power: 2300, voltage: 230, system: 'dc' }).current, 10);
  close(currentFromPower({ power: 6928.2, voltage: 400, system: 'three' }).current, 6928.2 / (Math.sqrt(3) * 400));
  assert.equal(currentFromPower({ power: 100, voltage: 0 }).reason, 'nonPositive');
  assert.equal(currentFromPower({ power: -100, voltage: 230 }).reason, 'negative');
  assert.equal(currentFromPower({ power: Number.NaN, voltage: 230 }).reason, 'missing');
  assert.equal(currentFromPower({ power: 100, voltage: 230, system: 'toString' }).reason, 'system');
});

test('intensité admissible : la table de la CEI 60364-5-52, pose C, et ses trous', () => {
  assert.equal(ampacityOf('copper', 2.5), 27);
  assert.equal(ampacityOf('copper', 1.5), 19.5);
  assert.equal(ampacityOf('copper', 120), 299);
  assert.equal(ampacityOf('aluminium', 16), 66);
  assert.equal(ampacityOf('aluminium', 2.5), null);      // pas dans la table
  assert.equal(ampacityOf('copper', 0.75), null);
  assert.equal(ampacityOf('copper', 3), null);           // pas une section normalisée
  assert.equal(ampacityOf('copper', Number.NaN), null);
  assert.equal(ampacityOf('__proto__', 2.5), null);
  assert.equal(ampacityOf('copper', 'constructor'), null);
  assert.equal(ampacityOf('copper', '__proto__'), null);
  // Chaque section normalisée a une entrée dans chaque table, et la table
  // croît avec la section : un chiffre recopié de travers se verrait.
  for (const material of Object.keys(AMPACITY)) {
    let previous = 0;
    for (const s of SECTIONS) {
      assert.ok(Object.hasOwn(AMPACITY[material], String(s)), `${material} ${s} mm² absent`);
      const a = ampacityOf(material, s);
      if (a === null) continue;
      assert.ok(a > previous, `${material} ${s} mm² : ${a} A ne croît pas`);
      previous = a;
    }
  }
});

test('le tableau par section : une ligne par section normalisée, cohérente avec le calcul unitaire', () => {
  const rows = sectionTable(ref);
  assert.equal(rows.length, SECTIONS.length);
  assert.deepEqual(rows.map((r) => r.section), SECTIONS);
  for (const row of rows) {
    assert.equal(row.ok, true);
    const unit = cable({ ...ref, section: row.section });
    close(row.drop, unit.drop);
    close(row.maxCurrent, unit.maxCurrent);
    assert.equal(row.ampacity, unit.ampacity);
    assert.equal(row.withinDrop, unit.percent <= 3);
    assert.equal(row.withinAmpacity, unit.ampacity === null ? null : 16 <= unit.ampacity);
  }
  // 2,5 mm² tient sous 3 % (2,88 %), 1,5 mm² non.
  assert.equal(rows.find((r) => r.section === 1.5).withinDrop, false);
  assert.equal(rows.find((r) => r.section === 2.5).withinDrop, true);
  // 0,75 mm² n'a pas d'intensité admissible dans la table : « inconnu », pas « faux ».
  assert.equal(rows.find((r) => r.section === 0.75).withinAmpacity, null);
  // Un refus se propage ligne à ligne, sans exception.
  const bad = sectionTable({ ...ref, length: 0 });
  assert.ok(bad.every((r) => r.ok === false && r.reason === 'nonPositive'));
});
