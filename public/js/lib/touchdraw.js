/* Tactile draw: several people put a finger on the screen, one is picked.

   What is pure here is only the decision — which contact wins, in what order,
   in which team. The fingers themselves, their circles and their countdown
   rings belong to the tool: they are pointer events and geometry, and neither
   travels outside a browser. Keeping the decision here is what lets a test
   feed a fixed draw and check the three modes without a screen. */

import { t } from '../i18n.js';
import { randomInt, shuffle, makeGroups } from './draw.js';

/** Below two fingers there is nothing to arbitrate. */
export const MIN_CONTACTS = 2;
/** Ten fingers is the honest limit of a screen, and of a table. */
export const MAX_CONTACTS = 10;
/** Delay without a new finger before the draw fires, in milliseconds. */
export const DEFAULT_DELAY = 3000;
export const MIN_DELAY = 1000;
export const MAX_DELAY = 10000;

/** The three ways of using the fingers on the glass. */
export const MODES = ['one', 'order', 'teams'];

/** Keeps a typed delay inside the bounds, without ever throwing at the UI. */
export function clampDelay(ms) {
  const n = Math.round(Number(ms));
  if (!Number.isFinite(n)) return DEFAULT_DELAY;
  return Math.min(Math.max(n, MIN_DELAY), MAX_DELAY);
}

/**
 * The draw itself.
 *
 * `ids` are the contacts still down when the countdown ended — a finger lifted
 * before the end is simply absent from the list, which is the whole rule the
 * tool has to enforce. Fewer than two, and the refusal is said in clear rather
 * than resolved by picking the only finger there is.
 *
 * `mode`:
 * - `one` designates a single contact;
 * - `order` gives the full running order, first to last;
 * - `teams` splits into two sides, as even as possible.
 */
export function decide(ids, mode = 'one', rand = randomInt) {
  const list = Array.from(ids || []);
  if (list.length < MIN_CONTACTS) throw new Error(t('td.err.tooFew', { n: MIN_CONTACTS }));
  if (list.length > MAX_CONTACTS) throw new Error(t('td.err.tooMany', { n: MAX_CONTACTS }));
  const kind = MODES.includes(mode) ? mode : 'one';

  if (kind === 'teams') {
    const teams = makeGroups(list, { mode: 'groups', n: 2 }, rand);
    return { mode: kind, teams, order: teams.flat(), winner: null };
  }

  const order = shuffle(list, rand);
  return kind === 'one'
    ? { mode: kind, winner: order[0], order: [order[0]], teams: null }
    : { mode: kind, winner: order[0], order, teams: null };
}
