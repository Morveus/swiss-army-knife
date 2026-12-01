/**
 * Text ⇄ bytes, and text ⇄ code points.
 *
 * Three rules run through the whole file:
 *
 *   1. The encoding is always chosen, never guessed. UTF-8, UTF-16 in both
 *      byte orders, and Latin-1 (ISO-8859-1) behave differently on the same
 *      text, and pretending otherwise is how mojibake is born.
 *   2. An invalid sequence is reported, never replaced. `TextDecoder` answers
 *      an ill-formed byte with U+FFFD and says nothing; here every faulty byte
 *      comes back with its offset and the reason, and the decoded text carries
 *      a hole rather than a lie.
 *   3. Everything is bounded. Input length, byte count and loop counts all
 *      have a ceiling, and no function recurses: a pasted megabyte refuses
 *      politely instead of freezing the tab.
 *
 * Everything here is pure — no DOM, no storage, no clock — and tested in
 * `test/text-bytes.test.js`.
 */

import { t } from '../i18n.js';

/** The encodings offered, in the order the interface lists them. */
export const ENCODINGS = ['utf-8', 'utf-16le', 'utf-16be', 'latin-1'];

/** The output bases offered. */
export const BASES = [2, 8, 10, 16];

/** Ceilings. Generous for a text tool, far below what makes a tab stutter. */
export const MAX_TEXT = 100_000;      // characters accepted for encoding
export const MAX_BYTES = 400_000;     // bytes accepted for decoding

const fail = (code, params) => {
  const e = new Error(t(`tb.${code}`, params));
  e.code = code;
  throw e;
};

/** An issue is data, not an exception: a decode reports all of them at once. */
const issue = (code, offset, length, params) => ({
  code, offset, length, message: t(`tb.${code}`, { offset, ...params }),
});

export const isEncoding = (id) => ENCODINGS.includes(id);
export const isBase = (b) => BASES.includes(Number(b));

/* ------------------------------- Encoding ------------------------------- */

/**
 * The index of the first ill-formed UTF-16 code unit of a JS string (a lone
 * surrogate), or -1. A JS string is *not* guaranteed to be well-formed, and
 * every encoder below would otherwise quietly emit U+FFFD for it.
 */
export function loneSurrogateAt(text) {
  for (let i = 0; i < text.length; i++) {
    const u = text.charCodeAt(i);
    if (u < 0xd800 || u > 0xdfff) continue;
    if (u >= 0xdc00) return i;                                  // low surrogate with no high one
    const next = text.charCodeAt(i + 1);
    if (!(next >= 0xdc00 && next <= 0xdfff)) return i;           // high surrogate with no low one
    i++;
  }
  return -1;
}

const utf8 = new TextEncoder();

/**
 * Encodes a text into bytes. Throws — with a `code` and the position — on a
 * character the encoding cannot carry, rather than substituting anything.
 */
export function encodeText(text, encoding) {
  if (typeof text !== 'string') fail('notText');
  if (!isEncoding(encoding)) fail('unknownEncoding', { id: String(encoding) });
  if (text.length > MAX_TEXT) fail('textTooLong', { max: MAX_TEXT, n: text.length });

  const lone = loneSurrogateAt(text);
  if (lone >= 0) {
    fail('loneSurrogateInput', { at: lone, unit: hexUnit(text.charCodeAt(lone)) });
  }

  if (encoding === 'utf-8') return utf8.encode(text);

  if (encoding === 'latin-1') {
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) {
      const cp = text.charCodeAt(i);
      if (cp > 0xff) fail('notInLatin1', { char: text[i], at: i, cp: hexCp(cp) });
      out[i] = cp;
    }
    return out;
  }

  // UTF-16, one code unit at a time: the string already *is* a sequence of
  // UTF-16 units, only the byte order is left to decide.
  const little = encoding === 'utf-16le';
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const u = text.charCodeAt(i);
    out[i * 2 + (little ? 0 : 1)] = u & 0xff;
    out[i * 2 + (little ? 1 : 0)] = u >> 8;
  }
  return out;
}

/* ------------------------------- Decoding ------------------------------- */

