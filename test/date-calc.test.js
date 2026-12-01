/* Calculs entre deux dates : durée, arithmétique, jours ouvrés, âge.

   Trois choses se vérifient ici et nulle part ailleurs. La ventilation en
   années et mois, qui n'a de sens qu'au calendrier — le 31 janvier plus un
   mois n'est pas le 31 février. Les années bissextiles et les changements
   d'heure, qui sont exactement les cas où une soustraction de millisecondes
   ment. Et le refus des saisies : la liste de jours fériés est un champ
   texte, donc ce qu'on y colle est hostile jusqu'à preuve du contraire. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_WEEKEND, HOLIDAY_SETS, MAX_HOLIDAY_LINES, MAX_INPUT, MAX_SPAN_DAYS, MAX_UNIT,
  addDuration, addMonths, age, breakdown, calendarDays, countBusinessDays, dayKey,
  daysInMonth, easterSunday, holidaySet, holidaysFor, isLeapYear, normalizeWeekend,
  parseCount, parseDate, parseHolidayList,
} from '../public/js/lib/datecalc.js';

/* Les deux cas d'heure d'été ci-dessous ne prouvent quelque chose que dans un
   fuseau qui bascule aux dates européennes. On le constate plutôt que de le
   supposer : sous TZ=UTC, ces tests se déclarent sautés au lieu de mentir. */
const offset = (y, m, d, h) => new Date(y, m, d, h).getTimezoneOffset();
const EU_DST = offset(2024, 2, 30, 12) - offset(2024, 2, 31, 12) === 60
  && offset(2024, 9, 26, 12) - offset(2024, 9, 27, 12) === -60;
const d = (s) => {
  const out = parseDate(s);
  assert.ok(out, `date de test illisible : ${s}`);
  return out;
};
const span = (a, b) => {
  const r = breakdown(d(a), d(b));
  return [r.years, r.months, r.days, r.hours, r.minutes, r.seconds].join('/');
};

/* -------------------------------- Lecture -------------------------------- */

test('parseDate — les formats acceptés, et eux seuls', () => {
  assert.equal(dayKey(d('2026-08-31')), '2026-08-31');
  assert.equal(d('2026-08-31T14:05').getHours(), 14);
  assert.equal(d('2026-08-31 14:05:09').getSeconds(), 9);
  assert.equal(d('2026-8-3').getMonth(), 7);                  // le zéro de tête est facultatif
  // Ce que `new Date("…")` accepterait volontiers, et qui n'a rien à faire ici.
  for (const bad of ['', '   ', 'now', '31/08/2026', '2026', 'Aug 31 2026', '2026-08-31T25:00',
    '2026-13-01', '2026-00-10', '2026-08-32', '2026-08-31T14:60', '1e9', '٢٠٢٦-٠٨-٣١']) {
    assert.equal(parseDate(bad), null, `accepté à tort : ${bad}`);
  }
  // Un 29 février qui n'existe pas est refusé, celui qui existe est lu.
  assert.equal(parseDate('2023-02-29'), null);
  assert.equal(dayKey(d('2024-02-29')), '2024-02-29');
  // Les années à deux chiffres ne glissent pas dans les années 1900.
  assert.equal(d('0099-03-04').getFullYear(), 99);
});

test('parseDate — ce qui n’est pas une chaîne, et ce qui est trop long', () => {
  for (const bad of [null, undefined, 42, {}, [], new Date(), Symbol.iterator]) {
    assert.equal(parseDate(bad), null);
  }
  assert.equal(parseDate('2026-08-31'.padEnd(MAX_INPUT + 1, ' ')), null);
  assert.equal(parseDate('9'.repeat(5_000_000)), null);       // aucun retour en arrière coûteux
});

test('parseCount — un entier borné, jamais une expression', () => {
  assert.equal(parseCount('7'), 7);
  assert.equal(parseCount(' -3 ', { min: -10 }), -3);
  assert.equal(parseCount('0'), 0);
  for (const bad of ['', 'x', '1e3', '3.5', '0x10', '١٢', '--1', '+1', String(MAX_UNIT + 1),
    String(Number.MAX_SAFE_INTEGER) + '0']) {
    assert.equal(parseCount(bad), null, `accepté à tort : ${bad}`);
  }
  assert.equal(parseCount('-1'), null);                       // le minimum vaut zéro par défaut
});

/* ------------------------------ Le calendrier ---------------------------- */

