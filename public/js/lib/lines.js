/* Operations on lists of lines: sorting, deduplication, shuffling, tidying, and
   set algebra between two lists.

   Everything here is pure and runs outside a browser: no DOM, no storage, no
   network. Three rules hold throughout:

   - anything indexed by the *content* of a line goes into a `Map` or a `Set`,
     never a bare object. A list holding `__proto__`, `constructor` or
     `prototype` is a perfectly ordinary list, and it must behave like one
     rather than collide with the prototype chain;
   - a pasted list is hostile input: the total size, the number of lines and the
     length of a single line are all bounded, nothing recurses, and going over a
     bound is reported (`truncated`, `cut`) rather than silently swallowed or
     left to freeze the tab;
   - the shuffle draws from `crypto.getRandomValues` through an unbiased
     rejection loop, and walks Fisher-Yates backwards — the same generator and
     the same algorithm as the draw tool, because "random enough" is not a
     property one wants two different answers to. */

/** Longest pasted list accepted, in characters. */
export const MAX_INPUT = 500000;
/** Most lines kept out of one list. */
export const MAX_LINES = 50000;
/** Longest single line; beyond that it is cut. */
export const MAX_LINE_LEN = 4000;
/** Longest prefix, suffix or numbering separator. */
export const MAX_AFFIX = 200;

/* --------------------------------- Reading -------------------------------- */

/**
 * Splits a pasted text into lines, bounding what comes in.
 *
 * CRLF and CR both count as a line break, so a file coming from Windows or from
 * an old Mac reads the same as one coming from Unix. A trailing line break does
 * not create a phantom empty line at the end.
 */
export function splitLines(text) {
  const raw = typeof text === 'string' ? text : '';
  const overLength = raw.length > MAX_INPUT;
  let body = overLength ? raw.slice(0, MAX_INPUT) : raw;
  if (body.endsWith('\n')) body = body.slice(0, -1);
  if (body.endsWith('\r')) body = body.slice(0, -1);
  if (body === '') return { lines: [], truncated: overLength, cut: 0 };

  const parts = body.split(/\r\n|\r|\n/);
  const lines = [];
  let cut = 0;
  let truncated = overLength;
  for (const part of parts) {
    if (lines.length >= MAX_LINES) { truncated = true; break; }
    if (part.length > MAX_LINE_LEN) { lines.push(part.slice(0, MAX_LINE_LEN)); cut++; }
    else lines.push(part);
  }
  return { lines, truncated, cut };
}

/* ------------------------------- Comparison ------------------------------- */

/**
 * The key a line is compared and indexed by.
 *
 * Accent-insensitive folding strips the combining marks after an NFD
 * decomposition; the accent-sensitive path still normalises to NFC, so a line
 * typed as `é` and one typed as `e´` are the same line either way. Case folding
 * comes last, on the already-folded form.
 */
export function foldKey(line, { caseSensitive = true, accentSensitive = true } = {}) {
  let key = String(line ?? '');
  key = accentSensitive ? key.normalize('NFC') : key.normalize('NFD').replace(/\p{Diacritic}/gu, '');
  return caseSensitive ? key : key.toLowerCase();
}

/* `Intl.Collator` is the only sane way to order human text, and its sensitivity
   levels map exactly onto the two switches this tool offers. */
const sensitivityOf = (caseSensitive, accentSensitive) => (
  accentSensitive ? (caseSensitive ? 'variant' : 'accent') : (caseSensitive ? 'case' : 'base')
);

function collatorFor({ caseSensitive = true, accentSensitive = true, numeric = false, locale } = {}) {
  try {
    return new Intl.Collator(locale, { numeric, sensitivity: sensitivityOf(caseSensitive, accentSensitive) });
  } catch {
    // An exotic locale tag must not take the tool down: fall back to the default.
    return new Intl.Collator(undefined, { numeric, sensitivity: sensitivityOf(caseSensitive, accentSensitive) });
  }
}

