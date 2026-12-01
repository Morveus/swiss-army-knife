/* Shamir secret sharing, byte by byte, in GF(256).

   Pure functions, outside the DOM, covered by the tests — the tool is left
   with nothing but its interface, exactly like `secret.js` next door.

   What this module does NOT do, and cannot do: guarantee that a recombined
   secret is the right one. Shamir protects confidentiality, never integrity.
   Feed it k valid-looking shares that do not belong together and it returns a
   plausible-looking wrong secret, silently. Everything below that looks like
   a check — the set identifier, the per-line checksum, the payload tag, the
   cross-check of surplus shares — exists to shrink that failure mode. None of
   them replaces the fingerprint noted down at split time. */

import { t } from '../i18n.js';

const fail = (code, params) => {
  const e = new Error(t(`shamirlib.${code}`, params));
  e.code = code;
  throw e;
};

/* ------------------------------- GF(256) -------------------------------- */

/* Irreducible polynomial 0x11B (the AES one). `exp` is doubled so that a sum
   of two logarithms can be read without a modulo. */
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x ^= (x << 1) ^ ((x & 0x80) ? 0x11b : 0);
    x &= 0xff;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}

/** Product in GF(256). Zero has no logarithm: it is handled apart. */
export function gmul(a, b) {
  if (a === 0 || b === 0) return 0;
  return EXP[LOG[a] + LOG[b]];
}

/** Quotient in GF(256). Dividing by zero is a programming error, not an input. */
export function gdiv(a, b) {
  if (b === 0) throw new Error('division by zero in GF(256)');
  if (a === 0) return 0;
  return EXP[LOG[a] + 255 - LOG[b]];
}

/* ------------------------------- Base32 --------------------------------- */

/* Crockford's alphabet: no I, no L, no O, no U. These parts are meant to be
   copied out by hand and read back off paper, where base64 is a trap — `l`
   against `1`, `O` against `0`, and a case that a human loses on the way. */
export const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const VALUES = (() => {
  const map = new Map();
  for (let i = 0; i < ALPHABET.length; i++) map.set(ALPHABET[i], i);
  // Crockford excludes I, L, O (confusable) and U (accidental obscenity). The
  // three confusable ones are folded back on reading; U never appears in a
  // line we produce, so it stays an error rather than a silent guess.
  map.set('I', 1); map.set('L', 1); map.set('O', 0);
  return map;
})();

export function toBase32(bytes) {
  let out = '';
  let acc = 0;
  let bits = 0;
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(acc >> bits) & 31];
      acc &= (1 << bits) - 1;          // JS bitwise operators only see 32 bits
    }
  }
  if (bits > 0) out += ALPHABET[(acc << (5 - bits)) & 31];
  return out;
}

export function fromBase32(text) {
  const clean = String(text).toUpperCase().replace(/[\s-]/g, '');
  const out = [];
  let acc = 0;
  let bits = 0;
  for (const ch of clean) {
    const v = VALUES.get(ch);
    if (v === undefined) fail('badAlphabet', { char: ch });
    acc = (acc << 5) | v;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
      acc &= (1 << bits) - 1;
    }
  }
  // The trailing bits are padding produced by `toBase32`: they must be zero.
  if (bits > 0 && (acc & ((1 << bits) - 1)) !== 0) fail('badPadding');
  return new Uint8Array(out);
}

/* ------------------------------ Checksum -------------------------------- */

/* CRC-32, the classic one. It is here to catch a typo in a line copied by
   hand, nothing more: it is a checksum, not a signature, and it says nothing
   about whether the share belongs to the split you think it does. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(text) {
  let c = 0xffffffff;
  for (let i = 0; i < text.length; i++) c = CRC_TABLE[(c ^ text.charCodeAt(i)) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** The low 30 bits of the CRC-32, on 6 base32 characters: the tail of the line. */
const CHECK_LEN = 6;
function checksumOf(prefix) {
  const value = crc32(prefix);
  let out = '';
  for (let i = CHECK_LEN - 1; i >= 0; i--) out += ALPHABET[(value >>> (i * 5)) & 31];
  return out;
}