test('bissextiles — la règle grégorienne entière, pas seulement « divisible par 4 »', () => {
  assert.equal(isLeapYear(2024), true);
  assert.equal(isLeapYear(2023), false);
  assert.equal(isLeapYear(1900), false);                      // séculaire non divisible par 400
  assert.equal(isLeapYear(2000), true);
  assert.equal(daysInMonth(2024, 1), 29);
  assert.equal(daysInMonth(1900, 1), 28);
  assert.equal(daysInMonth(2023, 12), 31);                    // débordement : janvier 2024
  assert.equal(daysInMonth(2024, -1), 31);                    // débordement : décembre 2023
});

test('addMonths — le quantième est raboté, jamais reporté au mois suivant', () => {
  assert.equal(dayKey(addMonths(d('2024-01-31'), 1)), '2024-02-29');
  assert.equal(dayKey(addMonths(d('2023-01-31'), 1)), '2023-02-28');
  assert.equal(dayKey(addMonths(d('2024-03-31'), -1)), '2024-02-29');
  assert.equal(dayKey(addMonths(d('2024-05-15'), 12)), '2025-05-15');
  assert.equal(dayKey(addMonths(d('2024-01-15'), -13)), '2022-12-15');
  // L'heure murale traverse le rabotage sans bouger.
  assert.equal(addMonths(d('2024-01-31T09:30'), 1).getHours(), 9);
});

/* --------------------------- Durée entre deux dates ---------------------- */

test('breakdown — la ventilation suit le calendrier, pas les 30 jours moyens', () => {
  assert.equal(span('2024-01-31', '2024-03-01'), '0/1/1/0/0/0');
  assert.equal(span('2024-01-15', '2024-03-01'), '0/1/15/0/0/0');
  assert.equal(span('2024-05-05', '2024-05-05'), '0/0/0/0/0/0');
  // Un 29 février raboté sur le 28 fait bien une année entière : c'est la même
  // convention que pour un anniversaire, et elle est tenue partout.
  assert.equal(span('2024-02-29', '2025-02-28'), '1/0/0/0/0/0');
  assert.equal(span('2000-02-29', '2001-03-01'), '1/0/1/0/0/0');
  assert.equal(span('2024-02-29', '2025-02-27'), '0/11/29/0/0/0');
  assert.equal(span('1990-06-15', '2026-08-31'), '36/2/16/0/0/0');
  assert.equal(span('2026-08-31T08:00', '2026-08-31T09:30:15'), '0/0/0/1/30/15');
  // L'emprunt d'heures retire bien un jour, sans jamais rendre de négatif.
  assert.equal(span('2026-08-30T23:00', '2026-09-01T01:00'), '0/0/1/2/0/0');
});

test('breakdown — l’ordre des arguments ne change que le drapeau', () => {
  const a = breakdown(d('2024-01-01'), d('2025-03-04'));
  const b = breakdown(d('2025-03-04'), d('2024-01-01'));
  assert.equal(a.negative, false);
  assert.equal(b.negative, true);
  assert.deepEqual([b.years, b.months, b.days], [a.years, a.months, a.days]);
  assert.equal(b.totals.days, a.totals.days);
});

test('breakdown — les totaux sont cohérents entre eux', () => {
  const r = breakdown(d('2024-01-01'), d('2025-01-01'));
  assert.equal(r.totals.months, 12);
  assert.equal(r.totals.years, 1);
  assert.equal(r.totals.days, 366);                            // 2024 est bissextile
  assert.equal(r.totals.calendarDays, 366);
  assert.equal(r.totals.weeks, 52);
  assert.equal(r.totals.seconds, r.totals.milliseconds / 1000);
  assert.equal(r.totals.minutes, r.totals.hours * 60);
});

test('breakdown — refuse ce qui n’est pas une paire de dates valides', () => {
  assert.equal(breakdown(null, d('2024-01-01')), null);
  assert.equal(breakdown(d('2024-01-01'), new Date(NaN)), null);
  assert.equal(breakdown('2024-01-01', '2024-01-02'), null);
});

