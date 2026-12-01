/* Fuseaux horaires : l'arithmétique déduite d'`Intl`, et ce qu'elle refuse.

   Aucune valeur attendue n'est recopiée d'une table de fuseaux : elles sont
   toutes déduites de faits stables et publics (Paris est à UTC+1 en janvier,
   Kolkata à UTC+5:30 toute l'année, le dimanche de fin octobre l'Europe
   recule ses pendules). C'est exactement ce que le module promet — savoir des
   fuseaux ce que le navigateur en sait, et rien de plus.

   Node porte la même base tzdata que les navigateurs : ces tests valent donc
   pour les deux. Les instants sont tous construits en UTC (`Date.UTC`), pour
   qu'une machine réglée sur un autre fuseau ne change aucun résultat. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_ZONES, CURSOR_STEP,
  isValidZone, listZones, localZone, zoneParts, zoneDayNumber,
  offsetMinutes, formatOffset, offsetDelta,
  instantFromWallClock, startOfDay, startOfNextDay, hoursInDay,
  findTransition, nextTransition, observesDst,
  sanitizeZones, cityOf, regionOf, searchZones,
  isBusinessHour, buildGrid, commonSlots,
  formatClock, formatDayOffset, parseIsoDate, formatIsoDate, clampCursor,
  resetCaches,
} from '../public/js/lib/timezones.js';

const utc = (y, m, d, hh = 0, mm = 0) => Date.UTC(y, m - 1, d, hh, mm, 0);

/* ------------------------------- Validation ------------------------------- */

test('isValidZone — Intl est la seule autorité', () => {
  assert.equal(isValidZone('Europe/Paris'), true);
  assert.equal(isValidZone('UTC'), true);
  assert.equal(isValidZone('Asia/Kolkata'), true);

  assert.equal(isValidZone('Mars/Olympus_Mons'), false);
  assert.equal(isValidZone(''), false);
  assert.equal(isValidZone('   '), false);
  assert.equal(isValidZone('x'.repeat(200)), false);      // borne de longueur
  assert.equal(isValidZone(null), false);
  assert.equal(isValidZone(42), false);
  assert.equal(isValidZone({ toString: () => 'Europe/Paris' }), false);
});

test('listZones — la liste vient d’Intl, jamais d’une table embarquée', () => {
  const zones = listZones();
  assert.ok(zones.length > 100, `liste trop courte : ${zones.length}`);
  assert.ok(zones.includes('Europe/Paris'));
  assert.ok(zones.includes('Asia/Tokyo'));
  for (const z of zones) assert.equal(typeof z, 'string');
  assert.ok(isValidZone(localZone()));
});

/* --------------------------------- Décalages --------------------------------- */

test('offsetMinutes — le décalage suit la saison', () => {
  // Paris : UTC+1 en janvier, UTC+2 en juillet. C'est le fait le plus stable
  // de tout le fichier.
  assert.equal(offsetMinutes('Europe/Paris', utc(2026, 1, 15, 12)), 60);
  assert.equal(offsetMinutes('Europe/Paris', utc(2026, 7, 15, 12)), 120);

  // Kolkata ne change jamais, et son décalage n'est pas un multiple d'une heure.
  assert.equal(offsetMinutes('Asia/Kolkata', utc(2026, 1, 15, 12)), 330);
  assert.equal(offsetMinutes('Asia/Kolkata', utc(2026, 7, 15, 12)), 330);

  // Katmandou : quarante-cinq minutes, le cas qui casse les implémentations
  // qui raisonnent en heures entières.
  assert.equal(offsetMinutes('Asia/Kathmandu', utc(2026, 7, 15, 12)), 345);

  // L'hémisphère sud est en avance quand le nord est en retard.
  assert.equal(offsetMinutes('Pacific/Auckland', utc(2026, 1, 15, 12)), 13 * 60);

  assert.equal(offsetMinutes('UTC', utc(2026, 6, 1)), 0);
});

test('formatOffset — signe, zéro et demi-heures', () => {
  assert.equal(formatOffset(120), 'UTC+02:00');
  assert.equal(formatOffset(-330), 'UTC−05:30');
  assert.equal(formatOffset(345), 'UTC+05:45');
  assert.equal(formatOffset(0), 'UTC±00:00');
  assert.equal(formatOffset(120, { utcPrefix: false }), '+02:00');
  assert.equal(formatOffset(Number.NaN), 'UTC±00:00');
  assert.equal(formatOffset('nope'), 'UTC±00:00');
});

