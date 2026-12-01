/* Query strings, urlencoded form bodies and `.env` files ⇄ JSON.

   The three formats share the same middle representation: an ordered list of
   `{ key, value }` pairs. Everything else is a codec around that list —
   `parseQuery` / `stringifyQuery` for the two urlencoded forms, `parseEnv` /
   `stringifyEnv` for the dotenv one — and `pairsToObject` / `objectToPairs`
   turn that flat list into a JSON tree and back, resolving repeated keys and
   the `a[b][0]` bracket notation.

   Percent codec: decoding is deliberately lenient. `decodeURIComponent` throws
   on a stray `%` or on bytes that are not valid UTF-8, which would let one
   malformed character in a pasted URL kill the whole conversion. We decode byte
   by byte instead, leave an unparsable `%` as written, and let a non-fatal
   `TextDecoder` replace invalid sequences. Encoding, on the other hand, is
   strict: `encodeURIComponent` plus `!'()*`, so the result is safe wherever it
   is pasted back.

   Hostile input: `PARAM_LIMITS` bounds the source length, the number of pairs,
   the number of key segments and the nesting depth. Every scanner is a single
   forward loop with no backtracking, recursion is checked *before* it recurses,
   and every object built from an input is a null-prototype object —
   `__proto__`, `constructor` and `prototype` are therefore ordinary keys with
   no path back to `Object.prototype`. */

import { t } from '../i18n.js';

export const PARAM_LIMITS = {
  input: 512 * 1024,   // a form body or a configuration file, not a data dump
  pairs: 5000,
  segments: 32,        // a[b][c]… inside a single key
  depth: 32,
  key: 512,
};

function fail(code, params) {
  const e = new Error(t(`params.err.${code}`, params));
  e.code = code;
  if (params && params.line) e.line = params.line;
  throw e;
}

/* ------------------------------ Percent codec ----------------------------- */

const ENC = new TextEncoder();
const DEC = new TextDecoder('utf-8');   // non-fatal: invalid bytes become U+FFFD
const HEX2 = /^[0-9a-fA-F]{2}$/;

