/* XML: parsing, formatting, and conversion to and from JSON.

   The parser is written here rather than delegated to `DOMParser` for three
   reasons: it must run under Node for the tests, it must report a position on
   every malformed document, and it must refuse — not merely ignore — the
   constructs that turn a parser into an amplifier.

   What is refused, on purpose:
   - any `<!DOCTYPE`, therefore any internal subset and any entity declaration.
     A document that cannot declare an entity cannot expand one, which is what
     closes the "billion laughs" family of bombs at the root;
   - any named entity outside the five predefined ones. No table to grow, no
     reference to resolve, no external identifier to fetch — the parser never
     leaves the string it was handed;
   - documents beyond a bounded size, depth and node count.

   The tokeniser is a single flat loop over the source: nesting lives in an
   explicit stack, never in the call stack. The tree walkers (serialisation,
   conversion) do recurse, but only over trees whose depth `LIMITS.depth`
   already bounds, and they check that bound themselves.

   Every message is resolved at call time through the i18n catalogue, so the
   same document reports in the reader's language with no reparsing. */

import { t } from '../i18n.js';

export const LIMITS = {
  chars: 2_000_000,   // source length
  depth: 256,         // element nesting
  nodes: 200_000,     // elements built
  steps: 8_000_000,   // tokeniser iterations, the last-resort guard
};

export class XmlError extends Error {
  constructor(message, line, col) {
    super(message);
    this.name = 'XmlError';
    this.line = line;
    this.col = col;
  }
}

/* ------------------------------ positions ------------------------------ */

function at(text, i) {
  const before = text.slice(0, Math.max(0, Math.min(i, text.length)));
  return { line: before.split('\n').length, col: before.length - before.lastIndexOf('\n') };
}

function fail(text, i, message) {
  const p = at(text, i);
  throw new XmlError(`${message} ${t('xmllib.at', { line: p.line, col: p.col })}`, p.line, p.col);
}

/* -------------------------------- names -------------------------------- */

const NAME_START = 'A-Za-z_:\\u00C0-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D'
  + '\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD';
const NAME_REST = `${NAME_START}0-9.\\u00B7\\u0300-\\u036F\\u203F-\\u2040-`;
const NAME_RE = new RegExp(`[${NAME_START}][${NAME_REST}]*`, 'y');
const FULL_NAME_RE = new RegExp(`^[${NAME_START}][${NAME_REST}]*$`);

/** A name usable as an element or attribute name. Used on the JSON side,
    where the keys come from outside and nothing has validated them yet. */
export const isName = (s) => typeof s === 'string' && s.length <= 1024 && FULL_NAME_RE.test(s);

/** Reads a name at `i`; returns null when there is none. */
function readName(text, i) {
  NAME_RE.lastIndex = i;
  const m = NAME_RE.exec(text);
  return m && m.index === i ? { name: m[0], end: NAME_RE.lastIndex } : null;
}

const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
const skipSpace = (text, i) => { while (i < text.length && isSpace(text[i])) i++; return i; };

/* ------------------------------- entities ------------------------------- */

// The five entities XML predefines. There is no sixth: a document cannot
// declare one (no DOCTYPE), so no other name can ever be resolvable.
const PREDEFINED = { lt: '<', gt: '>', amp: '&', apos: "'", quot: '"' };

const isChar = (cp) => cp === 0x9 || cp === 0xA || cp === 0xD
  || (cp >= 0x20 && cp <= 0xD7FF) || (cp >= 0xE000 && cp <= 0xFFFD)
  || (cp >= 0x10000 && cp <= 0x10FFFF);

/** Expands references in `raw`, whose first character sits at `base` in
    `text` — the offset is only there to point the error at the right spot. */