/**
 * Decodes bytes into text, strictly.
 * Returns `{ text, issues }`: `issues` is empty when the input was well
 * formed, and each entry names the offset, the length and the reason. Faulty
 * bytes contribute nothing to `text` — they are not replaced by U+FFFD.
 */
export function decodeBytes(bytes, encoding) {
  if (!(bytes instanceof Uint8Array)) fail('notBytes');
  if (!isEncoding(encoding)) fail('unknownEncoding', { id: String(encoding) });
  if (bytes.length > MAX_BYTES) fail('bytesTooLong', { max: MAX_BYTES, n: bytes.length });
  if (encoding === 'latin-1') return decodeLatin1(bytes);
  if (encoding === 'utf-8') return decodeUtf8(bytes);
  return decodeUtf16(bytes, encoding === 'utf-16le');
}

function decodeLatin1(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
  return { text, issues: [] };            // every byte is a character: nothing can be invalid
}

/** Strict UTF-8, following Table 3-7 of the standard (no overlong, no
    surrogate, nothing beyond U+10FFFF). */
function decodeUtf8(bytes) {
  const issues = [];
  let text = '';
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    if (b < 0x80) { text += String.fromCharCode(b); i++; continue; }

    // How long the sequence claims to be, and what its second byte may hold.
    let len, lo = 0x80, hi = 0xbf, cp;
    if (b >= 0xc2 && b <= 0xdf) { len = 2; cp = b & 0x1f; }
    else if (b >= 0xe0 && b <= 0xef) {
      len = 3; cp = b & 0x0f;
      if (b === 0xe0) lo = 0xa0;                    // E0 80..9F would be overlong
      if (b === 0xed) hi = 0x9f;                    // ED A0..BF would be a surrogate
    } else if (b >= 0xf0 && b <= 0xf4) {
      len = 4; cp = b & 0x07;
      if (b === 0xf0) lo = 0x90;                    // F0 80..8F would be overlong
      if (b === 0xf4) hi = 0x8f;                    // beyond U+10FFFF
    } else {
      // 0x80..0xC1 and 0xF5..0xFF never start a sequence: C0/C1 are overlong
      // forms of ASCII, 0x80..0xBF are stray continuations.
      issues.push(issue(b >= 0x80 && b <= 0xbf ? 'strayContinuation' : 'badLead', i, 1, { byte: hexByte(b) }));
      i++; continue;
    }

    if (i + len > bytes.length) {
      issues.push(issue('truncated', i, bytes.length - i, { need: len, got: bytes.length - i }));
      i = bytes.length; continue;
    }
    let ok = true;
    for (let k = 1; k < len; k++) {
      const c = bytes[i + k];
      const min = k === 1 ? lo : 0x80;
      const max = k === 1 ? hi : 0xbf;
      if (c < min || c > max) {
        issues.push(issue('badContinuation', i, k + 1, { byte: hexByte(c), at: i + k }));
        i += k;                                     // resynchronise on the offending byte
        ok = false;
        break;
      }
      cp = (cp << 6) | (c & 0x3f);
    }
    if (!ok) continue;
    text += String.fromCodePoint(cp);
    i += len;
  }
  return { text, issues };
}

function decodeUtf16(bytes, little) {
  const issues = [];
  let text = '';
  const usable = bytes.length - (bytes.length % 2);
  if (usable !== bytes.length) {
    issues.push(issue('oddLength', usable, 1, { byte: hexByte(bytes[usable]) }));
  }
  for (let i = 0; i < usable; i += 2) {
    const u = little ? bytes[i] | (bytes[i + 1] << 8) : (bytes[i] << 8) | bytes[i + 1];
    if (u >= 0xd800 && u <= 0xdbff) {
      const j = i + 2;
      const next = j + 1 < usable ? (little ? bytes[j] | (bytes[j + 1] << 8) : (bytes[j] << 8) | bytes[j + 1]) : -1;
      if (next >= 0xdc00 && next <= 0xdfff) {
        text += String.fromCharCode(u, next);
        i += 2;
        continue;
      }
      issues.push(issue('unpairedHigh', i, 2, { unit: hexUnit(u) }));
      continue;
    }
    if (u >= 0xdc00 && u <= 0xdfff) {
      issues.push(issue('unpairedLow', i, 2, { unit: hexUnit(u) }));
      continue;
    }
    text += String.fromCharCode(u);
  }
  return { text, issues };
}

