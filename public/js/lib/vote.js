/* Secret vote: one device goes round, everyone votes, nothing leaks.

   Used for the bluffing games — Werewolf, The Resistance — as much as for
   choosing what to play tonight. Three rules hold the whole file together:

   - **nothing is written to disk.** Like the secret roles, a ballot lives in
     the memory of the tab and dies with it. A vote left in the `localStorage`
     of a device that is passed from hand to hand is not a secret vote.
   - **anonymous means anonymous, including here.** With `anonymous: true` the
     ballots are not stored at all: only a tally is kept, incremented as each
     person votes. Nothing in memory can then answer "who voted for whom",
     which is exactly what the mode promises. Without it the ballots are kept
     so the tool can show a roll call at the end, and the interface says which
     of the two is in force.
   - **a tie is a tie.** Nothing here breaks one at random. The result names
     every option on top, and the tool asks the table what to do.

   The counting, being pure, is the part that gets tested. The screen wiped
   between two voters belongs to the tool. */

import { t } from '../i18n.js';

export const MAX_OPTIONS = 30;
export const MAX_VOTERS = 40;
export const MAX_LABEL = 60;

/** One round; absolute majority with a run-off; successive elimination. */
export const MODES = ['single', 'majority', 'elimination'];

/** Trims a pasted option or voter name. */
export const label = (raw, fallback) => {
  const text = typeof raw === 'string' ? raw.trim().slice(0, MAX_LABEL) : '';
  return text || fallback;
};

/** Reads a pasted list into labels, bounded and free of blanks. */
export function parseLines(text, max) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim().slice(0, MAX_LABEL))
    .filter(Boolean)
    .slice(0, max);
}

/**
 * A fresh ballot box.
 *
 * `tally` is the only thing an anonymous vote ever holds. `ballots` stays an
 * empty array in that mode, and the code below never writes to it — the
 * guarantee is structural rather than a promise in the interface.
 */
export function newVote({ question = '', options = [], voters = [], mode = 'single', anonymous = true } = {}) {
  const opts = options.slice(0, MAX_OPTIONS).map((o, i) => label(o, t('sv.optionDefault', { n: i + 1 })));
  const people = voters.slice(0, MAX_VOTERS).map((v, i) => label(v, t('sv.voterDefault', { n: i + 1 })));
  if (opts.length < 2) throw new Error(t('sv.err.options'));
  if (!people.length) throw new Error(t('sv.err.voters'));
  return {
    question: label(question, t('sv.questionDefault')),
    mode: MODES.includes(mode) ? mode : 'single',
    anonymous: !!anonymous,
    options: opts,
    voters: people,
    alive: opts.map((_, i) => i),
    round: 1,
    cursor: 0,
    tally: opts.map(() => 0),
    ballots: [],
    done: false,
  };
}

/**
 * Records the vote of the person holding the device and moves on.
 *
 * An option that is out of the running — eliminated, or not in the run-off —
 * is refused rather than silently counted for someone else.
 */
export function castVote(state, option) {
  if (state.done) throw new Error(t('sv.err.closed'));
  const i = Math.round(Number(option));
  if (!state.alive.includes(i)) throw new Error(t('sv.err.badOption'));
  const tally = state.tally.slice();
  tally[i]++;
  const cursor = state.cursor + 1;
  return {
    ...state,
    tally,
    ballots: state.anonymous ? [] : [...state.ballots, { voter: state.cursor, option: i }],
    cursor,
    done: cursor >= state.voters.length,
  };
}

/**
 * The count of the round in progress.
 *
 * `leaders` holds every option on the top score, so the caller decides what a
 * tie means for the mode it is in; `majority` is true only on a strict
 * absolute majority of the votes actually cast.
 */
export function tally(state) {
  const cast = state.tally.reduce((a, b) => a + b, 0);
  const alive = state.alive.map((i) => ({ option: i, name: state.options[i], votes: state.tally[i] }));
  const top = alive.reduce((m, x) => Math.max(m, x.votes), 0);
  const bottom = alive.reduce((m, x) => Math.min(m, x.votes), Infinity);
  const leaders = alive.filter((x) => x.votes === top).map((x) => x.option);
  const trailers = alive.filter((x) => x.votes === bottom).map((x) => x.option);
  return {
    cast,
    results: alive.slice().sort((a, b) => b.votes - a.votes || a.option - b.option),
    leaders,
    trailers,
    tie: leaders.length > 1,
    majority: cast > 0 && top * 2 > cast && leaders.length === 1,
  };
}

/**
 * What happens after a round, in the mode in force.
 *
 * `single` stops there. `majority` opens a run-off between the two best when
 * nobody has an absolute majority. `elimination` drops the last-placed option
 * and starts again, until one is left. In every mode a tie among the options
 * concerned stops the machine and hands the decision back to the table — the
 * one thing a voting tool must never do is pick for itself.
 */
export function nextRound(state) {
  const count = tally(state);
  if (state.mode === 'single') return { state, finished: true, winner: count.tie ? null : count.leaders[0], count };

  if (state.mode === 'majority') {
    if (count.majority) return { state, finished: true, winner: count.leaders[0], count };
    const ranked = count.results.map((r) => r.option);
    const runoff = ranked.slice(0, 2);
    if (count.tie && count.leaders.length > 2) return { state, finished: true, winner: null, count, tieStuck: true };
    return { state: reopen(state, runoff), finished: false, winner: null, count };
  }

  if (state.alive.length <= 2 && !count.tie) return { state, finished: true, winner: count.leaders[0], count };
  if (count.trailers.length === state.alive.length) return { state, finished: true, winner: null, count, tieStuck: true };
  const kept = state.alive.filter((i) => !count.trailers.includes(i));
  if (kept.length <= 1) return { state, finished: true, winner: kept[0] ?? null, count };
  return { state: reopen(state, kept), finished: false, winner: null, count };
}

/** Reopens the box on a shorter list of options; the tallies start again. */
function reopen(state, alive) {
  return {
    ...state,
    alive: alive.slice(),
    round: state.round + 1,
    cursor: 0,
    tally: state.options.map(() => 0),
    ballots: [],
    done: false,
  };
}

/** The roll call, when the vote was not anonymous. Empty when it was. */
export function rollCall(state) {
  if (state.anonymous) return [];
  return state.ballots.map((b) => ({ voter: state.voters[b.voter], option: state.options[b.option] }));
}