test('changement d’heure — la ventilation reste murale, les totaux comptent le vrai temps', {
  skip: !EU_DST && 'le fuseau local ne bascule pas aux dates européennes',
}, () => {
  // Nuit du 30 au 31 mars 2024 : 2 h devient 3 h, la journée fait 23 heures.
  const short = breakdown(d('2024-03-30T12:00'), d('2024-03-31T12:00'));
  assert.equal(short.days, 1, 'un jour de calendrier, quoi qu’en dise l’horloge');
  assert.equal(short.hours, 0);
  assert.equal(short.totals.hours, 23, 'le temps réellement écoulé');
  assert.equal(short.totals.calendarDays, 1);
  assert.equal(short.totals.days, 0);                          // pas 24 h pleines

  // Nuit du 26 au 27 octobre 2024 : 3 h redevient 2 h, la journée fait 25 heures.
  const long = breakdown(d('2024-10-26T12:00'), d('2024-10-27T12:00'));
  assert.equal(long.days, 1);
  assert.equal(long.totals.hours, 25);
  assert.equal(long.totals.calendarDays, 1);

  // Un mois entier reste un mois entier, changement d'heure au milieu.
  assert.equal(span('2024-03-15T08:00', '2024-04-15T08:00'), '0/1/0/0/0/0');
});

test('calendarDays — des quantièmes, insensibles au fuseau et à l’heure', () => {
  assert.equal(calendarDays(d('2024-03-30T23:59'), d('2024-03-31T00:01')), 1);
  assert.equal(calendarDays(d('2024-12-31'), d('2025-01-01')), 1);
  assert.equal(calendarDays(d('2025-01-01'), d('2024-12-31')), -1);
  assert.equal(calendarDays(d('2024-02-28'), d('2024-03-01')), 2);   // le 29 existe
  assert.equal(calendarDays(d('2023-02-28'), d('2023-03-01')), 1);
});

/* ------------------------ Ajout / retrait d'une durée -------------------- */

test('addDuration — les mois d’abord, puis les jours, puis le temps', () => {
  assert.equal(dayKey(addDuration(d('2024-01-31'), { months: 1 })), '2024-02-29');
  assert.equal(dayKey(addDuration(d('2024-01-31'), { months: 1, days: 1 })), '2024-03-01');
  assert.equal(dayKey(addDuration(d('2026-08-31'), { days: 7 })), '2026-09-07');
  assert.equal(dayKey(addDuration(d('2024-03-01'), { days: 1 }, -1)), '2024-02-29');
  assert.equal(dayKey(addDuration(d('2024-01-01'), { years: 1, months: 1, weeks: 1, days: 1 })), '2025-02-09');
  assert.equal(addDuration(d('2026-08-31T10:00'), { hours: 2, minutes: 30 }).getHours(), 12);
  // Le retrait est bien l'opération inverse quand aucun rabotage n'intervient.
  const there = addDuration(d('2024-06-15T12:00'), { months: 5, days: 3 });
  assert.equal(dayKey(addDuration(there, { months: 5, days: 3 }, -1)), '2024-06-15');
});

test('addDuration — bornes, signe et objets hostiles', () => {
  assert.equal(addDuration(d('2024-01-01'), { days: MAX_UNIT + 1 }), null);
  assert.equal(addDuration(d('2024-01-01'), { days: 1.5 }), null);
  assert.equal(addDuration(d('2024-01-01'), { days: Infinity }), null);
  assert.equal(addDuration(d('2024-01-01'), { days: NaN }), null);
  assert.equal(addDuration(d('2024-01-01'), { days: '7' }), null);   // une chaîne n'est pas un compte
  assert.equal(addDuration(d('2024-01-01'), { days: 1 }, 0), null);
  assert.equal(addDuration(new Date(NaN), { days: 1 }), null);
  assert.equal(addDuration(d('9999-12-31'), { years: 1 }), null);    // hors calendrier
  assert.equal(addDuration(d('0001-01-01'), { years: 1 }, -1), null);
  // Un objet sans prototype, ou pollué, ne fait ni planter ni fuiter.
  assert.equal(dayKey(addDuration(d('2024-01-01'), Object.create(null))), '2024-01-01');
  const polluted = JSON.parse('{"__proto__": {"days": 900}, "days": 2}');
  assert.equal(dayKey(addDuration(d('2024-01-01'), polluted)), '2024-01-03');
  assert.equal({}.days, undefined, 'Object.prototype a été pollué');
});

/* ------------------------------ Jours fériés ----------------------------- */

test('Pâques — les dates publiées, dont les deux bornes du cycle', () => {
  const easter = (y) => `${y}-${String(easterSunday(y).month).padStart(2, '0')}-${String(easterSunday(y).day).padStart(2, '0')}`;
  assert.equal(easter(2024), '2024-03-31');
  assert.equal(easter(2025), '2025-04-20');
  assert.equal(easter(2026), '2026-04-05');
  assert.equal(easter(2027), '2027-03-28');
  assert.equal(easter(2000), '2000-04-23');
  assert.equal(easter(2038), '2038-04-25');                    // la plus tardive possible
  assert.equal(easter(1818), '1818-03-22');                    // la plus précoce connue
});

