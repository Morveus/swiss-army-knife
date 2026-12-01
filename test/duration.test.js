/* Durées ISO 8601 : la lecture stricte, l'écriture, les conversions, et
   l'entrée hostile.

   Ce qui est vérifié ici, c'est ce qu'un parseur de durée rate d'habitude :
   le M qui veut dire mois avant le T et minutes après, l'ordre des termes, la
   fraction qui n'a droit qu'au dernier terme, les semaines qui vont seules, et
   surtout le fait qu'un mois n'a pas de durée. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseDuration, formatIso, fromSeconds, toSeconds, convert, humanize, normalize,
  round9, zero, MAX_INPUT, MAX_VALUE, MAX_SECONDS, MAX_FRACTION_DIGITS,
  DAY, HOUR, MINUTE, WEEK, MONTH_AVG, YEAR_AVG, UNITS,
} from '../public/js/lib/duration.js';

const reason = (text, opts) => {
  const r = parseDuration(text, opts);
  assert.equal(r.ok, false, `« ${text} » aurait dû être refusé`);
  return r.reason;
};

const ok = (text, opts) => {
  const r = parseDuration(text, opts);
  assert.equal(r.ok, true, `« ${text} » aurait dû être accepté (${r.reason})`);
  return r;
};

/* --------------------------------- Lecture -------------------------------- */

test('lecture — la durée complète de la norme', () => {
  const r = ok('P1Y2M3DT4H5M6S');
  assert.deepEqual(r.parts, {
    years: 1, months: 2, weeks: 0, days: 3, hours: 4, minutes: 5, seconds: 6,
  });
  assert.equal(r.sign, 1);
  assert.equal(r.negative, false);
  assert.deepEqual(r.tolerated, []);
  assert.equal(r.present.length, 6);
});

test('lecture — M veut dire mois avant le T, minutes après', () => {
  assert.equal(ok('P3M').parts.months, 3);
  assert.equal(ok('P3M').parts.minutes, 0);
  assert.equal(ok('PT3M').parts.minutes, 3);
  assert.equal(ok('PT3M').parts.months, 0);
  const both = ok('P1MT1M');
  assert.equal(both.parts.months, 1);
  assert.equal(both.parts.minutes, 1);
});

test('lecture — la casse est indifférente, le signe est retenu', () => {
  assert.deepEqual(ok('p1dt2h').parts, ok('P1DT2H').parts);
  const neg = ok('-PT15M');
  assert.equal(neg.sign, -1);
  assert.equal(neg.negative, true);
  assert.equal(neg.parts.minutes, 15);
  assert.equal(ok('+PT15M').sign, 1);
});

test('lecture — semaines seules, et décimales sur le dernier terme', () => {
  assert.equal(ok('P3W').parts.weeks, 3);
  assert.equal(ok('PT1.5H').parts.hours, 1.5);
  // La virgule décimale de la norme vaut le point.
  assert.equal(ok('PT1,5H').parts.hours, 1.5);
  assert.equal(ok('PT0.5S').parts.seconds, 0.5);
  assert.equal(ok('P0.5D').parts.days, 0.5);
});

test('lecture — le zéro est une durée, P seul n’en est pas une', () => {
  assert.equal(ok('PT0S').parts.seconds, 0);
  assert.equal(reason('P'), 'noComponents');
  assert.equal(reason('PT'), 'noComponents');
  assert.equal(reason('P1YT'), 'emptyTime');
});

test('lecture — les refus, un par règle', () => {
  assert.equal(reason(''), 'empty');
  assert.equal(reason('   '), 'empty');
  assert.equal(reason('1Y'), 'noP');
  assert.equal(reason('T1H'), 'noP');
  assert.equal(reason('P1Y2M3DT4H5M6S7X'), 'badTimeLetter');
  assert.equal(reason('P1X'), 'badDateLetter');
  assert.equal(reason('PT1D'), 'badTimeLetter');       // les jours sont avant le T
  assert.equal(reason('P1H'), 'badDateLetter');        // les heures sont après
  assert.equal(reason('P1D2Y'), 'order');              // du plus grand au plus petit
  assert.equal(reason('P1Y1Y'), 'order');              // une fois chacun
  assert.equal(reason('PT1M1H'), 'order');
  assert.equal(reason('P1DT1HT1M'), 'doubleT');
  assert.equal(reason('P1'), 'noDesignator');
  assert.equal(reason('P-1D'), 'charset');
  assert.equal(reason('PT1.S'), 'danglingFraction');
  assert.equal(reason('PT1.1234567890S'), 'tooPrecise');
  assert.equal(reason('P1W2D'), 'weeksAlone');
  assert.equal(reason('PT1.5H30M'), 'fractionNotLast');
  assert.equal(reason(`PT${'9'.repeat(16)}S`), 'tooBig');
  assert.equal(reason('P'.repeat(MAX_INPUT + 1)), 'tooLong');
});

