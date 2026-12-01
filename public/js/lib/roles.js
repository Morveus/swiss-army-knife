/* Secret roles: dealing hidden cards by passing one device round the table.

   The compositions are data — a table of games, each with its roles, its
   camps and a preset that fits a usual number of players. Adding Avalon's
   Morgana, or a house rule, means adding a line, not writing code.

   What matters as much as the dealing is what is *not* here: no storage. The
   deal lives in the memory of the tab and dies with it, exactly like the
   history of the draw tool. A secret role left behind in the `localStorage` is
   a role anyone can read afterwards, on a device that gets passed around by
   definition — which is the whole point of the game and the whole risk. */

import { t } from '../i18n.js';
import { randomInt, shuffle } from './draw.js';

export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 30;

/* Camps, so a role can be summed up in one colour: `village` wins by day,
   `wolves` by night, `solo` for itself. */
export const CAMPS = ['village', 'wolves', 'solo'];

/**
 * The games, their roles, and a composition that works.
 *
 * `preset` is what the tool fills in for a table of `players` people; a table
 * changes any of it. `fill` marks the role that soaks up the remaining seats
 * (the plain villager), so a preset does not have to be rewritten for every
 * head count.
 */
export const GAMES = [
  {
    id: 'werewolf',
    roles: [
      { id: 'villager', camp: 'village', fill: true },
      { id: 'wolf', camp: 'wolves' },
      { id: 'seer', camp: 'village' },
      { id: 'witch', camp: 'village' },
      { id: 'hunter', camp: 'village' },
      { id: 'cupid', camp: 'village' },
      { id: 'littleGirl', camp: 'village' },
      { id: 'thief', camp: 'village' },
      { id: 'whiteWolf', camp: 'solo' },
    ],
    preset: { wolf: 2, seer: 1, witch: 1, hunter: 1 },
  },
  {
    id: 'mafia',
    roles: [
      { id: 'citizen', camp: 'village', fill: true },
      { id: 'mafioso', camp: 'wolves' },
      { id: 'detective', camp: 'village' },
      { id: 'doctor', camp: 'village' },
      { id: 'godfather', camp: 'wolves' },
    ],
    preset: { mafioso: 2, detective: 1, doctor: 1 },
  },
  {
    id: 'avalon',
    roles: [
      { id: 'loyal', camp: 'village', fill: true },
      { id: 'minion', camp: 'wolves' },
      { id: 'merlin', camp: 'village' },
      { id: 'percival', camp: 'village' },
      { id: 'assassin', camp: 'wolves' },
      { id: 'morgana', camp: 'wolves' },
      { id: 'mordred', camp: 'wolves' },
      { id: 'oberon', camp: 'wolves' },
    ],
    preset: { merlin: 1, percival: 1, assassin: 1, morgana: 1 },
  },
  {
    id: 'undercover',
    roles: [
      { id: 'civilian', camp: 'village', fill: true },
      { id: 'undercover', camp: 'wolves' },
      { id: 'mrWhite', camp: 'solo' },
    ],
    preset: { undercover: 1, mrWhite: 1 },
  },
];

export const gameById = (id) => GAMES.find((g) => g.id === id) || GAMES[0];

/** The composition a table of `players` starts from, filler included. */
export function presetFor(gameId, players) {
  const game = gameById(gameId);
  const n = Math.min(Math.max(Math.round(Number(players) || 0), MIN_PLAYERS), MAX_PLAYERS);
  const counts = Object.create(null);
  for (const role of game.roles) counts[role.id] = 0;
  let used = 0;
  for (const [id, count] of Object.entries(game.preset)) {
    if (!(id in counts)) continue;
    /* A preset must never outgrow the table: three wolves at a table of four
       is not a village, it is a misprint. */
    const take = Math.min(count, Math.max(0, n - used - 1));
    counts[id] = take;
    used += take;
  }
  const filler = game.roles.find((r) => r.fill);
  if (filler) counts[filler.id] = Math.max(0, n - used);
  return counts;
}

/**
 * Checks a composition against the head count.
 *
 * The answer is always a sentence, never a silent correction: too many roles,
 * too few, or exactly right. A tool that quietly drops a wolf to make the
 * numbers work has changed the game without telling anyone.
 */
export function checkComposition(counts, players) {
  const n = Math.round(Number(players) || 0);
  const total = Object.values(counts || {}).reduce((a, b) => a + (Number(b) || 0), 0);
  if (n < MIN_PLAYERS) return { ok: false, total, players: n, message: t('sr.err.tooFew', { n: MIN_PLAYERS }) };
  if (n > MAX_PLAYERS) return { ok: false, total, players: n, message: t('sr.err.tooMany', { n: MAX_PLAYERS }) };
  if (total > n) return { ok: false, total, players: n, message: t('sr.err.tooManyRoles', { n: total - n }) };
  if (total < n) return { ok: false, total, players: n, message: t('sr.err.tooFewRoles', { n: n - total }) };
  return { ok: true, total, players: n, message: t('sr.ok', { n }) };
}

/**
 * Deals the roles.
 *
 * The bag is built role by role, then shuffled once by the Fisher-Yates of
 * `lib/draw.js` on cryptographic randomness — a seeded deal would be a deal
 * anyone holding the seed could read, which for hidden roles is the one thing
 * that must never happen. This function is deliberately the only one of the
 * family that does not accept a seeded source.
 */
export function deal(counts, players, rand = randomInt) {
  const check = checkComposition(counts, players);
  if (!check.ok) throw new Error(check.message);
  const bag = [];
  for (const [id, count] of Object.entries(counts)) {
    for (let i = 0; i < Number(count); i++) bag.push(id);
  }
  return shuffle(bag, rand);
}

/** How many seats each camp holds, for the end-of-game recap. */
export function campTally(gameId, dealt) {
  const game = gameById(gameId);
  /* Keys come from the CAMPS constant, never from the deal, so a plain object
     is safe here — and a plain object is what a caller can compare. */
  const tally = {};
  for (const camp of CAMPS) tally[camp] = 0;
  for (const id of dealt) {
    const role = game.roles.find((r) => r.id === id);
    if (role) tally[role.camp]++;
  }
  return tally;
}