function decodeEntities(text, raw, base) {
  if (!raw.includes('&')) return raw;
  let out = '';
  let i = 0;
  while (i < raw.length) {
    const amp = raw.indexOf('&', i);
    if (amp < 0) { out += raw.slice(i); break; }
    out += raw.slice(i, amp);
    const end = raw.indexOf(';', amp);
    if (end < 0 || end - amp > 12) fail(text, base + amp, t('xmllib.badEntity'));
    const name = raw.slice(amp + 1, end);
    if (name.startsWith('#')) {
      const hex = name[1] === 'x' || name[1] === 'X';
      const digits = hex ? name.slice(2) : name.slice(1);
      const ok = digits && (hex ? /^[0-9a-fA-F]+$/ : /^[0-9]+$/).test(digits);
      const cp = ok ? parseInt(digits, hex ? 16 : 10) : -1;
      if (!ok || !isChar(cp)) fail(text, base + amp, t('xmllib.badCharRef', { ref: `&${name};` }));
      out += String.fromCodePoint(cp);
    } else if (Object.hasOwn(PREDEFINED, name)) {
      out += PREDEFINED[name];
    } else {
      // Not "unknown, so ignored": refused. This is the door a bomb walks in.
      fail(text, base + amp, t('xmllib.unknownEntity', { name: `&${name};` }));
    }
    i = end + 1;
  }
  return out;
}

/* -------------------------------- parsing -------------------------------- */

/** Parses a document into `{ decl, children, root }`.
    Nodes: `{type:'element', name, attrs:[{name,value}], children, empty}`,
    `{type:'text'|'cdata'|'comment', value}`, `{type:'pi', target, value}`. */