test('lecture — la tolérance accepte les deux formes courantes, et les signale', () => {
  const weeks = ok('P1W2D', { tolerant: true });
  assert.equal(weeks.parts.weeks, 1);
  assert.equal(weeks.parts.days, 2);
  assert.deepEqual(weeks.tolerated, ['weeksMixed']);

  const frac = ok('PT1.5H30M', { tolerant: true });
  assert.equal(frac.parts.hours, 1.5);
  assert.equal(frac.parts.minutes, 30);
  assert.deepEqual(frac.tolerated, ['fractionNotLast']);

  // La tolérance ne rouvre rien d'autre : l'ordre et l'alphabet tiennent.
  assert.equal(reason('P1D2Y', { tolerant: true }), 'order');
  assert.equal(reason('P1X', { tolerant: true }), 'badDateLetter');
});

/* -------------------------------- Écriture -------------------------------- */

test('écriture — la forme canonique, et le zéro qui s’écrit PT0S', () => {
  assert.equal(formatIso({ years: 1, months: 2, days: 3, hours: 4, minutes: 5, seconds: 6 }), 'P1Y2M3DT4H5M6S');
  assert.equal(formatIso({}), 'PT0S');
  assert.equal(formatIso(zero()), 'PT0S');
  assert.equal(formatIso({ weeks: 3 }), 'P3W');
  assert.equal(formatIso({ minutes: 30 }), 'PT30M');
  assert.equal(formatIso({ hours: 1.5 }), 'PT1.5H');
  assert.equal(formatIso({ seconds: 0.25 }), 'PT0.25S');
  assert.equal(formatIso({ minutes: 15 }, { sign: -1 }), '-PT15M');
});

test('écriture — aller-retour sur toute la table des unités', () => {
  for (const u of UNITS) {
    const text = formatIso({ ...zero(), [u]: 7 });
    const back = parseDuration(text, { tolerant: true });
    assert.equal(back.ok, true, text);
    assert.equal(back.parts[u], 7, text);
  }
});

/* ------------------------------- Conversions ------------------------------ */

test('conversions — ce qui est exact l’est vraiment', () => {
  assert.equal(toSeconds({ days: 1 }).exact, DAY);
  assert.equal(toSeconds({ weeks: 1 }).exact, WEEK);
  assert.equal(toSeconds({ hours: 1, minutes: 30 }).exact, HOUR + 30 * MINUTE);
  assert.equal(toSeconds({ seconds: 0.1 + 0.2 }).exact, 0.3);   // pas de queue binaire
  const c = convert({ days: 1, hours: 12 });
  assert.equal(c.calendar, false);
  assert.equal(c.exact.seconds, 129600);
  assert.equal(c.exact.minutes, 2160);
  assert.equal(c.exact.hours, 36);
  assert.equal(c.exact.days, 1.5);
  assert.equal(c.exact.weeks, round9(1.5 / 7));
});

test('conversions — les mois et les années restent hors du compte exact', () => {
  const s = toSeconds({ years: 1, months: 2, days: 3 });
  assert.equal(s.calendar, true);
  assert.equal(s.exact, 3 * DAY, 'le compte exact ne retient que les jours');
  assert.equal(s.approx, 3 * DAY + 2 * MONTH_AVG + YEAR_AVG);
  assert.equal(s.years, 1);
  assert.equal(s.months, 2);

  const c = convert({ months: 1 });
  assert.equal(c.calendar, true);
  assert.equal(c.exact.seconds, 0);
  assert.equal(c.approx.seconds, MONTH_AVG);
  assert.equal(c.approx.days, round9(MONTH_AVG / DAY));

  // Sans mois ni années, l'approché et l'exact ne peuvent pas diverger.
  const plain = convert({ days: 2 });
  assert.equal(plain.calendar, false);
  assert.deepEqual(plain.approx, plain.exact);
});

/* --------------------------- Depuis des secondes -------------------------- */

test('secondes — découpe en jours, heures, minutes et secondes', () => {
  const r = fromSeconds(93784);
  assert.equal(r.ok, true);
  assert.deepEqual(r.parts, { years: 0, months: 0, weeks: 0, days: 1, hours: 2, minutes: 3, seconds: 4 });
  assert.equal(r.text, 'P1DT2H3M4S');

  assert.equal(fromSeconds(0).text, 'PT0S');
  assert.equal(fromSeconds(59.5).text, 'PT59.5S');
  assert.equal(fromSeconds(-900).text, '-PT15M');
  assert.equal(fromSeconds(-900).negative, true);
  assert.equal(fromSeconds('93784').text, 'P1DT2H3M4S');
  assert.equal(fromSeconds('59,5').text, 'PT59.5S');
});

test('secondes — les semaines ne sortent que si on les demande', () => {
  assert.equal(fromSeconds(10 * DAY).text, 'P10D');
  assert.equal(fromSeconds(10 * DAY, { weeks: true }).text, 'P1W3D');
  assert.equal(fromSeconds(WEEK, { weeks: true }).text, 'P1W');
});