/* ------------------------------ Formatting ------------------------------ */

const WIDTH = { 2: 8, 8: 3, 10: 3, 16: 2 };

/**
 * Bytes as text.
 * `sep` goes between bytes, `group` (0 = never) says how many bytes make a
 * group and `groupSep` what separates two groups. `pad` keeps every byte at
 * its natural width, which is what makes a column of bytes readable.
 */
export function formatBytes(bytes, { base = 16, sep = ' ', group = 0, groupSep = '\n', upper = false, pad = true } = {}) {
  if (!(bytes instanceof Uint8Array)) fail('notBytes');
  if (!isBase(base)) fail('unknownBase', { base: String(base) });
  const width = WIDTH[base];
  const size = Math.max(0, Math.min(64, Math.trunc(group) || 0));
  const out = [];
  let line = [];
  for (let i = 0; i < bytes.length; i++) {
    let s = bytes[i].toString(base);
    if (pad) s = s.padStart(width, '0');
    if (base === 16 && upper) s = s.toUpperCase();
    line.push(s);
    if (size && line.length === size) { out.push(line.join(sep)); line = []; }
  }
  if (line.length) out.push(line.join(sep));
  return size ? out.join(groupSep) : out.join(sep);
}

/**
 * Text back into bytes.
 * Separators are free-form (space, tab, newline, comma, colon, semicolon,
 * dot, dash, underscore, pipe); a `0x`, `0b` or `0o` prefix is tolerated on
 * each value. Without any separator the run is cut at the natural width of the
 * base — which decimal does not have, so decimal then demands separators.
 * Returns `{ bytes, issues }`; a faulty value contributes no byte.
 */
export function parseBytes(text, base = 16) {
  if (typeof text !== 'string') fail('notText');
  if (!isBase(base)) fail('unknownBase', { base: String(base) });
  if (text.length > MAX_BYTES) fail('textTooLong', { max: MAX_BYTES, n: text.length });

  const issues = [];
  const out = [];
  const cleaned = text.replace(/0[xXbBoO](?=[0-9a-fA-F])/g, '');
  const tokens = cleaned.split(/[\s,;:.|_-]+/).filter(Boolean);
  const width = WIDTH[base];
  const digits = base === 16 ? /^[0-9a-fA-F]+$/ : base === 10 ? /^[0-9]+$/ : base === 8 ? /^[0-7]+$/ : /^[01]+$/;

  for (const token of tokens) {
    if (!digits.test(token)) {
      issues.push(issue('badDigits', out.length, token.length, { token: clip(token), base }));
      continue;
    }
    // One token can hold several bytes when nothing separates them.
    const chunks = [];
    if (base === 10) {
      if (token.length > 3) {
        issues.push(issue('decimalRun', out.length, token.length, { token: clip(token) }));
        continue;
      }
      chunks.push(token);
    } else if (token.length <= width) {
      chunks.push(token);
    } else if (token.length % width) {
      issues.push(issue('partialByte', out.length, token.length, { token: clip(token), width, base }));
      continue;
    } else {
      for (let i = 0; i < token.length; i += width) chunks.push(token.slice(i, i + width));
    }
    for (const chunk of chunks) {
      const value = parseInt(chunk, base);
      if (value > 255) {
        issues.push(issue('byteOutOfRange', out.length, chunk.length, { token: chunk, value }));
        continue;
      }
      if (out.length >= MAX_BYTES) fail('bytesTooLong', { max: MAX_BYTES, n: out.length + 1 });
      out.push(value);
    }
  }
  return { bytes: Uint8Array.from(out), issues };
}

/* ------------------------------- Escapes -------------------------------- */

