/* What a text really contains.

   A string that renders as `hello` may hold a zero-width joiner between two
   letters, a Cyrillic `е` in the middle, a right-to-left override that makes
   the end of a line read backwards, or a run of Unicode tag characters that
   no font draws at all. None of it shows. All of it survives a copy-paste
   into a commit, a domain name, an invoice or a prompt.

   This module is the pure half of the tool: it takes a string and returns
   what is in it. It builds no DOM, touches no storage, and does not know the
   language of the interface — the categories it names are keys, translated on
   the other side.

   Bounds, because the input is assumed hostile: the scan stops at
   `MAX_CHARS` code points and the highlighted rendering at `MAX_MARKS`
   tokens. Both truncations are reported rather than silent. Every loop runs
   over the code points of a string exactly once; there is no recursion, no
   backtracking regular expression, and no object built from a key that came
   from the input. */

import { CONFUSABLES } from './confusables.js';

/** Beyond this, the scan stops and says so. ~300k code points is a few
    milliseconds; a hundred times that would freeze the tab. */
export const MAX_CHARS = 300000;

/** The highlighted rendering stops producing tokens beyond this. The counters
    keep counting: only the display is bounded. */
export const MAX_MARKS = 4000;

/** Marks stacked on one base beyond this are read as an attack on the layout
    (the "zalgo" trick), not as an accent. */
export const COMBINING_LIMIT = 3;

/* Ordered from the most serious to the most anodyne: the verdict, the counter
   list and the cleaning buttons all follow this order. */
export const CATEGORIES = [
  'bidi', 'tag', 'zeroWidth', 'control', 'nonchar', 'private',
  'format', 'separator', 'combining', 'confusable', 'space', 'variation',
];

/** How much each category weighs in the verdict. */
const SEVERITY = {
  bidi: 'danger', tag: 'danger',
  zeroWidth: 'warn', control: 'warn', nonchar: 'warn', private: 'warn',
  format: 'warn', separator: 'warn', combining: 'warn', confusable: 'warn',
  space: 'notice', variation: 'notice',
};

const TONE_RANK = { clean: 0, notice: 1, warn: 2, danger: 3 };

/* ---------------------------------------------------------------- names --- */

/** `U+200B`, with at least four digits, as everyone writes it. */
export const hex = (cp) => cp.toString(16).toUpperCase().padStart(4, '0');

/* The Unicode names of the characters this tool signals. Unicode names are
   identifiers, not prose: they stay in English in every language, like the
   code point next to them. */
