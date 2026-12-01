/* Reproducible randomness: a seeded generator, for the times when a draw has
   to be replayable.

   The default randomness of this repository is `crypto.getRandomValues`, and
   it stays the default everywhere. What lives here is the deliberate
   exception: a round of a game that someone wants to play again, from the same
   list and the same hazard, on another evening or another device.

   **This is not cryptography, and nothing here pretends otherwise.** The state
   is 128 bits of plain arithmetic, the seed is a string typed by a human, and
   anyone holding the seed reproduces the whole sequence — that is the entire
   point. A seeded draw is a reproducible draw, never a secret one; a password,
   a key or a secret role never comes out of here.

   The algorithm is `sfc32` (Chris Doty-Humphrey's "Small Fast Counting"
   generator, 32-bit variant), seeded through `cyrb128`. Both are short enough
   to read in full, which is why they were picked: the seed and these thirty
   lines are enough for anyone to recompute the same suite. */

/**
 * Four 32-bit words out of an arbitrary string.
 *
 * A plain `hashCode` would give 32 bits, so two nearby seeds would share most
 * of their state and produce visibly related sequences. Four independently
 * mixed accumulators, avalanched at the end, keep "table1" and "table2" apart.
 */
export function cyrb128(text) {
  const str = String(text);
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  return [(h1 ^ h2 ^ h3 ^ h4) >>> 0, (h2 ^ h1) >>> 0, (h3 ^ h1) >>> 0, (h4 ^ h1) >>> 0];
}

/**
 * `sfc32`, returning a raw 32-bit word.
 *
 * Returning the word rather than a float in [0, 1[ is deliberate: the integer
 * draw below needs the full 32 bits to reject the biased tail, and a float
 * would have thrown away the low bits before it could.
 */
export function sfc32(a, b, c, d) {
  let s0 = a >>> 0, s1 = b >>> 0, s2 = c >>> 0, s3 = d >>> 0;
  return function next() {
    s0 |= 0; s1 |= 0; s2 |= 0; s3 |= 0;
    const t = (((s0 + s1) | 0) + s3) | 0;
    s3 = (s3 + 1) | 0;
    s0 = s1 ^ (s1 >>> 9);
    s1 = (s2 + (s2 << 3)) | 0;
    s2 = (s2 << 21) | (s2 >>> 11);
    s2 = (s2 + t) | 0;
    return t >>> 0;
  };
}

/** Number of outputs dropped after seeding, to let the state mix. */
export const WARMUP = 12;

/**
 * A word source for `seed`: the same seed always gives the same suite.
 * Useful on its own for the test vectors; the tools go through `seededRand`.
 */
export function seededWords(seed) {
  const [a, b, c, d] = cyrb128(seed);
  const next = sfc32(a, b, c, d);
  for (let i = 0; i < WARMUP; i++) next();
  return next;
}

/**
 * An integer draw with the same contract as `randomInt` of `lib/draw.js`:
 * uniform in [0, n[, free of modulo bias, usable as the injected source of
 * every draw function there.
 *
 * The rejection is the same as the cryptographic one — the incomplete last
 * block of the 32-bit range is drawn again — so a seeded shuffle is exactly as
 * unbiased as a cryptographic one. Only its unpredictability differs.
 */
export function seededRand(seed) {
  const next = seededWords(seed);
  return function rand(n) {
    if (!Number.isSafeInteger(n) || n < 1) throw new RangeError('seededRand: n must be a positive integer');
    if (n > 0x100000000) throw new RangeError('seededRand: n is too large');
    if (n === 1) return 0;
    const max = Math.floor(0x100000000 / n) * n;
    /* Unbounded in theory, bounded in practice and in code alike: the
       rejection zone is under one block, and a generator that kept landing in
       it 64 times running would be broken, not unlucky. */
    for (let guard = 0; guard < 64; guard++) {
      const v = next();
      if (v < max) return v % n;
    }
    throw new Error('seededRand: the generator kept returning biased values');
  };
}

/** Longest seed kept: past that a "seed" is a pasted accident. */
export const MAX_SEED = 200;

/** Trims a typed seed. An empty seed means "no seed": cryptographic draw. */
export function normalizeSeed(text) {
  const raw = typeof text === 'string' ? text : '';
  return raw.trim().slice(0, MAX_SEED);
}

/**
 * The next seed of a series: `table` → `table#2` → `table#3`.
 *
 * Rounds of one evening should differ while staying reproducible, and a
 * counter appended to the seed does exactly that without asking the table to
 * invent a new word every hand.
 */
export function nextSeed(seed) {
  const base = normalizeSeed(seed);
  if (!base) return '';
  const m = /^(.*)#(\d{1,6})$/.exec(base);
  if (m) return `${m[1]}#${Math.min(Number(m[2]) + 1, 999999)}`.slice(0, MAX_SEED);
  return `${base}#2`.slice(0, MAX_SEED);
}
