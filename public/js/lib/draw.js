/* Random draws and decisions: picking from a list, dice, coin flips, a number
   in a range, a full shuffle, and splitting a list into teams.

   Everything here is pure and runs outside a browser: no DOM, no storage, no
   network. Two rules hold throughout:

   - the randomness is `crypto.getRandomValues`, never `Math.random`, and the
     integer draw rejects the tail of the 32-bit range that would introduce a
     modulo bias — a draw that is merely "random enough" is a draw someone can
     guess;
   - a pasted list is hostile input: the size, the number of entries and the
     length of an entry are all bounded, nothing recurses, and a refusal is a
     clean error rather than a frozen tab. Nothing here ever builds an object
     from user text, so there is no surface for prototype pollution. */

import { t } from '../i18n.js';

/** Longest pasted list accepted, in characters. */
export const MAX_INPUT = 100000;
/** Most entries kept out of one list. */
export const MAX_ITEMS = 5000;
/** Longest single entry; beyond that it is cut. */
export const MAX_ITEM_LEN = 200;
/** Most values produced by one draw. */
export const MAX_DRAW = 1000;
/** Most dice rolled at once. */
export const MAX_DICE = 1000;
/** Largest die. */
export const MAX_FACES = 1000000;
/** Most coins flipped at once. */
export const MAX_COINS = 1000;
/** Most groups, and largest group size. */
export const MAX_GROUPS = 500;
/** Bounds of the "number in a range" draw: a double stays exact below 2^53. */
export const MAX_ABS = Number.MAX_SAFE_INTEGER;

/**
 * Uniform integer in [0, n[, free of modulo bias.
 *
 * The 32-bit draw is repeated whenever it falls in the incomplete last block,
 * so every one of the n values is exactly as likely as the others. The loop is
 * bounded in practice (the rejection zone is under one block) but it is also
 * bounded in code: `crypto` is asked at most 64 times, after which the caller
 * gets an error rather than a hung tab.
 */
export function randomInt(n) {
  /* Strict on purpose: every caller here computes an exact size, so a
     fractional or oversized `n` is a bug upstream, not something to round. */
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError('randomInt: n must be a positive integer');
  if (n > 0x100000000) throw new RangeError('randomInt: n is too large');
  const size = n;
  if (size === 1) return 0;
  const max = Math.floor(0x100000000 / size) * size;
  const buf = new Uint32Array(1);
  for (let guard = 0; guard < 64; guard++) {
    crypto.getRandomValues(buf);
    if (buf[0] < max) return buf[0] % size;
  }
  throw new Error('randomInt: the generator kept returning biased values');
}

/* Every function below takes the integer draw as an argument, defaulting to the
   cryptographic one. The tests can then feed a deterministic sequence and check
   the *distribution* rather than one sample. */
const DEFAULT_RAND = randomInt;

/**
 * Entries of a pasted list.
 *
 * `separator` is 'lines', 'commas' or 'spaces'. Empty entries disappear, an
 * over-long entry is cut, and the surplus beyond `MAX_ITEMS` is dropped — the
 * caller is told about both through `truncated` and `cut`, so the interface can
 * say so instead of silently losing what was pasted.
 */
export function parseList(text, { separator = 'lines', dedupe = false } = {}) {
  const raw = typeof text === 'string' ? text : '';
  const overLength = raw.length > MAX_INPUT;
  const body = overLength ? raw.slice(0, MAX_INPUT) : raw;

  const re = separator === 'commas' ? /[,;\n\r]+/ : separator === 'spaces' ? /\s+/ : /\r?\n/;
  const parts = body.split(re);

  const items = [];
  let cut = 0;
  let truncated = overLength;
  const seen = new Set();
  for (const part of parts) {
    if (items.length >= MAX_ITEMS) { truncated = true; break; }
    const value = part.trim();
    if (!value) continue;
    const kept = value.length > MAX_ITEM_LEN ? value.slice(0, MAX_ITEM_LEN) : value;
    if (kept.length < value.length) cut++;
    if (dedupe) {
      if (seen.has(kept)) continue;
      seen.add(kept);
    }
    items.push(kept);
  }
  return { items, truncated, cut };
}

/**
 * Fisher-Yates, the modern backward form, on a copy of the list.
 *
 * Walking from the end and drawing `j` in [0, i] means the algorithm consumes
 * exactly one draw of size i+1 per step: the n! possible sequences map one to
 * one onto the n! permutations, which is precisely what makes the shuffle
 * unbiased. Drawing over the whole array instead (the classic mistake) would
 * favour some orders over others.
 */
export function shuffle(items, rand = DEFAULT_RAND) {
  const out = Array.from(items);
  for (let i = out.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    const tmp = out[i]; out[i] = out[j]; out[j] = tmp;
  }
  return out;
}

/**
 * `count` entries drawn from `items`.
 * Without replacement the draw is a partial shuffle: no entry comes out twice,
 * and `count` cannot exceed the size of the list. With replacement any entry
 * can come out again, so `count` is only bounded by `MAX_DRAW`.
 */
export function drawItems(items, count, { replacement = false } = {}, rand = DEFAULT_RAND) {
  const pool = Array.from(items);
  if (!pool.length) throw new Error(t('draw.err.emptyList'));
  const n = Math.floor(Number(count));
  if (!Number.isFinite(n) || n < 1) throw new Error(t('draw.err.countMin'));
  if (n > MAX_DRAW) throw new Error(t('draw.err.countMax', { n: MAX_DRAW }));
  if (!replacement && n > pool.length) throw new Error(t('draw.err.tooFewItems', { n: pool.length }));

  if (replacement) return Array.from({ length: n }, () => pool[rand(pool.length)]);

  // Partial Fisher-Yates: only the first n positions are settled.
  const out = [];
  for (let i = 0; i < n; i++) {
    const j = i + rand(pool.length - i);
    const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
    out.push(pool[i]);
  }
  return out;
}

