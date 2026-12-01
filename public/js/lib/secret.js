/* Random draws for the secret generators: password (characters) and
   passphrase (words). Pure functions, outside the DOM, covered by the tests —
   the two tools are left with nothing but their interface. */

import { formatPassphrase } from './wordlists.js';

export const SETS = {
  lower: 'abcdefghijkmnopqrstuvwxyz',
  upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  digits: '23456789',
  symbols: '!@#$%^&*()-_=+[]{};:,.?/',
  ambiguous: 'ilLI|O0o1',
};

/** Uniform integer in [0, n[, free of modulo bias. */
export function randomInt(n) {
  const max = Math.floor(0xffffffff / n) * n;
  const buf = new Uint32Array(1);
  let v;
  do { crypto.getRandomValues(buf); v = buf[0]; } while (v >= max);
  return v % n;
}

/** Uniform draw of a single character. */
export function pick(alphabet) {
  return alphabet[randomInt(alphabet.length)];
}

export function buildAlphabet(o) {
  let a = '';
  if (o.lower) a += SETS.lower;
  if (o.upper) a += SETS.upper;
  if (o.digits) a += SETS.digits;
  if (o.symbols) a += SETS.symbols;
  if (o.ambiguous) a += SETS.ambiguous;
  return a;
}

export function entropyBits(alphabetSize, length) {
  return alphabetSize > 1 ? Math.round(length * Math.log2(alphabetSize)) : 0;
}

/** Clamps a numeric input: an empty or unreadable field falls back to the default. */
export function clamp(value, min, max, fallback) {
  const n = (value === '' || value === null || value === undefined) ? NaN : Number(value);
  return Math.min(max, Math.max(min, Number.isFinite(n) ? n : fallback));
}

/**
 * A passphrase: `count` words drawn from `dict`, joined by `sep`.
 * The dictionary is supplied by the caller — it is loaded on demand, one
 * language at a time (`wordlists.js`). `capitals` capitalises every word;
 * `digit` sticks a randomly drawn digit onto the end of a randomly drawn word.
 * `accents: false` drops the diacritics of the drawn words.
 * Formatting is pure and lives in `wordlists.js`; only the draw happens here.
 */
export function passphrase(dict, count, sep, { capitals = false, digit = false, accents = true } = {}) {
  if (!Array.isArray(dict) || dict.length < 2 || count < 1) return '';
  const picked = Array.from({ length: count }, () => dict[randomInt(dict.length)]);
  return formatPassphrase(picked, {
    sep,
    capitals,
    accents,
    digit: digit ? randomInt(10) : null,
    digitAt: digit ? randomInt(picked.length) : 0,
  });
}

export function password(alphabet, length) {
  return Array.from({ length }, () => pick(alphabet)).join('');
}