test('offsetDelta — l’écart entre deux fuseaux au même instant', () => {
  const at = utc(2026, 7, 15, 12);
  assert.equal(offsetDelta('Europe/Paris', 'UTC', at), 120);
  assert.equal(offsetDelta('UTC', 'Europe/Paris', at), -120);
  assert.equal(offsetDelta('Asia/Kolkata', 'Europe/Paris', at), 330 - 120);
});

test('zoneParts — la même seconde, deux horloges murales', () => {
  const at = utc(2026, 7, 15, 22, 30);
  const paris = zoneParts('Europe/Paris', at);
  assert.deepEqual(
    [paris.year, paris.month, paris.day, paris.hour, paris.minute],
    [2026, 7, 16, 0, 30],                                  // déjà demain à Paris
  );
  const tokyo = zoneParts('Asia/Tokyo', at);
  assert.deepEqual([tokyo.day, tokyo.hour], [16, 7]);

  assert.equal(zoneDayNumber('Europe/Paris', at) - zoneDayNumber('UTC', at), 1);
  assert.throws(() => zoneParts('UTC', Number.NaN), TypeError);
  assert.throws(() => zoneParts('UTC', Infinity), TypeError);
});

/* ----------------------------- Horloge → instant ----------------------------- */

test('instantFromWallClock — l’aller-retour tient, été comme hiver', () => {
  for (const [zone, wall] of [
    ['Europe/Paris', { year: 2026, month: 1, day: 15, hour: 9, minute: 0 }],
    ['Europe/Paris', { year: 2026, month: 7, day: 15, hour: 9, minute: 0 }],
    ['Asia/Kathmandu', { year: 2026, month: 7, day: 15, hour: 9, minute: 30 }],
    ['America/New_York', { year: 2026, month: 11, day: 2, hour: 14, minute: 15 }],
  ]) {
    const at = instantFromWallClock(zone, wall);
    const back = zoneParts(zone, at);
    assert.deepEqual(
      [back.year, back.month, back.day, back.hour, back.minute],
      [wall.year, wall.month, wall.day, wall.hour, wall.minute],
      `aller-retour rompu pour ${zone}`,
    );
  }
});

test('instantFromWallClock — l’heure qui n’existe pas tombe après le saut', () => {
  // 29 mars 2026, 02:30 à Paris : cette minute n'existe pas, les pendules
  // sautent de 02:00 à 03:00. On rend l'instant décalé du saut, soit 03:30.
  const at = instantFromWallClock('Europe/Paris', { year: 2026, month: 3, day: 29, hour: 2, minute: 30 });
  const back = zoneParts('Europe/Paris', at);
  assert.deepEqual([back.hour, back.minute], [3, 30]);

  assert.throws(() => instantFromWallClock('UTC', { year: Number.NaN, month: 1, day: 1 }), TypeError);
});

test('journées de 23 et 25 heures', () => {
  // Europe : dernier dimanche de mars (23 h), dernier dimanche d'octobre (25 h).
  assert.equal(hoursInDay('Europe/Paris', { year: 2026, month: 3, day: 29 }), 23);
  assert.equal(hoursInDay('Europe/Paris', { year: 2026, month: 10, day: 25 }), 25);
  assert.equal(hoursInDay('Europe/Paris', { year: 2026, month: 6, day: 15 }), 24);
  assert.equal(hoursInDay('Asia/Kolkata', { year: 2026, month: 3, day: 29 }), 24);

  const start = startOfDay('Europe/Paris', { year: 2026, month: 10, day: 25 });
  const next = startOfNextDay('Europe/Paris', { year: 2026, month: 10, day: 25 });
  assert.equal((next - start) / 3600000, 25);
  assert.equal(zoneParts('Europe/Paris', start).hour, 0);

  // Le passage d'un mois à l'autre ne doit pas se perdre.
  const end = startOfNextDay('Europe/Paris', { year: 2026, month: 12, day: 31 });
  const p = zoneParts('Europe/Paris', end);
  assert.deepEqual([p.year, p.month, p.day, p.hour], [2027, 1, 1, 0]);
});

/* --------------------------- Changements d'heure --------------------------- */

