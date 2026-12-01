/* YAML ⇄ JS. A parser and a writer, both pure, both bounded.

   This module is deliberately generic rather than tied to one tool: the TOML
   converter reads and writes YAML through it, and a dedicated YAML
   tool is meant to mount on these very functions rather than grow
   a second converter next to this one. Nothing here touches the DOM, the
   network or the clock.

   What is covered: block mappings and sequences, the compact `- key: value`
   notation, flow collections spanning several lines, single- and double-quoted
   strings with their escapes, literal (`|`) and folded (`>`) block scalars with
   their chomping indicators, anchors and aliases, the core-schema scalars
   (null, booleans, integers in four bases, floats, `.inf`, `.nan`), comments,
   and several documents in one text.

   What is refused with a clear message rather than a wrong answer: explicit
   `? ` keys, merge keys, unknown tags, duplicate keys. Booleans follow the YAML
   1.2 core schema, so `yes` / `no` / `on` / `off` stay strings — the "Norway
   problem" is data corruption, not a convenience.

   Hostile input: every limit in `YAML_LIMITS` refuses cleanly instead of
   freezing the tab, recursion is bounded by `depth` *before* it recurses, an
   anchor is registered only once its value is complete (so no cycle can be
   built), an alias costs what it expands to (a billion-laughs bomb hits the
   node budget), and every mapping is a null-prototype object — `__proto__`,
   `constructor` and `prototype` are ordinary keys here, never a way back to
   `Object.prototype`. */

import { t } from '../i18n.js';

export const YAML_LIMITS = {
  input: 512 * 1024,   // a configuration file, not a data dump
  lines: 50000,
  depth: 64,
  nodes: 200000,
  anchors: 512,
};

function fail(code, line, col, params) {
  const e = new Error(t(`yaml.err.${code}`, params));
  e.code = code; e.line = line; e.col = col;
  throw e;
}

/* ------------------------------ Scalar reading ----------------------------- */

const DEC_INT = /^[-+]?[0-9]+$/;
const FLOAT = /^[-+]?(?:[0-9]*\.[0-9]+|[0-9]+\.?[0-9]*)(?:[eE][-+]?[0-9]+)?$/;

const DOUBLE_ESC = {
  '0': '\0', a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r',
  e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\', N: '', _: ' ',
  L: ' ', P: ' ',
};

/** A double-quoted scalar, quotes already removed. */
function unescapeDouble(body, line, col) {
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== '\\') { out += c; continue; }
    const n = body[++i];
    if (n === undefined) fail('badEscape', line, col);
    if (n === 'x' || n === 'u' || n === 'U') {
      const len = n === 'x' ? 2 : (n === 'u' ? 4 : 8);
      const hex = body.slice(i + 1, i + 1 + len);
      if (hex.length !== len || !/^[0-9a-fA-F]+$/.test(hex)) fail('badEscape', line, col);
      const cp = parseInt(hex, 16);
      if (cp > 0x10ffff) fail('badEscape', line, col);
      out += String.fromCodePoint(cp);
      i += len;
      continue;
    }
    if (!Object.hasOwn(DOUBLE_ESC, n)) fail('badEscape', line, col);
    out += DOUBLE_ESC[n];
  }
  return out;
}

/** Resolves a plain (unquoted) scalar against the YAML 1.2 core schema. */
export function resolveScalar(raw) {
  const s = String(raw).trim();
  if (s === '' || s === '~' || s === 'null' || s === 'Null' || s === 'NULL') return null;
  if (s === 'true' || s === 'True' || s === 'TRUE') return true;
  if (s === 'false' || s === 'False' || s === 'FALSE') return false;
  const sign = s[0] === '-' ? -1 : 1;
  if (/^[-+]?0x[0-9a-fA-F](?:_?[0-9a-fA-F])*$/.test(s)) return sign * parseInt(s.replace(/[-+_]/g, '').slice(2), 16);
  if (/^[-+]?0o[0-7](?:_?[0-7])*$/.test(s)) return sign * parseInt(s.replace(/[-+_]/g, '').slice(2), 8);
  if (/^[-+]?0b[01](?:_?[01])*$/.test(s)) return sign * parseInt(s.replace(/[-+_]/g, '').slice(2), 2);
  if (DEC_INT.test(s)) {
    const n = Number(s);
    return Number.isSafeInteger(n) ? n : s;   // a 30-digit identifier stays a string
  }
  if (/^[-+]?\.(inf|Inf|INF)$/.test(s)) return sign * Infinity;
  if (/^\.(nan|NaN|NAN)$/.test(s)) return NaN;
  if (FLOAT.test(s)) return Number(s);
  return s;
}