test('jeu français — onze jours, dont les trois mobiles calés sur Pâques', () => {
  const y2024 = holidaysFor('fr', 2024);
  assert.equal(y2024.length, 11);
  assert.deepEqual(y2024.map((x) => x.date), [
    '2024-01-01', '2024-04-01', '2024-05-01', '2024-05-08', '2024-05-09',
    '2024-05-20', '2024-07-14', '2024-08-15', '2024-11-01', '2024-11-11', '2024-12-25',
  ]);
  const byKey = new Map(y2024.map((x) => [x.key, x.date]));
  assert.equal(byKey.get('fr.easterMonday'), '2024-04-01');
  assert.equal(byKey.get('fr.ascension'), '2024-05-09');       // Pâques + 39
  assert.equal(byKey.get('fr.whitMonday'), '2024-05-20');      // Pâques + 50
  // Le jeu français ne reporte rien : le 14 juillet 2024 tombe un dimanche.
  assert.equal(new Date('2024-07-14T00:00:00Z').getUTCDay(), 0);
});

test('jeu américain — les lundis flottants et la règle de report fédérale', () => {
  const y2024 = new Map(holidaysFor('us', 2024).map((x) => [x.key, x.date]));
  assert.equal(y2024.get('us.mlk'), '2024-01-15');             // 3e lundi de janvier
  assert.equal(y2024.get('us.presidents'), '2024-02-19');      // 3e lundi de février
  assert.equal(y2024.get('us.memorial'), '2024-05-27');        // dernier lundi de mai
  assert.equal(y2024.get('us.labor'), '2024-09-02');           // 1er lundi de septembre
  assert.equal(y2024.get('us.columbus'), '2024-10-14');        // 2e lundi d'octobre
  assert.equal(y2024.get('us.thanksgiving'), '2024-11-28');    // 4e jeudi de novembre
  // Report : le 4 juillet 2020 est un samedi, chômé le vendredi 3.
  assert.equal(new Map(holidaysFor('us', 2020).map((x) => [x.key, x.date])).get('us.independence'), '2020-07-03');
  // Report : le 25 décembre 2022 est un dimanche, chômé le lundi 26.
  assert.equal(new Map(holidaysFor('us', 2022).map((x) => [x.key, x.date])).get('us.christmas'), '2022-12-26');
  assert.equal(holidaysFor('us', 2024).length, 11);
});

test('holidaysFor — un jeu inconnu ou une année absurde rendent une liste vide', () => {
  assert.deepEqual(holidaysFor('none', 2024), []);
  assert.deepEqual(holidaysFor('__proto__', 2024), []);
  assert.deepEqual(holidaysFor('fr', 0), []);
  assert.deepEqual(holidaysFor('fr', 10000), []);
  assert.deepEqual(holidaysFor('fr', 2024.5), []);
  assert.deepEqual(holidaysFor('fr', NaN), []);
  assert.ok(HOLIDAY_SETS.includes('fr') && HOLIDAY_SETS.includes('us'));
});

test('parseHolidayList — entrée hostile : bornée, jamais évaluée, jamais fatale', () => {
  const good = parseHolidayList('2026-05-15 pont\n# un commentaire\n\n2026-12-24;veille');
  assert.deepEqual([...good.dates].sort(), ['2026-05-15', '2026-12-24']);
  assert.equal(good.rejected.length, 0);

  const bad = parseHolidayList('pas une date\n2026-02-30\n<script>alert(1)</script>\njavascript:x');
  assert.equal(bad.dates.size, 0);
  assert.equal(bad.rejected.length, 4);
  // Ce qui est rendu pour affichage est tronqué, donc jamais un pavé.
  for (const line of bad.rejected) assert.ok(line.length <= 40);

  // Le nombre de lignes lues est borné, et la liste des refus aussi.
  const flood = parseHolidayList(Array(MAX_HOLIDAY_LINES + 500).fill('nope').join('\n'));
  assert.equal(flood.truncated, true);
  assert.ok(flood.rejected.length <= 20);

  // Pollution de prototype : les clés dangereuses ne sont que du texte refusé.
  const evil = parseHolidayList('__proto__\nconstructor\nprototype\n__proto__ 2026-01-01');
  assert.equal(evil.dates.size, 0);
  assert.equal({}.polluted, undefined);

  assert.equal(parseHolidayList(null).dates.size, 0);
  assert.equal(parseHolidayList(undefined).truncated, false);
  assert.equal(parseHolidayList(42).rejected.length, 0);
});