/* A leading number, with an optional sign and either decimal separator. What is
   read is a *sort key*, not an arithmetic value: a line that does not start with
   a number simply has no key and lands at the end. */
const LEADING_NUMBER = /^[\s]*([+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+))/;

/** The number a line starts with, or `null` when it does not start with one. */
export function leadingNumber(line) {
  const m = LEADING_NUMBER.exec(String(line ?? ''));
  if (!m) return null;
  const value = Number(m[1].replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}

/** The sort modes this tool offers, in the order the interface shows them. */
export const SORT_MODES = ['none', 'alpha', 'natural', 'numeric', 'length'];

/**
 * Sorted copy of the list.
 *
 * The sort is stable (that is what `Array.prototype.sort` guarantees), so lines
 * the mode considers equal keep the order they were pasted in. `reverse` is
 * applied after the sort, and applies just as well to an unsorted list — that is
 * how "reverse the list as it stands" is spelled.
 */
export function sortLines(lines, { mode = 'alpha', reverse = false, caseSensitive = true, accentSensitive = true, locale } = {}) {
  const out = Array.from(lines, (x) => String(x));
  if (mode === 'alpha' || mode === 'natural') {
    const collator = collatorFor({ caseSensitive, accentSensitive, numeric: mode === 'natural', locale });
    out.sort((a, b) => collator.compare(a, b));
  } else if (mode === 'numeric') {
    const collator = collatorFor({ caseSensitive, accentSensitive, locale });
    out.sort((a, b) => {
      const na = leadingNumber(a);
      const nb = leadingNumber(b);
      if (na === null && nb === null) return collator.compare(a, b);
      if (na === null) return 1;          // what has no number goes last…
      if (nb === null) return -1;         // …in both directions
      return na - nb || collator.compare(a, b);
    });
  } else if (mode === 'length') {
    const collator = collatorFor({ caseSensitive, accentSensitive, locale });
    out.sort((a, b) => ([...a].length - [...b].length) || collator.compare(a, b));
  }
  if (reverse) out.reverse();
  return out;
}

/* ------------------------------ Deduplication ----------------------------- */

/**
 * Removes repeats, keeping the first form of each line as it was written.
 *
 * `counts` gives, for every kept line, how many times it appeared: it is what
 * lets the interface show "3 ×" beside a line rather than only a grand total.
 * The index is a `Map`, so a list of `__proto__` and `constructor` deduplicates
 * like any other.
 */
export function dedupeLines(lines, { caseSensitive = true, accentSensitive = true } = {}) {
  const seen = new Map();
  const out = [];
  for (const line of lines) {
    const value = String(line);
    const key = foldKey(value, { caseSensitive, accentSensitive });
    const at = seen.get(key);
    if (at === undefined) { seen.set(key, out.length); out.push({ line: value, count: 1 }); }
    else out[at].count++;
  }
  return {
    lines: out.map((x) => x.line),
    counts: out.map((x) => ({ line: x.line, count: x.count })),
    removed: lines.length - out.length,
  };
}

/** Only the lines that appear more than once, most frequent first. */
export function duplicatesOf(lines, opts) {
  return dedupeLines(lines, opts).counts.filter((x) => x.count > 1).sort((a, b) => b.count - a.count);
}

/* --------------------------------- Shuffle -------------------------------- */

/**
 * Uniform integer in [0, n[, free of modulo bias.
 *
 * The 32-bit draw is repeated whenever it falls in the incomplete last block, so
 * that each of the n values is exactly as likely as the others. The loop is
 * bounded in code as well as in practice: after 64 rejections the caller gets an
 * error rather than a hung tab.
 */
export function randomInt(n) {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError('randomInt: n must be a positive integer');
  if (n > 0x100000000) throw new RangeError('randomInt: n is too large');
  if (n === 1) return 0;
  const max = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  for (let guard = 0; guard < 64; guard++) {
    crypto.getRandomValues(buf);
    if (buf[0] < max) return buf[0] % n;
  }
  throw new Error('randomInt: the generator kept returning biased values');
}

/**
 * Fisher-Yates, the modern backward form, on a copy of the list.
 *
 * Walking from the end and drawing `j` in [0, i] consumes exactly one draw of
 * size i+1 per step: the n! sequences map one to one onto the n! permutations,
 * which is what makes the shuffle unbiased. Drawing over the whole array at each
 * step — the classic mistake — would favour some orders over others.
 */
export function shuffleLines(lines, rand = randomInt) {
  const out = Array.from(lines, (x) => String(x));
  for (let i = out.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    const tmp = out[i]; out[i] = out[j]; out[j] = tmp;
  }
  return out;
}

/* --------------------------------- Tidying -------------------------------- */

/** Trims the leading and trailing whitespace of every line. */
export const trimLines = (lines) => Array.from(lines, (x) => String(x).trim());

/** Drops the lines that hold nothing but whitespace. */
export const removeEmpty = (lines) => Array.from(lines, (x) => String(x)).filter((x) => x.trim() !== '');

/** Adds a prefix and a suffix to every line. Both are bounded. */
export function affixLines(lines, { prefix = '', suffix = '' } = {}) {
  const p = String(prefix ?? '').slice(0, MAX_AFFIX);
  const s = String(suffix ?? '').slice(0, MAX_AFFIX);
  if (!p && !s) return Array.from(lines, (x) => String(x));
  return Array.from(lines, (x) => `${p}${String(x)}${s}`);
}

/**
 * Numbers the lines.
 *
 * `pad` lines the numbers up on the widest one, so 9 and 10 read as 09 and 10.
 * `start` and `step` are read defensively: a list numbered `NaN.` would be a
 * silly way to lose someone's data.
 */
export function numberLines(lines, { start = 1, step = 1, separator = '. ', pad = false } = {}) {
  const items = Array.from(lines, (x) => String(x));
  const from = Number.isFinite(Number(start)) ? Math.trunc(Number(start)) : 1;
  const by = Number.isFinite(Number(step)) && Math.trunc(Number(step)) !== 0 ? Math.trunc(Number(step)) : 1;
  const sep = String(separator ?? '').slice(0, MAX_AFFIX);
  const last = items.length ? from + by * (items.length - 1) : from;
  const width = pad ? Math.max(String(from).length, String(last).length) : 0;
  return items.map((line, i) => {
    const n = String(from + by * i);
    return `${width ? n.padStart(width, '0') : n}${sep}${line}`;
  });
}

/* ------------------------------- Set algebra ------------------------------ */

/** The set operations this tool offers, in the order the interface shows them. */
export const SET_OPS = ['union', 'intersection', 'aMinusB', 'bMinusA', 'symmetric'];

/**
 * Set algebra between two lists.
 *
 * The result is deduplicated (a set has no repeats) and keeps the order the
 * lines were written in — A first, then what B adds. Comparison goes through
 * `foldKey`, so the case and accent switches apply here too, while the line that
 * comes *out* is the one that was actually typed, in the list that owns it.
 */
export function setOperation(a, b, op = 'union', { caseSensitive = true, accentSensitive = true } = {}) {
  const fold = (x) => foldKey(x, { caseSensitive, accentSensitive });
  const indexOf = (list) => {
    const map = new Map();
    for (const line of list) {
      const value = String(line);
      const key = fold(value);
      if (!map.has(key)) map.set(key, value);
    }
    return map;
  };
  const A = indexOf(a);
  const B = indexOf(b);

  switch (op) {
    case 'intersection':
      return [...A].filter(([k]) => B.has(k)).map(([, v]) => v);
    case 'aMinusB':
      return [...A].filter(([k]) => !B.has(k)).map(([, v]) => v);
    case 'bMinusA':
      return [...B].filter(([k]) => !A.has(k)).map(([, v]) => v);
    case 'symmetric':
      return [
        ...[...A].filter(([k]) => !B.has(k)).map(([, v]) => v),
        ...[...B].filter(([k]) => !A.has(k)).map(([, v]) => v),
      ];
    case 'union':
      return [...[...A.values()], ...[...B].filter(([k]) => !A.has(k)).map(([, v]) => v)];
    default:
      throw new RangeError(`setOperation: unknown operation ${String(op)}`);
  }
}

/* -------------------------------- Pipeline -------------------------------- */

/**
 * The whole single-list pipeline, in one place so it can be tested in one place.
 *
 * The order is the one that makes the options mean what they say: tidy first
 * (trim, then drop what became empty), then deduplicate on the tidied form, then
 * order (sort, reverse, shuffle), and only then decorate (prefix, suffix,
 * numbering) — decorating before sorting would sort the decoration.
 *
 * Returns the resulting lines together with the counters the interface shows:
 * how many came in, how many go out, how many repeats were removed.
 */
export function processLines(text, options = {}, rand = randomInt) {
  const {
    trim = false, dropEmpty = false, dedupe = false,
    sort = 'none', reverse = false, shuffle = false,
    prefix = '', suffix = '',
    number = false, numberStart = 1, numberStep = 1, numberSeparator = '. ', numberPad = false,
    caseSensitive = true, accentSensitive = true, locale,
  } = options;

  const { lines: input, truncated, cut } = splitLines(text);
  let lines = input;
  if (trim) lines = trimLines(lines);
  if (dropEmpty) lines = removeEmpty(lines);

  /* The repeats are counted whether or not they are removed: the counter says
     "3 duplicates" before the switch is flipped as well as after, which is what
     makes the switch worth flipping. */
  const d = dedupeLines(lines, { caseSensitive, accentSensitive });
  const repeats = d.removed;
  let removed = 0;
  let counts = d.counts;
  if (dedupe) { lines = d.lines; removed = d.removed; }

  if (sort !== 'none' || reverse) lines = sortLines(lines, { mode: sort, reverse, caseSensitive, accentSensitive, locale });
  if (shuffle) lines = shuffleLines(lines, rand);
  lines = affixLines(lines, { prefix, suffix });
  if (number) lines = numberLines(lines, { start: numberStart, step: numberStep, separator: numberSeparator, pad: numberPad });

  return {
    lines,
    counts,
    stats: { input: input.length, output: lines.length, duplicates: removed, repeats, truncated, cut },
  };
}

/**
 * The two-list pipeline, with the same counters.
 *
 * `duplicates` counts the repeats the operation collapsed — a set has no
 * repeats — and not the lines an intersection or a difference left out, which
 * were never duplicates of anything. It is therefore measured against the union,
 * whatever operation was asked for.
 */
export function processSets(textA, textB, options = {}) {
  const { op = 'union', trim = false, dropEmpty = false, sort = 'none', reverse = false, caseSensitive = true, accentSensitive = true, locale } = options;

  const prep = (text) => {
    let { lines, truncated, cut } = splitLines(text);
    if (trim) lines = trimLines(lines);
    if (dropEmpty) lines = removeEmpty(lines);
    return { lines, truncated, cut };
  };
  const A = prep(textA);
  const B = prep(textB);

  let lines = setOperation(A.lines, B.lines, op, { caseSensitive, accentSensitive });
  if (sort !== 'none' || reverse) lines = sortLines(lines, { mode: sort, reverse, caseSensitive, accentSensitive, locale });

  const input = A.lines.length + B.lines.length;
  const distinct = setOperation(A.lines, B.lines, 'union', { caseSensitive, accentSensitive }).length;
  return {
    lines,
    stats: {
      input,
      inputA: A.lines.length,
      inputB: B.lines.length,
      output: lines.length,
      duplicates: input - distinct,
      truncated: A.truncated || B.truncated,
      cut: A.cut + B.cut,
    },
  };
}
