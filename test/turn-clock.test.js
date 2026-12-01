/* L'horloge de tour.

   Toutes les fonctions prennent l'instant en argument — rien n'appelle
   `Date.now()` — ce qui permet de rejouer une partie entière en quelques
   microsecondes plutôt qu'en trois minutes. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createMatch, advance, pause, resume, reverse, seat, summary, readout,
  nextSeat, currentSpent, MODES, MIN_PLAYERS, MAX_PLAYERS, WARN_MS, WARN_SOUND_MS,
} from '../public/js/lib/turnclock.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const NAMES = ['Alice', 'Bob', 'Camille', 'Daniel'];

test('createMatch — les trois modes, les noms, et les refus', () => {
  assert.deepEqual(MODES, ['cumulative', 'budget', 'perTurn']);
  const m = createMatch({ players: NAMES, now: 0 });
  assert.equal(m.players.length, 4);
  assert.equal(m.current, 0);
  assert.equal(m.direction, 1);
  assert.equal(m.mode, 'cumulative');

  // Un nom vide prend son numéro de siège plutôt que de rester vide.
  assert.equal(createMatch({ players: ['', '  '], now: 0 }).players[1].name, 'Joueur 2');
  // Un mode inconnu retombe sur le temps cumulé.
  assert.equal(createMatch({ players: NAMES, mode: '__proto__', now: 0 }).mode, 'cumulative');

  assert.throws(() => createMatch({ players: ['Seul'] }), /au moins 2 joueurs/);
  assert.throws(() => createMatch({ players: Array.from({ length: MAX_PLAYERS + 1 }, (_, i) => `J${i}`) }), /Pas plus de 12/);
  assert.equal(MIN_PLAYERS, 2);
});

test('advance — le temps est bien porté au compte du joueur qui vient de jouer', () => {
  let m = createMatch({ players: NAMES, now: 1000 });
  m = advance(m, 4000);                       // Alice a joué 3 s
  assert.equal(m.players[0].totalMs, 3000);
  assert.deepEqual(m.players[0].turns, [3000]);
  assert.equal(m.current, 1);
  assert.equal(m.turnCount, 1);

  m = advance(m, 5500);                       // Bob a joué 1,5 s
  assert.equal(m.players[1].totalMs, 1500);
  assert.equal(m.current, 2);
  // Et les autres n'ont rien consommé.
  assert.equal(m.players[2].totalMs, 0);
  assert.equal(m.players[3].totalMs, 0);
});

test('l’état est immuable : chaque fonction rend un nouvel état', () => {
  const before = createMatch({ players: NAMES, now: 0 });
  const after = advance(before, 5000);
  assert.notEqual(before, after);
  assert.equal(before.players[0].totalMs, 0, 'l’état d’origine ne doit pas bouger');
  assert.equal(after.players[0].totalMs, 5000);
  assert.notEqual(before.players[0], after.players[0]);
});

test('nextSeat et reverse — le sens de rotation se renverse en cours de partie', () => {
  let m = createMatch({ players: NAMES, now: 0 });
  assert.equal(nextSeat(m), 1);
  m = advance(m, 100);                        // siège 1
  m = reverse(m);
  assert.equal(m.direction, -1);
  assert.equal(nextSeat(m), 0);
  m = advance(m, 200);
  assert.equal(m.current, 0);
  m = advance(m, 300);
  assert.equal(m.current, 3, 'le tour boucle par le bas');
});

test('sauter un tour ne compte pas de temps pour celui qu’on saute', () => {
  let m = createMatch({ players: NAMES, now: 0 });
  m = advance(m, 2000, { skip: true });
  assert.equal(m.players[0].totalMs, 0, 'un tour sauté n’est pas un tour joué');
  assert.deepEqual(m.players[0].turns, []);
  assert.equal(m.turnCount, 0);
  assert.equal(m.current, 1);
});

test('pause et reprise — le temps ne court pas pendant l’arrêt', () => {
  let m = createMatch({ players: NAMES, now: 0 });
  m = pause(m, 3000);
  assert.equal(m.paused, true);
  assert.equal(m.players[0].totalMs, 3000);
  assert.equal(currentSpent(m, 100000), 0, 'en pause, rien ne s’accumule');
  m = resume(m, 100000);
  assert.equal(m.paused, false);
  m = advance(m, 101000);
  assert.equal(m.players[0].totalMs, 4000, 'seule la seconde jouée après la reprise compte');
  // Une pause déjà posée, ou une reprise déjà faite, ne changent rien.
  assert.equal(pause(pause(m, 1), 2).players[0].totalMs, pause(m, 1).players[0].totalMs);
  assert.equal(resume(m, 5), m);
});

test('seat — donner le tour directement à quelqu’un', () => {
  let m = createMatch({ players: NAMES, now: 0 });
  m = seat(m, 2, 5000);
  assert.equal(m.current, 2);
  assert.equal(m.players[0].totalMs, 5000, 'le temps déjà couru reste au premier joueur');
  // Un siège hors table ne fait rien du tout.
  assert.equal(seat(m, 99, 6000), m);
  assert.equal(seat(m, -1, 6000), m);
  assert.equal(seat(m, 'x', 6000), m);
});

test('readout — ce que la bande affiche dans chaque mode', () => {
  const cumulative = createMatch({ players: NAMES, mode: 'cumulative', now: 0 });
  const r1 = readout(cumulative, 0, 4000);
  assert.equal(r1.elapsed, 4000);
  assert.equal(r1.remaining, null, 'en temps cumulé il n’y a rien à épuiser');
  assert.equal(r1.over, false);

  const budget = createMatch({ players: NAMES, mode: 'budget', budgetMs: 60000, now: 0 });
  const r2 = readout(budget, 0, 20000);
  assert.equal(r2.remaining, 40000);
  assert.equal(readout(budget, 0, 90000).remaining, -30000, 'le dépassement se lit en négatif');
  assert.equal(readout(budget, 0, 90000).over, true);
  assert.equal(readout(budget, 1, 90000).remaining, 60000, 'un joueur au repos garde son budget');

  const perTurn = createMatch({ players: NAMES, mode: 'perTurn', turnMs: 30000, now: 0 });
  assert.equal(readout(perTurn, 0, 10000).remaining, 20000);
  assert.equal(readout(perTurn, 1, 10000).remaining, 30000, 'la limite par tour se réinitialise');
});

test('summary — total, tour le plus long, et le tour en cours compté', () => {
  let m = createMatch({ players: NAMES, now: 0 });
  m = advance(m, 5000);        // Alice 5 s
  m = advance(m, 6000);        // Bob 1 s
  m = advance(m, 26000);       // Camille 20 s
  const sum = summary(m, 28000); // Daniel en cours depuis 2 s

  assert.equal(sum.totalMs, 28000, 'le tour en cours doit être compté');
  assert.equal(sum.players[0].totalMs, 5000);
  assert.equal(sum.players[2].totalMs, 20000);
  assert.equal(sum.players[3].totalMs, 2000);
  assert.equal(sum.longest.name, 'Camille');
  assert.equal(sum.longest.longestMs, 20000);
  assert.equal(sum.slowest.name, 'Camille');
  assert.equal(sum.players[0].averageMs, 5000);
  assert.equal(sum.players[1].turns, 1);
  // Et le bilan ne modifie pas la partie en cours.
  assert.equal(m.players[3].totalMs, 0);
});

test('les seuils d’alerte : le visuel avant le son', () => {
  assert.ok(WARN_MS > WARN_SOUND_MS, 'le signal visuel doit précéder le son');
  assert.equal(WARN_MS, 30000);
  assert.equal(WARN_SOUND_MS, 10000);
});

test('registre et catalogues — l’outil est déclaré des deux côtés', () => {
  const tool = TOOLS.find((x) => x.id === 'turn-clock');
  assert.ok(tool);
  assert.equal(tool.category, 'boardgames');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.turn-clock.${suffix}`]);
    assert.ok(FR[`tool.turn-clock.${suffix}`]);
  }
});