/* ------------------------------ Jours ouvrés ----------------------------- */

test('countBusinessDays — une semaine ordinaire, bornes incluses', () => {
  // Du lundi 31 août au vendredi 4 septembre 2026 : cinq jours ouvrés.
  const r = countBusinessDays(d('2026-08-31'), d('2026-09-04'));
  assert.equal(r.ok, true);
  assert.equal(r.total, 5);
  assert.equal(r.business, 5);
  assert.equal(r.weekend, 0);
  // Le même intervalle borne de fin exclue : quatre.
  assert.equal(countBusinessDays(d('2026-08-31'), d('2026-09-04'), { includeEnd: false }).business, 4);
  // Un seul jour, ouvré ou non.
  assert.equal(countBusinessDays(d('2026-08-31'), d('2026-08-31')).business, 1);
  assert.equal(countBusinessDays(d('2026-09-05'), d('2026-09-05')).business, 0);
});

test('countBusinessDays — une année entière, avec et sans jours fériés', () => {
  const a = d('2024-01-01');
  const b = d('2024-12-31');
  const plain = countBusinessDays(a, b);
  assert.equal(plain.total, 366);
  assert.equal(plain.weekend, 104);
  assert.equal(plain.business, 262);

  // 2024 en France : 252 jours ouvrés, chiffre publié chaque année.
  const fr = countBusinessDays(a, b, { holidays: holidaySet('fr', a, b) });
  assert.equal(fr.business, 252);
  assert.equal(fr.holidays, 10);                               // le 14 juillet tombe un dimanche
  assert.ok(!fr.holidayDates.includes('2024-07-14'));

  const us = countBusinessDays(a, b, { holidays: holidaySet('us', a, b) });
  assert.equal(us.holidays, 11);                               // le report fédéral les sauve tous
  assert.equal(us.business, 251);
});

test('countBusinessDays — week-end configurable, jusqu’à la semaine entière', () => {
  const a = d('2026-08-31');
  const b = d('2026-09-06');                                   // sept jours pleins
  assert.equal(countBusinessDays(a, b, { weekend: [] }).business, 7);
  assert.equal(countBusinessDays(a, b, { weekend: [5, 6] }).business, 5);   // ven-sam
  assert.equal(countBusinessDays(a, b, { weekend: [0, 1, 2, 3, 4, 5, 6] }).business, 0);
  // Ce qui n'est pas un jour de semaine valable est simplement ignoré.
  assert.equal(countBusinessDays(a, b, { weekend: [7, -1, 1.5, '0', null] }).business, 7);
  assert.equal(countBusinessDays(a, b, { weekend: 'samedi' }).business, 7);
  assert.deepEqual([...normalizeWeekend(DEFAULT_WEEKEND)].sort(), [0, 6]);
  assert.equal(normalizeWeekend({ 0: 6 }).size, 0);
});

test('countBusinessDays — dates inversées, intervalle vide, et refus des bornes', () => {
  const back = countBusinessDays(d('2026-09-04'), d('2026-08-31'));
  assert.equal(back.swapped, true);
  assert.equal(back.business, 5);
  // Fin exclue sur un même jour : rien à compter, et surtout pas un négatif.
  const empty = countBusinessDays(d('2026-08-31'), d('2026-08-31'), { includeEnd: false });
  assert.equal(empty.total, 0);
  assert.equal(empty.business, 0);
  // Au-delà du plafond, refus franc : l'onglet ne balaie pas cent mille jours.
  const huge = countBusinessDays(d('0001-01-01'), d('9999-12-31'));
  assert.equal(huge.ok, false);
  assert.equal(huge.reason, 'tooLong');
  assert.equal(countBusinessDays(null, d('2026-01-01')).reason, 'badDate');
  assert.equal(countBusinessDays(d('2026-01-01'), new Date(NaN)).reason, 'badDate');
  // Juste sous le plafond, on compte encore.
  const wide = countBusinessDays(d('2000-01-01'), d('2100-01-01'));
  assert.equal(wide.ok, true);
  assert.ok(wide.total <= MAX_SPAN_DAYS);
});