const NAMES = new Map([
  [0x0000, 'NULL'], [0x0001, 'START OF HEADING'], [0x0002, 'START OF TEXT'],
  [0x0003, 'END OF TEXT'], [0x0004, 'END OF TRANSMISSION'], [0x0005, 'ENQUIRY'],
  [0x0006, 'ACKNOWLEDGE'], [0x0007, 'BELL'], [0x0008, 'BACKSPACE'],
  [0x000B, 'LINE TABULATION'], [0x000C, 'FORM FEED'],
  [0x000E, 'SHIFT OUT'], [0x000F, 'SHIFT IN'], [0x0010, 'DATA LINK ESCAPE'],
  [0x0011, 'DEVICE CONTROL ONE'], [0x0012, 'DEVICE CONTROL TWO'],
  [0x0013, 'DEVICE CONTROL THREE'], [0x0014, 'DEVICE CONTROL FOUR'],
  [0x0015, 'NEGATIVE ACKNOWLEDGE'], [0x0016, 'SYNCHRONOUS IDLE'],
  [0x0017, 'END OF TRANSMISSION BLOCK'], [0x0018, 'CANCEL'],
  [0x0019, 'END OF MEDIUM'], [0x001A, 'SUBSTITUTE'], [0x001B, 'ESCAPE'],
  [0x001C, 'INFORMATION SEPARATOR FOUR'], [0x001D, 'INFORMATION SEPARATOR THREE'],
  [0x001E, 'INFORMATION SEPARATOR TWO'], [0x001F, 'INFORMATION SEPARATOR ONE'],
  [0x007F, 'DELETE'],
  [0x00A0, 'NO-BREAK SPACE'], [0x00AD, 'SOFT HYPHEN'],
  [0x034F, 'COMBINING GRAPHEME JOINER'],
  [0x061C, 'ARABIC LETTER MARK'],
  [0x115F, 'HANGUL CHOSEONG FILLER'], [0x1160, 'HANGUL JUNGSEONG FILLER'],
  [0x1680, 'OGHAM SPACE MARK'],
  [0x17B4, 'KHMER VOWEL INHERENT AQ'], [0x17B5, 'KHMER VOWEL INHERENT AA'],
  [0x180E, 'MONGOLIAN VOWEL SEPARATOR'],
  [0x2000, 'EN QUAD'], [0x2001, 'EM QUAD'], [0x2002, 'EN SPACE'], [0x2003, 'EM SPACE'],
  [0x2004, 'THREE-PER-EM SPACE'], [0x2005, 'FOUR-PER-EM SPACE'],
  [0x2006, 'SIX-PER-EM SPACE'], [0x2007, 'FIGURE SPACE'],
  [0x2008, 'PUNCTUATION SPACE'], [0x2009, 'THIN SPACE'], [0x200A, 'HAIR SPACE'],
  [0x200B, 'ZERO WIDTH SPACE'], [0x200C, 'ZERO WIDTH NON-JOINER'],
  [0x200D, 'ZERO WIDTH JOINER'], [0x200E, 'LEFT-TO-RIGHT MARK'],
  [0x200F, 'RIGHT-TO-LEFT MARK'],
  [0x2028, 'LINE SEPARATOR'], [0x2029, 'PARAGRAPH SEPARATOR'],
  [0x202A, 'LEFT-TO-RIGHT EMBEDDING'], [0x202B, 'RIGHT-TO-LEFT EMBEDDING'],
  [0x202C, 'POP DIRECTIONAL FORMATTING'], [0x202D, 'LEFT-TO-RIGHT OVERRIDE'],
  [0x202E, 'RIGHT-TO-LEFT OVERRIDE'], [0x202F, 'NARROW NO-BREAK SPACE'],
  [0x205F, 'MEDIUM MATHEMATICAL SPACE'], [0x2060, 'WORD JOINER'],
  [0x2061, 'FUNCTION APPLICATION'], [0x2062, 'INVISIBLE TIMES'],
  [0x2063, 'INVISIBLE SEPARATOR'], [0x2064, 'INVISIBLE PLUS'],
  [0x2066, 'LEFT-TO-RIGHT ISOLATE'], [0x2067, 'RIGHT-TO-LEFT ISOLATE'],
  [0x2068, 'FIRST STRONG ISOLATE'], [0x2069, 'POP DIRECTIONAL ISOLATE'],
  [0x206A, 'INHIBIT SYMMETRIC SWAPPING'], [0x206B, 'ACTIVATE SYMMETRIC SWAPPING'],
  [0x206C, 'INHIBIT ARABIC FORM SHAPING'], [0x206D, 'ACTIVATE ARABIC FORM SHAPING'],
  [0x206E, 'NATIONAL DIGIT SHAPES'], [0x206F, 'NOMINAL DIGIT SHAPES'],
  [0x2800, 'BRAILLE PATTERN BLANK'],
  [0x3000, 'IDEOGRAPHIC SPACE'], [0x3164, 'HANGUL FILLER'],
  [0xFEFF, 'ZERO WIDTH NO-BREAK SPACE (BYTE ORDER MARK)'],
  [0xFFA0, 'HALFWIDTH HANGUL FILLER'],
  [0xFFF9, 'INTERLINEAR ANNOTATION ANCHOR'],
  [0xFFFA, 'INTERLINEAR ANNOTATION SEPARATOR'],
  [0xFFFB, 'INTERLINEAR ANNOTATION TERMINATOR'],
  [0x1D173, 'MUSICAL SYMBOL BEGIN BEAM'], [0x1D174, 'MUSICAL SYMBOL END BEAM'],
  [0x1D175, 'MUSICAL SYMBOL BEGIN TIE'], [0x1D176, 'MUSICAL SYMBOL END TIE'],
  [0x1D177, 'MUSICAL SYMBOL BEGIN SLUR'], [0x1D178, 'MUSICAL SYMBOL END SLUR'],
  [0x1D179, 'MUSICAL SYMBOL BEGIN PHRASE'], [0x1D17A, 'MUSICAL SYMBOL END PHRASE'],
  [0xE0001, 'LANGUAGE TAG'],
]);

const isNonCharacter = (cp) =>
  (cp >= 0xFDD0 && cp <= 0xFDEF) || (cp & 0xFFFE) === 0xFFFE;