/** Lenient percent decoding. Never throws; `%zz` stays `%zz`. */
export function percentDecode(text, { plus = true } = {}) {
  const src = String(text ?? '');
  if (!src.includes('%') && !(plus && src.includes('+'))) return src;
  const bytes = [];
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '%' && HEX2.test(src.slice(i + 1, i + 3))) {
      bytes.push(parseInt(src.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (plus && c === '+') {
      bytes.push(0x20);
    } else {
      for (const b of ENC.encode(c)) bytes.push(b);
    }
  }
  return DEC.decode(new Uint8Array(bytes));
}

/** Strict percent encoding, `!'()*` included. `plus` writes a space as `+`. */
export function percentEncode(text, { plus = false } = {}) {
  const out = encodeURIComponent(String(text ?? ''))
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return plus ? out.replace(/%20/g, '+') : out;
}

/* --------------------------- Query and form body -------------------------- */

/**
 * Splits a query string or an `application/x-www-form-urlencoded` body.
 * Accepts a whole URL, a leading `?`, or the bare body.
 * Returns `{ key, value, bare }`; `bare` marks a `flag` written with no `=`.
 */
export function parseQuery(text, { plus = true } = {}) {
  const src = String(text ?? '');
  if (src.length > PARAM_LIMITS.input) fail('tooLong', { max: PARAM_LIMITS.input });
  let body = src.trim();

  // A pasted URL: keep what sits between the first `?` and the fragment.
  const q = body.indexOf('?');
  if (q >= 0) {
    body = body.slice(q + 1);
    const hash = body.indexOf('#');
    if (hash >= 0) body = body.slice(0, hash);
  }

  const pairs = [];
  for (const chunk of body.split('&')) {
    const part = chunk.trim();
    if (!part) continue;
    if (pairs.length >= PARAM_LIMITS.pairs) fail('tooManyPairs', { max: PARAM_LIMITS.pairs });
    const eq = part.indexOf('=');
    if (eq < 0) pairs.push({ key: percentDecode(part, { plus }), value: '', bare: true });
    else {
      pairs.push({
        key: percentDecode(part.slice(0, eq), { plus }),
        value: percentDecode(part.slice(eq + 1), { plus }),
        bare: false,
      });
    }
  }
  return pairs;
}

/** Writes pairs back as a query string (`%20`) or a form body (`+`). */
export function stringifyQuery(pairs, { plus = false, prefix = '' } = {}) {
  const body = pairs.map((p) => {
    const key = percentEncode(p.key, { plus });
    return p.bare && (p.value === '' || p.value === undefined || p.value === null)
      ? key
      : `${key}=${percentEncode(p.value ?? '', { plus })}`;
  }).join('&');
  return body ? prefix + body : '';
}

/* -------------------------------- .env file ------------------------------- */

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Whether a key is one a shell would actually accept as a variable name. */
export const isEnvKey = (key) => ENV_KEY.test(String(key));

const ESCAPES = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' };

/**
 * Reads a `.env` file.
 * Handles `#` comments (whole line and trailing), the `export ` prefix, values
 * quoted with `"`, `'` or a backtick — multi-line ones included — the usual
 * backslash escapes inside double quotes, and unquoted values.
 * No variable expansion: `$FOO` stays `$FOO`, which is the only reading that
 * cannot invent a value the file does not contain.
 */
export function parseEnv(text) {
  const src = String(text ?? '');
  if (src.length > PARAM_LIMITS.input) fail('tooLong', { max: PARAM_LIMITS.input });

  const pairs = [];
  const n = src.length;
  let i = 0;
  let line = 1;
  let guard = 0;
  const budget = 2 * n + 1024;   // the loop always advances; this says so out loud

  while (i < n) {
    if (++guard > budget) fail('stuck');
    const c = src[i];
    if (c === '\n') { i++; line++; continue; }
    if (c === '\r' || c === ' ' || c === '\t') { i++; continue; }
    if (c === '#') { while (i < n && src[i] !== '\n') i++; continue; }

    const keyLine = line;
    const start = i;
    while (i < n && src[i] !== '=' && src[i] !== '\n') i++;
    if (src[i] !== '=') fail('envNoEquals', { line: keyLine });
    const key = src.slice(start, i).trim().replace(/^export\s+/, '').trim();
    i++;
    if (!key) fail('envEmptyKey', { line: keyLine });
    if (key.length > PARAM_LIMITS.key) fail('keyTooLong', { max: PARAM_LIMITS.key });

    while (i < n && (src[i] === ' ' || src[i] === '\t')) i++;

    let value = '';
    const quote = src[i];
    if (quote === '"' || quote === "'" || quote === '`') {
      i++;
      const openedAt = line;
      let buf = '';
      let closed = false;
      while (i < n) {
        const ch = src[i];
        if (ch === '\\' && quote === '"') {
          const esc = src[i + 1];
          if (esc === undefined) break;
          i += 2;
          if (esc === '\n') { line++; continue; }            // line continuation
          if (esc === 'u' || esc === 'x') {
            const len = esc === 'u' ? 4 : 2;
            const hex = src.slice(i, i + len);
            if (hex.length === len && /^[0-9a-fA-F]+$/.test(hex)) {
              buf += String.fromCodePoint(parseInt(hex, 16));
              i += len;
            } else buf += esc;
            continue;
          }
          buf += Object.prototype.hasOwnProperty.call(ESCAPES, esc) ? ESCAPES[esc] : esc;
          continue;
        }
        if (ch === quote) { i++; closed = true; break; }
        if (ch === '\n') line++;
        buf += ch;
        i++;
      }
      if (!closed) fail('envUnterminated', { line: openedAt });
      value = buf;
      // Nothing but blanks or a comment may follow a closing quote.
      while (i < n && src[i] !== '\n') {
        const ch = src[i];
        if (ch === '#') { while (i < n && src[i] !== '\n') i++; break; }
        if (ch !== ' ' && ch !== '\t' && ch !== '\r') fail('envTrailing', { line });
        i++;
      }
    } else {
      let buf = '';
      while (i < n && src[i] !== '\n') {
        if (src[i] === '#' && (buf === '' || /\s/.test(src[i - 1]))) {
          while (i < n && src[i] !== '\n') i++;
          break;
        }
        buf += src[i];
        i++;
      }
      value = buf.trim();
    }

    if (pairs.length >= PARAM_LIMITS.pairs) fail('tooManyPairs', { max: PARAM_LIMITS.pairs });
    pairs.push({ key, value, bare: false });
  }
  return pairs;
}

/** Quotes a value only when it needs it, and escapes what a reader would eat. */
export function envQuote(value) {
  const v = String(value ?? '');
  if (v === '') return '';
  if (/^[A-Za-z0-9_@%+:,./=-]+$/.test(v)) return v;
  return `"${v
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')}"`;
}

/** Writes pairs back as a `.env` file. */
export function stringifyEnv(pairs) {
  if (!pairs.length) return '';
  return `${pairs.map((p) => `${p.key}=${envQuote(p.value)}`).join('\n')}\n`;
}

/* ---------------------------- Pairs ⇄ JSON tree --------------------------- */

const SEGMENTS = /^([^[\]]*)((?:\[[^[\]]*\])*)$/;

/** `a[b][0][]` → `['a', 'b', '0', '']`. A key with unbalanced brackets stays whole. */
export function splitKey(key, brackets = true) {
  const k = String(key);
  if (!brackets || !k.includes('[')) return [k];
  const m = SEGMENTS.exec(k);
  if (!m || !m[2]) return [k];
  const segs = [m[1], ...[...m[2].matchAll(/\[([^[\]]*)\]/g)].map((x) => x[1])];
  if (segs.length > PARAM_LIMITS.segments) fail('tooDeep', { max: PARAM_LIMITS.segments });
  return segs;
}

const node = () => ({ map: new Map(), auto: 0, values: null });

function materialize(n, depth) {
  if (depth > PARAM_LIMITS.depth) fail('tooDeep', { max: PARAM_LIMITS.depth });
  if (n.map.size === 0) {
    const v = n.values || [];
    if (v.length === 0) return '';
    return v.length === 1 ? v[0] : v;
  }
  const keys = [...n.map.keys()];
  // A container whose every key is an index is an array; anything else stays an
  // object, so `a[0]` and `a[name]` never silently become the same shape.
  if (keys.every((k) => /^\d{1,6}$/.test(k))) {
    return keys.map(Number).sort((a, b) => a - b)
      .map((idx) => materialize(n.map.get(String(idx)), depth + 1));
  }
  const obj = Object.create(null);
  for (const [k, child] of n.map) obj[k] = materialize(child, depth + 1);
  return obj;
}

/**
 * Flat pairs → JSON tree.
 * Repeated keys become an array; `a[b]` nests; `a[]` appends.
 * The root is always an object, and every object is null-prototype: a key named
 * `__proto__` is stored as itself, and reaches nothing.
 */
export function pairsToObject(pairs, { brackets = true } = {}) {
  if (pairs.length > PARAM_LIMITS.pairs) fail('tooManyPairs', { max: PARAM_LIMITS.pairs });
  const root = node();
  for (const p of pairs) {
    const key = String(p.key ?? '');
    if (key.length > PARAM_LIMITS.key) fail('keyTooLong', { max: PARAM_LIMITS.key });
    const segs = splitKey(key, brackets);
    let cur = root;
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i] === '' && i > 0 ? String(cur.auto++) : segs[i];
      let child = cur.map.get(seg);
      if (!child) { child = node(); cur.map.set(seg, child); }
      cur = child;
    }
    if (cur.values === null) cur.values = [];
    cur.values.push(p.value ?? '');
  }
  const out = Object.create(null);
  for (const [k, child] of root.map) out[k] = materialize(child, 1);
  return out;
}

