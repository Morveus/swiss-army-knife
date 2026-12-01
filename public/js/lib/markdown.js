/* Markdown: a bounded reader that turns a document into a tree of nodes.

   This is the whole security surface of the Markdown preview. What arrives
   here is pasted, dropped or typed by someone we know nothing about, so the
   module is built on three rules that the tests pin down:

   - **no markup ever leaves this file.** `parseMarkdown` returns a tree of
     plain objects; `toDom` builds it with `createElement` and text nodes only.
     `toHtml` exists to be *copied*, never to be assigned to `innerHTML`.
   - **raw HTML in the source is text.** A Markdown reader is allowed to pass
     `<script>` straight through; this one does not. `<` opens an autolink or
     it is a literal character, and nothing else.
   - **destinations are validated by scheme.** Entities are expanded and
     control characters removed *before* the check, so `&#106;avascript:` and
     `java<TAB>script:` are refused the same way `javascript:` is.

   The block reader is a flat loop over lines; containers (quotes, list items)
   recurse, but only under `LIMITS.depth`, which it checks itself. The inline
   reader is a single left-to-right scan over a doubly-linked list of cells,
   with a delimiter stack — no backtracking regexp on user input, and a step
   budget that a pathological document exhausts instead of freezing the tab. */

import { t } from '../i18n.js';
import { decodeEntities } from './richtext.js';

export const LIMITS = {
  chars: 400_000,    // source length
  lines: 40_000,     // source lines
  depth: 24,         // container nesting (quotes, lists)
  nodes: 30_000,     // elements built
  steps: 4_000_000,  // reader iterations, the last-resort guard
};

export class MarkdownError extends Error {
  constructor(message) { super(message); this.name = 'MarkdownError'; }
}

/* ------------------------------ the whitelist ------------------------------ */

/** Every tag this module is able to produce. `toDom` checks membership again:
    a tag that is not here never becomes an element, whatever the tree says. */
export const ALLOWED = new Set([
  'p', 'br', 'hr',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'strong', 'em', 's', 'code', 'pre', 'blockquote',
  'ul', 'ol', 'li',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'a', 'img', 'span',
]);

/** Attributes kept, per tag. `data-line` is added by `toDom` itself. */
const ATTRS = {
  a: new Set(['href', 'title']),
  img: new Set(['src', 'alt', 'title']),
  ol: new Set(['start']),
  li: new Set(['class']),
  th: new Set(['class']),
  td: new Set(['class']),
  code: new Set(['class']),
  span: new Set(['class']),
};

/** The classes the tree may carry. A class outside this set is dropped: it is
    the only string that reaches an attribute without being data. */