/** The name of a code point, or a name derived from its family. */
export function charName(cp) {
  const known = NAMES.get(cp);
  if (known) return known;
  const conf = CONFUSABLES.get(String.fromCodePoint(cp));
  if (conf) return conf.name;
  if (cp >= 0xFE00 && cp <= 0xFE0F) return `VARIATION SELECTOR-${cp - 0xFE00 + 1}`;
  if (cp >= 0xE0100 && cp <= 0xE01EF) return `VARIATION SELECTOR-${cp - 0xE0100 + 17}`;
  if (cp >= 0xE0020 && cp <= 0xE007E) return `TAG ${String.fromCodePoint(cp - 0xE0000)}`;
  if (cp === 0xE007F) return 'CANCEL TAG';
  if (cp >= 0x0080 && cp <= 0x009F) return `CONTROL U+${hex(cp)}`;
  if (cp >= 0xE000 && cp <= 0xF8FF) return 'PRIVATE USE';
  if (cp >= 0xF0000) return 'PRIVATE USE (SUPPLEMENTARY)';
  if (isNonCharacter(cp)) return 'NONCHARACTER';
  return `U+${hex(cp)}`;
}

/* ----------------------------------------------------------- categories --- */

const BIDI = new Set([0x061C, 0x200E, 0x200F, 0x202A, 0x202B, 0x202C, 0x202D,
  0x202E, 0x2066, 0x2067, 0x2068, 0x2069]);

const ZERO_WIDTH = new Set([0x00AD, 0x034F, 0x115F, 0x1160, 0x17B4,
  0x17B5, 0x180E, 0x200B, 0x200C, 0x200D, 0x2060, 0x2061, 0x2062, 0x2063,
  0x2064, 0x3164, 0xFEFF, 0xFFA0]);

const SPACES = new Set([0x00A0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004,
  0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200A, 0x202F, 0x205F, 0x2800,
  0x3000]);

const SEPARATORS = new Set([0x2028, 0x2029]);

/** Tabulation and the two line breaks are the ordinary text of every file. */
const HARMLESS_CONTROL = new Set([0x09, 0x0A, 0x0D]);

const RE_FORMAT = /\p{Cf}/u;
const RE_MARK = /[\p{Mn}\p{Me}]/u;

/**
 * The ASCII a character is read as, or `null` if it is not a lookalike.
 * The explicit table first, then compatibility normalisation, which catches
 * fullwidth forms, mathematical alphabets, ligatures and circled letters
 * without a single line of table.
 */
export function asciiFor(ch) {
  const listed = CONFUSABLES.get(ch);
  if (listed) return listed.ascii;
  if (ch.codePointAt(0) <= 0x7F) return null;
  const folded = ch.normalize('NFKC').replace(/[\p{Mn}\p{Me}]/gu, '');
  if (!folded || folded === ch) return null;
  // Only a single *printable* ASCII reading counts: `½` → `1/2` is a
  // legitimate expansion, not a disguise.
  if ([...folded].length !== 1) return null;
  const cp = folded.codePointAt(0);
  return cp >= 0x21 && cp <= 0x7E ? folded : null;
}

/**
 * The family of one code point, or `null` when nothing is worth signalling.
 * `stack` is how many combining marks already sit on the current base.
 */
export function categoryOf(cp, stack = 0) {
  const ch = String.fromCodePoint(cp);
  if (BIDI.has(cp)) return 'bidi';
  if (cp >= 0xE0000 && cp <= 0xE007F) return 'tag';
  if (ZERO_WIDTH.has(cp)) return 'zeroWidth';
  if (SEPARATORS.has(cp)) return 'separator';
  if (!HARMLESS_CONTROL.has(cp) && (cp < 0x20 || (cp >= 0x7F && cp <= 0x9F))) return 'control';
  if (isNonCharacter(cp)) return 'nonchar';
  if ((cp >= 0xE000 && cp <= 0xF8FF) || (cp >= 0xF0000 && cp <= 0x10FFFD)) return 'private';
  if ((cp >= 0xFE00 && cp <= 0xFE0F) || (cp >= 0xE0100 && cp <= 0xE01EF)) return 'variation';
  if (RE_FORMAT.test(ch)) return 'format';
  if (SPACES.has(cp)) return 'space';
  if (stack >= COMBINING_LIMIT && RE_MARK.test(ch)) return 'combining';
  if (cp > 0x7F && asciiFor(ch) !== null) return 'confusable';
  return null;
}