test('secondes — jamais de mois ni d’années en sortie', () => {
  const r = fromSeconds(400 * DAY, { weeks: true });
  assert.equal(r.parts.years, 0);
  assert.equal(r.parts.months, 0);
  assert.equal(toSeconds(r.parts).calendar, false);
  assert.equal(toSeconds(r.parts).exact, 400 * DAY);
});

test('secondes — aller-retour exact sur une poignée de valeurs', () => {
  for (const v of [0, 1, 59, 60, 61, 3599, 3600, 86399, 86400, 604800, 1234567, 0.5, 12.25]) {
    assert.equal(toSeconds(fromSeconds(v).parts).exact, v, `${v} s`);
  }
});

test('secondes — les refus', () => {
  assert.equal(fromSeconds('').reason, 'notNumber');
  assert.equal(fromSeconds('bonjour').reason, 'notNumber');
  assert.equal(fromSeconds(NaN).reason, 'notNumber');
  assert.equal(fromSeconds(Infinity).reason, 'notNumber');
  assert.equal(fromSeconds(MAX_SECONDS * 10).reason, 'tooBig');
  assert.equal(fromSeconds(null).reason, 'notNumber');
});

/* --------------------------------- Langage -------------------------------- */

test('humanize — les termes non nuls, dans l’ordre de la norme', () => {
  assert.deepEqual(humanize({ years: 1, days: 3, minutes: 5 }), [
    { unit: 'years', value: 1 },
    { unit: 'days', value: 3 },
    { unit: 'minutes', value: 5 },
  ]);
  assert.deepEqual(humanize({}), []);
  assert.deepEqual(humanize(parseDuration('PT1.5H').parts), [{ unit: 'hours', value: 1.5 }]);
});

/* ------------------------------ Entrée hostile ---------------------------- */

test('hostile — rien ne lève, quoi qu’on passe', () => {
  const nasty = [
    null, undefined, 0, 1, NaN, Infinity, -Infinity, true, false,
    {}, [], [1, 2], () => {}, Symbol.iterator ? 'P1D' : 'P1D',
    'P'.repeat(10000), '9'.repeat(10000), `PT${'9'.repeat(500)}S`,
    'P__proto__D', 'PconstructorD', 'P1DT1H ', 'P1D\n\nP2D',
    '<script>alert(1)</script>', 'PT1H; DROP TABLE', '𝟏𝟐𝟑', 'P١٢٣D',
  ];
  for (const value of nasty) {
    const r = parseDuration(value);
    assert.equal(typeof r.ok, 'boolean');
    if (!r.ok) assert.equal(typeof r.reason, 'string');
    assert.equal(typeof formatIso(value), 'string');
    assert.equal(typeof toSeconds(value).exact, 'number');
    assert.ok(Array.isArray(humanize(value)));
  }
});

test('hostile — une entrée démesurée est refusée sans être lue', () => {
  const huge = `PT${'1'.repeat(1_000_000)}S`;
  const started = Date.now();
  assert.equal(parseDuration(huge).reason, 'tooLong');
  assert.ok(Date.now() - started < 500, 'le refus doit être immédiat');
});

test('hostile — le nombre de termes est borné', () => {
  // L'ordre strict limite déjà à sept ; le compteur reste le filet.
  assert.equal(reason('P1Y1M1W1D1Y1M1W1D1Y'), 'order');
  assert.equal(reason('P1Y2M3W4DT5H6M7S'), 'weeksAlone');
  assert.equal(parseDuration('P1Y2M3W4DT5H6M7S', { tolerant: true }).present.length, 7);
});

test('hostile — aucune clé venue de l’entrée n’atteint le prototype', () => {
  const polluted = JSON.parse('{"__proto__": {"days": 999}, "constructor": 1, "days": 2}');
  const n = normalize(polluted);
  assert.equal(n.days, 2);
  assert.equal(({}).days, undefined, 'Object.prototype doit être intact');
  assert.equal(zero().days, 0);
  assert.deepEqual(Object.keys(n), [...UNITS]);

  // Une valeur héritée, jamais propre, ne compte pas.
  const inherited = Object.create({ days: 7 });
  assert.equal(normalize(inherited).days, 0);
});

test('hostile — les valeurs absurdes sont bornées, pas propagées', () => {
  assert.equal(normalize({ days: Infinity }).days, 0);
  assert.equal(normalize({ days: NaN }).days, 0);
  assert.equal(normalize({ days: 1e30 }).days, MAX_VALUE);
  assert.equal(normalize({ days: -1e30 }).days, -MAX_VALUE);
  assert.equal(round9(Infinity), 0);
  assert.equal(round9(0.1 + 0.2), 0.3);
  assert.ok(Number.isFinite(toSeconds({ days: 1e30 }).exact));
  assert.equal(MAX_FRACTION_DIGITS, 9);
});
