/* Intérêts composés et prêt : la capitalisation, la mensualité, la lecture
   inverse, le taux implicite et l'échéancier.

   Le point qui compte, au-delà des formules : l'échéancier doit solder — pas
   un centime de restant dû à la dernière ligne — et la boucle qui le construit
   ne doit jamais dépendre d'une durée saisie sans borne. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  futureValue, growthSeries, loanPayment, loanAmount, loanRate, schedule,
  FREQUENCIES, MAX_PERIODS,
} from '../public/js/lib/finance.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);

test('capitalisation — capital seul, versements seuls, et les deux', () => {
  const lump = futureValue({ principal: 1000, payment: 0, annualRate: 5, years: 10, frequency: 'yearly' });
  assert.ok(lump.ok);
  close(lump.total, 1000 * Math.pow(1.05, 10), 1e-9);
  close(lump.paid, 1000);
  close(lump.interest, lump.total - 1000);

  const payments = futureValue({ principal: 0, payment: 100, annualRate: 0, years: 2, frequency: 'monthly' });
  close(payments.total, 2400);
  close(payments.interest, 0);

  const both = futureValue({ principal: 1000, payment: 100, annualRate: 6, years: 1, frequency: 'monthly' });
  assert.ok(both.total > 2200);
  assert.equal(both.periods, 12);
});

test('capitalisation — refus nommés sur les bornes', () => {
  assert.equal(futureValue({ principal: 1000, payment: 0, annualRate: 5, years: 10, frequency: 'daily' }).reason, 'frequency');
  assert.equal(futureValue({ principal: 1000, payment: 0, annualRate: 5, years: 10, frequency: '__proto__' }).reason, 'frequency');
  assert.equal(futureValue({ principal: -1, payment: 0, annualRate: 5, years: 10, frequency: 'yearly' }).reason, 'nonNegative');
  assert.equal(futureValue({ principal: 1, payment: 0, annualRate: 5, years: 0, frequency: 'yearly' }).reason, 'duration');
  assert.equal(futureValue({ principal: 1, payment: 0, annualRate: 5, years: 200, frequency: 'monthly' }).reason, 'duration');
  assert.equal(futureValue({ principal: 1, payment: 0, annualRate: 5000, years: 10, frequency: 'yearly' }).reason, 'rate');
});

test('capitalisation — la courbe est échantillonnée, jamais illimitée', () => {
  const series = growthSeries({ principal: 0, payment: 100, annualRate: 3, years: 50, frequency: 'monthly' }, 60);
  assert.ok(series.length <= 61, `trop de points : ${series.length}`);
  assert.equal(series[series.length - 1].period, 600);
  assert.ok(series[series.length - 1].balance > series[0].balance);
  assert.deepEqual(growthSeries({ principal: 0, payment: 1, annualRate: 1, years: 1, frequency: 'daily' }), []);
});

test('prêt — la mensualité, et sa lecture inverse', () => {
  const p = loanPayment({ amount: 200000, annualRate: 3, years: 20, frequency: 'monthly' });
  assert.ok(p.ok);
  close(p.payment, 1109.195196, 1e-5);
  assert.equal(p.periods, 240);
  close(p.totalPaid, p.payment * 240);
  close(p.cost, p.totalPaid - 200000);

  // Réversibilité : la mensualité rendue redonne exactement le montant.
  const back = loanAmount({ payment: p.payment, annualRate: 3, years: 20, frequency: 'monthly' });
  close(back.amount, 200000, 1e-6);

  // À taux nul, le prêt est une division.
  const free = loanPayment({ amount: 12000, annualRate: 0, years: 1, frequency: 'monthly' });
  close(free.payment, 1000);
  close(free.cost, 0);
});

test('prêt — le taux implicite d’un triplet montant / mensualité / durée', () => {
  const r = loanRate({ amount: 200000, payment: 1109.195196, years: 20, frequency: 'monthly' });
  assert.ok(r.ok);
  close(r.annual, 3, 1e-4);

  // Une mensualité qui ne rembourse même pas le capital n'a pas de taux.
  assert.equal(loanRate({ amount: 200000, payment: 100, years: 20, frequency: 'monthly' }).reason, 'paymentTooLow');
  assert.equal(loanRate({ amount: 0, payment: 100, years: 20, frequency: 'monthly' }).reason, 'nonPositive');
  assert.equal(loanRate({ amount: 1000, payment: 100, years: 500, frequency: 'monthly' }).reason, 'duration');
});

test('prêt — refus nommés', () => {
  assert.equal(loanPayment({ amount: 0, annualRate: 3, years: 20, frequency: 'monthly' }).reason, 'nonPositive');
  assert.equal(loanAmount({ payment: 0, annualRate: 3, years: 20, frequency: 'monthly' }).reason, 'nonPositive');
  assert.equal(loanPayment({ amount: 1000, annualRate: 3, years: 200, frequency: 'monthly' }).reason, 'duration');
  assert.equal(Object.keys(FREQUENCIES).length, 4);
  assert.equal(MAX_PERIODS, 1200);
});

test('échéancier — il solde, et la somme des parts fait le total', () => {
  const s = schedule({ amount: 10000, annualRate: 4, years: 2, frequency: 'monthly' });
  assert.ok(s.ok);
  assert.equal(s.rows.length, 24);
  assert.equal(s.rows[s.rows.length - 1].balance, 0, 'la dernière échéance solde');

  const capital = s.rows.reduce((a, r) => a + r.principal, 0);
  close(capital, 10000, 0.02);

  const interest = s.rows.reduce((a, r) => a + r.interest, 0);
  close(interest, s.cost, 0.02);

  // Les intérêts décroissent, le capital croît : c'est la forme d'un
  // amortissement à échéances constantes.
  assert.ok(s.rows[0].interest > s.rows[23].interest);
  assert.ok(s.rows[0].principal < s.rows[23].principal);
});

test('échéancier — une durée hostile est refusée avant la boucle', () => {
  assert.equal(schedule({ amount: 1000, annualRate: 3, years: 1e9, frequency: 'monthly' }).reason, 'duration');
  assert.equal(schedule({ amount: 1000, annualRate: 3, years: Number.NaN, frequency: 'monthly' }).reason, 'duration');
  assert.equal(schedule({ amount: 1000, annualRate: 3, years: 2, frequency: 'constructor' }).reason, 'frequency');
});