test('findTransition — trouvé à la minute près, ou pas du tout', () => {
  // 25 octobre 2026 : l'Europe recule à 03:00 locale (01:00 UTC).
  const found = findTransition('Europe/Paris', utc(2026, 10, 24), utc(2026, 10, 26));
  assert.ok(found, 'changement d’octobre introuvable');
  assert.equal(found.at, utc(2026, 10, 25, 1, 0));
  assert.equal(found.before, 120);
  assert.equal(found.after, 60);
  assert.equal(found.delta, -60);

  // Une journée ordinaire n'en contient aucun.
  assert.equal(findTransition('Europe/Paris', utc(2026, 6, 1), utc(2026, 6, 2)), null);
  // Un fuseau sans heure d'été n'en a jamais.
  assert.equal(findTransition('Asia/Tokyo', utc(2026, 1, 1), utc(2027, 1, 1), { step: 86400000 }), null);

  // Intervalles absurdes : refus franc, pas de boucle.
  assert.equal(findTransition('Europe/Paris', utc(2026, 10, 26), utc(2026, 10, 24)), null);
  assert.equal(findTransition('Europe/Paris', Number.NaN, utc(2026, 10, 26)), null);
  assert.equal(findTransition('Europe/Paris', utc(2026, 10, 24), Infinity), null);
});

test('nextTransition — le prochain, sur l’horizon d’un an', () => {
  const from = utc(2026, 8, 31, 12);
  const next = nextTransition('Europe/Paris', from);
  assert.ok(next);
  assert.equal(next.at, utc(2026, 10, 25, 1, 0));
  assert.equal(next.delta, -60);

  // Puis le suivant est celui du printemps.
  const after = nextTransition('Europe/Paris', next.at + 60000);
  assert.equal(after.at, utc(2027, 3, 28, 1, 0));
  assert.equal(after.delta, 60);

  assert.equal(nextTransition('Asia/Tokyo', from), null);
  assert.equal(nextTransition('UTC', from), null);
  assert.equal(nextTransition('Europe/Paris', Number.NaN), null);

  assert.equal(observesDst('Europe/Paris', from), true);
  assert.equal(observesDst('Asia/Kolkata', from), false);
});

/* ------------------------------ Liste et recherche ------------------------------ */

test('sanitizeZones — l’entrée du localStorage est réputée hostile', () => {
  assert.deepEqual(sanitizeZones(['Europe/Paris', 'UTC']), ['Europe/Paris', 'UTC']);
  assert.deepEqual(sanitizeZones(['Europe/Paris', 'Europe/Paris']), ['Europe/Paris']);
  assert.deepEqual(sanitizeZones([' Europe/Paris ']), ['Europe/Paris']);

  // Pollution de prototype : les clés dangereuses ne sont pas des fuseaux.
  assert.deepEqual(sanitizeZones(['__proto__', 'constructor', 'prototype', 'UTC']), ['UTC']);
  assert.equal({}.polluted, undefined);

  // Types exotiques, objets piégés, valeurs nulles : tout est écarté.
  assert.deepEqual(sanitizeZones([null, 42, {}, [], { toString: () => 'UTC' }, 'UTC']), ['UTC']);
  assert.deepEqual(sanitizeZones('Europe/Paris'), []);
  assert.deepEqual(sanitizeZones(null), []);
  assert.deepEqual(sanitizeZones(undefined), []);

  // Le nombre est plafonné, et le plafond demandé ne peut pas être desserré.
  const many = Array.from({ length: 5000 }, () => 'Europe/Paris');
  assert.deepEqual(sanitizeZones(many), ['Europe/Paris']);
  const distinct = listZones().slice(0, 200);
  assert.equal(sanitizeZones(distinct).length, MAX_ZONES);
  assert.equal(sanitizeZones(distinct, { max: 1000 }).length, MAX_ZONES);
  assert.equal(sanitizeZones(distinct, { max: 3 }).length, 3);
});

test('cityOf / regionOf — du texte, jamais du balisage', () => {
  assert.equal(cityOf('America/New_York'), 'New York');
  assert.equal(cityOf('Europe/Paris'), 'Paris');
  assert.equal(cityOf('America/Argentina/Buenos_Aires'), 'Buenos Aires');
  assert.equal(cityOf('UTC'), 'UTC');
  assert.equal(cityOf(null), '');
  assert.equal(regionOf('Europe/Paris'), 'Europe');
  assert.equal(regionOf('UTC'), '');
  assert.equal(regionOf(42), '');
});