/* -------------------------------------------------------------- scripts --- */

/* Which alphabets a text is written in. A word that mixes two of them is the
   classic disguise: `pаypal` is Latin everywhere but the third letter. */
const SCRIPTS = ['Latin', 'Cyrillic', 'Greek', 'Arabic', 'Hebrew', 'Han',
  'Hiragana', 'Katakana', 'Hangul', 'Bopomofo', 'Devanagari', 'Thai',
  'Armenian', 'Georgian', 'Cherokee', 'Bengali', 'Tamil', 'Ethiopic',
  'Coptic', 'Thaana'];

/* Three mixtures are not disguises but ordinary writing, and Unicode says so
   (UTS #39, "Highly Restrictive"): Japanese needs three scripts at once,
   Korean mixes Hangul and Hanja, traditional Chinese Han and Bopomofo. A word whose scripts all fit inside one
   of these sets is left alone; every other mixture is reported. */
const COMPATIBLE = [
  new Set(['Latin', 'Han', 'Hiragana', 'Katakana']),
  new Set(['Latin', 'Han', 'Bopomofo']),
  new Set(['Latin', 'Han', 'Hangul']),
];

const isCompatible = (scripts) =>
  COMPATIBLE.some((allowed) => scripts.every((s) => allowed.has(s)));

const SCRIPT_TESTS = SCRIPTS.map((name) => [name, new RegExp(`\\p{Script=${name}}`, 'u')]);

/** The alphabet of one character, or `null` for digits, spaces and symbols. */
export function scriptOf(ch) {
  for (const [name, re] of SCRIPT_TESTS) if (re.test(ch)) return name;
  return null;
}

/* A "word" here is a run of letters, marks, digits and the few characters
   that hold an identifier or a domain name together. The class is a simple
   union: no quantified group, so no backtracking to fear on a hostile input. */
const RE_WORD = /[\p{L}\p{M}\p{N}_.-]+/gu;

/**
 * The words that mix alphabets, at most `limit` of them.
 * A word written entirely in one script is normal in every language; a word
 * that switches script mid-way is not.
 */
export function mixedScriptWords(text, limit = 50) {
  const out = [];
  const re = new RegExp(RE_WORD.source, RE_WORD.flags);
  let m;
  while ((m = re.exec(text)) !== null && out.length < limit) {
    const scripts = [];
    for (const ch of m[0]) {
      const s = scriptOf(ch);
      if (s && !scripts.includes(s)) scripts.push(s);
    }
    if (scripts.length > 1 && !isCompatible(scripts)) {
      out.push({ word: m[0], index: m.index, scripts });
    }
  }
  return out;
}

/**
 * The short token shown in place of a signalled character. Never the
 * character itself: a control character put back into the document is exactly
 * what this tool is here to prevent.
 */
const SHORT = new Map([
  [0x00A0, 'NBSP'], [0x00AD, 'SHY'], [0x200B, 'ZWSP'], [0x200C, 'ZWNJ'],
  [0x200D, 'ZWJ'], [0x200E, 'LRM'], [0x200F, 'RLM'], [0x202A, 'LRE'],
  [0x202B, 'RLE'], [0x202C, 'PDF'], [0x202D, 'LRO'], [0x202E, 'RLO'],
  [0x2066, 'LRI'], [0x2067, 'RLI'], [0x2068, 'FSI'], [0x2069, 'PDI'],
  [0x2060, 'WJ'], [0xFEFF, 'BOM'], [0x061C, 'ALM'], [0x2028, 'LS'],
  [0x2029, 'PS'], [0x0000, 'NUL'], [0x001B, 'ESC'], [0x007F, 'DEL'],
  [0x0007, 'BEL'], [0x0008, 'BS'], [0x000B, 'VT'], [0x000C, 'FF'],
]);

export function markLabel(cp, category) {
  if (category === 'confusable') return String.fromCodePoint(cp);
  return SHORT.get(cp) || `U+${hex(cp)}`;
}

/* ----------------------------------------------------------------- scan --- */

/**
 * Read a text and say what is in it.
 *
 * Returns the counters per family, one line per distinct character found,
 * the words that mix alphabets, a verdict, and the segments the interface
 * turns into a highlighted rendering — a plain run of text, or one token for
 * one signalled character. Nothing here is ever HTML.
 */