/* Every escape form the tool produces, plus the two `\u` shapes JavaScript
   accepts. The alternation is ordered: the valid forms first, then the three
   catch-all branches that turn a malformed escape into a report instead of
   letting it through as literal text. Every branch is bounded — no nesting,
   no repetition of a repetition, nothing to backtrack over. */
const ESCAPE = new RegExp([
  '\\\\u\\{([0-9a-fA-F]{1,8})\\}',            // \u{1F600}
  '\\\\u([0-9a-fA-F]{4})',                    // \uD83D
  '&#[xX]([0-9a-fA-F]{1,6});',                // &#x1F600;
  '&#([0-9]{1,7});',                          // &#128512;
  '[uU]\\+([0-9a-fA-F]{4,6})',                // U+1F600
  '((?:%[0-9a-fA-F]{2})+)',                   // %F0%9F%98%80, UTF-8 percent-encoded
  '(\\\\u\\{[^}]{0,10}\\}?|\\\\u[0-9a-fA-F]{0,3}|&#[xX]?[0-9a-fA-F]{0,8};?)',
].join('|'), 'g');

/**
 * The text behind a run of escapes — the inverse of what the code point table
 * shows. Anything that is not an escape is kept as it stands; a malformed
 * escape, a code point beyond U+10FFFF and an unpaired surrogate are all
 * reported rather than silently turned into a replacement character.
 */
export function parseEscapes(text) {
  if (typeof text !== 'string') fail('notText');
  if (text.length > MAX_TEXT) fail('textTooLong', { max: MAX_TEXT, n: text.length });

  const issues = [];
  let out = '';
  let last = 0;
  let high = null;                 // a `\uD83D` waiting for its low surrogate
  let highAt = 0;

  const flushHigh = () => {
    if (high === null) return;
    issues.push(issue('escapeLoneSurrogate', highAt, 6, { unit: hexUnit(high) }));
    high = null;
  };
  const emit = (cp, at) => {
    if (cp > 0x10ffff) { issues.push(issue('escapeOutOfRange', at, 0, { value: `U+${cp.toString(16).toUpperCase()}` })); return; }
    if (cp >= 0xd800 && cp <= 0xdfff) { issues.push(issue('escapeLoneSurrogate', at, 0, { unit: hexUnit(cp) })); return; }
    out += String.fromCodePoint(cp);
  };

  for (const m of text.matchAll(ESCAPE)) {
    const literal = text.slice(last, m.index);
    if (literal) { flushHigh(); out += literal; }
    last = m.index + m[0].length;
    const [, brace, u4, htmlHex, htmlDec, uPlus, percent, broken] = m;

    if (u4 !== undefined) {
      const unit = parseInt(u4, 16);
      if (unit >= 0xd800 && unit <= 0xdbff) { flushHigh(); high = unit; highAt = m.index; continue; }
      if (unit >= 0xdc00 && unit <= 0xdfff) {
        if (high !== null) { out += String.fromCharCode(high, unit); high = null; continue; }
        issues.push(issue('escapeLoneSurrogate', m.index, m[0].length, { unit: hexUnit(unit) }));
        continue;
      }
      flushHigh();
      out += String.fromCharCode(unit);
      continue;
    }

    flushHigh();
    if (brace !== undefined) emit(parseInt(brace, 16), m.index);
    else if (htmlHex !== undefined) emit(parseInt(htmlHex, 16), m.index);
    else if (htmlDec !== undefined) emit(parseInt(htmlDec, 10), m.index);
    else if (uPlus !== undefined) emit(parseInt(uPlus, 16), m.index);
    else if (percent !== undefined) {
      const raw = Uint8Array.from(percent.match(/[0-9a-fA-F]{2}/g).map((b) => parseInt(b, 16)));
      const decoded = decodeBytes(raw, 'utf-8');
      out += decoded.text;
      for (const it of decoded.issues) issues.push({ ...it, offset: m.index + it.offset });
    } else if (broken !== undefined) {
      issues.push(issue('badEscape', m.index, broken.length, { token: clip(broken) }));
    }
  }
  flushHigh();
  out += text.slice(last);
  return { text: out, issues };
}

/* ------------------------------ Code points ------------------------------ */