test('searchZones — accents ignorés, requête hostile bornée', () => {
  const all = listZones();
  assert.deepEqual(searchZones(all, 'paris'), ['Europe/Paris']);
  assert.deepEqual(searchZones(all, 'PARIS'), ['Europe/Paris']);
  assert.deepEqual(searchZones(all, 'new york'), ['America/New_York']);
  assert.deepEqual(searchZones(all, 'new_york'), ['America/New_York']);
  assert.ok(searchZones(all, 'europe').includes('Europe/Paris'));
  assert.deepEqual(searchZones(all, 'zzzznope'), []);

  // La ville l'emporte sur la région : « Tokyo » sort avant les autres.
  assert.equal(searchZones(all, 'tokyo')[0], 'Asia/Tokyo');

  // Requête vide : la liste, mais bornée — pas les six cents fuseaux.
  assert.equal(searchZones(all, '').length, 60);
  assert.equal(searchZones(all, '   ', { limit: 5 }).length, 5);
  assert.equal(searchZones(all, 'a', { limit: 10000 }).length <= 300, true);

  // Collage démesuré : borné à l'entrée, aucun blocage.
  assert.deepEqual(searchZones(all, 'x'.repeat(500000)), []);
  // Une requête qui ne contient que des séparateurs retombe sur la liste.
  assert.equal(searchZones(all, '///', { limit: 3 }).length, 3);
  assert.deepEqual(searchZones(null, 'paris'), []);
  assert.deepEqual(searchZones(all, null, { limit: 2 }).length, 2);
});

/* --------------------------------- La grille --------------------------------- */

test('isBusinessHour — bornes incluses puis exclues, et le passage de minuit', () => {
  assert.equal(isBusinessHour(9, 9, 18), true);
  assert.equal(isBusinessHour(17, 9, 18), true);
  assert.equal(isBusinessHour(18, 9, 18), false);
  assert.equal(isBusinessHour(8, 9, 18), false);

  // Une plage qui enjambe minuit est lue comme telle.
  assert.equal(isBusinessHour(23, 22, 6), true);
  assert.equal(isBusinessHour(3, 22, 6), true);
  assert.equal(isBusinessHour(12, 22, 6), false);

  // Plage vide, valeurs impossibles.
  assert.equal(isBusinessHour(12, 9, 9), false);
  assert.equal(isBusinessHour(25, 9, 18), false);
  assert.equal(isBusinessHour(-1, 9, 18), false);
  assert.equal(isBusinessHour(9.5, 9, 18), false);
  assert.equal(isBusinessHour('9', 9, 18), false);
  // Bornes illisibles : on retombe sur 9 → 18 plutôt que sur n'importe quoi.
  assert.equal(isBusinessHour(10, 'x', null), true);
});

test('buildGrid — une colonne par heure, une ligne par fuseau', () => {
  const day = { year: 2026, month: 6, day: 15 };
  const start = startOfDay('Europe/Paris', day);
  const grid = buildGrid({
    zones: ['Europe/Paris', 'America/New_York', 'Asia/Kolkata'],
    reference: 'Europe/Paris', dayStartMs: start,
  });

  assert.equal(grid.columns.length, 24);
  assert.equal(grid.rows.length, 3);
  assert.equal(grid.reference, 'Europe/Paris');

  const [paris, ny, kolkata] = grid.rows;
  assert.equal(paris.cells[0].hour, 0);
  assert.equal(paris.deltaMinutes, 0);
  assert.equal(paris.offsetMinutes, 120);

  // Minuit à Paris, c'est la veille à 18 h à New York.
  assert.equal(ny.cells[0].hour, 18);
  assert.equal(ny.cells[0].dayOffset, -1);
  assert.equal(ny.deltaMinutes, -6 * 60);

  // Kolkata est en avance de trois heures et demie sur Paris.
  assert.deepEqual([kolkata.cells[0].hour, kolkata.cells[0].minute], [3, 30]);
  assert.equal(kolkata.deltaMinutes, 210);
  assert.equal(kolkata.cells[0].dayOffset, 0);

  // Aucun changement d'heure un 15 juin.
  assert.ok(grid.rows.every((r) => r.cells.every((c) => c.transition === null)));

  // 15 h à Paris, c'est 9 h à New York : ouvrable des deux côtés…
  assert.equal(paris.cells[15].business, true);
  assert.equal(ny.cells[14].business, false);            // 8 h, avant 9 h
  assert.equal(ny.cells[15].business, true);
  // …mais 18 h 30 à Kolkata, qui a fermé. Trois fuseaux si écartés n'ont
  // aucune heure commune : c'est précisément ce que l'outil doit dire.
  assert.equal(kolkata.cells[15].business, false);
  assert.ok(grid.commonHours.every((x) => x === false));

  // À deux, en revanche, le créneau existe.
  const pair = buildGrid({
    zones: ['Europe/Paris', 'Asia/Kolkata'], reference: 'Europe/Paris', dayStartMs: start,
  });
  assert.deepEqual(commonSlots(pair.commonHours), [{ from: 9, to: 14 }]);
});