/* -------------------------------- Format -------------------------------- */

export const VERSION = 'SAK1';
export const MIN_K = 2;
export const MAX_N = 255;

/* One byte in front of the secret, split along with it. It keeps the empty
   secret from producing an empty data field — a degenerate line nobody would
   copy correctly — and it catches, one time in 256, a recombination that is
   pure nonsense. One time in 256 is not a verification; the fingerprint is. */
const PAYLOAD_TAG = 0x01;

const SET_ID_LEN = 4;
const LINE = new RegExp(`^${VERSION}-([0-9A-Z]{${SET_ID_LEN}})-(\\d{1,3})-(\\d{1,3})-([0-9A-Z]+)-([0-9A-Z]{${CHECK_LEN}})$`);

/** 20 bits of randomness, shared by the n parts of one split. */
function randomSetId() {
  const buf = new Uint8Array(SET_ID_LEN);
  crypto.getRandomValues(buf);
  let out = '';
  for (const byte of buf) out += ALPHABET[byte & 31];
  return out;
}

/** Assembles a line and seals it with its checksum. Accepts a parsed share
    as-is, so that reading then rewriting a line is a plain round trip. */
export function formatShare({ setId, k, index, data, bytes }) {
  const prefix = `${VERSION}-${setId}-${k}-${index}-${toBase32(data ?? bytes)}`;
  return `${prefix}-${checksumOf(prefix)}`;
}

/**
 * Reads one line and refuses it at the first thing that does not add up.
 * Confusable characters (I, L, O) are folded back before the check, so a
 * line read off paper is accepted; anything else is a hard error.
 */
export function parseShare(line) {
  const raw = String(line ?? '').trim();
  if (!raw) fail('emptyLine');

  // Folded before anything else, the version marker included: a hand copy
  // turns the `1` of `SAK1` into an `l` just as readily as it does inside the
  // payload, and none of the three folded characters occurs in a line we
  // produce, so folding can never mask a genuine difference.
  const normalized = raw.toUpperCase().replace(/\s+/g, '').replace(/[ILO]/g, (c) => ALPHABET[VALUES.get(c)]);
  if (!normalized.startsWith(`${VERSION}-`)) {
    const version = /^([A-Z0-9]+)-/.exec(normalized);
    fail(version && version[1] !== VERSION ? 'badVersion' : 'badFormat', { version: version ? version[1] : '?', line: raw.slice(0, 24) });
  }

  const m = LINE.exec(normalized);
  if (!m) fail('badFormat', { line: raw.slice(0, 24) });

  const [, setId, kText, indexText, data, check] = m;
  const prefix = normalized.slice(0, normalized.length - CHECK_LEN - 1);
  if (checksumOf(prefix) !== check) fail('badChecksum', { line: raw.slice(0, 24) });

  const k = Number(kText);
  const index = Number(indexText);
  if (k < MIN_K || k > MAX_N) fail('badThreshold', { k });
  if (index < 1 || index > MAX_N) fail('badIndex', { index });

  return { version: VERSION, setId, k, index, bytes: fromBase32(data), checksum: check, line: normalized };
}

/** The short checksum shown next to a part, to check a hand copy. */
export const shareChecksum = (line) => parseShare(line).checksum;

/* --------------------------------- Split -------------------------------- */

/**
 * Splits `secret` (bytes) into `n` parts, `k` of which recombine it.
 * The coefficients come from `crypto.getRandomValues`, never `Math.random`:
 * one badly drawn coefficient and the scheme is worth nothing at all.
 */
