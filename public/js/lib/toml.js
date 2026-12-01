/* TOML 1.0 ⇄ JS. A parser and a writer, both pure, both bounded.

   TOML is read by a character scanner rather than line by line, because arrays,
   inline tables and multi-line strings all straddle newlines. The scanner keeps
   line and column as it goes, so every refusal can say exactly where it gave
   up.

   Covered on reading: bare, quoted and dotted keys; `[table]`, `[a.b.c]` and
   `[[array of tables]]`; basic and literal strings, single-line and multi-line,
   with the line-ending backslash of the basic form; integers in base 10, 16, 8
   and 2 with `_` separators; floats, `inf` and `nan`; booleans; the four date
   and time forms (offset date-time, local date-time, local date, local time);
   arrays, possibly heterogeneous and with a trailing comma; inline tables;
   comments.

   Dates are not JS `Date` objects: a `Date` loses the distinction between
   `1979-05-27` and `1979-05-27T00:00:00Z`, and silently invents a timezone.
   `TomlDate` keeps the text as written, and serialises back to that same text.

   Hostile input: `TOML_LIMITS` bounds size, depth and node count, the scanner
   is a single loop with no backtracking, recursion is checked *before* it
   recurses, and every table is a null-prototype object, so `__proto__`,
   `constructor` and `prototype` are ordinary keys with no path back to
   `Object.prototype`. */

import { t } from '../i18n.js';

export const TOML_LIMITS = {
  input: 512 * 1024,   // a configuration file, not a data dump
  depth: 64,
  nodes: 200000,
};

function fail(code, line, col, params) {
  const e = new Error(t(`toml.err.${code}`, params));
  e.code = code; e.line = line; e.col = col;
  throw e;
}

/* ---------------------------- Dates, kept as text --------------------------- */

export const DATE_KINDS = ['offset-datetime', 'local-datetime', 'local-date', 'local-time'];

/** A TOML date or time, preserved exactly as written. */
export class TomlDate {
  constructor(kind, text) {
    this.kind = kind;
    this.text = text;
  }

  toString() { return this.text; }

  toJSON() { return this.text; }
}

const RE_OFFSET_DT = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})/;
const RE_LOCAL_DT = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?/;
const RE_LOCAL_DATE = /^\d{4}-\d{2}-\d{2}/;
const RE_LOCAL_TIME = /^\d{2}:\d{2}:\d{2}(?:\.\d+)?/;

/** Recognises any of the four TOML date forms at the start of `s`. */
export function matchDate(s) {
  for (const [re, kind] of [[RE_OFFSET_DT, 'offset-datetime'], [RE_LOCAL_DT, 'local-datetime'],
    [RE_LOCAL_DATE, 'local-date'], [RE_LOCAL_TIME, 'local-time']]) {
    const m = re.exec(s);
    if (m) return { kind, text: m[0] };
  }
  return null;
}

/** A date that parses is not necessarily a date that exists (30 February). */
function realDate(kind, text) {
  if (kind === 'local-time') {
    const [hh, mm, ss] = text.split(':');
    return +hh < 24 && +mm < 60 && Number.parseFloat(ss) < 61;
  }
  const [y, mo, d] = text.slice(0, 10).split('-').map(Number);
  if (mo < 1 || mo > 12 || d < 1) return false;
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (d > days) return false;
  if (kind === 'local-date') return true;
  const time = text.slice(11, 19).split(':');
  return +time[0] < 24 && +time[1] < 60 && +time[2] < 61;
}

/* --------------------------------- Parsing --------------------------------- */

const BARE_KEY = /^[A-Za-z0-9_-]+$/;

const ESCAPES = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\', e: '\x1b' };

