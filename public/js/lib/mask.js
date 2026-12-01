/* Partial masking of a string: keep a few characters at each end, replace the
   rest with a filler.

   Pure functions, outside the DOM, covered by the tests — the tool is left
   with nothing but its interface, like `secret.js` next door.

   What this module does NOT do: make a secret shareable. Masking removes
   characters, it does not remove the leak — the kept ends, the length and the
   shape of the value all say something. A secret shown even partially is a
   secret to renew. The tool says so on screen; the reminder belongs here too,
   next to the code someone might reuse. */

import { t } from '../i18n.js';

/** Separators kept in place when the option is on: the value stays recognisable. */
export const SEPARATORS = '-_ .:/@+,;|';

/** Fillers offered by the interface. The first one is the default. */
export const FILLERS = ['•', '*', '×', '#', '·', 'x'];

// An input pasted from anywhere is presumed hostile: it is bounded before
// anything iterates over it, so a 40 MB paste refuses instead of freezing the
// tab. The limits are generous for the intended use — a handful of tokens.
export const MAX_CHARS = 200000;
export const MAX_LINES = 5000;
const MAX_KEEP = 64;
const MAX_FIXED = 64;

const isSep = (c) => SEPARATORS.includes(c);

/** Clamps a numeric option: anything unreadable falls back to `fallback`. */
function bounded(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/** The filler, reduced to a single code point. */
function oneChar(value, fallback) {
  if (typeof value !== 'string' || value === '') return fallback;
  return Array.from(value)[0];
}

/**
 * Normalises the options once, so `maskValue` and `maskBatch` agree and so a
 * hand-written object (or one parsed from a file) cannot smuggle a huge
 * `keepStart` or a multi-character filler through.
 */
export function maskOptions(o = {}) {
  return {
    keepStart: bounded(o.keepStart, 0, MAX_KEEP, 4),
    keepEnd: bounded(o.keepEnd, 0, MAX_KEEP, 4),
    fill: oneChar(o.fill, FILLERS[0]),
    preserveLength: o.preserveLength !== false,
    fixedLength: bounded(o.fixedLength, 1, MAX_FIXED, 8),
    keepSeparators: o.keepSeparators === true,
  };
}

/**
 * Masks one value.
 *
 * Returns `{ masked, kept, hidden, fullyMasked }`. `fullyMasked` is true when
 * the value was too short for what the settings wanted to keep: in that case
 * nothing is revealed at all. Erring the other way — showing the whole value
 * because it is short — would be exactly the accident this tool exists to
 * prevent.
 */
export function maskValue(value, options = {}) {
  const o = maskOptions(options);
  const text = typeof value === 'string' ? value : String(value ?? '');
  const chars = Array.from(text);
  if (chars.length === 0) return { masked: '', kept: 0, hidden: 0, fullyMasked: false };

  // Indices of the characters that may be hidden. Separators are excluded only
  // when they are being kept, so that "keep 4" counts real characters.
  const targets = [];
  for (let i = 0; i < chars.length; i++) {
    if (o.keepSeparators && isSep(chars[i])) continue;
    targets.push(i);
  }
  if (targets.length === 0) return { masked: text, kept: chars.length, hidden: 0, fullyMasked: false };

  const tooShort = o.keepStart + o.keepEnd >= targets.length;
  const keepStart = tooShort ? 0 : o.keepStart;
  const keepEnd = tooShort ? 0 : o.keepEnd;

  const hiddenIdx = new Set(targets.slice(keepStart, targets.length - keepEnd));
  if (hiddenIdx.size === 0) return { masked: text, kept: chars.length, hidden: 0, fullyMasked: false };

  let masked;
  if (o.preserveLength) {
    masked = chars.map((c, i) => (hiddenIdx.has(i) ? o.fill : c)).join('');
  } else {
    // Length is not preserved: the whole hidden span collapses into a fixed
    // run of fillers, separators inside it included.
    let first = chars.length; let last = -1;
    for (const i of hiddenIdx) { if (i < first) first = i; if (i > last) last = i; }
    masked = chars.slice(0, first).join('') + o.fill.repeat(o.fixedLength) + chars.slice(last + 1).join('');
  }

  return {
    masked,
    kept: chars.length - hiddenIdx.size,
    hidden: hiddenIdx.size,
    fullyMasked: tooShort,
  };
}

const fail = (code, params) => { throw new Error(t(`masklib.${code}`, params)); };

/**
 * A batch, one value per line. Blank lines are carried through untouched so
 * that the output lines up with the input.
 *
 * Returns `{ lines, output, count, fullyMasked }`; refuses instead of chewing
 * through an oversized paste.
 */
export function maskBatch(text, options = {}) {
  const src = typeof text === 'string' ? text : '';
  if (src.length > MAX_CHARS) fail('tooLong', { max: MAX_CHARS });
  const o = maskOptions(options);

  const raw = src.split('\n');
  if (raw.length > MAX_LINES) fail('tooManyLines', { max: MAX_LINES });

  const lines = [];
  let count = 0;
  let fullyMasked = 0;
  for (const line of raw) {
    const value = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (value.trim() === '') { lines.push({ value, masked: value, blank: true, fullyMasked: false }); continue; }
    const r = maskValue(value, o);
    count++;
    if (r.fullyMasked) fullyMasked++;
    lines.push({ value, masked: r.masked, blank: false, fullyMasked: r.fullyMasked });
  }

  return { lines, output: lines.map((l) => l.masked).join('\n'), count, fullyMasked };
}