export function parseXml(source, options = {}) {
  const limits = { ...LIMITS, ...(options.limits || {}) };
  const text = String(source ?? '');
  if (text.length > limits.chars) {
    throw new XmlError(t('xmllib.tooLarge', { max: limits.chars }), 1, 1);
  }

  const doc = { decl: null, children: [], root: null };
  const stack = [{ node: doc, start: 0, name: null }];
  const top = () => stack[stack.length - 1];
  let nodes = 0;
  let steps = 0;
  let i = 0;
  const n = text.length;

  const add = (node) => {
    if (++nodes > limits.nodes) throw new XmlError(t('xmllib.tooManyNodes', { max: limits.nodes }), 1, 1);
    top().node.children.push(node);
  };

  while (i < n) {
    if (++steps > limits.steps) throw new XmlError(t('xmllib.tooComplex'), 1, 1);

    if (text[i] !== '<') {
      const next = text.indexOf('<', i);
      const stop = next < 0 ? n : next;
      const raw = text.slice(i, stop);
      const bad = raw.indexOf(']]>');
      if (bad >= 0) fail(text, i + bad, t('xmllib.strayCdataEnd'));
      if (stack.length === 1) {
        if (raw.trim()) fail(text, i, t('xmllib.textOutsideRoot'));
      } else {
        add({ type: 'text', value: decodeEntities(text, raw, i) });
      }
      i = stop;
      continue;
    }

    if (text.startsWith('</', i)) {
      const nm = readName(text, i + 2);
      if (!nm) fail(text, i + 2, t('xmllib.badName'));
      const j = skipSpace(text, nm.end);
      if (text[j] !== '>') fail(text, j, t('xmllib.unclosedEndTag', { name: nm.name }));
      if (stack.length === 1) fail(text, i, t('xmllib.strayEndTag', { name: nm.name }));
      const open = top();
      if (open.name !== nm.name) {
        fail(text, i, t('xmllib.mismatch', { open: open.name, close: nm.name }));
      }
      stack.pop();
      i = j + 1;
      continue;
    }

    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      if (end < 0) fail(text, i, t('xmllib.unclosedComment'));
      const value = text.slice(i + 4, end);
      if (value.includes('--')) fail(text, i + 4 + value.indexOf('--'), t('xmllib.doubleDash'));
      add({ type: 'comment', value });
      i = end + 3;
      continue;
    }

    if (text.startsWith('<![CDATA[', i)) {
      const end = text.indexOf(']]>', i + 9);
      if (end < 0) fail(text, i, t('xmllib.unclosedCdata'));
      if (stack.length === 1) fail(text, i, t('xmllib.textOutsideRoot'));
      add({ type: 'cdata', value: text.slice(i + 9, end) });
      i = end + 3;
      continue;
    }

    if (/^<!doctype/i.test(text.slice(i, i + 9))) fail(text, i, t('xmllib.doctypeRefused'));
    if (/^<!entity/i.test(text.slice(i, i + 8))) fail(text, i, t('xmllib.entityRefused'));
    if (text[i + 1] === '!') fail(text, i, t('xmllib.badMarkup'));

    if (text[i + 1] === '?') {
      const nm = readName(text, i + 2);
      if (!nm) fail(text, i + 2, t('xmllib.badPiTarget'));
      const end = text.indexOf('?>', nm.end);
      if (end < 0) fail(text, i, t('xmllib.unclosedPi', { target: nm.name }));
      const body = text.slice(nm.end, end);
      if (nm.name.toLowerCase() === 'xml') {
        // The declaration is a header, not a node: only at the very start.
        if (i !== 0 || doc.decl) fail(text, i, t('xmllib.declPlace'));
        const pick = (key) => (new RegExp(`\\b${key}\\s*=\\s*["']([^"']*)["']`).exec(body) || [])[1] ?? null;
        doc.decl = { version: pick('version') || '1.0', encoding: pick('encoding'), standalone: pick('standalone') };
      } else {
        add({ type: 'pi', target: nm.name, value: body.trim() });
      }
      i = end + 2;
      continue;
    }

    // Start tag.
    const nm = readName(text, i + 1);
    if (!nm) fail(text, i + 1, t('xmllib.badName'));
    let j = nm.end;
    const attrs = [];
    const seen = new Set();
    let empty = false;
    for (;;) {
      if (++steps > limits.steps) throw new XmlError(t('xmllib.tooComplex'), 1, 1);
      const before = j;
      j = skipSpace(text, j);
      if (j >= n) fail(text, i, t('xmllib.unclosedTag', { name: nm.name }));
      if (text[j] === '>') { j++; break; }
      if (text[j] === '/') {
        if (text[j + 1] !== '>') fail(text, j, t('xmllib.unclosedTag', { name: nm.name }));
        empty = true;
        j += 2;
        break;
      }
      if (j === before) fail(text, j, t('xmllib.needSpace', { name: nm.name }));
      const an = readName(text, j);
      if (!an) fail(text, j, t('xmllib.badAttrName', { name: nm.name }));
      j = skipSpace(text, an.end);
      if (text[j] !== '=') fail(text, j, t('xmllib.expectEquals', { attr: an.name }));
      j = skipSpace(text, j + 1);
      const quote = text[j];
      if (quote !== '"' && quote !== "'") fail(text, j, t('xmllib.expectQuote', { attr: an.name }));
      const close = text.indexOf(quote, j + 1);
      if (close < 0) fail(text, j, t('xmllib.unclosedAttr', { attr: an.name }));
      const rawValue = text.slice(j + 1, close);
      const lt = rawValue.indexOf('<');
      if (lt >= 0) fail(text, j + 1 + lt, t('xmllib.ltInAttr', { attr: an.name }));
      if (seen.has(an.name)) fail(text, j, t('xmllib.duplicateAttr', { attr: an.name }));
      seen.add(an.name);
      attrs.push({ name: an.name, value: decodeEntities(text, rawValue, j + 1) });
      j = close + 1;
    }

    if (stack.length === 1 && doc.root) fail(text, i, t('xmllib.twoRoots', { name: nm.name }));
    const el = { type: 'element', name: nm.name, attrs, children: [], empty };
    add(el);
    if (stack.length === 1) doc.root = el;
    if (!empty) {
      stack.push({ node: el, start: i, name: nm.name });
      if (stack.length - 1 > limits.depth) {
        const p = at(text, i);
        throw new XmlError(t('xmllib.tooDeep', { max: limits.depth }), p.line, p.col);
      }
    }
    i = j;
  }

  if (stack.length > 1) fail(text, top().start, t('xmllib.unclosedElement', { name: top().name }));
  if (!doc.root) throw new XmlError(t('xmllib.noRoot'), 1, 1);
  return doc;
}

/** Counts what the interface displays. */
export function stats(doc) {
  let elements = 0;
  let attributes = 0;
  let depth = 0;
  const stack = doc.root ? [{ node: doc.root, d: 1 }] : [];
  while (stack.length) {
    const { node, d } = stack.pop();
    elements++;
    attributes += node.attrs.length;
    if (d > depth) depth = d;
    for (const c of node.children) if (c.type === 'element') stack.push({ node: c, d: d + 1 });
  }
  return { elements, attributes, depth };
}