export function split(secret, k, n, { setId = null } = {}) {
  const bytes = secret instanceof Uint8Array ? secret : new Uint8Array(secret ?? []);
  if (!Number.isInteger(k) || !Number.isInteger(n)) fail('badNumbers');
  if (k < MIN_K) fail('kTooSmall', { min: MIN_K });
  if (n > MAX_N) fail('nTooBig', { max: MAX_N });
  if (k > n) fail('kOverN', { k, n });

  const id = setId ?? randomSetId();
  const payload = new Uint8Array(bytes.length + 1);
  payload[0] = PAYLOAD_TAG;
  payload.set(bytes, 1);

  const shares = Array.from({ length: n }, () => new Uint8Array(payload.length));
  const coeffs = new Uint8Array(k - 1);
  for (let b = 0; b < payload.length; b++) {
    crypto.getRandomValues(coeffs);
    for (let i = 1; i <= n; i++) {
      let y = payload[b];
      let power = 1;
      for (let c = 0; c < coeffs.length; c++) {
        power = gmul(power, i);
        y ^= gmul(coeffs[c], power);
      }
      shares[i - 1][b] = y;
    }
  }

  return Array.from({ length: n }, (_, i) => formatShare({ setId: id, k, index: i + 1, data: shares[i] }));
}

/* ------------------------------- Combine -------------------------------- */

/** Lagrange interpolation of the byte at abscissa `at`, from the given points. */
function interpolate(points, byteIndex, at) {
  let acc = 0;
  for (let i = 0; i < points.length; i++) {
    let term = points[i].bytes[byteIndex];
    if (term === 0) continue;
    for (let j = 0; j < points.length; j++) {
      if (i === j) continue;
      term = gmul(term, gdiv(at ^ points[j].index, points[i].index ^ points[j].index));
    }
    acc ^= term;
  }
  return acc;
}

/**
 * Recombines the parsed shares. Returns the secret bytes plus what could be
 * said about them:
 *  - `used`: the k shares the secret was actually computed from;
 *  - `crossChecked`: the surplus shares, each verified to sit on the same
 *    polynomial. Beyond k shares this is a real integrity signal — but only
 *    for the shares supplied, and it says nothing when exactly k are given.
 */
export function combineParsed(parsed) {
  if (!parsed.length) fail('noShare');

  const { setId, k } = parsed[0];
  const length = parsed[0].bytes.length;
  const seen = new Map();
  for (const share of parsed) {
    if (share.setId !== setId) fail('mixedSets', { a: setId, b: share.setId });
    if (share.k !== k) fail('mixedThreshold', { a: k, b: share.k });
    if (share.bytes.length !== length) fail('mixedLength');
    if (seen.has(share.index)) fail('duplicateIndex', { index: share.index });
    seen.set(share.index, share);
  }
  if (parsed.length < k) fail('notEnough', { have: parsed.length, need: k });

  const ordered = [...parsed].sort((a, b) => a.index - b.index);
  const used = ordered.slice(0, k);
  const extra = ordered.slice(k);

  const payload = new Uint8Array(length);
  for (let b = 0; b < length; b++) payload[b] = interpolate(used, b, 0);

  for (const share of extra) {
    for (let b = 0; b < length; b++) {
      if (interpolate(used, b, share.index) !== share.bytes[b]) fail('inconsistent', { index: share.index });
    }
  }

  if (payload[0] !== PAYLOAD_TAG) fail('badPayload');

  return {
    bytes: payload.slice(1),
    setId,
    k,
    used: used.map((s) => s.index),
    crossChecked: extra.map((s) => s.index),
  };
}

/** Parses then recombines a batch of lines (a paste, one share per line). */
export function combine(lines) {
  const list = (Array.isArray(lines) ? lines : String(lines ?? '').split(/[\r\n]+/))
    .map((l) => String(l).trim())
    .filter(Boolean);
  if (!list.length) fail('noShare');
  return combineParsed(list.map(parseShare));
}

/* ------------------------------ Fingerprint ------------------------------ */

/**
 * Truncated SHA-256 of the secret, to be noted down apart at split time and
 * compared after recombination. It is the only real proof that the right
 * secret came back — and it is a deliberate, minor leak: whoever holds it can
 * confirm a guessed secret, so it is offered, never imposed.
 */
export async function fingerprint(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = [...digest.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return hex.toUpperCase().replace(/(.{4})(?=.)/g, '$1-');
}
