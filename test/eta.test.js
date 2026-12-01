/* Calculateur d'heure de fin : l'arithmétique, et ce qu'elle refuse.

   Les instants sont tous construits localement (`new Date(a, m, j, …)`) : le
   module raisonne en heure locale, et une machine réglée sur un autre fuseau
   ne doit pas faire changer un résultat. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_QUANTITY, MAX_HORIZON_MS, RATE_UNITS, UNIT_MS, MIN_SPEED, MAX_SPEED,
  parseQuantity, rateToPerMs, perMsToRate, bestRateUnit, observedRate,
  project, rateForTarget, breakdown, dayOffset, parseLocalDateTime, toLocalDateTime,
} from '../public/js/lib/eta.js';

const at = (y, m, d, hh = 0, mm = 0, ss = 0) => new Date(y, m - 1, d, hh, mm, ss).getTime();

test('parseQuantity — ce qui passe, et ce qui ne passe pas', () => {
  assert.equal(parseQuantity('5000'), 5000);
  assert.equal(parseQuantity(' 12 345 '), 12345);          // espaces de milliers
  assert.equal(parseQuantity('1 234 567'), 1234567);       // espace insécable
  assert.equal(parseQuantity('2,5'), 2.5);                 // virgule décimale
  assert.equal(parseQuantity('0'), 0);
  assert.equal(parseQuantity(42), 42);

  assert.equal(parseQuantity(''), null);
  assert.equal(parseQuantity('-3'), null);
  assert.equal(parseQuantity('1e9'), null);                // pas d'exposant
  assert.equal(parseQuantity('0x10'), null);
  assert.equal(parseQuantity('Infinity'), null);
  assert.equal(parseQuantity('NaN'), null);
  assert.equal(parseQuantity('12.'), null);
  assert.equal(parseQuantity(Number.NaN), null);
  assert.equal(parseQuantity(MAX_QUANTITY + 1), null);
  assert.equal(parseQuantity('9'.repeat(40)), null);       // borne de longueur
  assert.equal(parseQuantity(null), null);
  assert.equal(parseQuantity({ valueOf: () => 5 }), null); // pas d'objet piégé
});

test('cadences — aller-retour entre les unités', () => {
  assert.equal(rateToPerMs(60, 'minute'), 0.001);
  assert.equal(perMsToRate(0.001, 'minute'), 60);
  assert.equal(perMsToRate(rateToPerMs(3, 'hour'), 'hour'), 3);
  // Unité inconnue : on retombe sur la seconde plutôt que sur NaN.
  assert.equal(rateToPerMs(1000, 'fortnight'), 1);
  assert.equal(rateToPerMs(1000, '__proto__'), 1);
  assert.equal(rateToPerMs(0, 'minute'), 0);
  assert.equal(rateToPerMs(-5, 'minute'), 0);
  assert.equal(perMsToRate(Number.NaN, 'hour'), 0);

  assert.equal(bestRateUnit(2), 'second');
  assert.equal(bestRateUnit(1 / 100000), 'hour');   // 0,6 par minute, 36 par heure
  assert.equal(bestRateUnit(1 / (5 * 86400000)), 'day');
  assert.equal(bestRateUnit(0), 'minute');
  for (const u of RATE_UNITS) assert.ok(UNIT_MS[u] > 0);
});

test('observedRate — une durée nulle ne donne pas une cadence infinie', () => {
  const start = at(2026, 8, 31, 9, 0);
  assert.equal(observedRate({ done: 120, startedAt: start, now: start + 60000 }), 0.002);
  assert.equal(observedRate({ done: 10, startedAt: start, now: start }), null);
  assert.equal(observedRate({ done: 10, startedAt: start, now: start - 1000 }), null);
  assert.equal(observedRate({ done: 0, startedAt: start, now: start + 60000 }), null);
  assert.equal(observedRate({ done: 5, startedAt: 'hier', now: start }), null);
});

test('project — heure de fin à débit connu', () => {
  const now = at(2026, 8, 31, 14, 0);
  const p = project({ total: 600, done: 0, ratePerMs: rateToPerMs(60, 'minute'), now, speed: 1 });
  assert.equal(p.status, 'ok');
  assert.equal(p.remaining, 600);
  assert.equal(p.remainingMs, 600000);
  assert.equal(p.endAt, at(2026, 8, 31, 14, 10));
  assert.equal(p.percent, 0);
  assert.equal(dayOffset(now, p.endAt), 0);
});

test('project — le déjà-traité raccourcit, l’égalité termine, le dépassement aussi', () => {
  const now = at(2026, 8, 31, 14, 0);
  const rate = rateToPerMs(60, 'minute');

  const half = project({ total: 600, done: 300, ratePerMs: rate, now, speed: 1 });
  assert.equal(half.remainingMs, 300000);
  assert.equal(half.percent, 50);

  const equal = project({ total: 600, done: 600, ratePerMs: rate, now, speed: 1 });
  assert.equal(equal.status, 'finished');
  assert.equal(equal.remainingMs, 0);
  assert.equal(equal.endAt, now);
  assert.equal(equal.percent, 100);

  // Quantité déjà dépassée : la fin est maintenant, jamais dans le passé.
  const over = project({ total: 600, done: 900, ratePerMs: rate, now, speed: 1 });
  assert.equal(over.status, 'finished');
  assert.equal(over.remaining, 0);
  assert.equal(over.endAt, now);
  assert.equal(over.percent, 100);
});

test('project — cadence nulle, total absurde, horizon déraisonnable', () => {
  const now = at(2026, 8, 31, 14, 0);
  assert.equal(project({ total: 100, done: 0, ratePerMs: 0, now, speed: 1 }).status, 'stalled');
  assert.equal(project({ total: 100, done: 0, ratePerMs: -1, now, speed: 1 }).status, 'stalled');
  assert.equal(project({ total: 100, done: 0, ratePerMs: Number.NaN, now, speed: 1 }).status, 'stalled');

  assert.equal(project({ total: 0, done: 0, ratePerMs: 1, now, speed: 1 }).status, 'invalid');
  assert.equal(project({ total: -5, done: 0, ratePerMs: 1, now, speed: 1 }).status, 'invalid');
  assert.equal(project({ total: MAX_QUANTITY * 2, done: 0, ratePerMs: 1, now, speed: 1 }).status, 'invalid');
  assert.equal(project({ total: 100, done: 0, ratePerMs: 1, now: Number.NaN, speed: 1 }).status, 'invalid');

  const slow = project({ total: MAX_QUANTITY, done: 0, ratePerMs: 1e-9, now, speed: 1 });
  assert.equal(slow.status, 'beyond');
  assert.equal(slow.endAt, null);
  assert.ok(slow.remainingMs > MAX_HORIZON_MS);
});

test('project — le facteur de rythme est appliqué puis borné', () => {
  const now = at(2026, 8, 31, 14, 0);
  const rate = rateToPerMs(60, 'minute');
  assert.equal(project({ total: 600, done: 0, ratePerMs: rate, now, speed: 2 }).remainingMs, 300000);
  assert.equal(project({ total: 600, done: 0, ratePerMs: rate, now, speed: 0.5 }).remainingMs, 1200000);
  // Hors bornes : ramené à MIN_SPEED / MAX_SPEED, jamais à zéro ni à l'infini.
  assert.equal(project({ total: 600, done: 0, ratePerMs: rate, now, speed: 0 }).remainingMs, 600000 / MIN_SPEED);
  assert.equal(project({ total: 600, done: 0, ratePerMs: rate, now, speed: 1e9 }).remainingMs, 600000 / MAX_SPEED);
  // Absente ou illisible : rythme inchangé.
  assert.equal(project({ total: 600, done: 0, ratePerMs: rate, now }).remainingMs, 600000);
  assert.equal(project({ total: 600, done: 0, ratePerMs: rate, now, speed: 'vite' }).remainingMs, 600000);
});

test('project — la fin qui déborde sur le lendemain se voit', () => {
  const now = at(2026, 8, 31, 23, 30);
  const p = project({ total: 120, done: 0, ratePerMs: rateToPerMs(1, 'minute'), now, speed: 1 });
  assert.equal(p.status, 'ok');
  assert.equal(p.endAt, at(2026, 9, 1, 1, 30));
  assert.equal(dayOffset(now, p.endAt), 1);
  assert.equal(dayOffset(now, now), 0);
  assert.equal(dayOffset(now, at(2026, 9, 4, 2, 0)), 4);
  assert.equal(dayOffset(Number.NaN, now), 0);
});

test('rateForTarget — le débit à tenir, et ce qui n’en a pas', () => {
  const now = at(2026, 8, 31, 14, 0);
  const r = rateForTarget({ total: 600, done: 100, now, targetAt: at(2026, 8, 31, 15, 0) });
  assert.equal(r.status, 'ok');
  assert.equal(r.remaining, 500);
  assert.equal(r.windowMs, 3600000);
  assert.equal(perMsToRate(r.ratePerMs, 'hour'), 500);

  // Fenêtre nulle : un refus, pas une cadence infinie.
  const none = rateForTarget({ total: 600, done: 0, now, targetAt: now });
  assert.equal(none.status, 'past');
  assert.equal(none.ratePerMs, 0);

  assert.equal(rateForTarget({ total: 600, done: 0, now, targetAt: now - 1 }).status, 'past');
  assert.equal(rateForTarget({ total: 600, done: 600, now, targetAt: now + 3600000 }).status, 'finished');
  assert.equal(rateForTarget({ total: 600, done: 900, now, targetAt: now + 3600000 }).status, 'finished');
  assert.equal(rateForTarget({ total: 0, done: 0, now, targetAt: now + 1000 }).status, 'invalid');
  assert.equal(rateForTarget({ total: 10, done: 0, now, targetAt: 'demain' }).status, 'invalid');
});

test('breakdown — découpage, et durées nulles ou absurdes', () => {
  assert.deepEqual(breakdown(0), { days: 0, hours: 0, minutes: 0, seconds: 0, total: 0 });
  assert.deepEqual(breakdown(90061000), { days: 1, hours: 1, minutes: 1, seconds: 1, total: 90061 });
  assert.deepEqual(breakdown(-5), { days: 0, hours: 0, minutes: 0, seconds: 0, total: 0 });
  assert.deepEqual(breakdown(Number.NaN), { days: 0, hours: 0, minutes: 0, seconds: 0, total: 0 });
  assert.deepEqual(breakdown(Infinity), { days: 0, hours: 0, minutes: 0, seconds: 0, total: 0 });
  assert.equal(breakdown(999).total, 0);   // moins d'une seconde
});

test('parseLocalDateTime — forme imposée, date impossible refusée', () => {
  assert.equal(parseLocalDateTime('2026-08-31T14:30'), at(2026, 8, 31, 14, 30));
  assert.equal(parseLocalDateTime('2026-08-31T14:30:45'), at(2026, 8, 31, 14, 30, 45));
  assert.equal(toLocalDateTime(at(2026, 8, 31, 14, 30)), '2026-08-31T14:30');
  assert.equal(parseLocalDateTime(toLocalDateTime(at(2026, 1, 5, 7, 9))), at(2026, 1, 5, 7, 9));

  assert.equal(parseLocalDateTime('2026-02-30T10:00'), null);   // n'existe pas
  assert.equal(parseLocalDateTime('2026-13-01T10:00'), null);
  assert.equal(parseLocalDateTime('2026-08-31T25:00'), null);
  assert.equal(parseLocalDateTime('2026-08-31T10:60'), null);
  assert.equal(parseLocalDateTime('1969-12-31T23:59'), null);
  assert.equal(parseLocalDateTime('31/08/2026 14:30'), null);
  assert.equal(parseLocalDateTime('2026-08-31'), null);
  assert.equal(parseLocalDateTime(''), null);
  assert.equal(parseLocalDateTime(null), null);
  assert.equal(toLocalDateTime(Number.NaN), '');
});

/* -------------------------- Entrée hostile -------------------------- */