test('buildGrid — le changement d’heure du jour est signalé dans sa cellule', () => {
  const day = { year: 2026, month: 10, day: 25 };
  const start = startOfDay('Europe/Paris', day);
  const grid = buildGrid({
    zones: ['Europe/Paris', 'Asia/Kolkata'],
    reference: 'Europe/Paris', dayStartMs: start, hours: hoursInDay('Europe/Paris', day),
  });

  assert.equal(grid.columns.length, 25);                 // la journée en dure 25
  const marked = grid.rows[0].cells
    .map((c, i) => (c.transition ? i : null))
    .filter((i) => i !== null);
  assert.deepEqual(marked, [2], 'le recul se produit dans la troisième heure');
  assert.equal(grid.rows[0].cells[2].transition.delta, -60);
  // Kolkata traverse la même journée sans rien changer.
  assert.ok(grid.rows[1].cells.every((c) => c.transition === null));
});

test('buildGrid — les décalages de ligne se lisent à l’instant du curseur', () => {
  // 25 octobre 2026 : Paris passe de UTC+2 à UTC+1 à 03:00 locale, Lagos ne
  // bouge pas. À minuit Lagos a une heure de retard sur Paris ; à midi, plus.
  const day = { year: 2026, month: 10, day: 25 };
  const start = startOfDay('Europe/Paris', day);
  const args = { zones: ['Europe/Paris', 'Africa/Lagos'], reference: 'Europe/Paris', dayStartMs: start, hours: 25 };

  const atMidnight = buildGrid({ ...args, atMs: start });
  assert.equal(atMidnight.rows[1].deltaMinutes, -60);
  assert.equal(atMidnight.rows[0].offsetMinutes, 120);

  const atNoon = buildGrid({ ...args, atMs: start + 13 * 3600000 });   // 12 h locales
  assert.equal(atNoon.rows[1].deltaMinutes, 0);
  assert.equal(atNoon.rows[0].offsetMinutes, 60);

  // Sans `atMs`, on retombe sur le début de journée ; une valeur illisible aussi.
  assert.equal(buildGrid(args).rows[1].deltaMinutes, -60);
  assert.equal(buildGrid({ ...args, atMs: Number.NaN }).rows[1].deltaMinutes, -60);
});

test('buildGrid — entrée hostile : bornée, jamais fatale', () => {
  const start = startOfDay('UTC', { year: 2026, month: 6, day: 15 });

  // Fuseaux inconnus : écartés en silence, la grille reste cohérente.
  const grid = buildGrid({ zones: ['Mars/Base', 'UTC', '__proto__'], reference: 'Mars/Base', dayStartMs: start });
  assert.deepEqual(grid.rows.map((r) => r.zone), ['UTC']);
  assert.equal(grid.reference, 'UTC');

  // Liste démesurée : plafonnée à MAX_ZONES.
  const many = buildGrid({
    zones: Array.from({ length: 500 }, () => 'UTC'), reference: 'UTC', dayStartMs: start,
  });
  assert.equal(many.rows.length, MAX_ZONES);

  // Nombre d'heures aberrant : ramené dans [1, 48].
  assert.equal(buildGrid({ zones: ['UTC'], reference: 'UTC', dayStartMs: start, hours: 1e9 }).columns.length, 48);
  assert.equal(buildGrid({ zones: ['UTC'], reference: 'UTC', dayStartMs: start, hours: -5 }).columns.length, 1);
  assert.equal(buildGrid({ zones: ['UTC'], reference: 'UTC', dayStartMs: start, hours: 'x' }).columns.length, 24);

  // Heures ouvrables illisibles : repli sur 9 → 18.
  const bad = buildGrid({
    zones: ['UTC'], reference: 'UTC', dayStartMs: start,
    business: { start: '__proto__', end: Infinity },
  });
  assert.deepEqual(bad.business, { start: 9, end: 18 });

  // Ni tableau, ni instant : refus franc.
  assert.deepEqual(buildGrid({ zones: null, reference: 'UTC', dayStartMs: start }).rows, []);
  assert.throws(() => buildGrid({ zones: ['UTC'], reference: 'UTC', dayStartMs: Number.NaN }), TypeError);

  // Sans fuseau, aucun créneau ne « convient à tout le monde ».
  const empty = buildGrid({ zones: [], reference: 'UTC', dayStartMs: start });
  assert.ok(empty.commonHours.every((x) => x === false));
});

