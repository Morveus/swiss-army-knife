/* Buzzers: who touched first.

   The whole tool rests on one decision, and that decision is the reason this
   file exists apart from the interface: **the arbitration is made on the
   timestamp the browser put on the pointer event, never on the moment the
   handler ran.**

   On a single screen the gap between two fingers is counted in milliseconds.
   A `Date.now()` inside the handler measures something else entirely — when
   the event loop got round to it — and the event loop is exactly what a
   layout, a garbage collection or a competing handler perturbs. `event
   .timeStamp` is stamped by the browser at input time, before any of that, so
   two presses five milliseconds apart stay five milliseconds apart no matter
   what the tab was doing in between.

   Everything here is therefore a function of a list of `{ zone, at }`: the
   tests feed the timestamps directly, including the case a screen really does
   produce — two presses on the very same millisecond. */

import { t } from '../i18n.js';

/** Fewer than two zones is not a buzzer; more than six is not a screen. */
export const MIN_ZONES = 2;
export const MAX_ZONES = 6;
/** Longest zone name kept. */
export const MAX_NAME = 24;

/** Default names, so a table can play before naming anyone. */
export const DEFAULT_NAMES = (n) => Array.from({ length: n }, (_, i) => String.fromCharCode(65 + i));

/** Keeps a zone count inside the bounds. */
export function clampZones(n) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return 4;
  return Math.min(Math.max(v, MIN_ZONES), MAX_ZONES);
}

/**
 * Orders the presses, first to last.
 *
 * A zone that pressed twice keeps only its first press: hammering a buzzer
 * must not buy a better place, and it must not fill the running order either.
 *
 * Ties are the interesting case. Two events can genuinely carry the same
 * timestamp — the resolution of `timeStamp` is deliberately coarsened by
 * browsers against timing attacks, so a real 0.3 ms gap can come back as
 * 0 ms. The answer is not to break the tie on arrival order, which would hand
 * the win to whichever handler the event loop happened to run first: it is to
 * say so. Every entry sharing the first timestamp is marked `tied`, and the
 * result carries `tie: true` so the tool can announce a dead heat instead of
 * inventing a winner.
 */
export function arbitrate(presses) {
  const seen = new Set();
  const kept = [];
  for (const p of presses || []) {
    const zone = Number(p?.zone);
    const at = Number(p?.at);
    if (!Number.isInteger(zone) || zone < 0) continue;
    if (!Number.isFinite(at)) continue;
    if (seen.has(zone)) continue;
    seen.add(zone);
    kept.push({ zone, at });
  }
  /* The sort is on the timestamp alone; `index` only keeps the sort stable so
     that a tie comes out in a repeatable order, never as a verdict. */
  const order = kept
    .map((p, index) => ({ ...p, index }))
    .sort((a, b) => a.at - b.at || a.index - b.index);

  if (!order.length) return { order: [], winner: null, tie: false, tied: [] };

  const first = order[0].at;
  const tied = order.filter((p) => p.at === first).map((p) => p.zone);
  return {
    order: order.map((p, rank) => ({
      zone: p.zone,
      at: p.at,
      rank: rank + 1,
      /* Relative to the first press, which is the only figure a table cares
         about: "you were 40 ms late", not "the page had been up for 91 s". */
      delta: p.at - first,
      tied: p.at === first && tied.length > 1,
    })),
    winner: tied.length > 1 ? null : order[0].zone,
    tie: tied.length > 1,
    tied,
  };
}

/** Longest question countdown offered before the buzzers open, in seconds. */
export const MAX_COUNTDOWN = 60;

/** Reads a typed countdown; zero means "buzzers open at once". */
export function clampCountdown(seconds) {
  const v = Math.round(Number(seconds));
  if (!Number.isFinite(v) || v < 0) return 0;
  return Math.min(v, MAX_COUNTDOWN);
}

/** Trims a zone name, and names an unnamed zone by its letter. */
export function zoneName(raw, index) {
  const text = typeof raw === 'string' ? raw.trim().slice(0, MAX_NAME) : '';
  return text || t('buz.zoneDefault', { n: String.fromCharCode(65 + index) });
}
