/* Turn clock: the remedy to the player with analysis paralysis.

   The accounting is kept here, apart from the bands one taps: a clock is a
   state machine over timestamps, and a state machine over timestamps is
   exactly the kind of thing that should be testable without waiting three
   minutes for a turn to elapse. Every function takes the current instant as an
   argument — nothing here calls `Date.now()` — so a test replays a whole game
   in a handful of microseconds.

   The state is treated as immutable: each function returns a new state rather
   than mutating the one it was given. That is what makes "undo the last tap"
   possible in the tool without keeping a parallel history. */

import { t } from '../i18n.js';

/** Cumulative: we count, nobody runs out. */
/** Budget: n minutes for the whole game, chess-clock style. */
/** Per turn: n seconds per turn, given back at every turn. */
export const MODES = ['cumulative', 'budget', 'perTurn'];

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 12;
export const MAX_NAME = 24;
/** Longest budget or turn limit offered, in milliseconds. */
export const MAX_LIMIT = 6 * 3600 * 1000;
/** Warning threshold: the visual signal comes first, the sound after. */
export const WARN_MS = 30000;
export const WARN_SOUND_MS = 10000;

/** Creates a game. `now` is the instant the first turn starts. */
export function createMatch({ players, mode = 'cumulative', budgetMs = 900000, turnMs = 60000, now = 0 } = {}) {
  const names = (players || []).map((p, i) => {
    const text = typeof p === 'string' ? p.trim().slice(0, MAX_NAME) : '';
    return text || t('tc.playerDefault', { n: i + 1 });
  });
  if (names.length < MIN_PLAYERS) throw new Error(t('tc.err.tooFew', { n: MIN_PLAYERS }));
  if (names.length > MAX_PLAYERS) throw new Error(t('tc.err.tooMany', { n: MAX_PLAYERS }));
  const kind = MODES.includes(mode) ? mode : 'cumulative';
  const budget = Math.min(Math.max(Math.round(Number(budgetMs) || 0), 1000), MAX_LIMIT);
  const perTurn = Math.min(Math.max(Math.round(Number(turnMs) || 0), 1000), MAX_LIMIT);

  return {
    mode: kind,
    budgetMs: budget,
    turnMs: perTurn,
    direction: 1,
    paused: false,
    current: 0,
    since: now,
    turnCount: 0,
    players: names.map((name) => ({ name, totalMs: 0, turns: [] })),
  };
}

const copy = (state) => ({
  ...state,
  players: state.players.map((p) => ({ ...p, turns: [...p.turns] })),
});

/** Milliseconds the player in the seat has already spent on this turn. */
export function currentSpent(state, now) {
  if (state.paused) return 0;
  return Math.max(0, Number(now) - Number(state.since));
}

/**
 * What the giant readout shows for a player, in the mode in force.
 *
 * `remaining` is null in cumulative mode — there is nothing to run out of —
 * and negative once someone is over, because a table wants to know by how much
 * rather than see a clock stuck at zero.
 */
export function readout(state, index, now) {
  const running = index === state.current;
  const spent = running ? currentSpent(state, now) : 0;
  const player = state.players[index];
  const total = player.totalMs + spent;
  if (state.mode === 'cumulative') return { elapsed: total, remaining: null, running, over: false };
  if (state.mode === 'budget') {
    const remaining = state.budgetMs - total;
    return { elapsed: total, remaining, running, over: remaining < 0 };
  }
  const remaining = state.turnMs - spent;
  return { elapsed: total, remaining: running ? remaining : state.turnMs, running, over: running && remaining < 0 };
}

/** Books the time spent, without moving the seat. */
function bank(state, now) {
  const next = copy(state);
  const spent = currentSpent(state, now);
  if (spent > 0) {
    const p = next.players[next.current];
    p.totalMs += spent;
    p.turns.push(spent);
  }
  next.since = Number(now);
  return next;
}

/** Whose turn comes next, in the direction in force. */
export function nextSeat(state, step = 1) {
  const n = state.players.length;
  const dir = state.direction >= 0 ? 1 : -1;
  return (((state.current + dir * step) % n) + n) % n;
}

/**
 * A tap on the running band: their time stops, the next player's starts.
 * `skip` moves the seat on without booking a turn for the player skipped.
 */
export function advance(state, now, { skip = false } = {}) {
  const next = skip ? copy(state) : bank(state, now);
  next.current = nextSeat(state, 1);
  next.since = Number(now);
  next.paused = false;
  if (!skip) next.turnCount = state.turnCount + 1;
  return next;
}

/** Global pause, and the resume that goes with it. */
export function pause(state, now) {
  if (state.paused) return state;
  const next = bank(state, now);
  next.paused = true;
  return next;
}

export function resume(state, now) {
  if (!state.paused) return state;
  const next = copy(state);
  next.paused = false;
  next.since = Number(now);
  return next;
}

/** Reverses the rotation mid-game — a card, a rule, a mistake. */
export function reverse(state) {
  const next = copy(state);
  next.direction = state.direction >= 0 ? -1 : 1;
  return next;
}

/** Hands the seat to a named player: a table does not always play in order. */
export function seat(state, index, now) {
  const i = Math.round(Number(index));
  if (!Number.isInteger(i) || i < 0 || i >= state.players.length) return state;
  const next = bank(state, now);
  next.current = i;
  next.since = Number(now);
  next.paused = false;
  return next;
}

/**
 * End of game: total, per player, and the longest single turn.
 * The player still in the seat has their running turn counted in, otherwise
 * the last turn of the evening would always be missing from the tally.
 */
export function summary(state, now) {
  const closed = bank(state, now);
  const players = closed.players.map((p, i) => ({
    index: i,
    name: p.name,
    totalMs: p.totalMs,
    turns: p.turns.length,
    longestMs: p.turns.reduce((a, b) => Math.max(a, b), 0),
    averageMs: p.turns.length ? Math.round(p.totalMs / p.turns.length) : 0,
  }));
  const totalMs = players.reduce((a, p) => a + p.totalMs, 0);
  const longest = players.reduce((best, p) => (p.longestMs > (best?.longestMs ?? -1) ? p : best), null);
  return {
    totalMs,
    players,
    longest,
    slowest: players.slice().sort((a, b) => b.totalMs - a.totalMs)[0] || null,
  };
}
