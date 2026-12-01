/* Comparateur de prix au kilo. Ce qui se vérifie ici est la remise : c'est
   elle qui rend la comparaison mentale impossible en rayon, donc c'est elle
   qui doit être juste. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyDeal, normalize, comparePrices, unitPriceFormula, UNITS, DEALS, MAX_ITEMS,
} from '../public/js/lib/priceunit.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);

test('les remises, défaites', () => {
  assert.deepEqual(applyDeal({ price: 2, pack: 1, deal: 'none' }), { price: 2, units: 1, saved: 0 });
  assert.deepEqual(applyDeal({ price: 2, pack: 1, deal: 'secondHalf' }), { price: 3, units: 2, saved: 1 });
  assert.deepEqual(applyDeal({ price: 2, pack: 1, deal: 'threeForTwo' }), { price: 4, units: 3, saved: 2 });
  assert.deepEqual(applyDeal({ price: 2, pack: 1, deal: 'twoForOne' }), { price: 2, units: 2, saved: 2 });
  assert.deepEqual(applyDeal({ price: 2, pack: 1, deal: 'percent', dealValue: 25 }), { price: 1.5, units: 1, saved: 0.5 });
  // Une remise absurde est ignorée, pas appliquée à l'envers.
  assert.equal(applyDeal({ price: 2, pack: 1, deal: 'percent', dealValue: 150 }).price, 2);
  assert.equal(applyDeal({ price: 2, pack: 1, deal: 'percent', dealValue: -5 }).price, 2);
  assert.equal(applyDeal({ price: -1, pack: 1, deal: 'none' }), null);
  assert.deepEqual(DEALS, ['none', 'secondHalf', 'threeForTwo', 'twoForOne', 'percent']);
});

test('normalisation — une saisie incomplète est ignorée, pas refusée bruyamment', () => {
  assert.equal(normalize(null), null);
  assert.equal(normalize({ price: 2 }), null);
  assert.equal(normalize({ price: 2, quantity: 500, unit: 'kilo' }), null);
  assert.equal(normalize({ price: 0, quantity: 500, unit: 'g' }), null);
  assert.equal(normalize({ price: 2, quantity: -1, unit: 'g' }), null);
  assert.equal(normalize({ price: 1e9, quantity: 1, unit: 'g' }), null);

  const n = normalize({ price: 3.2, quantity: 1.5, unit: 'kg', label: 'Format familial' });
  assert.equal(n.family, 'mass');
  assert.equal(n.baseQuantity, 1500);
  near(n.unitPrice, 3.2 / 1500);
  assert.equal(n.deal, 'none');
  assert.equal(n.pack, 1);

  // `unit` est lu sur une liste blanche : rien ne remonte du prototype.
  assert.equal(normalize({ price: 2, quantity: 1, unit: 'constructor' }), null);
  assert.equal(normalize({ price: 2, quantity: 1, unit: '__proto__' }), null);
  assert.equal(normalize({ price: 2, quantity: 1, unit: 'toString' }), null);
  // Un libellé démesuré est tronqué, jamais gardé entier.
  assert.equal(normalize({ price: 2, quantity: 1, unit: 'g', label: 'x'.repeat(500) }).label.length, 60);
  // Un lot est un entier borné.
  assert.equal(normalize({ price: 2, quantity: 1, unit: 'g', pack: 1e9 }).pack, 1000);
  assert.equal(normalize({ price: 2, quantity: 1, unit: 'g', pack: 0 }).pack, 1);
});

test('le classement : le plus gros format n’est pas toujours le moins cher', () => {
  const r = comparePrices([
    { label: 'Petit', price: 1.2, quantity: 250, unit: 'g' },     // 4,80 €/kg
    { label: 'Moyen', price: 2.1, quantity: 500, unit: 'g' },     // 4,20 €/kg
    { label: 'Grand', price: 4.5, quantity: 1, unit: 'kg' },      // 4,50 €/kg
  ]);
  assert.equal(r.ok, true);
  assert.equal(r.displayUnit, 'kg');
  assert.deepEqual(r.rows.map((x) => x.label), ['Moyen', 'Grand', 'Petit']);
  near(r.rows[0].displayPrice, 4.2);
  assert.equal(r.rows[0].isBest, true);
  near(r.rows[1].excess, 4.5 / 4.2 - 1);
  near(r.rows[2].excess, 4.8 / 4.2 - 1);
  assert.equal(r.best.label, 'Moyen');
  assert.equal(r.mixed, false);
});

test('la remise renverse le classement, ce qui est tout l’intérêt', () => {
  const plain = comparePrices([
    { label: 'A', price: 3, quantity: 500, unit: 'g' },
    { label: 'B', price: 2.6, quantity: 400, unit: 'g' },
  ]);
  assert.equal(plain.best.label, 'A');                            // 6,00 vs 6,50 €/kg

  const withDeal = comparePrices([
    { label: 'A', price: 3, quantity: 500, unit: 'g' },
    { label: 'B', price: 2.6, quantity: 400, unit: 'g', deal: 'threeForTwo' },
  ]);
  // Trois pour deux : 5,20 € pour 1,2 kg, soit 4,33 €/kg.
  assert.equal(withDeal.best.label, 'B');
  near(withDeal.best.displayPrice, 5.2 / 1.2);
});

test('les familles d’unités ne se comparent pas entre elles', () => {
  const r = comparePrices([
    { label: 'Poudre', price: 3, quantity: 500, unit: 'g' },
    { label: 'Sirop', price: 4, quantity: 1, unit: 'l' },
    { label: 'Sachets', price: 2, quantity: 250, unit: 'g' },
  ]);
  assert.equal(r.mixed, true);
  assert.equal(r.family, 'mass');
  const sirop = r.rows.find((x) => x.label === 'Sirop');
  assert.equal(sirop.mismatched, true);
  assert.equal(sirop.excess, null);
  // Les lignes non comparables sont reléguées en fin de classement.
  assert.equal(r.rows[r.rows.length - 1].label, 'Sirop');
});

test('entrées hostiles : liste vide, bornes, et rien qui plante', () => {
  assert.equal(comparePrices([]).reason, 'empty');
  assert.equal(comparePrices('x').reason, 'input');
  assert.equal(comparePrices([{ price: 'x' }, null, 42]).reason, 'empty');
  // Au-delà de la borne, les lignes excédentaires sont laissées de côté.
  const many = comparePrices(Array.from({ length: 100 }, (_, i) => ({
    price: i + 1, quantity: 100, unit: 'g',
  })));
  assert.equal(many.count, MAX_ITEMS);
  // Une entrée qui tente d'injecter une famille inconnue ne passe pas.
  assert.equal(comparePrices([{ price: 1, quantity: 1, unit: 'parsec' }]).reason, 'empty');
  assert.deepEqual(Object.keys(UNITS), ['g', 'kg', 'ml', 'cl', 'l', 'u']);
});

test('la formule cite les nombres réellement employés', () => {
  const r = comparePrices([{ price: 3.2, quantity: 1.5, unit: 'kg' }]);
  const text = unitPriceFormula(r.rows[0], (n) => String(Number(n.toFixed(2))));
  assert.equal(text, '3.2 ÷ 1.5 kg = 2.13 / kg');
  assert.equal(unitPriceFormula(null), '');
});