test('commonSlots — les plages contiguës, et rien d’autre', () => {
  assert.deepEqual(commonSlots([false, true, true, false, true]), [{ from: 1, to: 2 }, { from: 4, to: 4 }]);
  assert.deepEqual(commonSlots([true, true]), [{ from: 0, to: 1 }]);
  assert.deepEqual(commonSlots([false, false]), []);
  assert.deepEqual(commonSlots([]), []);
  assert.deepEqual(commonSlots(null), []);
});

/* --------------------------------- Formats --------------------------------- */

test('formatClock — 24 h, 12 h, et les valeurs impossibles', () => {
  assert.equal(formatClock(9, 5), '09:05');
  assert.equal(formatClock(23, 59), '23:59');
  assert.equal(formatClock(0, 0, { hour12: true }), '12:00 AM');
  assert.equal(formatClock(12, 30, { hour12: true }), '12:30 PM');
  assert.equal(formatClock(13, 0, { hour12: true }), '1:00 PM');
  assert.equal(formatClock(11, 59, { hour12: true }), '11:59 AM');
  assert.equal(formatClock(Number.NaN, 0), '--:--');
  assert.equal(formatClock('x', 'y'), '--:--');
});

test('formatDayOffset — le lendemain, la veille, ou rien', () => {
  assert.equal(formatDayOffset(0), '');
  assert.equal(formatDayOffset(1), '+1');
  assert.equal(formatDayOffset(-1), '−1');
  assert.equal(formatDayOffset(Number.NaN), '');
  assert.equal(formatDayOffset('x'), '');
});

test('parseIsoDate — la date lue sans passer par new Date', () => {
  assert.deepEqual(parseIsoDate('2026-08-31'), { year: 2026, month: 8, day: 31 });
  assert.deepEqual(parseIsoDate(' 2026-02-29 '), null);   // 2026 n'est pas bissextile
  assert.deepEqual(parseIsoDate('2024-02-29'), { year: 2024, month: 2, day: 29 });
  assert.equal(parseIsoDate('2026-13-01'), null);
  assert.equal(parseIsoDate('2026-04-31'), null);         // avril n'a pas 31 jours
  assert.equal(parseIsoDate('2026-8-1'), null);
  assert.equal(parseIsoDate('31/08/2026'), null);
  assert.equal(parseIsoDate(''), null);
  assert.equal(parseIsoDate(null), null);
  assert.equal(parseIsoDate('2026-08-31T12:00'), null);
  assert.equal(formatIsoDate({ year: 2026, month: 8, day: 3 }), '2026-08-03');
});

test('clampCursor — ramené sur son pas et dans la journée', () => {
  assert.equal(clampCursor(0), 0);
  assert.equal(clampCursor(547), 540);                    // au quart d'heure le plus proche
  assert.equal(clampCursor(548), 555);
  assert.equal(clampCursor(-100), 0);
  assert.equal(clampCursor(1e9), 24 * 60 - CURSOR_STEP);
  assert.equal(clampCursor(Number.NaN), 0);
  assert.equal(clampCursor('nope'), 0);

  // Une journée de 25 heures offre une heure de plus au curseur.
  assert.equal(clampCursor(1e9, { hours: 25 }), 25 * 60 - CURSOR_STEP);
  assert.equal(clampCursor(1e9, { hours: 23 }), 23 * 60 - CURSOR_STEP);
  // Un pas aberrant retombe sur le pas par défaut, jamais sur zéro.
  assert.equal(clampCursor(100, { step: 0 }), 105);
  assert.equal(clampCursor(100, { step: -5 }), 105);
});

test('les caches internes se vident sans casser le module', () => {
  const before = offsetMinutes('Europe/Paris', utc(2026, 7, 1, 12));
  resetCaches();
  assert.equal(offsetMinutes('Europe/Paris', utc(2026, 7, 1, 12)), before);

  // Un flot d'identifiants inventés ne doit pas faire enfler les caches :
  // ils se vident au plafond, et le module continue de répondre juste.
  for (let i = 0; i < 2000; i++) isValidZone(`Nope/Zone_${i}`);
  assert.equal(isValidZone('Europe/Paris'), true);
  assert.equal(offsetMinutes('Europe/Paris', utc(2026, 7, 1, 12)), before);
});