/* ----------------------------- serialisation ----------------------------- */

const escapeText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');
const escapeAttr = (s) => escapeText(s).replace(/"/g, '&quot;').replace(/\t/g, '&#9;').replace(/\n/g, '&#10;');

const isBlank = (node) => node.type === 'text' && !node.value.trim();
const isTextish = (node) => node.type === 'text' || node.type === 'cdata';

const openTag = (el) => `<${el.name}${el.attrs.map((a) => ` ${a.name}="${escapeAttr(a.value)}"`).join('')}`;

function leaf(node) {
  if (node.type === 'text') return escapeText(node.value);
  if (node.type === 'cdata') return `<![CDATA[${node.value}]]>`;
  if (node.type === 'comment') return `<!--${node.value}-->`;
  if (node.type === 'pi') return `<?${node.target}${node.value ? ` ${node.value}` : ''}?>`;
  return '';
}

/** Renders `doc` back to text.

    Indentation only rearranges what is provably insignificant:
    - whitespace-only text between elements is dropped and rebuilt;
    - an element whose children are all text keeps that text, trimmed at its
      ends;
    - **mixed content** (text next to elements) is written back verbatim on one
      line: nothing there can be moved without changing the document;
    - `xml:space="preserve"` switches the whole subtree to verbatim, and
      `xml:space="default"` switches it back. */
export function serialize(doc, options = {}) {
  const { indent = '  ', minify = false, declaration = true } = options;
  const nl = minify ? '' : '\n';
  const pad = minify ? '' : indent;
  const out = [];

  if (declaration && doc.decl) {
    const d = doc.decl;
    out.push(`<?xml version="${escapeAttr(d.version)}"`
      + (d.encoding ? ` encoding="${escapeAttr(d.encoding)}"` : '')
      + (d.standalone ? ` standalone="${escapeAttr(d.standalone)}"` : '')
      + '?>');
  }

  const verbatim = (node, depth) => {
    if (depth > LIMITS.depth) throw new XmlError(t('xmllib.tooDeep', { max: LIMITS.depth }), 1, 1);
    if (node.type !== 'element') return leaf(node);
    if (!node.children.length) return `${openTag(node)}/>`;
    const inner = node.children.map((c) => verbatim(c, depth + 1)).join('');
    return `${openTag(node)}>${inner}</${node.name}>`;
  };

  const write = (node, level, preserve) => {
    const prefix = pad.repeat(minify ? 0 : level);
    if (node.type !== 'element') { out.push(prefix + leaf(node)); return; }

    const space = node.attrs.find((a) => a.name === 'xml:space');
    const keep = space ? space.value === 'preserve' : preserve;
    const kids = keep ? node.children : node.children.filter((c) => !isBlank(c));

    if (!kids.length) { out.push(`${prefix}${openTag(node)}/>`); return; }
    const mixed = kids.some(isTextish) && kids.some((c) => !isTextish(c));
    if (keep || mixed) {
      const inner = kids.map((c) => verbatim(c, 1)).join('');
      out.push(`${prefix}${openTag(node)}>${inner}</${node.name}>`);
      return;
    }
    if (kids.every(isTextish)) {
      const body = kids.map((c) => (c.type === 'cdata' ? leaf(c) : escapeText(c.value.trim()))).join('');
      out.push(`${prefix}${openTag(node)}>${body}</${node.name}>`);
      return;
    }
    if (level >= LIMITS.depth) throw new XmlError(t('xmllib.tooDeep', { max: LIMITS.depth }), 1, 1);
    out.push(`${prefix}${openTag(node)}>`);
    for (const c of kids) write(c, level + 1, keep);
    out.push(`${prefix}</${node.name}>`);
  };

  for (const node of doc.children) {
    if (minify && isBlank(node)) continue;
    write(node, 0, false);
  }
  return out.join(nl);
}

/** Parse then re-render: the two operations the interface offers. */
export function formatXml(source, options = {}) {
  return serialize(parseXml(source, options), options);
}

/* --------------------------- XML → JSON, JSON → XML ---------------------------

   The convention, stated once and applied both ways:

   - an element becomes an object; the document becomes `{ root: … }`;
   - an attribute becomes a key prefixed with `@`;
   - the text of an element becomes `#text`;
   - an element with neither attribute nor child element becomes its text
     directly, as a string (`<a>x</a>` → `"x"`, `<a/>` → `""`);
   - two children of the same name become an array, in document order;
   - namespaces are not resolved: prefixes stay in the keys (`soap:Body`) and
     `xmlns` declarations are ordinary attributes (`@xmlns:soap`);
   - comments and processing instructions are dropped.

   The only asymmetry is deliberate: a name seen once yields an object, seen
   twice an array. Rebuilding from JSON accepts both, so the round trip holds.

   Keys coming from a document are written with `defineProperty`: a `__proto__`
   element name is then an ordinary key, and never the object's prototype. */

const set = (obj, key, value) => {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
  return obj;
};

function elementToJson(el, depth) {
  if (depth > LIMITS.depth) throw new XmlError(t('xmllib.tooDeep', { max: LIMITS.depth }), 1, 1);
  const obj = {};
  let structured = false;
  for (const a of el.attrs) { set(obj, `@${a.name}`, a.value); structured = true; }

  let text = '';
  const groups = new Map();
  for (const c of el.children) {
    if (isTextish(c)) text += c.value;
    else if (c.type === 'element') {
      if (!groups.has(c.name)) groups.set(c.name, []);
      groups.get(c.name).push(c);
    }
  }
  for (const [name, list] of groups) {
    const values = list.map((c) => elementToJson(c, depth + 1));
    set(obj, name, values.length === 1 ? values[0] : values);
    structured = true;
  }
  if (!structured) return text;
  if (text.trim()) set(obj, '#text', text);
  return obj;
}

/** The document, as the plain object the convention above describes. */
export function toJson(doc) {
  if (!doc || !doc.root) throw new XmlError(t('xmllib.noRoot'), 1, 1);
  return set({}, doc.root.name, elementToJson(doc.root, 1));
}

const plainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function jsonToElement(name, value, depth, count) {
  if (depth > LIMITS.depth) throw new XmlError(t('xmllib.tooDeep', { max: LIMITS.depth }), 1, 1);
  if (++count.n > LIMITS.nodes) throw new XmlError(t('xmllib.tooManyNodes', { max: LIMITS.nodes }), 1, 1);
  if (!isName(name)) throw new XmlError(t('xmllib.badJsonName', { name: String(name).slice(0, 40) }), 1, 1);
  const el = { type: 'element', name, attrs: [], children: [], empty: false };
  if (value === null || value === undefined) { el.empty = true; return el; }
  if (Array.isArray(value)) throw new XmlError(t('xmllib.nestedArray', { name }), 1, 1);
  if (!plainObject(value)) {
    const text = String(value);
    if (text) el.children.push({ type: 'text', value: text });
    else el.empty = true;
    return el;
  }
  for (const key of Object.keys(value)) {
    const v = value[key];
    if (key === '#text') {
      el.children.push({ type: 'text', value: String(v ?? '') });
      continue;
    }
    if (key.startsWith('@')) {
      const attr = key.slice(1);
      if (!isName(attr)) throw new XmlError(t('xmllib.badJsonName', { name: key.slice(0, 40) }), 1, 1);
      if (v !== null && typeof v === 'object') throw new XmlError(t('xmllib.badAttrValue', { attr }), 1, 1);
      el.attrs.push({ name: attr, value: String(v ?? '') });
      continue;
    }
    for (const item of (Array.isArray(v) ? v : [v])) {
      el.children.push(jsonToElement(key, item, depth + 1, count));
    }
  }
  if (!el.children.length) el.empty = true;
  return el;
}

/** The inverse conversion: the object, back to a document. */
export function fromJson(value, options = {}) {
  if (!plainObject(value)) throw new XmlError(t('xmllib.jsonNotObject'), 1, 1);
  const keys = Object.keys(value);
  if (keys.length !== 1) throw new XmlError(t('xmllib.jsonOneRoot', { n: keys.length }), 1, 1);
  const root = jsonToElement(keys[0], value[keys[0]], 1, { n: 0 });
  return serialize({ decl: null, children: [root], root }, options);
}