export function parseToml(input) {
  const src = String(input ?? '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  if (src.length > TOML_LIMITS.input) fail('tooLong', 1, 1, { max: TOML_LIMITS.input });

  let i = 0, line = 1, col = 1, nodes = 0;

  const eof = () => i >= src.length;
  const peek = (k = 0) => src[i + k];
  const rest = () => src.slice(i);
  const advance = (n = 1) => {
    for (let k = 0; k < n && i < src.length; k++) {
      if (src[i] === '\n') { line++; col = 1; } else col++;
      i++;
    }
  };
  const bump = () => { if (++nodes > TOML_LIMITS.nodes) fail('tooManyNodes', line, col, { max: TOML_LIMITS.nodes }); };
  const guard = (depth) => { if (depth > TOML_LIMITS.depth) fail('tooDeep', line, col, { max: TOML_LIMITS.depth }); };

  const skipSpace = () => { while (!eof() && (peek() === ' ' || peek() === '\t')) advance(); };
  const skipComment = () => {
    if (peek() !== '#') return;
    while (!eof() && peek() !== '\n') {
      // A raw control character in a comment is a corrupted file, not a comment.
      const c = src.charCodeAt(i);
      if (c < 0x09 || (c > 0x0a && c < 0x20) || c === 0x7f) fail('controlChar', line, col);
      advance();
    }
  };
  const skipBlank = () => {
    for (;;) {
      skipSpace();
      if (peek() === '#') { skipComment(); continue; }
      if (peek() === '\n') { advance(); continue; }
      return;
    }
  };
  /** After a value, only spaces, a comment and a newline may follow. */
  const endOfLine = () => {
    skipSpace();
    skipComment();
    if (eof()) return;
    if (peek() !== '\n') fail('trailingContent', line, col);
    advance();
  };

  /* --------------------------------- strings -------------------------------- */

  function basicString(multi) {
    const startLine = line, startCol = col;
    advance(multi ? 3 : 1);
    if (multi && peek() === '\n') advance();
    let out = '';
    for (;;) {
      if (eof()) fail('unclosedString', startLine, startCol);
      const c = peek();
      if (c === '"') {
        if (!multi) { advance(); return out; }
        if (peek(1) === '"' && peek(2) === '"') {
          advance(3);
          // Up to two extra quotes belong to the content, per TOML 1.0.
          while (peek() === '"' && out.length < TOML_LIMITS.input) { out += '"'; advance(); }
          return out;
        }
        out += c; advance(); continue;
      }
      if (c === '\n') {
        if (!multi) fail('newlineInString', line, col);
        out += c; advance(); continue;
      }
      const code = src.charCodeAt(i);
      if (code < 0x20 && code !== 0x09) fail('controlChar', line, col);
      if (code === 0x7f) fail('controlChar', line, col);
      if (c !== '\\') { out += c; advance(); continue; }
      // Positions point at the backslash: that is where the reader looks.
      const escLine = line, escCol = col;
      advance();
      const e = peek();
      if (multi && (e === '\n' || ((e === ' ' || e === '\t') && /^[ \t]*\n/.test(rest())))) {
        // Line-ending backslash: swallow the break and the indentation after it.
        while (!eof() && /[ \t\n]/.test(peek())) advance();
        continue;
      }
      if (e === 'u' || e === 'U') {
        const len = e === 'u' ? 4 : 8;
        const hex = src.slice(i + 1, i + 1 + len);
        if (hex.length !== len || !/^[0-9a-fA-F]+$/.test(hex)) fail('badEscape', escLine, escCol);
        const cp = parseInt(hex, 16);
        if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) fail('badScalar', escLine, escCol, { code: hex });
        out += String.fromCodePoint(cp);
        advance(1 + len);
        continue;
      }
      if (!Object.hasOwn(ESCAPES, e)) fail('badEscape', escLine, escCol);
      out += ESCAPES[e];
      advance();
    }
  }

  function literalString(multi) {
    const startLine = line, startCol = col;
    advance(multi ? 3 : 1);
    if (multi && peek() === '\n') advance();
    let out = '';
    for (;;) {
      if (eof()) fail('unclosedString', startLine, startCol);
      const c = peek();
      if (c === "'") {
        if (!multi) { advance(); return out; }
        if (peek(1) === "'" && peek(2) === "'") {
          advance(3);
          while (peek() === "'" && out.length < TOML_LIMITS.input) { out += "'"; advance(); }
          return out;
        }
      }
      if (c === '\n' && !multi) fail('newlineInString', line, col);
      const code = src.charCodeAt(i);
      if ((code < 0x20 && code !== 0x09 && code !== 0x0a) || code === 0x7f) fail('controlChar', line, col);
      out += c; advance();
    }
  }

  /* ---------------------------------- keys ---------------------------------- */

  /** One `a.b."c"` path, as an array of key names. */
  function keyPath() {
    const path = [];
    for (;;) {
      skipSpace();
      const c = peek();
      if (c === '"') path.push(basicString(false));
      else if (c === "'") path.push(literalString(false));
      else {
        let name = '';
        while (!eof() && /[A-Za-z0-9_-]/.test(peek())) { name += peek(); advance(); }
        if (!name) fail('expectedKey', line, col);
        path.push(name);
      }
      skipSpace();
      if (peek() === '.') { advance(); continue; }
      return path;
    }
  }

  /* --------------------------------- values --------------------------------- */

  function value(depth) {
    guard(depth);
    bump();
    const c = peek();
    if (c === '"') return peek(1) === '"' && peek(2) === '"' ? basicString(true) : basicString(false);
    if (c === "'") return peek(1) === "'" && peek(2) === "'" ? literalString(true) : literalString(false);
    if (c === '[') return array(depth);
    if (c === '{') return inlineTable(depth);
    if (/^true\b/.test(rest())) { advance(4); return true; }
    if (/^false\b/.test(rest())) { advance(5); return false; }

    const d = matchDate(rest());
    if (d) {
      if (!realDate(d.kind, d.text)) fail('badDate', line, col, { text: d.text });
      advance(d.text.length);
      return new TomlDate(d.kind, d.text);
    }
    return number();
  }

  function number() {
    const startLine = line, startCol = col;
    const m = /^[-+]?(?:0x[0-9a-fA-F](?:_?[0-9a-fA-F])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*|inf|nan|(?:0|[1-9](?:_?[0-9])*)(?:\.[0-9](?:_?[0-9])*)?(?:[eE][-+]?[0-9](?:_?[0-9])*)?)/.exec(rest());
    if (!m) fail('expectedValue', startLine, startCol);
    const raw = m[0];
    advance(raw.length);
    // A value must end here: `1abc` or `01` is a mistake, not a number.
    if (!eof() && !/[\s,\]}#]/.test(peek())) fail('expectedValue', startLine, startCol);

    const sign = raw[0] === '-' ? -1 : 1;
    const body = raw.replace(/^[-+]/, '');
    if (body === 'inf') return sign * Infinity;
    if (body === 'nan') return NaN;
    if (/^0[xob]/.test(body)) {
      const base = body[1] === 'x' ? 16 : (body[1] === 'o' ? 8 : 2);
      if (sign === -1 || raw[0] === '+') fail('signedRadix', startLine, startCol);
      const n = parseInt(body.slice(2).replace(/_/g, ''), base);
      if (!Number.isSafeInteger(n)) fail('numberRange', startLine, startCol, { text: raw });
      return n;
    }
    const plain = body.replace(/_/g, '');
    const n = sign * Number(plain);
    if (!Number.isFinite(n)) fail('numberRange', startLine, startCol, { text: raw });
    if (!/[.eE]/.test(plain) && !Number.isSafeInteger(n)) fail('numberRange', startLine, startCol, { text: raw });
    return n;
  }

  function array(depth) {
    guard(depth + 1);
    const startLine = line, startCol = col;
    advance();
    const arr = [];
    for (;;) {
      skipBlank();
      if (eof()) fail('unclosedArray', startLine, startCol);
      if (peek() === ']') { advance(); return arr; }
      arr.push(value(depth + 1));
      skipBlank();
      if (eof()) fail('unclosedArray', startLine, startCol);
      if (peek() === ',') { advance(); continue; }
      if (peek() === ']') { advance(); return arr; }
      fail('expectedComma', line, col);
    }
  }

  function inlineTable(depth) {
    guard(depth + 1);
    const startLine = line, startCol = col;
    advance();
    const table = Object.create(null);
    const seen = new Set();
    skipSpace();
    if (peek() === '}') { advance(); return table; }
    for (;;) {
      skipSpace();
      if (eof() || peek() === '\n') fail('unclosedInline', startLine, startCol);
      const kLine = line, kCol = col;
      const path = keyPath();
      if (peek() !== '=') fail('expectedEquals', line, col);
      advance();
      skipSpace();
      const v = value(depth + 1);
      const flat = path.join(' ');
      if (seen.has(flat)) fail('duplicateKey', kLine, kCol, { key: path.join('.') });
      seen.add(flat);
      place(table, path, v, kLine, kCol, seen, true);
      skipSpace();
      if (eof() || peek() === '\n') fail('unclosedInline', startLine, startCol);
      if (peek() === ',') { advance(); continue; }
      if (peek() === '}') { advance(); return table; }
      fail('expectedComma', line, col);
    }
  }

  /* ------------------------------ table building ----------------------------- */

  const root = Object.create(null);
  // What each dotted path is, so that a second definition can be refused.
  const kind = new Map();
  const mark = (path, what) => kind.set(path.join(' '), what);
  const kindOf = (path) => kind.get(path.join(' '));

  /** Walks `path` inside `table`, creating the intermediate tables. */
  function place(table, path, v, kLine, kCol, localSeen, inline) {
    let cur = table;
    for (let k = 0; k < path.length - 1; k++) {
      const name = path[k];
      if (!Object.hasOwn(cur, name)) cur[name] = Object.create(null);
      const nxt = cur[name];
      if (nxt === null || typeof nxt !== 'object' || Array.isArray(nxt)) {
        fail('notATable', kLine, kCol, { key: path.slice(0, k + 1).join('.') });
      }
      if (!inline && kind.get(`${path.slice(0, k + 1).join(' ')}`) === 'inline') {
        fail('extendInline', kLine, kCol, { key: path.slice(0, k + 1).join('.') });
      }
      cur = nxt;
    }
    const last = path[path.length - 1];
    if (Object.hasOwn(cur, last)) fail('duplicateKey', kLine, kCol, { key: path.join('.') });
    cur[last] = v;
    if (localSeen && !inline) localSeen.add(path.join(' '));
  }

  /** Resolves a `[a.b]` header, creating the missing tables on the way. */
  function tableAt(path, arrayOfTables, hLine, hCol) {
    let cur = root;
    for (let k = 0; k < path.length; k++) {
      const name = path[k];
      const sub = path.slice(0, k + 1);
      const last = k === path.length - 1;
      if (!Object.hasOwn(cur, name)) {
        if (last && arrayOfTables) { cur[name] = []; mark(sub, 'arrayTable'); }
        else { cur[name] = Object.create(null); mark(sub, last ? 'table' : 'implicit'); }
      } else if (last) {
        const what = kindOf(sub);
        if (arrayOfTables && what !== 'arrayTable') fail('notAnArrayTable', hLine, hCol, { key: sub.join('.') });
        if (!arrayOfTables && (what === 'table' || what === 'arrayTable' || what === 'inline' || what === 'dotted')) {
          fail('tableTwice', hLine, hCol, { key: sub.join('.') });
        }
        if (!arrayOfTables && what === 'implicit') mark(sub, 'table');
      }
      let nxt = cur[name];
      if (Array.isArray(nxt)) {
        if (kindOf(sub) !== 'arrayTable') fail('notATable', hLine, hCol, { key: sub.join('.') });
        if (last && arrayOfTables) {
          const fresh = Object.create(null);
          nxt.push(fresh);
          bump();
          return fresh;
        }
        nxt = nxt[nxt.length - 1];
        if (!nxt) fail('notATable', hLine, hCol, { key: sub.join('.') });
      } else if (nxt === null || typeof nxt !== 'object') {
        fail('notATable', hLine, hCol, { key: sub.join('.') });
      } else if (kindOf(sub) === 'inline') {
        fail('extendInline', hLine, hCol, { key: sub.join('.') });
      }
      cur = nxt;
    }
    return cur;
  }

  /* --------------------------------- document -------------------------------- */

  let current = root;
  let currentPath = [];
  // Keys already written in the current table, dotted paths included.
  let localSeen = new Set();

  for (;;) {
    skipBlank();
    if (eof()) break;

    if (peek() === '[') {
      const hLine = line, hCol = col;
      const isArray = peek(1) === '[';
      advance(isArray ? 2 : 1);
      skipSpace();
      const path = keyPath();
      skipSpace();
      if (isArray) {
        if (peek() !== ']' || peek(1) !== ']') fail('unclosedHeader', hLine, hCol);
        advance(2);
      } else {
        if (peek() !== ']') fail('unclosedHeader', hLine, hCol);
        advance();
      }
      current = tableAt(path, isArray, hLine, hCol);
      currentPath = path;
      localSeen = new Set();
      endOfLine();
      continue;
    }

    const kLine = line, kCol = col;
    const path = keyPath();
    skipSpace();
    if (peek() !== '=') fail('expectedEquals', line, col);
    advance();
    skipSpace();
    if (eof() || peek() === '\n') fail('expectedValue', line, col);
    const v = value(0);

    const full = [...currentPath, ...path];
    if (path.length > 1) {
      for (let k = 1; k < path.length; k++) {
        const sub = [...currentPath, ...path.slice(0, k)];
        const what = kindOf(sub);
        if (what === 'table' || what === 'arrayTable' || what === 'inline') {
          fail('duplicateKey', kLine, kCol, { key: path.slice(0, k).join('.') });
        }
        mark(sub, 'dotted');
      }
    }
    if (localSeen.has(path.join(' '))) fail('duplicateKey', kLine, kCol, { key: path.join('.') });
    place(current, path, v, kLine, kCol, localSeen, false);
    mark(full, v !== null && typeof v === 'object' && !Array.isArray(v) ? 'inline' : 'value');
    endOfLine();
  }

  return root;
}