test('entrée hostile — rien ne pollue le prototype, rien ne fige l’onglet', () => {
  // Un état ressorti d'un `localStorage` trafiqué.
  const hostile = JSON.parse('{"total":"1000","done":"0","__proto__":{"polluted":true},"ratePerMs":1}');
  const p = project({ ...hostile, now: at(2026, 8, 31, 12, 0) });
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(p.status, 'ok');
  assert.equal(Object.hasOwn(p, 'polluted'), false);
  // La sortie ne reprend que des champs connus : rien n'a été recopié.
  assert.deepEqual(Object.keys(p).sort(), ['endAt', 'percent', 'ratePerMs', 'remaining', 'remainingMs', 'status'].sort());

  // Une chaîne très longue est refusée sur sa longueur, pas parcourue.
  const started = Date.now();
  assert.equal(parseQuantity('9'.repeat(5_000_000)), null);
  assert.equal(parseLocalDateTime('2026-08-31T14:30'.padEnd(5_000_000, '0')), null);
  assert.ok(Date.now() - started < 1000, 'le refus doit être immédiat');

  // Des clés dangereuses en guise d'unité ou de mode ne sortent pas du domaine.
  assert.equal(rateToPerMs(1000, 'constructor'), 1);
  assert.equal(perMsToRate(1, 'prototype'), 1000);
  assert.ok(RATE_UNITS.every((u) => Object.hasOwn(UNIT_MS, u)));
  assert.throws(() => { UNIT_MS.second = 1; }, TypeError);   // le barème est gelé
});