const scalarText = (v) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  return String(v);
};

const pathToKey = (path) => path[0] + path.slice(1).map((s) => `[${s}]`).join('');

/**
 * JSON tree → flat pairs.
 * `arrays: 'repeat'` writes an array of scalars as a repeated key (`a=1&a=2`),
 * `'indexed'` as `a[0]=1&a[1]=2`. Anything deeper is always indexed, because a
 * repeated key cannot express it.
 */
export function objectToPairs(value, { arrays = 'indexed' } = {}) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('notAnObject');
  const out = [];
  const walk = (v, path, depth) => {
    if (depth > PARAM_LIMITS.depth) fail('tooDeep', { max: PARAM_LIMITS.depth });
    if (out.length > PARAM_LIMITS.pairs) fail('tooManyPairs', { max: PARAM_LIMITS.pairs });
    if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        const scalar = item === null || typeof item !== 'object';
        if (scalar && arrays === 'repeat' && path.length) walk(item, path, depth + 1);
        else walk(item, [...path, String(idx)], depth + 1);
      });
      return;
    }
    if (v && typeof v === 'object') {
      for (const k of Object.keys(v)) walk(v[k], [...path, k], depth + 1);
      return;
    }
    if (!path.length) return;
    out.push({ key: pathToKey(path), value: scalarText(v), bare: false });
  };
  walk(value, [], 0);
  return out;
}