/* --------------------------------- Writing --------------------------------- */

const isTable = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof TomlDate);
const isTableArray = (v) => Array.isArray(v) && v.length > 0 && v.every(isTable);

const RE_ISO_LIKE = /^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?$|^\d{2}:\d{2}:\d{2}(?:\.\d+)?$/;

const bareKey = (k) => BARE_KEY.test(k);

function quoteKey(k) {
  return bareKey(k) ? k : quoteBasic(k);
}

function quoteBasic(s) {
  let out = '"';
  for (const ch of String(s)) {
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\f') out += '\\f';
    else {
      const c = ch.codePointAt(0);
      if (c < 0x20 || c === 0x7f) out += `\\u${c.toString(16).padStart(4, '0')}`;
      else out += ch;
    }
  }
  return `${out}"`;
}

/** A multi-line string reads far better as `"""…"""` than as escape soup. */
function stringValue(s) {
  if (!s.includes('\n')) return quoteBasic(s);
  const body = s.replace(/\\/g, '\\\\').replace(/"""/g, '\\"\\"\\"');
  const clean = body.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `"""\n${clean}"""`;
}

function numberValue(n) {
  if (Number.isNaN(n)) return 'nan';
  if (n === Infinity) return 'inf';
  if (n === -Infinity) return '-inf';
  if (Number.isInteger(n) && Object.is(n, -0)) return '-0.0';
  return String(n);
}

/**
 * Serialises a JS value (typically the result of `JSON.parse` or `parseYaml`)
 * as TOML.
 *
 * `style` decides how a nested table is written:
 *  - `nested` (the default) opens a `[a.b]` section, the usual TOML look;
 *  - `dotted` keeps everything at the root as `a.b.c = 1`, which is shorter and
 *    easier to diff for a small document.
 *
 * `dates: true` turns a string that reads exactly like an RFC 3339 date back
 * into a TOML date. It is off by default: a version number or an identifier
 * that happens to look like a date must stay a string.
 *
 * Returns `{ text, dropped }`; `dropped` counts the null values left out, TOML
 * having no way to write "no value".
 */
export function toToml(value, { style = 'nested', dates = false } = {}) {
  if (!isTable(value)) {
    throw Object.assign(new Error(t('toml.err.rootNotTable')), { code: 'rootNotTable' });
  }
  let dropped = 0;
  let count = 0;

  const budget = () => {
    if (++count > TOML_LIMITS.nodes) {
      throw Object.assign(new Error(t('toml.err.tooManyNodes', { max: TOML_LIMITS.nodes })), { code: 'tooManyNodes' });
    }
  };
  const deep = (depth) => {
    if (depth > TOML_LIMITS.depth) {
      throw Object.assign(new Error(t('toml.err.tooDeep', { max: TOML_LIMITS.depth })), { code: 'tooDeep' });
    }
  };

  const scalar = (v, depth) => {
    deep(depth);
    budget();
    if (v instanceof TomlDate) return v.text;
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (typeof v === 'bigint') return String(v);
    if (typeof v === 'number') return numberValue(v);
    if (typeof v === 'string') {
      if (dates && RE_ISO_LIKE.test(v)) {
        const d = matchDate(v);
        if (d && d.text === v) return v;
      }
      return stringValue(v);
    }
    if (Array.isArray(v)) return `[${v.filter(keep).map((x) => scalar(x, depth + 1)).join(', ')}]`;
    if (isTable(v)) {
      const parts = [];
      for (const [k, x] of Object.entries(v)) {
        if (!keep(x)) { dropped++; continue; }
        parts.push(`${quoteKey(k)} = ${scalar(x, depth + 1)}`);
      }
      return `{ ${parts.join(', ')} }`;
    }
    return stringValue(String(v));
  };

  const keep = (v) => v !== null && v !== undefined && typeof v !== 'function' && typeof v !== 'symbol';

  const lines = [];
  const header = (path, doubled) => {
    const name = path.map(quoteKey).join('.');
    if (lines.length) lines.push('');
    lines.push(doubled ? `[[${name}]]` : `[${name}]`);
  };

  /** A table carrying only sub-tables needs no header of its own. */
  const skippable = (tbl) => {
    const kept = Object.values(tbl).filter(keep);
    return kept.length > 0 && kept.every((v) => isTable(v) || isTableArray(v));
  };

  /** Nested style: scalars first, then the sub-tables, as TOML requires. */
  const nested = (table, path, depth) => {
    deep(depth);
    const subTables = [];
    for (const [k, v] of Object.entries(table)) {
      if (!keep(v)) { dropped++; continue; }
      budget();
      if (isTable(v) || isTableArray(v)) { subTables.push([k, v]); continue; }
      lines.push(`${quoteKey(k)} = ${scalar(v, depth + 1)}`);
    }
    for (const [k, v] of subTables) {
      if (isTableArray(v)) {
        for (const item of v) {
          header([...path, k], true);
          nested(item, [...path, k], depth + 1);
        }
      } else if (skippable(v)) {
        // `[a]` holding nothing but `[a.b]` is noise: write `[a.b]` alone.
        nested(v, [...path, k], depth + 1);
      } else {
        header([...path, k], false);
        nested(v, [...path, k], depth + 1);
      }
    }
  };

  /** Dotted style: no section at all, every leaf carries its full path. */
  const dotted = (table, path, depth) => {
    deep(depth);
    for (const [k, v] of Object.entries(table)) {
      if (!keep(v)) { dropped++; continue; }
      budget();
      const here = [...path, k];
      if (isTable(v)) {
        if (!Object.keys(v).length) lines.push(`${here.map(quoteKey).join('.')} = {}`);
        else dotted(v, here, depth + 1);
        continue;
      }
      lines.push(`${here.map(quoteKey).join('.')} = ${scalar(v, depth + 1)}`);
    }
  };

  if (style === 'dotted') dotted(value, [], 0);
  else nested(value, [], 0);

  const text = lines.length ? `${lines.join('\n')}\n` : '';
  return { text, dropped };
}