const KNOWN_TAGS = new Set(['str', 'null', 'bool', 'int', 'float', 'map', 'seq']);

function applyTag(tag, value, line, col) {
  if (!tag) return value;
  const name = tag.replace(/^!!?/, '');
  if (!KNOWN_TAGS.has(name)) fail('unknownTag', line, col, { tag });
  if (name === 'str') return value === null ? '' : String(value);
  if (name === 'null') return null;
  if (name === 'bool') return value === true || value === 'true' || value === 'yes' || value === 'on';
  if (name === 'int') { const n = Math.trunc(Number(value)); return Number.isFinite(n) ? n : 0; }
  if (name === 'float') { const n = Number(value); return Number.isFinite(n) ? n : 0; }
  return value;
}

/* --------------------------------- Parsing -------------------------------- */

/** True when the line opens a sequence entry (`-` alone, or `- x`). */
const isSeqEntry = (text) => text === '-' || /^-[ \t]/.test(text);

/**
 * Index of the `:` separating a mapping key from its value, or -1.
 * Quotes are honoured, and a `#` opening a comment stops the search.
 */
function findColon(text) {
  let i = 0;
  if (text[0] === '"' || text[0] === "'") {
    const q = text[0];
    i = 1;
    while (i < text.length) {
      if (q === '"' && text[i] === '\\') { i += 2; continue; }
      if (text[i] === q) {
        if (q === "'" && text[i + 1] === "'") { i += 2; continue; }
        break;
      }
      i++;
    }
    if (i >= text.length) return -1;
    i++;
    while (text[i] === ' ' || text[i] === '\t') i++;
    return text[i] === ':' && (i + 1 === text.length || /[ \t]/.test(text[i + 1])) ? i : -1;
  }
  if ('[{&*|>#'.includes(text[0])) return -1;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === '#' && (i === 0 || /[ \t]/.test(text[i - 1]))) return -1;
    if (c === ':' && (i + 1 === text.length || /[ \t]/.test(text[i + 1]))) return i;
  }
  return -1;
}

/** The key itself: quoted, or plain and read back as a string. */
function readKey(raw, line, col) {
  const s = String(raw).trim();
  if (s === '') fail('emptyKey', line, col);
  if (s[0] === '?') fail('explicitKey', line, col);
  if (s === '<<') fail('mergeKey', line, col);
  if (s.length > 1 && s[0] === '"' && s.endsWith('"')) return unescapeDouble(s.slice(1, -1), line, col);
  if (s.length > 1 && s[0] === "'" && s.endsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
  const v = resolveScalar(s);
  return typeof v === 'string' ? v : String(v);
}

/** Cuts the trailing ` # comment` off a plain scalar. */
function stripTrailingComment(text) {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '#' && (i === 0 || /[ \t]/.test(text[i - 1]))) return text.slice(0, i);
  }
  return text;
}

/** Every document of the text, in order. */
export function parseYamlAll(input) {
  const src = String(input ?? '').replace(/^﻿/, '');
  if (src.length > YAML_LIMITS.input) fail('tooLong', 1, 1, { max: YAML_LIMITS.input });
  const raws = src.replace(/\r\n?/g, '\n').split('\n');
  if (raws.length > YAML_LIMITS.lines) fail('tooManyLines', 1, 1, { max: YAML_LIMITS.lines });

  const all = raws.map((raw, k) => {
    const pad = /^[ ]*/.exec(raw)[0].length;
    const body = raw.slice(pad);
    if (body.startsWith('\t') && body.trim() !== '') fail('tabIndent', k + 1, pad + 1);
    return { raw, line: k + 1, indent: pad, text: body.replace(/[ \t]+$/, '') };
  });

  // Documents are split before parsing: each one gets its own anchors.
  const segments = [];
  let cur = [];
  for (const ln of all) {
    if (ln.indent === 0 && (ln.text === '---' || ln.text.startsWith('--- '))) {
      segments.push(cur); cur = [];
      const rest = ln.text.slice(3).replace(/^[ \t]+/, '');
      if (rest && !rest.startsWith('#')) cur.push({ ...ln, indent: 0, text: rest });
    } else if (ln.indent === 0 && (ln.text === '...' || ln.text.startsWith('... '))) {
      segments.push(cur); cur = [];
    } else cur.push(ln);
  }
  segments.push(cur);

  const docs = [];
  for (const seg of segments) {
    if (!seg.some((l) => l.text !== '' && !l.text.startsWith('#'))) continue;
    docs.push(parseDocument(seg));
  }
  return docs;
}