test('countBusinessDays — un changement d’heure ne fait ni sauter ni doubler un jour', {
  skip: !EU_DST && 'le fuseau local ne bascule pas aux dates européennes',
}, () => {
  // La semaine du passage à l'heure d'été (dimanche 31 mars 2024).
  assert.equal(countBusinessDays(d('2024-03-25'), d('2024-03-31')).total, 7);
  assert.equal(countBusinessDays(d('2024-03-25'), d('2024-03-31')).business, 5);
  // Celle du retour à l'heure d'hiver (dimanche 27 octobre 2024).
  assert.equal(countBusinessDays(d('2024-10-21'), d('2024-10-27')).total, 7);
  assert.equal(countBusinessDays(d('2024-10-21'), d('2024-10-27')).business, 5);
  // Sur l'année, le compte des jours reste juste malgré les deux bascules.
  assert.equal(countBusinessDays(d('2024-01-01'), d('2024-12-31')).total, 366);
});

test('holidaySet — chaque année traversée, plus la liste saisie', () => {
  const a = d('2023-12-01');
  const b = d('2025-01-31');
  const set = holidaySet('fr', a, b);
  assert.ok(set.has('2023-12-25') && set.has('2024-12-25') && set.has('2025-01-01'));
  const withExtra = holidaySet('fr', a, b, new Set(['2024-05-10']));
  assert.ok(withExtra.has('2024-05-10'));
  assert.equal(holidaySet('none', a, b).size, 0);
  assert.equal(holidaySet('__proto__', a, b).size, 0);
  assert.equal(holidaySet('fr', null, b).size, 0);
  // Un intervalle démesuré ne déclenche pas le calcul de dix mille années.
  assert.equal(holidaySet('fr', d('0001-01-01'), d('9999-01-01')).size, 0);
});

/* --------------------------- Âge et anniversaire ------------------------- */

test('age — l’âge, le prochain anniversaire, et le jour même', () => {
  const r = age(d('1990-06-15'), d('2026-08-31'));
  assert.equal(r.years, 36);
  assert.equal(r.months, 2);
  assert.equal(r.days, 16);
  assert.equal(dayKey(r.nextBirthday), '2027-06-15');
  assert.equal(r.turning, 37);
  assert.equal(r.daysToNext, calendarDays(d('2026-08-31'), d('2027-06-15')));
  assert.equal(r.isBirthday, false);
  assert.equal(r.totalDays, calendarDays(d('1990-06-15'), d('2026-08-31')));

  // Le jour même : l'âge vient de changer, le prochain est dans un an.
  const birthday = age(d('1990-06-15'), d('2026-06-15'));
  assert.equal(birthday.years, 36);
  assert.equal(birthday.isBirthday, true);
  assert.equal(birthday.daysToNext, 365);
  assert.equal(dayKey(birthday.nextBirthday), '2027-06-15');

  // La veille : encore trente-cinq ans, et un jour à attendre.
  const eve = age(d('1990-06-15'), d('2026-06-14'));
  assert.equal(eve.years, 35);
  assert.equal(eve.daysToNext, 1);
  assert.equal(eve.turning, 36);
});

test('age — un 29 février se fête le 28 les années communes', () => {
  const common = age(d('2000-02-29'), d('2025-01-01'));
  assert.equal(dayKey(common.nextBirthday), '2025-02-28');
  assert.equal(common.turning, 25);
  // L'année bissextile suivante rend le vrai quantième.
  const leap = age(d('2000-02-29'), d('2024-01-01'));
  assert.equal(dayKey(leap.nextBirthday), '2024-02-29');
  // Et le 28 février d'une année commune est bien compté comme l'anniversaire.
  assert.equal(age(d('2000-02-29'), d('2025-02-28')).isBirthday, true);
  assert.equal(age(d('2000-02-29'), d('2025-02-28')).years, 25);
});

test('age — le 31 décembre et le 1er janvier ne décalent rien', () => {
  assert.equal(age(d('1999-12-31'), d('2026-01-01')).years, 26);
  assert.equal(age(d('2000-01-01'), d('2025-12-31')).years, 25);
  assert.equal(dayKey(age(d('2000-01-01'), d('2025-12-31')).nextBirthday), '2026-01-01');
});

test('age — une naissance à venir n’a pas d’âge', () => {
  assert.equal(age(d('2030-01-01'), d('2026-01-01')), null);
  assert.equal(age(new Date(NaN), d('2026-01-01')), null);
  assert.equal(age(d('2026-01-01'), null), null);
});