/* Usual notation: `2d6`, `d20`, `4d6+3`, `3 d 10 - 2`. Nothing else — an
   expression language here would be a parser to bound for no gain. */
const DICE_RE = /^\s*(\d{0,4})\s*[dD]\s*(\d{1,7})\s*(?:([+-])\s*(\d{1,7}))?\s*$/;

/** Reads a dice notation into `{ count, faces, modifier }`, or throws. */
export function parseDice(notation) {
  const text = typeof notation === 'string' ? notation : '';
  if (text.length > 32) throw new Error(t('draw.err.diceSyntax'));
  const m = DICE_RE.exec(text);
  if (!m) throw new Error(t('draw.err.diceSyntax'));

  const count = m[1] === '' ? 1 : Number(m[1]);
  const faces = Number(m[2]);
  const modifier = m[3] ? (m[3] === '-' ? -Number(m[4]) : Number(m[4])) : 0;

  if (count < 1 || count > MAX_DICE) throw new Error(t('draw.err.diceCount', { n: MAX_DICE }));
  if (faces < 2) throw new Error(t('draw.err.diceFacesMin'));
  if (faces > MAX_FACES) throw new Error(t('draw.err.diceFacesMax', { n: MAX_FACES }));
  return { count, faces, modifier };
}

/** Rolls a parsed (or written) dice notation. */
export function rollDice(spec, rand = DEFAULT_RAND) {
  const { count, faces, modifier } = typeof spec === 'string' ? parseDice(spec) : spec;
  const rolls = Array.from({ length: count }, () => 1 + rand(faces));
  const sum = rolls.reduce((a, b) => a + b, 0);
  return { rolls, sum, modifier, total: sum + modifier, count, faces };
}

/** Canonical notation of a roll, for the history: `2d6+3`. */
export function diceLabel({ count, faces, modifier = 0 }) {
  return `${count}d${faces}${modifier > 0 ? `+${modifier}` : modifier < 0 ? `${modifier}` : ''}`;
}

/** `count` integers drawn in [min, max], both included. */
export function randomInRange(min, max, count = 1, { unique = false } = {}, rand = DEFAULT_RAND) {
  const lo = Math.floor(Number(min));
  const hi = Math.floor(Number(max));
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) throw new Error(t('draw.err.rangeNumbers'));
  if (Math.abs(lo) > MAX_ABS || Math.abs(hi) > MAX_ABS) throw new Error(t('draw.err.rangeNumbers'));
  if (hi < lo) throw new Error(t('draw.err.rangeOrder'));
  const span = hi - lo + 1;
  if (span > 0x100000000) throw new Error(t('draw.err.rangeWidth'));

  const n = Math.floor(Number(count));
  if (!Number.isFinite(n) || n < 1) throw new Error(t('draw.err.countMin'));
  if (n > MAX_DRAW) throw new Error(t('draw.err.countMax', { n: MAX_DRAW }));
  if (unique && n > span) throw new Error(t('draw.err.rangeTooNarrow', { n: span }));

  if (!unique) return Array.from({ length: n }, () => lo + rand(span));

  /* Unique draw without materialising the whole range: a partial Fisher-Yates
     over a sparse map of the swaps actually made. Memory follows `n`, never the
     width of the range, so [1, 1000000000] pick 5 costs five draws. */
  const swapped = new Map();
  const at = (i) => (swapped.has(i) ? swapped.get(i) : i);
  const out = [];
  for (let i = 0; i < n; i++) {
    const j = i + rand(span - i);
    const vi = at(i);
    const vj = at(j);
    swapped.set(j, vi);
    out.push(lo + vj);
  }
  return out;
}

/** `count` coin flips: `true` is heads. */
export function flipCoins(count = 1, rand = DEFAULT_RAND) {
  const n = Math.floor(Number(count));
  if (!Number.isFinite(n) || n < 1) throw new Error(t('draw.err.countMin'));
  if (n > MAX_COINS) throw new Error(t('draw.err.countMax', { n: MAX_COINS }));
  const flips = Array.from({ length: n }, () => rand(2) === 0);
  return { flips, heads: flips.filter(Boolean).length, tails: flips.filter((x) => !x).length };
}

/**
 * Splits a shuffled list into groups.
 *
 * `mode: 'groups'` makes exactly `n` groups as even as possible — the first
 * groups take the remainder, so eleven people in three teams give 4/4/3 and
 * never 5/5/1. `mode: 'size'` makes groups of `n`, the last one holding
 * whatever is left.
 */
export function makeGroups(items, { mode = 'groups', n = 2 } = {}, rand = DEFAULT_RAND) {
  const pool = Array.from(items);
  if (!pool.length) throw new Error(t('draw.err.emptyList'));
  const size = Math.floor(Number(n));
  if (!Number.isFinite(size) || size < 1) throw new Error(t('draw.err.groupMin'));
  if (size > MAX_GROUPS) throw new Error(t('draw.err.groupMax', { n: MAX_GROUPS }));
  if (mode === 'groups' && size > pool.length) throw new Error(t('draw.err.tooFewItems', { n: pool.length }));

  const shuffled = shuffle(pool, rand);
  const out = [];
  if (mode === 'size') {
    for (let i = 0; i < shuffled.length; i += size) out.push(shuffled.slice(i, i + size));
    return out;
  }
  const base = Math.floor(shuffled.length / size);
  const extra = shuffled.length % size;
  let cursor = 0;
  for (let g = 0; g < size; g++) {
    const take = base + (g < extra ? 1 : 0);
    out.push(shuffled.slice(cursor, cursor + take));
    cursor += take;
  }
  return out;
}