/** The usual entry point: the first (often only) document of the text. */
export function parseYaml(input) {
  const docs = parseYamlAll(input);
  return docs.length ? docs[0] : null;
}

function parseDocument(S) {
  const anchors = new Map();
  let nodes = 0;

  const bump = (line, col) => {
    if (++nodes > YAML_LIMITS.nodes) fail('tooManyNodes', line, col, { max: YAML_LIMITS.nodes });
  };
  const guard = (depth, line, col) => {
    if (depth > YAML_LIMITS.depth) fail('tooDeep', line, col, { max: YAML_LIMITS.depth });
  };
  const skip = (k) => {
    while (k < S.length && (S[k].text === '' || S[k].text.startsWith('#'))) k++;
    return k;
  };

  /* -------------------------------- anchors -------------------------------- */

  function remember(name, value, line, col) {
    if (anchors.size >= YAML_LIMITS.anchors) fail('tooManyAnchors', line, col, { max: YAML_LIMITS.anchors });
    anchors.set(name, value);
  }

  function countNodes(v, line, col) {
    let n = 0;
    const stack = [v];
    while (stack.length) {
      const x = stack.pop();
      if (++n > YAML_LIMITS.nodes) fail('tooManyNodes', line, col, { max: YAML_LIMITS.nodes });
      if (Array.isArray(x)) stack.push(...x);
      else if (x && typeof x === 'object') for (const k of Object.keys(x)) stack.push(x[k]);
    }
    return n;
  }

  /** An alias costs what it expands to, so a nested-alias bomb hits the budget. */
  function resolveAlias(name, line, col) {
    if (!anchors.has(name)) fail('unknownAlias', line, col, { name });
    const v = anchors.get(name);
    nodes += countNodes(v, line, col);
    if (nodes > YAML_LIMITS.nodes) fail('tooManyNodes', line, col, { max: YAML_LIMITS.nodes });
    return v;
  }

  /* ------------------------------ flow context ----------------------------- */

  /** Gathers a flow collection, which may span lines, keeping char positions. */
  function collectFlow(i, rest, col) {
    const buf = [];
    const pos = [];
    let depth = 0, quote = null, closed = false, li = i, stop = i + 1;
    while (!closed) {
      if (li >= S.length) fail('unclosedFlow', S[i].line, col);
      const ln = S[li];
      const text = li === i ? rest : ln.text;
      const base = li === i ? col : ln.indent + 1;
      let k = 0;
      for (; k < text.length; k++) {
        const ch = text[k];
        if (quote) {
          if (quote === "'" && ch === "'" && text[k + 1] === "'") {
            buf.push("'", "'");
            pos.push({ line: ln.line, col: base + k }, { line: ln.line, col: base + k + 1 });
            k++; continue;
          }
          buf.push(ch); pos.push({ line: ln.line, col: base + k });
          if (quote === '"' && ch === '\\' && text[k + 1] !== undefined) {
            buf.push(text[k + 1]); pos.push({ line: ln.line, col: base + k + 1 }); k++;
          } else if (ch === quote) {
            quote = null;
            // A quoted scalar standing on its own ends with its closing quote.
            if (depth === 0 && (buf[0] === '"' || buf[0] === "'")) { closed = true; k++; break; }
          }
          continue;
        }
        if (ch === '#' && (k === 0 || /[ \t]/.test(text[k - 1]))) break;
        if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '[' || ch === '{') depth++;
        else if (ch === ']' || ch === '}') depth--;
        buf.push(ch); pos.push({ line: ln.line, col: base + k });
        if (depth < 0) fail('unexpectedChar', ln.line, base + k, { char: ch });
        if (depth === 0 && (ch === ']' || ch === '}')) { closed = true; k++; break; }
      }
      if (closed) {
        const tail = text.slice(k).replace(/^[ \t]+/, '');
        if (tail && !tail.startsWith('#')) fail('trailingContent', ln.line, base + k);
        stop = li + 1;
        break;
      }
      buf.push(' '); pos.push({ line: ln.line, col: base + Math.max(text.length - 1, 0) });
      li++;
    }
    return { src: buf.join(''), pos, i: stop };
  }

  /** Recursive descent over a joined flow collection. */
  function parseFlow(src, pos, depth) {
    let p = 0;
    const at = (k) => pos[Math.min(k, pos.length - 1)] || { line: 1, col: 1 };
    const ws = () => { while (p < src.length && /[ \t]/.test(src[p])) p++; };

    const readQuoted = (q) => {
      const start = p;
      p++;
      let body = '';
      while (p < src.length) {
        const c = src[p];
        if (q === '"' && c === '\\') { body += c + (src[p + 1] ?? ''); p += 2; continue; }
        if (c === q) {
          if (q === "'" && src[p + 1] === "'") { body += "'"; p += 2; continue; }
          p++;
          return q === '"' ? unescapeDouble(body, at(start).line, at(start).col) : body;
        }
        body += c; p++;
      }
      return fail('unclosedQuote', at(start).line, at(start).col);
    };

    const readPlain = () => {
      const start = p;
      let end = p;
      while (p < src.length) {
        const c = src[p];
        if (c === ',' || c === ']' || c === '}') break;
        if (c === ':' && (p + 1 >= src.length || /[ \t,\]}]/.test(src[p + 1]))) break;
        p++;
        if (!/[ \t]/.test(c)) end = p;
      }
      return stripTrailingComment(src.slice(start, end)).trim();
    };

    const node = (d) => {
      guard(d, at(p).line, at(p).col);
      ws();
      const start = p;
      let anchor = null, tag = null;
      for (;;) {
        if (src[p] === '&') {
          const m = /^&([^\s[\]{},]+)[ \t]*/.exec(src.slice(p));
          if (!m) fail('badAnchor', at(p).line, at(p).col);
          anchor = m[1]; p += m[0].length;
        } else if (src[p] === '!') {
          const m = /^(![^\s[\]{},]*)[ \t]*/.exec(src.slice(p));
          tag = m[1]; p += m[0].length;
        } else break;
      }
      let value;
      if (src[p] === '*') {
        const m = /^\*([^\s[\]{},]+)/.exec(src.slice(p));
        if (!m) fail('badAlias', at(p).line, at(p).col);
        p += m[0].length;
        value = resolveAlias(m[1], at(start).line, at(start).col);
      } else if (src[p] === '[') {
        p++;
        const arr = [];
        ws();
        if (src[p] === ']') p++;
        else for (;;) {
          arr.push(node(d + 1));
          bump(at(p).line, at(p).col);
          ws();
          if (src[p] === ',') { p++; ws(); if (src[p] === ']') { p++; break; } continue; }
          if (src[p] === ']') { p++; break; }
          fail('expectedComma', at(p).line, at(p).col);
        }
        value = arr;
      } else if (src[p] === '{') {
        p++;
        const map = Object.create(null);
        ws();
        if (src[p] === '}') p++;
        else for (;;) {
          ws();
          const kStart = p;
          const key = (src[p] === '"' || src[p] === "'")
            ? readQuoted(src[p])
            : readKey(readPlain(), at(kStart).line, at(kStart).col);
          ws();
          let v = null;
          if (src[p] === ':') { p++; ws(); v = node(d + 1); }
          if (Object.hasOwn(map, key)) fail('duplicateKey', at(kStart).line, at(kStart).col, { key });
          map[key] = v;
          bump(at(p).line, at(p).col);
          ws();
          if (src[p] === ',') { p++; ws(); if (src[p] === '}') { p++; break; } continue; }
          if (src[p] === '}') { p++; break; }
          fail('expectedComma', at(p).line, at(p).col);
        }
        value = map;
      } else if (src[p] === '"' || src[p] === "'") {
        value = readQuoted(src[p]);
      } else {
        value = resolveScalar(readPlain());
      }
      value = applyTag(tag, value, at(start).line, at(start).col);
      if (anchor) remember(anchor, value, at(start).line, at(start).col);
      ws();
      return value;
    };

    const v = node(depth);
    ws();
    if (p < src.length) fail('trailingContent', at(p).line, at(p).col);
    return v;
  }

  /* ------------------------------ block context ---------------------------- */

  function blockScalar(i, header, ownIndent) {
    const m = /^([|>])([0-9+-]*)[ \t]*(?:#.*)?$/.exec(header);
    if (!m) fail('badBlockHeader', S[i].line, ownIndent + 1);
    const folded = m[1] === '>';
    let chomp = 'clip', explicit = 0;
    for (const c of m[2]) {
      if (c === '-') chomp = 'strip';
      else if (c === '+') chomp = 'keep';
      else {
        const d = Number(c);
        if (!d) fail('badBlockHeader', S[i].line, ownIndent + 1);
        explicit = d;
      }
    }

    const body = [];
    let k = i + 1;
    let base = explicit ? ownIndent + explicit : 0;
    for (; k < S.length; k++) {
      const ln = S[k];
      const blank = ln.raw.trim() === '';
      if (!blank && ln.indent <= ownIndent) break;
      if (!blank && !base) base = ln.indent;
      if (!blank && base && ln.indent < base) break;
      body.push(blank ? '' : ln.raw.slice(base));
    }
    let trailing = 0;
    while (body.length && body[body.length - 1] === '') { body.pop(); trailing++; }

    let out;
    if (!body.length) out = '';
    else if (!folded) out = `${body.join('\n')}\n`;
    else {
      let acc = body[0];
      for (let j = 1; j < body.length; j++) {
        const line = body[j], prev = body[j - 1];
        if (line === '') acc += '\n';
        else if (prev === '') acc += line;
        else if (/^[ \t]/.test(line) || /^[ \t]/.test(prev)) acc += `\n${line}`;
        else acc += ` ${line}`;
      }
      out = `${acc}\n`;
    }
    if (chomp === 'strip') out = out.replace(/\n+$/, '');
    else if (chomp === 'keep' && out) out += '\n'.repeat(trailing);
    return { value: out, i: k };
  }

  /** A plain scalar may continue on the following, more indented lines. */
  function gatherPlain(i, first, minIndent) {
    let text = stripTrailingComment(first).trim();
    let k = i + 1;
    while (k < S.length) {
      const ln = S[k];
      if (ln.text === '' || ln.text.startsWith('#')) break;
      if (ln.indent < minIndent) break;
      if (isSeqEntry(ln.text) || findColon(ln.text) >= 0) break;
      if (ln.text === '---' || ln.text === '...') break;
      text += ` ${stripTrailingComment(ln.text).trim()}`;
      k++;
    }
    return { value: resolveScalar(text), i: k };
  }

  /** The value written after `key:` or after `-`, on that very line. */
  function valueOnLine(i, rest0, col0, ownIndent, depth) {
    guard(depth, S[i].line, col0);
    let rest = rest0, col = col0, anchor = null, tag = null, tagCol = col0;
    for (;;) {
      if (rest[0] === '&') {
        const m = /^&([^\s[\]{},]+)[ \t]*/.exec(rest);
        if (!m) fail('badAnchor', S[i].line, col);
        anchor = m[1]; rest = rest.slice(m[0].length); col += m[0].length;
      } else if (rest[0] === '!') {
        const m = /^(![^\s[\]{},]*)[ \t]*/.exec(rest);
        tag = m[1]; tagCol = col; rest = rest.slice(m[0].length); col += m[0].length;
      } else break;
    }

    let value, next;
    if (rest === '' || rest.startsWith('#')) {
      // A sequence may keep its dashes on the key's own column, which is the
      // style most hand-written files use.
      const k2 = skip(i + 1);
      if (k2 < S.length && S[k2].indent === ownIndent && isSeqEntry(S[k2].text)) {
        const r = sequence(k2, ownIndent, depth + 1);
        value = r.value; next = r.i;
      } else {
        const r = node(i + 1, ownIndent + 1, depth + 1);
        value = r.value; next = r.i;
      }
    } else if (rest[0] === '|' || rest[0] === '>') {
      const r = blockScalar(i, rest, ownIndent);
      value = r.value; next = r.i;
    } else if (rest[0] === '*') {
      const m = /^\*([^\s[\]{},]+)[ \t]*(?:#.*)?$/.exec(rest);
      if (!m) fail('badAlias', S[i].line, col);
      value = resolveAlias(m[1], S[i].line, col); next = i + 1;
    } else if (rest[0] === '[' || rest[0] === '{' || rest[0] === '"' || rest[0] === "'") {
      const f = collectFlow(i, rest, col);
      value = parseFlow(f.src, f.pos, depth + 1); next = f.i;
    } else {
      const r = gatherPlain(i, rest, ownIndent + 1);
      value = r.value; next = r.i;
    }
    value = applyTag(tag, value, S[i].line, tagCol);
    if (anchor) remember(anchor, value, S[i].line, col);
    return { value, i: next };
  }

  function sequence(i, indent, depth) {
    guard(depth, S[i].line, indent + 1);
    const arr = [];
    let k = i;
    for (;;) {
      k = skip(k);
      if (k >= S.length) break;
      const ln = S[k];
      if (ln.indent < indent) break;
      if (ln.indent > indent) fail('badIndent', ln.line, ln.indent + 1);
      if (!isSeqEntry(ln.text)) break;
      bump(ln.line, ln.indent + 1);
      const after = ln.text.slice(1).replace(/^[ \t]+/, '');
      if (after === '' || after.startsWith('#')) {
        const r = node(k + 1, indent + 1, depth + 1);
        arr.push(r.value); k = r.i;
      } else {
        // Compact notation: the entry is reread as a line starting at the dash.
        const off = ln.text.length - after.length;
        S[k] = { ...ln, indent: indent + off, text: after };
        const r = node(k, indent + off, depth + 1);
        arr.push(r.value); k = r.i;
      }
    }
    return { value: arr, i: k };
  }

  function mapping(i, indent, depth) {
    guard(depth, S[i].line, indent + 1);
    const map = Object.create(null);
    let k = i;
    for (;;) {
      k = skip(k);
      if (k >= S.length) break;
      const ln = S[k];
      if (ln.indent < indent) break;
      if (ln.indent > indent) fail('badIndent', ln.line, ln.indent + 1);
      if (isSeqEntry(ln.text)) break;
      const c = findColon(ln.text);
      if (c < 0) fail('expectedKey', ln.line, ln.indent + 1);
      const key = readKey(ln.text.slice(0, c), ln.line, ln.indent + 1);
      if (Object.hasOwn(map, key)) fail('duplicateKey', ln.line, ln.indent + 1, { key });
      bump(ln.line, ln.indent + 1);
      const tail = ln.text.slice(c + 1);
      const rest = tail.replace(/^[ \t]+/, '');
      const col = ln.indent + c + 2 + (tail.length - rest.length);
      const r = valueOnLine(k, rest, col, ln.indent, depth + 1);
      map[key] = r.value;
      k = r.i;
    }
    return { value: map, i: k };
  }

  function node(i, minIndent, depth) {
    guard(depth, i < S.length ? S[i].line : 1, minIndent + 1);
    const k = skip(i);
    if (k >= S.length || S[k].indent < minIndent) return { value: null, i: k };
    const ln = S[k];
    if (ln.text === '?' || ln.text.startsWith('? ')) fail('explicitKey', ln.line, ln.indent + 1);
    if (isSeqEntry(ln.text)) return sequence(k, ln.indent, depth + 1);
    if (findColon(ln.text) >= 0) return mapping(k, ln.indent, depth + 1);
    return valueOnLine(k, ln.text, ln.indent + 1, ln.indent, depth + 1);
  }

  const r = node(0, 0, 0);
  const left = skip(r.i);
  if (left < S.length) fail('trailingContent', S[left].line, S[left].indent + 1);
  return r.value;
}

/* -------------------------------- Writing --------------------------------- */

// Anything outside this shape gets quoted, which is always legal YAML.
const PLAIN_SAFE = /^[A-Za-z_/][A-Za-z0-9 _./@+-]*$/;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;

/** A string that could be reread as something else must be quoted. */
function needsQuotes(s) {
  if (s === '' || s !== s.trim()) return true;
  if (!PLAIN_SAFE.test(s)) return true;
  return resolveScalar(s) !== s;
}

function quote(s) {
  const body = s
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,
      (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
  return `"${body}"`;
}

function yamlScalar(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'bigint') return String(v);
  if (typeof v === 'number') {
    if (Number.isNaN(v)) return '.nan';
    if (v === Infinity) return '.inf';
    if (v === -Infinity) return '-.inf';
    return String(v);
  }
  const s = String(v);
  return needsQuotes(s) ? quote(s) : s;
}

const yamlKey = (k) => (needsQuotes(k) || k.includes(':') ? quote(k) : k);

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isEmpty = (v) => (Array.isArray(v) ? !v.length : (isMap(v) ? !Object.keys(v).length : false));
/** A multi-line string reads far better as a literal block than as an escape soup. */
const asBlock = (v) => typeof v === 'string' && v.includes('\n') && !CONTROL.test(v)
  && !/^\s|\s$/.test(v.replace(/\n$/, '')) && !v.split('\n').some((l) => l !== l.replace(/\s+$/, ''));

/**
 * Serialises a JS value as block-style YAML.
 * `indent` is the number of spaces per mapping level (2 by default).
 */
export function toYaml(value, { indent = 2 } = {}) {
  const step = ' '.repeat(Math.min(Math.max(Math.trunc(Number(indent)) || 2, 1), 8));
  let count = 0;

  const budget = () => {
    if (++count > YAML_LIMITS.nodes) {
      throw Object.assign(new Error(t('yaml.err.tooManyNodes', { max: YAML_LIMITS.nodes })), { code: 'tooManyNodes' });
    }
  };
  const deep = (depth) => {
    if (depth > YAML_LIMITS.depth) {
      throw Object.assign(new Error(t('yaml.err.tooDeep', { max: YAML_LIMITS.depth })), { code: 'tooDeep' });
    }
  };

  const blockLines = (s, pad) => {
    const keep = s.endsWith('\n');
    const out = [`|${keep ? '' : '-'}`];
    for (const l of s.replace(/\n$/, '').split('\n')) out.push(l === '' ? '' : pad + step + l);
    return out;
  };

  /** Lines of `v`, each already prefixed with `pad`. */
  const render = (v, pad, depth) => {
    deep(depth);
    budget();
    if (Array.isArray(v)) {
      if (!v.length) return [`${pad}[]`];
      const out = [];
      for (const item of v) {
        if (item === undefined || typeof item === 'function') { out.push(`${pad}- null`); continue; }
        if (asBlock(item)) {
          const b = blockLines(item, `${pad}  `);
          out.push(`${pad}- ${b[0]}`, ...b.slice(1));
        } else if (typeof item !== 'object' || item === null || isEmpty(item)) {
          out.push(`${pad}- ${leaf(item)}`);
        } else {
          const sub = render(item, `${pad}  `, depth + 1);
          sub[0] = `${pad}- ${sub[0].slice(pad.length + 2)}`;
          out.push(...sub);
        }
      }
      return out;
    }
    if (isMap(v)) {
      const keys = Object.keys(v);
      if (!keys.length) return [`${pad}{}`];
      const out = [];
      for (const k of keys) {
        const val = v[k];
        if (val === undefined || typeof val === 'function') continue;
        const key = `${pad}${yamlKey(k)}`;
        if (asBlock(val)) {
          const b = blockLines(val, pad);
          out.push(`${key}: ${b[0]}`, ...b.slice(1));
        } else if (typeof val !== 'object' || val === null || isEmpty(val)) {
          out.push(`${key}: ${leaf(val)}`);
        } else if (Array.isArray(val)) {
          // A sequence keeps its dashes on the key's own column: the usual style.
          out.push(`${key}:`, ...render(val, pad, depth + 1));
        } else {
          out.push(`${key}:`, ...render(val, pad + step, depth + 1));
        }
      }
      return out.length ? out : [`${pad}{}`];
    }
    return [`${pad}${leaf(v)}`];
  };

  const leaf = (v) => {
    if (Array.isArray(v)) return '[]';
    if (isMap(v)) return '{}';
    return yamlScalar(v);
  };

  return `${render(value, '', 0).join('\n')}\n`;
}

/**
 * Serialises several documents as one YAML stream, `---` before each one.
 * A lone document is written bare, which is what a configuration file looks
 * like; an empty list yields an empty stream.
 */
export function toYamlAll(docs, { indent = 2 } = {}) {
  const list = Array.isArray(docs) ? docs : [docs];
  if (!list.length) return '';
  if (list.length === 1) return toYaml(list[0], { indent });
  return list.map((d) => `---\n${toYaml(d, { indent })}`).join('');
}