export function scan(input, { maxChars = MAX_CHARS, maxMarks = MAX_MARKS } = {}) {
  const text = typeof input === 'string' ? input : String(input ?? '');
  const truncated = text.length > maxChars;
  const body = truncated ? text.slice(0, maxChars) : text;

  const counts = Object.create(null);
  for (const c of CATEGORIES) counts[c] = 0;
  // A Map keyed by code point: an input can never reach a prototype through it.
  const found = new Map();
  const segments = [];
  const scripts = new Map();

  let plain = '';
  let marks = 0;
  let markTruncated = false;
  let stack = 0;
  let index = 0;
  let scanned = 0;

  const flush = () => { if (plain) { segments.push({ type: 'text', text: plain }); plain = ''; } };

  for (const ch of body) {
    const cp = ch.codePointAt(0);
    scanned++;
    const category = categoryOf(cp, stack);

    // A stack of marks survives an invisible character slipped between them.
    if (RE_MARK.test(ch)) stack++;
    else if (!BIDI.has(cp) && !ZERO_WIDTH.has(cp)) stack = 0;

    const script = scriptOf(ch);
    if (script) scripts.set(script, (scripts.get(script) || 0) + 1);

    if (category) {
      counts[category]++;
      const seen = found.get(cp);
      if (seen) seen.count++;
      else found.set(cp, {
        cp, char: ch, category, count: 1,
        name: charName(cp), script,
        ascii: category === 'confusable' ? asciiFor(ch) : null,
        firstIndex: index,
      });
      if (marks < maxMarks) {
        flush();
        segments.push({
          type: 'mark', cp, char: ch, category, index,
          name: charName(cp), label: markLabel(cp, category),
          ascii: category === 'confusable' ? asciiFor(ch) : null,
        });
        marks++;
      } else {
        markTruncated = true;
      }
    } else {
      plain += ch;
    }
    index += ch.length;
  }
  flush();

  const mixed = mixedScriptWords(body);
  let tone = 'clean';
  for (const c of CATEGORIES) {
    if (counts[c] > 0 && TONE_RANK[SEVERITY[c]] > TONE_RANK[tone]) tone = SEVERITY[c];
  }
  if (mixed.length && TONE_RANK.warn > TONE_RANK[tone]) tone = 'warn';

  return {
    counts, tone, truncated, markTruncated, scanned,
    flagged: CATEGORIES.reduce((n, c) => n + counts[c], 0),
    chars: [...found.values()].sort((a, b) => b.count - a.count || a.cp - b.cp),
    segments,
    mixed,
    scripts: [...scripts.entries()].map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  };
}

/** The families a scan actually found, in order of severity. */
export function presentCategories(counts) {
  return CATEGORIES.filter((c) => counts[c] > 0);
}

/** The severity attached to one family. */
export const severityOf = (category) => SEVERITY[category] ?? 'notice';

/* ---------------------------------------------------------------- clean --- */

/**
 * Remove — or replace — every character of the given families.
 * An exotic space becomes an ordinary space and a lookalike becomes its ASCII
 * reading: dropping either would silently glue words together. Everything
 * else is deleted.
 */
export function clean(input, categories) {
  const text = typeof input === 'string' ? input : String(input ?? '');
  const wanted = new Set([...(categories || [])].filter((c) => CATEGORIES.includes(c)));
  if (!wanted.size) return text;

  let out = '';
  let stack = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    const category = categoryOf(cp, stack);
    if (RE_MARK.test(ch)) stack++;
    else if (!BIDI.has(cp) && !ZERO_WIDTH.has(cp)) stack = 0;

    if (!category || !wanted.has(category)) { out += ch; continue; }
    if (category === 'space') out += ' ';
    else if (category === 'confusable') out += asciiFor(ch) ?? ch;
    // Anything else disappears; a removed mark must not keep counting as one.
    else if (category === 'combining') stack--;
  }
  return out;
}

export const FORMS = ['NFC', 'NFD', 'NFKC', 'NFKD'];

/** Unicode normalisation, with the form checked rather than trusted. */
export function normalize(input, form) {
  const text = typeof input === 'string' ? input : String(input ?? '');
  if (!FORMS.includes(form)) throw new Error(`unknown normalisation form: ${form}`);
  return text.normalize(form);
}
