/* Numeronyms: i18n for internationalization, k8s for kubernetes, a11y for
   accessibility — and the reverse reading.

   Everything here is pure and runs outside a browser: no DOM, no storage, no
   network. Pasted text is treated as hostile, so every pass is bounded in
   size and in iterations, and no lookup ever touches a plain object built
   from user input (prototype pollution). */

/** Longest input a single pass accepts; beyond that the text is cut and said so. */
export const MAX_INPUT = 20000;
/** Most words rewritten in one pass. */
export const MAX_TOKENS = 4000;
/** Most numeronyms read in one reverse pass. */
export const MAX_READ_TOKENS = 100;
/** Smallest word that can be shortened at all: one letter has to be hidden. */
export const MIN_FLOOR = 3;
/** Default length threshold below which a word is left alone. */
export const DEFAULT_MIN = 4;
/** A numeronym hides at most 9999 letters: nothing longer is a word. */
export const MAX_HIDDEN = 9999;

/* A word is a run of letters, combining marks included so that a decomposed
   "é" counts as one letter. Linear, no backtracking. */
const WORD_RE = /\p{L}[\p{L}\p{M}]*/gu;
/* A numeronym: one letter, a bounded number, one letter. */
const CODE_RE = /^(\p{L})(\d{1,4})(\p{L})$/u;

/* A letter is a code point plus the combining marks that hang off it: "café"
   is four letters whether it arrives composed or decomposed, and a base letter
   buried under a thousand accents stays one letter. */
const CLUSTER_RE = /.\p{M}*/gsu;

/** Letters of a word, marks folded into the letter they decorate. */
const letters = (word) => String(word).normalize('NFC').match(CLUSTER_RE) || [];

/**
 * Numeronym of a single word: first letter, number of letters removed, last
 * letter. A word shorter than the threshold (or than 3 letters, which would
 * hide nothing) is returned unchanged.
 */
export function numeronym(word, { min = DEFAULT_MIN } = {}) {
  const cps = letters(word);
  const floor = Math.max(MIN_FLOOR, Number.isFinite(min) ? Math.trunc(min) : DEFAULT_MIN);
  // Unchanged means untouched: a word left alone is not even renormalised.
  if (cps.length < floor) return String(word ?? '');
  if (cps.length - 2 > MAX_HIDDEN) return String(word ?? '');
  return `${cps[0]}${cps.length - 2}${cps[cps.length - 1]}`;
}

/** Cuts an over-long input rather than choking on it. */
function clamp(text) {
  const src = String(text ?? '');
  return src.length > MAX_INPUT
    ? { src: src.slice(0, MAX_INPUT), truncated: true }
    : { src, truncated: false };
}

/**
 * Rewrites a whole sentence, word by word: everything that is not a letter
 * (spaces, punctuation, digits) is copied through untouched.
 * Returns the text plus what happened to it — never throws on hostile input.
 */
export function numeronymize(text, { min = DEFAULT_MIN } = {}) {
  const { src, truncated } = clamp(text);
  const out = [];
  let last = 0;
  let seen = 0;
  let shortened = 0;
  let capped = false;

  WORD_RE.lastIndex = 0;
  for (let m = WORD_RE.exec(src); m !== null; m = WORD_RE.exec(src)) {
    if (seen >= MAX_TOKENS) { capped = true; break; }
    seen += 1;
    const short = numeronym(m[0], { min });
    if (short !== m[0]) shortened += 1;
    out.push(src.slice(last, m.index), short);
    last = m.index + m[0].length;
  }
  out.push(src.slice(last));
  WORD_RE.lastIndex = 0;
  return { text: out.join(''), words: seen, shortened, truncated, capped };
}

/* ------------------------- The trade's own numeronyms ---------------------- */

/* `term` is the word the numeronym stands for and is not translated: it is
   what the abbreviation is made of. Its gloss lives in the i18n catalogues
   under `nn.g.<term>`, in both languages. Collisions are deliberate: c11n is
   read as configuration as often as customization. */
export const KNOWN = Object.freeze([
  { code: 'i18n', term: 'internationalization' },
  { code: 'l10n', term: 'localization' },
  { code: 'g11n', term: 'globalization' },
  { code: 'm17n', term: 'multilingualization' },
  { code: 't9n', term: 'translation' },
  { code: 'a11y', term: 'accessibility' },
  { code: 'o11y', term: 'observability' },
  { code: 'i14y', term: 'interoperability' },
  { code: 's12y', term: 'sustainability' },
  { code: 'm13y', term: 'maintainability' },
  { code: 'k8s', term: 'kubernetes' },
  { code: 'v12n', term: 'virtualization' },
  { code: 'c14n', term: 'canonicalization' },
  { code: 's11n', term: 'serialization' },
  { code: 's11n', term: 'specification' },
  { code: 'n11n', term: 'normalization' },
  { code: 'c11n', term: 'configuration' },
  { code: 'c11n', term: 'customization' },
  { code: 'p13n', term: 'personalization' },
  { code: 'm10n', term: 'monetization' },
  { code: 'a12n', term: 'authentication' },
  { code: 'a11n', term: 'authorization' },
  { code: 'v8n', term: 'validation' },
  { code: 'i9n', term: 'integration' },
  { code: 'd11n', term: 'documentation' },
  { code: 'o10n', term: 'optimization' },
]);

/* A Map, never an object literal: a code such as "__proto__" or "constructor"
   coming from a paste must not reach Object.prototype. */
const INDEX = (() => {
  const index = new Map();
  for (const entry of KNOWN) {
    const key = entry.code.toLowerCase();
    const bucket = index.get(key);
    if (bucket) bucket.push(entry); else index.set(key, [entry]);
  }
  return index;
})();

/** Entries known for a numeronym, always a fresh array (never the index's own). */
export function known(code) {
  const bucket = INDEX.get(String(code ?? '').trim().toLowerCase());
  return bucket ? bucket.slice() : [];
}

/**
 * Reverse reading of a single numeronym.
 * Either the shape is understood — first letter, hidden count, last letter,
 * plus the known words that match — or it is refused with a reason.
 */
export function read(code) {
  const raw = String(code ?? '').trim().normalize('NFC');
  if (!raw) return { ok: false, reason: 'empty', input: raw };
  if (raw.length > 16) return { ok: false, reason: 'shape', input: raw.slice(0, 16) };
  const m = CODE_RE.exec(raw);
  if (!m) return { ok: false, reason: 'shape', input: raw };
  const hidden = Number(m[2]);
  if (!Number.isSafeInteger(hidden) || hidden < 1 || hidden > MAX_HIDDEN) {
    return { ok: false, reason: 'range', input: raw };
  }
  return {
    ok: true,
    input: raw,
    first: m[1],
    last: m[3],
    hidden,
    length: hidden + 2,
    matches: known(raw),
  };
}

/**
 * Reverse reading of everything that looks like a numeronym in a paste.
 * Bounded in size and in number of tokens; duplicates are read once.
 */
export function readAll(text, { limit = MAX_READ_TOKENS } = {}) {
  const { src, truncated } = clamp(text);
  const cap = Math.max(1, Math.min(MAX_READ_TOKENS, Math.trunc(limit) || MAX_READ_TOKENS));
  const items = [];
  const seen = new Set();
  let capped = false;

  for (const token of src.split(/[^\p{L}\p{M}\p{N}]+/u)) {
    if (!token) continue;
    if (items.length >= cap) { capped = true; break; }
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(read(token));
  }
  return { items, truncated, capped };
}
