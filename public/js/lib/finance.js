/* Intérêts composés et prêt : deux faces d'un même calcul.

   Capitaliser une épargne et amortir un prêt, c'est la même série géométrique
   lue dans les deux sens. L'outil les met donc côte à côte, avec la résolution
   réversible qui compte vraiment : la mensualité qu'on peut payer donne le
   montant qu'on peut emprunter.

   Les taux sont annuels et nominaux ; le taux périodique est le taux annuel
   divisé par le nombre de périodes, ce qui est la convention des prêts
   amortissables courants. Rien n'est arrondi en cours de calcul : le seul
   arrondi est celui de l'affichage.

   Le nombre de périodes est borné : l'échéancier est une boucle, et son compte
   ne doit rien devoir à une saisie hostile. */

import { fail, finiteAll, plain, round, bisect } from './mathcore.js';

/** Périodicités offertes, et le nombre d'échéances par an de chacune.
   La table est sans prototype, et la lecture passe par `perYear` : sans quoi
   une périodicité nommée `__proto__` ou `constructor` rendrait un objet
   parfaitement truthy, et le contrôle laisserait passer. */
export const FREQUENCIES = Object.assign(Object.create(null), {
  monthly: 12, quarterly: 4, yearly: 1, weekly: 52,
});

/** Le nombre d'échéances par an, ou `null` si la périodicité n'existe pas. */
export function perYearOf(frequency) {
  if (typeof frequency !== 'string' || !Object.hasOwn(FREQUENCIES, frequency)) return null;
  const n = FREQUENCIES[frequency];
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Au-delà, ce n'est plus un prêt : c'est une faute de frappe sur la durée. */
export const MAX_PERIODS = 1200;

const periodRate = (annualRate, perYear) => annualRate / 100 / perYear;

/** Contrôle commun aux quatre calculs : durée, périodicité, taux. */
function common({ annualRate, years, frequency }) {
  const perYear = perYearOf(frequency);
  if (!perYear) return { error: 'frequency' };
  if (!Number.isFinite(annualRate) || annualRate < -100 || annualRate > 1000) return { error: 'rate' };
  if (!Number.isFinite(years) || years <= 0) return { error: 'duration' };
  const n = Math.round(years * perYear);
  if (!Number.isInteger(n) || n < 1 || n > MAX_PERIODS) return { error: 'duration' };
  return { perYear, n, i: periodRate(annualRate, perYear) };
}

/* ------------------------------ Capitalisation ------------------------------ */

/**
 * Valeur finale d'un capital `principal` augmenté d'un versement `payment` à
 * chaque échéance, versement en fin de période.
 */
export function futureValue({ principal, payment, annualRate, years, frequency }, fmt = plain) {
  const c = common({ annualRate, years, frequency });
  if (c.error) return fail(c.error);
  if (!Number.isFinite(principal) || principal < 0) return fail('nonNegative');
  if (!Number.isFinite(payment) || payment < 0) return fail('nonNegative');

  const { n, i } = c;
  const growth = Math.pow(1 + i, n);
  const fromPrincipal = principal * growth;
  const fromPayments = i === 0 ? payment * n : payment * (growth - 1) / i;
  const total = fromPrincipal + fromPayments;
  const paid = principal + payment * n;

  return finiteAll({ total, paid, interest: total - paid, fromPrincipal, fromPayments },
    { periods: n, rate: i }, fmt,
    [principal, '× (1 +', i, ')^', n, '+', payment, '× ((1 +', i, ')^', n, '− 1) ÷', i, '=', total]);
}

/**
 * La courbe de capitalisation, une valeur par échéance. Bornée par
 * `MAX_PERIODS`, et échantillonnée si l'appelant en veut moins de points.
 */
export function growthSeries({ principal, payment, annualRate, years, frequency }, maxPoints = 240) {
  const c = common({ annualRate, years, frequency });
  if (c.error) return [];
  if (!Number.isFinite(principal) || !Number.isFinite(payment)) return [];
  const { n, i } = c;
  const step = Math.max(1, Math.ceil(n / Math.max(1, maxPoints)));
  const points = [];
  let balance = principal;
  for (let k = 1; k <= n; k++) {
    balance = balance * (1 + i) + payment;
    if (k % step === 0 || k === n) {
      points.push({ period: k, balance: round(balance, 2), paid: round(principal + payment * k, 2) });
    }
  }
  return points;
}

/* ---------------------------------- Prêt ---------------------------------- */

/** Mensualité d'un prêt amortissable à échéances constantes. */
export function loanPayment({ amount, annualRate, years, frequency }, fmt = plain) {
  const c = common({ annualRate, years, frequency });
  if (c.error) return fail(c.error);
  if (!Number.isFinite(amount) || amount <= 0) return fail('nonPositive');

  const { n, i } = c;
  const payment = i === 0 ? amount / n : amount * i / (1 - Math.pow(1 + i, -n));
  const totalPaid = payment * n;

  return finiteAll({ payment, totalPaid, cost: totalPaid - amount }, { periods: n, rate: i }, fmt,
    i === 0
      ? [amount, '÷', n, '=', payment]
      : [amount, '×', i, '÷ (1 − (1 +', i, ')^−', n, ') =', payment]);
}

/**
 * La lecture inverse, celle qu'on fait vraiment devant un banquier : la
 * mensualité qu'on peut payer donne le montant qu'on peut emprunter.
 */
export function loanAmount({ payment, annualRate, years, frequency }, fmt = plain) {
  const c = common({ annualRate, years, frequency });
  if (c.error) return fail(c.error);
  if (!Number.isFinite(payment) || payment <= 0) return fail('nonPositive');

  const { n, i } = c;
  const amount = i === 0 ? payment * n : payment * (1 - Math.pow(1 + i, -n)) / i;
  const totalPaid = payment * n;

  return finiteAll({ amount, totalPaid, cost: totalPaid - amount }, { periods: n, rate: i }, fmt,
    i === 0
      ? [payment, '×', n, '=', amount]
      : [payment, '× (1 − (1 +', i, ')^−', n, ') ÷', i, '=', amount]);
}

/**
 * Le taux annuel qu'implique un triplet montant / mensualité / durée, résolu
 * par dichotomie sur un intervalle fixé. Aucune itération ne vient de l'entrée.
 */
export function loanRate({ amount, payment, years, frequency }, fmt = plain) {
  const perYear = perYearOf(frequency);
  if (!perYear) return fail('frequency');
  if (!Number.isFinite(years) || years <= 0) return fail('duration');
  const n = Math.round(years * perYear);
  if (n < 1 || n > MAX_PERIODS) return fail('duration');
  if (!Number.isFinite(amount) || amount <= 0) return fail('nonPositive');
  if (!Number.isFinite(payment) || payment <= 0) return fail('nonPositive');
  if (payment * n <= amount) return fail('paymentTooLow');

  const f = (i) => amount * i / (1 - Math.pow(1 + i, -n)) - payment;
  const i = bisect(f, 1e-12, 1);
  if (i === null) return fail('noSolution');
  const annual = i * perYear * 100;

  return finiteAll({ annual, periodic: i }, { periods: n }, fmt,
    [payment, '=', amount, '× i ÷ (1 − (1 + i)^−', n, ') ⇒ i =', i, '⇒', annual, '%']);
}

/**
 * L'échéancier complet, une ligne par échéance : capital, intérêts, restant dû.
 * La boucle est bornée par `MAX_PERIODS`, contrôlé en amont.
 */
export function schedule({ amount, annualRate, years, frequency }, fmt = plain) {
  const base = loanPayment({ amount, annualRate, years, frequency }, fmt);
  if (!base.ok) return base;

  const { periods, rate, payment } = base;
  const rows = [];
  let balance = amount;
  let totalInterest = 0;

  for (let k = 1; k <= periods; k++) {
    const interest = balance * rate;
    // La dernière échéance solde : on n'y rembourse que ce qui reste, pour ne
    // pas laisser un centime de restant dû derrière soi.
    const principal = k === periods ? balance : payment - interest;
    balance = k === periods ? 0 : balance - principal;
    totalInterest += interest;
    rows.push({
      period: k,
      payment: round(k === periods ? principal + interest : payment, 2),
      interest: round(interest, 2),
      principal: round(principal, 2),
      balance: round(balance, 2),
    });
  }

  return { ...base, rows, totalInterest };
}