export const hexCp = (cp) => cp.toString(16).toUpperCase().padStart(4, '0');
export const hexUnit = (u) => u.toString(16).toUpperCase().padStart(4, '0');
export const hexByte = (b) => b.toString(16).toUpperCase().padStart(2, '0');

const clip = (s) => (s.length > 24 ? `${s.slice(0, 24)}…` : s);

/** The UTF-16 code units of a code point: one, or a surrogate pair. */
export function surrogatePair(cp) {
  if (cp <= 0xffff) return [cp];
  const v = cp - 0x10000;
  return [0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff)];
}

/** Every escape form of a code point, ready to be copied. */
export function escapesOf(cp) {
  const units = surrogatePair(cp);
  return {
    uPlus: `U+${hexCp(cp)}`,
    js: units.map((u) => `\\u${hexUnit(u)}`).join(''),
    jsBrace: `\\u{${cp.toString(16).toUpperCase()}}`,
    htmlHex: `&#x${cp.toString(16).toUpperCase()};`,
    htmlDec: `&#${cp};`,
    css: `\\${cp.toString(16).toUpperCase()} `,
    percent: [...utf8.encode(String.fromCodePoint(cp))].map((b) => `%${hexByte(b)}`).join(''),
  };
}

/**
 * The code points of a text, in order. Bounded by `MAX_TEXT`; a lone surrogate
 * is reported as such instead of being folded into a character.
 */
export function codePointsOf(text) {
  if (typeof text !== 'string') fail('notText');
  if (text.length > MAX_TEXT) fail('textTooLong', { max: MAX_TEXT, n: text.length });
  const out = [];
  for (let i = 0; i < text.length; i++) {
    const u = text.charCodeAt(i);
    if (u >= 0xd800 && u <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out.push({ cp: (u - 0xd800) * 0x400 + (next - 0xdc00) + 0x10000, units: [u, next], lone: false });
        i++;
        continue;
      }
    }
    out.push({ cp: u, units: [u], lone: u >= 0xd800 && u <= 0xdfff });
  }
  return out;
}

/** Grapheme clusters, each with the code points it is made of. */
export function graphemesOf(text) {
  const points = codePointsOf(text);
  const Segmenter = globalThis.Intl?.Segmenter;
  if (!Segmenter) return points.map((p) => ({ cluster: unitsToString(p.units), points: [p] }));

  const out = [];
  let index = 0;
  for (const { segment } of new Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    const taken = [];
    let units = 0;
    while (index < points.length && units < segment.length) {
      units += points[index].units.length;
      taken.push(points[index]);
      index++;
    }
    out.push({ cluster: segment, points: taken });
  }
  // A lone surrogate can leave Segmenter and the code point walk out of step;
  // whatever is left is emitted one code point at a time rather than lost.
  while (index < points.length) {
    out.push({ cluster: unitsToString(points[index].units), points: [points[index]] });
    index++;
  }
  return out;
}

const unitsToString = (units) => String.fromCharCode(...units);

/** A code point that must not be shown as-is: it would move the cursor,
    reorder the line or simply not be there. */
export function isDisplayable(cp) {
  if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) return false;          // C0 and C1 controls
  if (cp >= 0xd800 && cp <= 0xdfff) return false;                     // surrogates
  if (cp === 0x2028 || cp === 0x2029) return false;                   // line and paragraph separators
  if (cp >= 0x200b && cp <= 0x200f) return false;                     // zero-width and bidi marks
  if (cp >= 0x202a && cp <= 0x202e) return false;                     // bidi overrides
  if (cp >= 0x2066 && cp <= 0x2069) return false;                     // bidi isolates
  if (cp === 0xfeff) return false;                                    // byte order mark
  if (cp >= 0xe0000 && cp <= 0xe007f) return false;                   // tag characters
  return true;
}

/** A short, always-safe stand-in for a code point that cannot be shown. */
export const placeholderFor = (cp) => (cp === 0x20 ? '␠' : cp === 0x09 ? '␉' : cp === 0x0a ? '␊' : cp === 0x0d ? '␍' : '□');