const CLASSES = new Set([
  'md-left', 'md-center', 'md-right',
  'md-task', 'md-task-done', 'md-tick', 'md-img',
]);
const LANG_RE = /^language-[A-Za-z0-9][A-Za-z0-9+#._-]{0,31}$/;
const okClass = (v) => CLASSES.has(v) || LANG_RE.test(v);

const VOID = new Set(['br', 'hr', 'img']);
const BLOCK = new Set([
  'p', 'hr', 'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
]);
export const isBlock = (tag) => BLOCK.has(tag);

/* -------------------------------- the tree -------------------------------- */

/** Elements are built on a null prototype: a key literally named `__proto__`
    is then a key like any other, never a setter. */
const element = (tag) => ({ tag, attrs: Object.create(null), children: [] });
const textNode = (text) => ({ text });
export const isText = (node) => typeof node.text === 'string';

/* ------------------------------ destinations ------------------------------ */

/** The only schemes a document may point at. `tel:` and `ftp:` are absent on
    purpose: this reader is stricter than the rich-text one because what it
    renders is a whole foreign document, not a paste the user just made. */
const SCHEMES = new Set(['http', 'https', 'mailto']);

/** A `data:` URL is admitted for images only, and only for the picture types
    a browser decodes. Anything else — `data:text/html` first of all — is not
    a picture, it is a document carrying its own origin. */
const DATA_IMAGE = /^data:image\/(?:png|jpeg|jpg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)\s*;\s*base64\s*,\s*[A-Za-z0-9+/=]+$/i;

const CONTROL_RE = /[\u0000-\u001F\u007F]/g;

/**
 * Validates a link or image destination.
 * @param {string} value the raw destination, entities already expanded
 * @param {{image?: boolean}} options `image` also admits `data:` pictures
 * @returns {string|null} the destination to use, or null to refuse it
 */
export function safeUrl(value, { image = false } = {}) {
  if (typeof value !== 'string') return null;
  // Control characters go first: `java<TAB>script:` is a scheme a browser
  // accepts, so a check that reads the string as typed is no check at all.
  const clean = value.replace(CONTROL_RE, '').trim();
  if (!clean || clean.length > 2000) return null;
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(clean);
  if (m) {
    const scheme = m[1].toLowerCase();
    if (scheme === 'data') return image && DATA_IMAGE.test(clean) ? clean : null;
    return SCHEMES.has(scheme) ? clean : null;
  }
  // Protocol-relative, in the three shapes a browser accepts: an origin the
  // document chooses and we do not. `/\` and `\\` are not typos, they are how
  // this gets past a check that only looks for `//`.
  if (/^(?:\/\/|\/\\|\\\\|\\\/)/.test(clean)) return null;
  return clean;                              // relative, anchor or query: harmless
}

/** True when a validated destination points somewhere else than this page.
    The preview never fetches those: doing so would be a third-party request,
    which is the one thing this application promises never to make. */
export const isRemote = (url) => typeof url === 'string'
  && /^[A-Za-z][A-Za-z0-9+.-]*:/.test(url) && !/^data:/i.test(url);

/* -------------------------------- the budget ------------------------------- */

function budget() {
  let steps = 0;
  let nodes = 0;
  return {
    step() {
      if (++steps > LIMITS.steps) throw new MarkdownError(t('mdlib.tooComplex'));
    },
    node() {
      if (++nodes > LIMITS.nodes) throw new MarkdownError(t('mdlib.tooManyNodes', { max: LIMITS.nodes }));
    },
  };
}

/* --------------------------------- inline --------------------------------- */

/* The inline reader works on a doubly-linked list so that wrapping a run of
   cells into an element is a pointer move, not an array splice inside a loop
   whose indices the splice would invalidate. */

const cell = (value) => ({ value, prev: null, next: null });

class Cells {
  constructor() { this.head = null; this.tail = null; }

  push(value) {
    const c = cell(value);
    c.prev = this.tail;
    if (this.tail) this.tail.next = c; else this.head = c;
    this.tail = c;
    return c;
  }

  /** Detaches a cell, keeping the list linked around it. */
  remove(c) {
    if (c.prev) c.prev.next = c.next; else this.head = c.next;
    if (c.next) c.next.prev = c.prev; else this.tail = c.prev;
    c.prev = null;
    c.next = null;
    return c;
  }

  /** Replaces the cells strictly between `from` and `to` by a single one, and
      returns the values that were there. `to` may be null: end of the list. */
  wrap(from, to, value) {
    const kept = [];
    let cur = from.next;
    while (cur && cur !== to) { kept.push(cur.value); cur = cur.next; }
    cur = from.next;
    while (cur && cur !== to) { const next = cur.next; this.remove(cur); cur = next; }
    const c = cell(value);
    c.prev = from;
    c.next = to;
    from.next = c;
    if (to) to.prev = c; else this.tail = c;
    return { cell: c, children: kept };
  }

  toArray() {
    const out = [];
    for (let c = this.head; c; c = c.next) out.push(c.value);
    return out;
  }
}

const PUNCT_RE = /[!-\/:-@\[-`{-~]/;
const isSpaceChar = (c) => c === undefined || c === ' ' || c === '\t' || c === '\n';
const isPunctChar = (c) => c !== undefined && PUNCT_RE.test(c);

/** Merges adjacent text nodes and drops the empty ones: the tree is compared
    in the tests, so it must not depend on where the reader happened to cut. */
function mergeText(nodes) {
  const out = [];
  for (const node of nodes) {
    if (isText(node)) {
      if (!node.text) continue;
      const last = out[out.length - 1];
      if (last && isText(last)) { out[out.length - 1] = textNode(last.text + node.text); continue; }
      out.push(textNode(node.text));
      continue;
    }
    if (node.children) node.children = mergeText(node.children);
    out.push(node);
  }
  return out;
}

/** The plain text of an inline tree — what an image's `alt` gets. */
function flatten(nodes, depth = 0) {
  if (depth > LIMITS.depth) return '';
  let out = '';
  for (const node of nodes) {
    if (isText(node)) { out += node.text; continue; }
    if (node.tag === 'img') { out += node.attrs.alt || ''; continue; }
    out += flatten(node.children, depth + 1);
  }
  return out;
}

/** Normalises a reference label the way Markdown compares them. */
const normLabel = (s) => s.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Reads a link destination and its optional title, starting at the `(`.
 * @returns {{href: string, title: string|null, end: number}|null}
 */
function inlineDestination(src, start, ctx) {
  let i = start + 1;
  const skipSpace = () => { while (i < src.length && /\s/.test(src[i])) i++; };
  skipSpace();

  let href = '';
  if (src[i] === '<') {
    const close = src.indexOf('>', i + 1);
    if (close === -1 || /[\n<]/.test(src.slice(i + 1, close))) return null;
    href = src.slice(i + 1, close);
    i = close + 1;
  } else {
    let depth = 0;
    while (i < src.length) {
      ctx.step();
      const c = src[i];
      if (c === '\\' && isPunctChar(src[i + 1])) { href += src[i + 1]; i += 2; continue; }
      if (/\s/.test(c)) break;
      if (c === '(') { depth++; href += c; i++; continue; }
      if (c === ')') { if (depth === 0) break; depth--; href += c; i++; continue; }
      if (href.length > 4000) return null;
      href += c;
      i++;
    }
  }

  skipSpace();
  let title = null;
  const q = src[i];
  if (q === '"' || q === "'" || q === '(') {
    const end = q === '(' ? ')' : q;
    let j = i + 1;
    let acc = '';
    while (j < src.length && src[j] !== end) {
      ctx.step();
      if (src[j] === '\\' && isPunctChar(src[j + 1])) { acc += src[j + 1]; j += 2; continue; }
      acc += src[j];
      j++;
    }
    if (src[j] !== end) return null;
    title = acc;
    i = j + 1;
    skipSpace();
  }

  if (src[i] !== ')') return null;
  return { href, title, end: i + 1 };
}

/** Reads a bracketed reference label starting at `[`. */
function readLabel(src, start, ctx) {
  let i = start + 1;
  let out = '';
  while (i < src.length) {
    ctx.step();
    const c = src[i];
    if (c === '\\' && isPunctChar(src[i + 1])) { out += src[i] + src[i + 1]; i += 2; continue; }
    if (c === '[') return null;
    if (c === ']') return { label: out, end: i + 1 };
    if (out.length > 1000) return null;
    out += c;
    i++;
  }
  return null;
}

/**
 * Reads a run of inline Markdown into an array of nodes.
 * @param {string} src the text of one block, newlines included
 * @param {Map<string, {href: string, title: string|null}>} refs link definitions
 */
function parseInline(src, refs, ctx) {
  const cells = new Cells();
  const delims = [];    // {cell, char, count, open, close}
  const brackets = [];  // {cell, image, active, delimTop, textStart}
  let buf = '';
  let i = 0;

  const flush = () => { if (buf) { cells.push(textNode(decodeEntities(buf))); buf = ''; } };
  const pushNode = (node) => { flush(); ctx.node(); return cells.push(node); };

  /** The classic delimiter pass: walk the closers left to right, match each
      against the nearest opener still on the stack above `fromIndex`. */
  const openEmphasis = (fromIndex) => {
    let pos = fromIndex;
    while (pos < delims.length) {
      ctx.step();
      const closer = delims[pos];
      if (!closer || !closer.close || closer.count === 0) { pos++; continue; }

      let openerIndex = -1;
      for (let k = pos - 1; k >= fromIndex; k--) {
        const d = delims[k];
        if (!d || d.count === 0 || !d.open || d.char !== closer.char) continue;
        // Rule of three: `*a**b*` must not pair delimiters that a reader
        // following the specification would not pair either.
        const odd = (d.close || closer.open)
          && (d.count + closer.count) % 3 === 0
          && !(d.count % 3 === 0 && closer.count % 3 === 0);
        if (odd) continue;
        openerIndex = k;
        break;
      }
      if (openerIndex === -1) { closer.close = false; pos++; continue; }

      const opener = delims[openerIndex];
      let tag;
      let used;
      if (closer.char === '~') { used = 2; tag = 's'; }
      else if (opener.count >= 2 && closer.count >= 2) { used = 2; tag = 'strong'; }
      else { used = 1; tag = 'em'; }

      opener.cell.value = textNode(opener.cell.value.text.slice(0, opener.count - used));
      closer.cell.value = textNode(closer.cell.value.text.slice(used));
      opener.count -= used;
      closer.count -= used;

      ctx.node();
      const node = element(tag);
      const { children } = cells.wrap(opener.cell, closer.cell, node);
      node.children = children;

      // Delimiters swallowed by the new element can never match again.
      for (let k = openerIndex + 1; k < pos; k++) delims[k] = null;
      if (opener.count === 0) { cells.remove(opener.cell); delims[openerIndex] = null; }
      if (closer.count === 0) { cells.remove(closer.cell); delims[pos] = null; pos++; }
    }
    delims.length = fromIndex;
  };

  const closeBracket = () => {
    const bracket = brackets.pop();
    if (!bracket || !bracket.active) { buf += ']'; i++; return; }

    const labelText = src.slice(bracket.textStart, i);
    let dest = null;
    let end = i + 1;

    if (src[i + 1] === '(') {
      const d = inlineDestination(src, i + 1, ctx);
      if (d) { dest = { href: d.href, title: d.title }; end = d.end; }
    }
    if (!dest && src[i + 1] === '[') {
      const ref = readLabel(src, i + 1, ctx);
      if (ref) {
        const key = normLabel(ref.label || labelText);
        if (refs.has(key)) { dest = refs.get(key); end = ref.end; }
      }
    }
    if (!dest) {
      const key = normLabel(labelText);
      if (refs.has(key)) dest = refs.get(key);
    }
    if (!dest) { buf += ']'; i++; return; }

    const url = safeUrl(decodeEntities(dest.href), { image: bracket.image });
    flush();
    openEmphasis(bracket.delimTop);

    ctx.node();
    const node = element(bracket.image ? 'img' : 'a');
    const { children } = cells.wrap(bracket.cell, null, node);
    if (bracket.image) {
      node.children = [];
      node.attrs.alt = flatten(children).slice(0, 500);
      if (url !== null) node.attrs.src = url;
    } else {
      node.children = children;
      if (url !== null) node.attrs.href = url;
    }
    if (dest.title) node.attrs.title = decodeEntities(dest.title).slice(0, 500);
    cells.remove(bracket.cell);

    // A link may not contain a link: every opener still pending is spent.
    if (!bracket.image) for (const b of brackets) b.active = false;
    i = end;
  };

  while (i < src.length) {
    ctx.step();
    const c = src[i];

    if (c === '\\') {
      if (src[i + 1] === '\n') { flush(); ctx.node(); cells.push(element('br')); i += 2; continue; }
      if (isPunctChar(src[i + 1])) { buf += src[i + 1]; i += 2; continue; }
      buf += c;
      i++;
      continue;
    }

    if (c === '`') {
      let n = 0;
      while (src[i + n] === '`') n++;
      const fence = '`'.repeat(n);
      let j = i + n;
      let found = -1;
      while (j < src.length) {
        ctx.step();
        const k = src.indexOf(fence, j);
        if (k === -1) break;
        if (src[k + n] === '`') { j = k + n; while (src[j] === '`') j++; continue; }
        found = k;
        break;
      }
      if (found === -1) { buf += fence; i += n; continue; }
      let content = src.slice(i + n, found).replace(/\n/g, ' ');
      if (content.length > 2 && content.startsWith(' ') && content.endsWith(' ') && content.trim()) {
        content = content.slice(1, -1);
      }
      const node = element('code');
      node.children = [textNode(content)];
      pushNode(node);
      i = found + n;
      continue;
    }

    if (c === '<') {
      const close = src.indexOf('>', i + 1);
      const body = close === -1 ? null : src.slice(i + 1, close);
      if (body !== null && body && !/[\s<]/.test(body)) {
        let href = null;
        let label = body;
        if (/^[A-Za-z][A-Za-z0-9+.-]{1,31}:\S*$/.test(body)) href = safeUrl(decodeEntities(body));
        else if (/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(body)) href = safeUrl(`mailto:${body}`);
        if (href !== null) {
          const node = element('a');
          node.attrs.href = href;
          node.children = [textNode(decodeEntities(label))];
          pushNode(node);
          i = close + 1;
          continue;
        }
      }
      // Anything else opening with `<` is a character, not a tag: raw HTML is
      // text in this reader, and that is the whole point of it.
      buf += '<';
      i++;
      continue;
    }

    if (c === '!' && src[i + 1] === '[') {
      flush();
      const marker = cells.push(textNode('!['));
      brackets.push({ cell: marker, image: true, active: true, delimTop: delims.length, textStart: i + 2 });
      i += 2;
      continue;
    }

    if (c === '[') {
      flush();
      const marker = cells.push(textNode('['));
      brackets.push({ cell: marker, image: false, active: true, delimTop: delims.length, textStart: i + 1 });
      i++;
      continue;
    }

    if (c === ']') { flush(); closeBracket(); continue; }

    if (c === '*' || c === '_' || c === '~') {
      let n = 0;
      while (src[i + n] === c) n++;
      const before = i === 0 ? undefined : src[i - 1];
      const after = src[i + n];
      const nextIsSpace = isSpaceChar(after);
      const prevIsSpace = isSpaceChar(before);
      const nextIsPunct = isPunctChar(after);
      const prevIsPunct = isPunctChar(before);
      const leftFlank = !nextIsSpace && (!nextIsPunct || prevIsSpace || prevIsPunct);
      const rightFlank = !prevIsSpace && (!prevIsPunct || nextIsSpace || nextIsPunct);
      let open = leftFlank;
      let close = rightFlank;
      if (c === '_') {
        open = leftFlank && (!rightFlank || prevIsPunct);
        close = rightFlank && (!leftFlank || nextIsPunct);
      }
      if (c === '~') { open = leftFlank && n === 2; close = rightFlank && n === 2; }
      flush();
      const marker = cells.push(textNode(c.repeat(n)));
      delims.push({ cell: marker, char: c, count: n, open, close });
      i += n;
      continue;
    }

    if (c === '\n') {
      // Two trailing spaces, or a backslash, make a hard break; anything else
      // is a soft one, which HTML already renders as a space.
      if (/ {2,}$/.test(buf)) {
        buf = buf.replace(/ +$/, '');
        flush();
        ctx.node();
        cells.push(element('br'));
      } else {
        buf = `${buf.replace(/ +$/, '')}\n`;
        flush();
      }
      i++;
      while (src[i] === ' ') i++;
      continue;
    }

    buf += c;
    i++;
  }

  flush();
  openEmphasis(0);
  return mergeText(cells.toArray());
}

/* --------------------------------- blocks --------------------------------- */

const ATX_RE = /^(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const HR_RE = /^(?:\*[ \t]*){3,}$|^(?:-[ \t]*){3,}$|^(?:_[ \t]*){3,}$/;
const FENCE_RE = /^(`{3,}|~{3,})[ \t]*(.*)$/;
const BULLET_RE = /^([-+*])(?:([ \t]+)(.*))?$/;
const ORDERED_RE = /^(\d{1,9})([.)])(?:([ \t]+)(.*))?$/;
const SETEXT_RE = /^(?:=+|-+)[ \t]*$/;
const DEF_RE = /^\[((?:[^\]\\\n]|\\.){1,999})\]:[ \t]*(.*)$/;
const TASK_RE = /^\[([ xX])\](?:[ \t]+(.*))?$/;

const indentOf = (line) => {
  let n = 0;
  while (line[n] === ' ') n++;
  return n;
};
const blank = (line) => !/\S/.test(line);

/** True when a line opens a block that a paragraph cannot swallow lazily. */
function interrupts(line) {
  const ind = indentOf(line);
  if (ind >= 4) return false;
  const rest = line.slice(ind);
  if (!rest) return true;
  if (rest[0] === '>') return true;
  if (HR_RE.test(rest)) return true;
  if (ATX_RE.test(rest)) return true;
  if (FENCE_RE.test(rest)) return true;
  const b = BULLET_RE.exec(rest);
  if (b && b[3]) return true;
  const o = ORDERED_RE.exec(rest);
  if (o && o[4] && o[1] === '1') return true;
  return false;
}

/** True when a line opens a list item with content of its own. */
function startsItem(line) {
  const ind = indentOf(line);
  if (ind >= 4) return false;
  const rest = line.slice(ind);
  const b = BULLET_RE.exec(rest);
  if (b) return Boolean(b[3]);
  const o = ORDERED_RE.exec(rest);
  return Boolean(o && o[4]);
}

/** Splits a table row on the pipes that are not escaped. */
function splitRow(line, ctx) {
  const out = [];
  let cur = '';
  let i = 0;
  const s = line.trim().replace(/^\|/, '').replace(/(?:^|[^\\])\|[ \t]*$/, (m) => m.slice(0, -1).replace(/[ \t]*$/, ''));
  while (i < s.length) {
    ctx.step();
    if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i += 2; continue; }
    if (s[i] === '|') { out.push(cur); cur = ''; i++; continue; }
    cur += s[i];
    i++;
  }
  out.push(cur);
  return out.map((x) => x.trim());
}

const DELIM_CELL_RE = /^:?-+:?$/;

/** The alignment row of a GFM table, or null when the line is not one. */
function tableAlign(line, ctx) {
  if (!line.includes('-')) return null;
  const parts = splitRow(line, ctx);
  if (!parts.length) return null;
  const out = [];
  for (const part of parts) {
    const p = part.replace(/[ \t]/g, '');
    if (!DELIM_CELL_RE.test(p)) return null;
    const left = p.startsWith(':');
    const right = p.endsWith(':');
    out.push(left && right ? 'md-center' : right ? 'md-right' : left ? 'md-left' : null);
  }
  return out;
}

/**
 * Reads a list of lines into block nodes.
 * @param {string[]} lines the lines of one container, markers already stripped
 * @param {number} offset the source line number of `lines[0]`
 */
function parseBlocks(lines, offset, refs, ctx, depth) {
  if (depth > LIMITS.depth) throw new MarkdownError(t('mdlib.tooDeep', { max: LIMITS.depth }));
  const out = [];
  let para = [];
  let paraLine = 0;

  const at = (node, line) => { node.line = offset + line; ctx.node(); return node; };

  /** Strips the link definitions a paragraph starts with, then emits it. */
  const closeParagraph = () => {
    if (!para.length) return;
    let text = para.join('\n');
    let line = paraLine;
    para = [];
    for (;;) {
      ctx.step();
      const firstLine = text.split('\n', 1)[0];
      const m = DEF_RE.exec(firstLine);
      if (!m) break;
      const dm = /^(<[^>\n]*>|\S+)(?:[ \t]+("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^)\\]|\\.)*\)))?[ \t]*$/
        .exec(m[2].trim());
      if (!dm) break;
      const key = normLabel(m[1]);
      const href = dm[1].startsWith('<') ? dm[1].slice(1, -1) : dm[1];
      const title = dm[2] ? dm[2].slice(1, -1) : null;
      if (key && !refs.has(key)) refs.set(key, { href, title });
      const nl = text.indexOf('\n');
      if (nl === -1) { text = ''; break; }
      text = text.slice(nl + 1);
      line++;
    }
    if (!text.trim()) return;
    const p = at(element('p'), line);
    p.children = parseInline(text, refs, ctx);
    out.push(p);
  };

  let i = 0;
  while (i < lines.length) {
    ctx.step();
    const line = lines[i];
    const ind = indentOf(line);
    const rest = line.slice(ind);

    if (blank(line)) { closeParagraph(); i++; continue; }

    // Setext heading: only an open paragraph turns into one.
    if (para.length && ind < 4 && SETEXT_RE.test(rest)) {
      const level = rest[0] === '=' ? 1 : 2;
      const text = para.join('\n');
      const line0 = paraLine;
      para = [];
      const h = at(element(`h${level}`), line0);
      h.children = parseInline(text, refs, ctx);
      out.push(h);
      i++;
      continue;
    }

    if (ind >= 4 && !para.length) {
      const start = i;
      const body = [];
      while (i < lines.length && (blank(lines[i]) || indentOf(lines[i]) >= 4)) {
        ctx.step();
        body.push(blank(lines[i]) ? '' : lines[i].slice(4));
        i++;
      }
      while (body.length && !body[body.length - 1].trim()) body.pop();
      if (!body.length) continue;
      const pre = at(element('pre'), start);
      const code = element('code');
      code.children = [textNode(`${body.join('\n')}\n`)];
      pre.children = [code];
      out.push(pre);
      continue;
    }

    const fence = ind < 4 ? FENCE_RE.exec(rest) : null;
    if (fence) {
      closeParagraph();
      const marker = fence[1];
      const info = fence[2].trim().split(/\s+/)[0] || '';
      const start = i;
      i++;
      const body = [];
      while (i < lines.length) {
        ctx.step();
        const cur = lines[i];
        const curInd = indentOf(cur);
        const curRest = cur.slice(curInd);
        if (curInd < 4 && curRest.startsWith(marker) && /^[`~]*[ \t]*$/.test(curRest.slice(marker.length))
            && curRest[0] === marker[0]) { i++; break; }
        body.push(cur.slice(Math.min(ind, curInd)));
        i++;
      }
      const pre = at(element('pre'), start);
      const code = element('code');
      const lang = decodeEntities(info).replace(/[^A-Za-z0-9+#._-]/g, '').slice(0, 24);
      if (lang) code.attrs.class = `language-${lang}`;
      code.children = [textNode(body.length ? `${body.join('\n')}\n` : '')];
      pre.children = [code];
      out.push(pre);
      continue;
    }

    if (ind < 4 && HR_RE.test(rest)) {
      closeParagraph();
      out.push(at(element('hr'), i));
      i++;
      continue;
    }

    const atx = ind < 4 ? ATX_RE.exec(rest) : null;
    if (atx) {
      closeParagraph();
      const h = at(element(`h${atx[1].length}`), i);
      const text = (atx[2] || '').replace(/[ \t]+#+[ \t]*$/, '').trim();
      h.children = parseInline(text, refs, ctx);
      out.push(h);
      i++;
      continue;
    }

    if (ind < 4 && rest[0] === '>') {
      closeParagraph();
      const start = i;
      const inner = [];
      while (i < lines.length) {
        ctx.step();
        const cur = lines[i];
        const curInd = indentOf(cur);
        const curRest = cur.slice(curInd);
        if (curInd < 4 && curRest[0] === '>') {
          inner.push(curRest.slice(1).replace(/^ /, ''));
          i++;
          continue;
        }
        // Lazy continuation: a paragraph line under a quote stays in it.
        if (!blank(cur) && inner.length && inner[inner.length - 1].trim() && !interrupts(cur)) {
          inner.push(cur.slice(curInd));
          i++;
          continue;
        }
        break;
      }
      const quote = at(element('blockquote'), start);
      quote.children = parseBlocks(inner, offset + start, refs, ctx, depth + 1);
      out.push(quote);
      continue;
    }

    const bullet = ind < 4 ? BULLET_RE.exec(rest) : null;
    const ordered = ind < 4 && !bullet ? ORDERED_RE.exec(rest) : null;
    if (bullet || ordered) {
      // An empty item may not interrupt a paragraph: `a\n-` is a setext rule
      // or a plain line, never a list.
      const hasContent = bullet ? Boolean(bullet[3]) : Boolean(ordered[4]);
      if (hasContent || !para.length) {
        closeParagraph();
        const consumed = parseList(lines, i, offset, refs, ctx, depth);
        out.push(consumed.node);
        i = consumed.next;
        continue;
      }
    }

    if (ind < 4 && rest.includes('|') && i + 1 < lines.length) {
      const next = lines[i + 1];
      const align = indentOf(next) < 4 ? tableAlign(next.slice(indentOf(next)), ctx) : null;
      const header = splitRow(rest, ctx);
      // A single column is a table too, but only when the row is delimited on
      // both sides: otherwise any sentence holding a pipe would become one.
      const looksLikeTable = header.length > 1 || rest.trim().startsWith('|');
      if (align && align.length === header.length && looksLikeTable) {
        closeParagraph();
        const table = parseTable(lines, i, offset, header, align, refs, ctx);
        out.push(table.node);
        i = table.next;
        continue;
      }
    }

    if (!para.length) paraLine = i;
    para.push(rest);
    i++;
  }

  closeParagraph();
  return out;
}

/** Reads the rows of a table already recognised by its alignment row. */
function parseTable(lines, start, offset, header, align, refs, ctx) {
  const table = element('table');
  table.line = offset + start;
  ctx.node();

  const row = (cellsText, tag) => {
    ctx.node();
    const tr = element('tr');
    for (let c = 0; c < align.length; c++) {
      ctx.node();
      const td = element(tag);
      if (align[c]) td.attrs.class = align[c];
      td.children = parseInline(cellsText[c] === undefined ? '' : cellsText[c], refs, ctx);
      tr.children.push(td);
    }
    return tr;
  };

  const thead = element('thead');
  thead.children = [row(header, 'th')];
  const tbody = element('tbody');
  let i = start + 2;
  while (i < lines.length && !blank(lines[i]) && lines[i].includes('|') && !interrupts(lines[i])) {
    ctx.step();
    tbody.children.push(row(splitRow(lines[i].slice(indentOf(lines[i])), ctx), 'td'));
    i++;
  }
  table.children = tbody.children.length ? [thead, tbody] : [thead];
  return { node: table, next: i };
}

/** Reads one list, from its first marker to the first line outside it. */
function parseList(lines, start, offset, refs, ctx, depth) {
  if (depth > LIMITS.depth) throw new MarkdownError(t('mdlib.tooDeep', { max: LIMITS.depth }));

  const first = lines[start].slice(indentOf(lines[start]));
  const firstBullet = BULLET_RE.exec(first);
  const firstOrdered = firstBullet ? null : ORDERED_RE.exec(first);
  const ordered = Boolean(firstOrdered);
  const list = element(ordered ? 'ol' : 'ul');
  list.line = offset + start;
  ctx.node();

  if (ordered) {
    const n = parseInt(firstOrdered[1], 10);
    if (n !== 1 && Number.isFinite(n)) list.attrs.start = String(n);
  }
  const wantedMarker = ordered ? firstOrdered[2] : firstBullet[1];

  let i = start;
  let loose = false;
  const items = [];      // {lines: string[], line: number}

  while (i < lines.length) {
    ctx.step();
    const line = lines[i];
    const ind = indentOf(line);
    if (ind >= 4 || blank(line)) break;
    const rest = line.slice(ind);

    const b = BULLET_RE.exec(rest);
    const o = b ? null : ORDERED_RE.exec(rest);
    if (ordered ? !o : !b) break;
    if ((ordered ? o[2] : b[1]) !== wantedMarker) break;

    const markerLen = ordered ? o[1].length + 1 : 1;
    const spaces = (ordered ? o[3] : b[2]) || ' ';
    const contentIndent = ind + markerLen + (spaces.length > 4 ? 1 : spaces.length);
    const body = [(ordered ? o[4] : b[3]) || ''];
    const itemLine = i;
    i++;

    let trailingBlank = false;
    while (i < lines.length) {
      ctx.step();
      const cur = lines[i];
      if (blank(cur)) {
        // A blank line only keeps the item open if indented content follows.
        let j = i;
        while (j < lines.length && blank(lines[j])) j++;
        if (j >= lines.length || indentOf(lines[j]) < contentIndent) { trailingBlank = true; break; }
        body.push('');
        loose = true;
        i++;
        continue;
      }
      if (indentOf(cur) >= contentIndent) { body.push(cur.slice(contentIndent)); i++; continue; }
      // A marker of its own opens the next item, whatever its number: only a
      // paragraph is choosy about which ordered marker may interrupt it.
      if (startsItem(cur)) break;
      // Lazy continuation of the item's own paragraph.
      if (body.length && body[body.length - 1].trim() && !interrupts(cur)) {
        body.push(cur.slice(indentOf(cur)));
        i++;
        continue;
      }
      break;
    }

    items.push({ lines: body, line: itemLine });

    if (trailingBlank) {
      let j = i;
      while (j < lines.length && blank(lines[j])) j++;
      if (j >= lines.length || indentOf(lines[j]) >= 4) break;
      const nextRest = lines[j].slice(indentOf(lines[j]));
      const nb = BULLET_RE.exec(nextRest);
      const no = nb ? null : ORDERED_RE.exec(nextRest);
      const sameKind = ordered ? (no && no[2] === wantedMarker) : (nb && nb[1] === wantedMarker);
      if (!sameKind) break;
      loose = true;
      i = j;
    }
  }

  for (const item of items) {
    ctx.node();
    const li = element('li');
    li.line = offset + item.line;
    let body = item.lines;

    // `- [x] …`: a task, rendered as a mark, never as a form control.
    const task = TASK_RE.exec(body[0] || '');
    let done = null;
    if (task) { done = task[1] !== ' '; body = [task[2] || '', ...body.slice(1)]; }

    const children = parseBlocks(body, offset + item.line, refs, ctx, depth + 1);
    // A tight list keeps its items on one line: the leading paragraph goes.
    if (!loose && children.length && children[0].tag === 'p') {
      li.children = [...children[0].children, ...children.slice(1)];
    } else {
      li.children = children;
    }

    if (done !== null) {
      li.attrs.class = done ? 'md-task md-task-done' : 'md-task';
      ctx.node();
      const tick = element('span');
      tick.attrs.class = 'md-tick';
      tick.children = [textNode(done ? '☑' : '☐')];
      li.children = [tick, textNode(' '), ...li.children];
    }
    list.children.push(li);
  }

  return { node: list, next: i };
}

/* ------------------------------- the entry -------------------------------- */

/* C0 controls other than tab and newline only ever come from an attempt to
   slip past a filter that reads characters. They become the replacement
   character rather than travelling on. */
const STRIP_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * Reads a Markdown document into a tree of nodes.
 * @param {string} source the document
 * @returns {{tag: string, attrs: object, children: Array}} the `#root` node
 */
export function parseMarkdown(source) {
  if (typeof source !== 'string') throw new MarkdownError(t('mdlib.notText'));
  if (source.length > LIMITS.chars) throw new MarkdownError(t('mdlib.tooLarge', { max: LIMITS.chars }));

  const text = source.replace(/\r\n?/g, '\n').replace(STRIP_RE, '�');
  const lines = text.split('\n').map((l) => l.replace(/\t/g, '    '));
  if (lines.length > LIMITS.lines) throw new MarkdownError(t('mdlib.tooManyLines', { max: LIMITS.lines }));

  // A Map, so that a label literally called `__proto__` is a key like any
  // other and never reaches `Object.prototype`.
  const refs = new Map();
  // Two passes: the first only fills `refs`, so that a definition written at
  // the end of the document is already known when the first link uses it.
  parseBlocks(lines, 0, refs, budget(), 0);

  const root = element('#root');
  root.children = parseBlocks(lines, 0, refs, budget(), 0);
  return root;
}

/* ------------------------------ serialisation ------------------------------ */

const escapeText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s) => escapeText(s).replace(/"/g, '&quot;');

/** The attributes an element is allowed to carry once out of the reader. */
function keepAttrs(tag, attrs) {
  const out = [];
  const allowed = ATTRS[tag];
  if (!allowed) return out;
  for (const [key, value] of Object.entries(attrs)) {
    if (!allowed.has(key)) continue;
    if (key === 'href' || key === 'src') {
      const url = safeUrl(String(value), { image: key === 'src' });
      if (url === null) continue;
      out.push([key, url]);
      continue;
    }
    if (key === 'class') {
      const parts = String(value).split(/\s+/).filter(Boolean);
      if (parts.length && parts.every(okClass)) out.push([key, parts.join(' ')]);
      continue;
    }
    if (key === 'start') {
      const n = parseInt(value, 10);
      if (Number.isFinite(n) && n >= 0 && n <= 999_999_999) out.push([key, String(n)]);
      continue;
    }
    out.push([key, String(value).slice(0, 2000)]);
  }
  return out;
}

/**
 * Serialises a tree as HTML text. This exists to be copied by the user; it is
 * never assigned to an HTML sink by this application.
 */
export function toHtml(root, { indent = '  ' } = {}) {
  const lines = [];

  const open = (node) => {
    let out = `<${node.tag}`;
    for (const [k, v] of keepAttrs(node.tag, node.attrs)) out += ` ${k}="${escapeAttr(v)}"`;
    return `${out}>`;
  };

  const inline = (nodes, depth) => {
    if (depth > LIMITS.depth) throw new MarkdownError(t('mdlib.tooDeep', { max: LIMITS.depth }));
    let out = '';
    for (const node of nodes) {
      if (isText(node)) { out += escapeText(node.text); continue; }
      if (!ALLOWED.has(node.tag)) continue;
      out += open(node);
      if (VOID.has(node.tag)) continue;
      out += `${inline(node.children, depth + 1)}</${node.tag}>`;
    }
    return out;
  };

  const block = (nodes, depth) => {
    if (depth > LIMITS.depth) throw new MarkdownError(t('mdlib.tooDeep', { max: LIMITS.depth }));
    const pad = indent.repeat(depth);
    for (const node of nodes) {
      if (isText(node)) { const s = escapeText(node.text).trim(); if (s) lines.push(pad + s); continue; }
      if (!ALLOWED.has(node.tag)) continue;
      if (VOID.has(node.tag)) { lines.push(pad + open(node)); continue; }
      const hasBlocks = node.children.some((c) => !isText(c) && isBlock(c.tag));
      if (node.tag === 'pre' || !hasBlocks) {
        lines.push(`${pad}${open(node)}${inline(node.children, depth)}</${node.tag}>`);
        continue;
      }
      lines.push(pad + open(node));
      block(node.children, depth + 1);
      lines.push(`${pad}</${node.tag}>`);
    }
  };

  block(root.children, 0);
  return lines.join('\n');
}

/** The plain text of a document: what the reader would have, unformatted.
    Paragraph-level blocks are separated by a blank line, list items and rows
    by a single one, and the cells of a row by a tabulation. */
const PARAGRAPH = new Set(['p', 'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'table', 'thead', 'tbody']);
const LINE = new Set(['li', 'tr']);

export function toText(root) {
  const out = [];
  const walk = (nodes, depth) => {
    if (depth > LIMITS.depth) return;
    for (const node of nodes) {
      if (isText(node)) { out.push(node.text); continue; }
      if (node.tag === 'br') { out.push('\n'); continue; }
      if (node.tag === 'hr') { out.push('\n\n'); continue; }
      if (node.tag === 'img') { out.push(node.attrs.alt || ''); continue; }
      if (node.tag === 'td' || node.tag === 'th') { walk(node.children, depth + 1); out.push('\t'); continue; }
      // A line-level block opens a line and lets the next one close it:
      // emitting on both sides would leave a blank line between list items.
      const para = PARAGRAPH.has(node.tag);
      if (para || LINE.has(node.tag)) out.push(para ? '\n\n' : '\n');
      walk(node.children, depth + 1);
      if (para) out.push('\n\n');
    }
  };
  walk(root.children, 0);
  return out.join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\t\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** What the status line shows. */
export function stats(root) {
  const counts = { headings: 0, links: 0, images: 0, tables: 0, code: 0, tasks: 0 };
  const walk = (nodes, depth) => {
    if (depth > LIMITS.depth) return;
    for (const node of nodes) {
      if (isText(node)) continue;
      if (/^h[1-6]$/.test(node.tag)) counts.headings++;
      else if (node.tag === 'a') counts.links++;
      else if (node.tag === 'img') counts.images++;
      else if (node.tag === 'table') counts.tables++;
      else if (node.tag === 'pre') counts.code++;
      else if (node.tag === 'li' && node.attrs.class) counts.tasks++;
      walk(node.children, depth + 1);
    }
  };
  walk(root.children, 0);
  const text = toText(root);
  counts.words = text ? (text.match(/\S+/g) || []).length : 0;
  counts.chars = text.length;
  return counts;
}

/* --------------------------------- the DOM --------------------------------- */

/**
 * Builds real nodes from a tree, with `createElement` and text nodes only.
 * A remote image is *not* loaded: it becomes a labelled substitute, because
 * fetching it would be a third-party request from a page that promises none.
 * @param {object} root a tree returned by `parseMarkdown`
 * @param {Document} doc the document the nodes belong to
 */
export function toDom(root, doc) {
  const frag = doc.createDocumentFragment();

  const build = (nodes, parent, depth) => {
    if (depth > LIMITS.depth) return;
    for (const node of nodes) {
      if (isText(node)) { parent.appendChild(doc.createTextNode(node.text)); continue; }
      if (!ALLOWED.has(node.tag)) continue;      // belt and braces: only the whitelist

      if (node.tag === 'img') { parent.appendChild(imageNode(node, doc)); continue; }

      const el = doc.createElement(node.tag);
      for (const [k, v] of keepAttrs(node.tag, node.attrs)) {
        if (k === 'href') {
          el.setAttribute('href', v);
          el.setAttribute('rel', 'noopener noreferrer nofollow');
          el.setAttribute('target', '_blank');
          continue;
        }
        el.setAttribute(k, v);
      }
      if (Number.isInteger(node.line) && isBlock(node.tag)) el.setAttribute('data-line', String(node.line));
      build(node.children, el, depth + 1);
      parent.appendChild(el);
    }
  };

  build(root.children, frag, 0);
  return frag;
}

/** A picture, or the substitute standing in for one we refuse to fetch. */
function imageNode(node, doc) {
  const src = node.attrs.src ? safeUrl(String(node.attrs.src), { image: true }) : null;
  const alt = String(node.attrs.alt || '');
  // Only a `data:` picture is rendered: it carries its own bytes and asks the
  // network for nothing. Everything else — a remote URL as much as a refused
  // scheme — becomes a substitute that says where it would have pointed.
  if (src && /^data:image\//i.test(src)) {
    const img = doc.createElement('img');
    img.setAttribute('src', src);
    img.setAttribute('alt', alt);
    if (node.attrs.title) img.setAttribute('title', String(node.attrs.title).slice(0, 300));
    img.setAttribute('loading', 'lazy');
    return img;
  }
  const span = doc.createElement('span');
  span.setAttribute('class', 'md-img');
  span.textContent = alt || String(node.attrs.src || '');
  if (src) span.setAttribute('title', src.slice(0, 300));
  return span;
}
