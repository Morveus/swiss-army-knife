/* Rich text: a tolerant HTML reader, a whitelist sanitiser, and a serialiser.

   This is the sensitive half of the rich-text tool. Everything typed in the
   editor, everything pasted from a word processor and everything typed in the
   HTML pane goes through here before it reaches the page again.

   Why a parser of our own rather than `DOMParser`:
   - it must run under Node, so that the whitelist is tested for what it is —
     a security boundary — and not only exercised through a browser;
   - it must bound what it accepts. `DOMParser` happily builds a million-node
     tree from a hostile paste and freezes the tab;
   - it must be tolerant. Markup coming out of a word processor is never
     well-formed, and refusing it outright would make the tool useless.

   The tokeniser is a single flat loop over the source; nesting lives in an
   explicit stack, never in the call stack. The tree walkers do recurse, but
   only over trees whose depth `LIMITS.depth` already bounds, and they check
   that bound themselves.

   What the sanitiser guarantees, and what the tests pin down:
   - only the tags of `ALLOWED` survive; `script`, `style`, `iframe`, `svg`,
     `object`, form controls and their whole subtree are dropped, not unwrapped;
   - only the attributes of `ATTRS` survive, per tag. `style`, `class` (beyond
     our four alignment classes), `on*`, `srcset`, `xmlns`, `o:*`, `v:*`,
     `w:*` and the rest of the word-processor litter never come out;
   - `href` is validated by scheme: `javascript:`, `data:`, `vbscript:` and
     anything else outside `SCHEMES` is refused, control characters included —
     `java\nscript:` is a scheme a browser accepts and this one does not;
   - the tree is built on null-prototype objects, so `__proto__` as an
     attribute name is a key, never a setter. */

import { t } from '../i18n.js';

export const LIMITS = {
  chars: 400_000,    // source length
  depth: 64,         // element nesting
  nodes: 20_000,     // elements built
  steps: 4_000_000,  // tokeniser iterations, the last-resort guard
};

export class RichTextError extends Error {
  constructor(message) { super(message); this.name = 'RichTextError'; }
}

/* ------------------------------ the whitelist ------------------------------ */

/** The tags that may reach the page. Anything outside is unwrapped (its text
    survives) or, for `DROP`, removed with its whole subtree. */
export const ALLOWED = new Set([
  'p', 'br', 'hr',
  'strong', 'em', 'u', 's', 'sub', 'sup', 'code', 'pre',
  'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'a',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
]);

/** Presentational or redundant tags, rewritten to their semantic equivalent.
    This is most of what "cleaning a word-processor paste" means in practice. */
const RENAME = {
  b: 'strong', i: 'em', strike: 's', del: 's', ins: 'u',
  cite: 'em', dfn: 'em', address: 'p',
  var: 'code', kbd: 'code', samp: 'code', tt: 'code',
};

/** Removed with their subtree: their content is not text, it is code, style,
    or a resource that would reach out of the page. */
const DROP = new Set([
  'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet',
  'link', 'meta', 'base', 'title', 'head', 'noscript', 'template',
  'svg', 'math', 'canvas', 'audio', 'video', 'source', 'track', 'picture',
  'img', 'map', 'area', 'portal', 'dialog',
  'form', 'input', 'button', 'select', 'option', 'optgroup', 'textarea',
  'label', 'fieldset', 'legend', 'output', 'progress', 'meter', 'datalist',
  'xml',
]);

/** Attributes kept, per tag. Everything else goes, `style` and `class`
    included — the alignment classes are re-added by the sanitiser itself. */
const ATTRS = {
  a: new Set(['href', 'title']),
  ol: new Set(['start']),
  th: new Set(['colspan', 'rowspan']),
  td: new Set(['colspan', 'rowspan']),
};

/** Alignment survives as a class, never as an inline style: `style-src`
    carries no `'unsafe-inline'`, so a `style` attribute would be ignored by
    the browser and the formatting silently lost. */
export const ALIGN_CLASS = { left: 'ta-left', center: 'ta-center', right: 'ta-right', justify: 'ta-justify' };
const ALIGN_CLASSES = new Set(Object.values(ALIGN_CLASS));

/** Schemes a link may carry. A scheme outside this set is dropped, which is
    what closes `javascript:`, `data:text/html` and `vbscript:`. */
const SCHEMES = new Set(['http', 'https', 'mailto', 'tel', 'ftp', 'ftps', 'sms', 'xmpp']);

const BLOCK = new Set([
  'p', 'hr', 'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
]);
export const isBlock = (tag) => BLOCK.has(tag);

const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'base', 'area',
  'col', 'embed', 'source', 'track', 'wbr', 'param']);

/** Tags whose content is not markup: read to the matching close tag and
    thrown away wholesale. A `<script>` body must never become text. */
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'noembed', 'noframes', 'plaintext']);

/** Which openings implicitly close which still-open element. Without this a
    paste of `<p>a<p>b` nests for ever instead of making two paragraphs.

    Null-prototyped, because a tag name indexes it: `<constructor>` would
    otherwise find `Object.prototype.constructor`, a function, which `?.` does
    not step over — the lookup then threw a `TypeError` on `.has` and the
    paste was refused with a stack trace instead of being read. */
const CLOSED_BY = {
  __proto__: null,
  p: new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote',
    'pre', 'hr', 'table', 'tr', 'td', 'th', 'section', 'article', 'header', 'footer',
    'address', 'form', 'dl', 'dt', 'dd', 'figure', 'main', 'nav', 'aside']),
  li: new Set(['li']),
  dt: new Set(['dt', 'dd']),
  dd: new Set(['dt', 'dd']),
  td: new Set(['td', 'th', 'tr']),
  th: new Set(['td', 'th', 'tr']),
  tr: new Set(['tr']),
  option: new Set(['option']),
};

/* -------------------------------- entities -------------------------------- */

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–', // em-dash-allow : &mdash; se décode en tiret cadratin, par définition
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', sbquo: '‚', bdquo: '„',
  bull: '•', middot: '·', deg: '°', plusmn: '±', times: '×', divide: '÷',
  euro: '€', pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶',
  laquo: '«', raquo: '»', dagger: '†', permil: '‰', prime: '′', Prime: '″',
  frac12: '½', frac14: '¼', frac34: '¾', sup2: '²', sup3: '³', micro: 'µ',
  agrave: 'à', acirc: 'â', aacute: 'á', auml: 'ä', aring: 'å', atilde: 'ã',
  ccedil: 'ç', egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë',
  igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï', ntilde: 'ñ',
  ograve: 'ò', oacute: 'ó', ocirc: 'ô', ouml: 'ö', otilde: 'õ', oslash: 'ø',
  ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü', yuml: 'ÿ', szlig: 'ß',
  Agrave: 'À', Acirc: 'Â', Ccedil: 'Ç', Egrave: 'È', Eacute: 'É', Ecirc: 'Ê',
  Euml: 'Ë', Icirc: 'Î', Iuml: 'Ï', Ocirc: 'Ô', Ouml: 'Ö', Ugrave: 'Ù',
  Ucirc: 'Û', Uuml: 'Ü', Ntilde: 'Ñ', Oslash: 'Ø', Aring: 'Å', AElig: 'Æ', aelig: 'æ',
  OElig: 'Œ', oelig: 'œ', larr: '←', rarr: '→', harr: '↔', darr: '↓', uarr: '↑',
  ne: '≠', le: '≤', ge: '≥', infin: '∞', asymp: '≈', minus: '−',
  ensp: ' ', emsp: ' ', thinsp: ' ', shy: '­',
};

const REF_RE = /&(#[Xx][0-9A-Fa-f]{1,6}|#\d{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/g;

/** A code point a document may actually carry. Surrogates and most C0
    controls are replaced rather than emitted: they only ever come from an
    attempt to slip past a filter that looks at characters. */
function fromCode(cp) {
  if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10FFFF) return '�';
  if (cp >= 0xD800 && cp <= 0xDFFF) return '�';
  if (cp < 0x20 && cp !== 0x9 && cp !== 0xA && cp !== 0xD) return '�';
  if (cp === 0x7F) return '�';
  return String.fromCodePoint(cp);
}

/** Expands character and named references. Unknown names are left alone, the
    way a browser does: `&notreal;` is text, not an error. */
export function decodeEntities(raw) {
  if (!raw.includes('&')) return raw;
  return raw.replace(REF_RE, (whole, body) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const cp = parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      return fromCode(cp);
    }
    return Object.prototype.hasOwnProperty.call(NAMED, body) ? NAMED[body] : whole;
  });
}

/* -------------------------------- the tree -------------------------------- */

/** Elements are built on a null prototype: an attribute literally named
    `__proto__` is then a key like any other, never a setter. */
const element = (tag) => ({ tag, attrs: Object.create(null), children: [] });
const textNode = (text) => ({ text });
export const isText = (node) => typeof node.text === 'string';

const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';

const OPEN_RE = /<([A-Za-z][A-Za-z0-9:_.-]*)/y;
const CLOSE_RE = /<\/([A-Za-z][A-Za-z0-9:_.-]*)/y;
const ATTR_NAME_RE = /[^\s/>=]+/y;
const BARE_VALUE_RE = /[^\s>]*/y;

/**
 * Reads a fragment of HTML into a tree. Tolerant of anything malformed:
 * only the bounds of `LIMITS` are refused, and they are refused loudly.
 * @returns {{tag: string, attrs: object, children: Array}} the `#root` node
 */
export function parseHtml(source) {
  if (typeof source !== 'string') throw new RichTextError(t('rtlib.notText'));
  if (source.length > LIMITS.chars) throw new RichTextError(t('rtlib.tooLarge', { max: LIMITS.chars }));

  const len = source.length;
  const lower = source.toLowerCase();
  const root = element('#root');
  const stack = [root];
  const top = () => stack[stack.length - 1];
  let i = 0;
  let nodes = 0;
  let steps = 0;
  let text = '';

  const budget = () => { if (++steps > LIMITS.steps) throw new RichTextError(t('rtlib.tooComplex')); };
  const flush = () => { if (text) { top().children.push(textNode(text)); text = ''; } };

  while (i < len) {
    budget();
    const lt = source.indexOf('<', i);
    if (lt === -1) { text += decodeEntities(source.slice(i)); break; }
    if (lt > i) text += decodeEntities(source.slice(i, lt));
    i = lt;

    if (source.startsWith('<!--', i)) {                       // comment: dropped
      const end = source.indexOf('-->', i + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }
    if (source.startsWith('<!', i) || source.startsWith('<?', i)) {   // doctype, PI: dropped
      const end = source.indexOf('>', i);
      i = end === -1 ? len : end + 1;
      continue;
    }

    if (source.startsWith('</', i)) {
      CLOSE_RE.lastIndex = i;
      const m = CLOSE_RE.exec(source);
      if (!m) { text += '<'; i += 1; continue; }               // a stray `</` is text
      const end = source.indexOf('>', CLOSE_RE.lastIndex);
      i = end === -1 ? len : end + 1;
      const name = m[1].toLowerCase();
      // The innermost matching opening wins; anything opened inside it is
      // closed with it. An end tag matching nothing is ignored.
      for (let k = stack.length - 1; k > 0; k--) {
        budget();
        if (stack[k].tag === name) { flush(); stack.length = k; break; }
      }
      continue;
    }

    OPEN_RE.lastIndex = i;
    const m = OPEN_RE.exec(source);
    if (!m) { text += '<'; i += 1; continue; }                 // `a < b`, not a tag
    const name = m[1].toLowerCase();
    let j = OPEN_RE.lastIndex;

    const attrs = Object.create(null);
    let selfClose = false;
    while (j < len) {
      budget();
      while (j < len && isSpace(source[j])) j++;
      if (j >= len) break;
      if (source[j] === '>') { j++; break; }
      if (source[j] === '/') { selfClose = true; j++; continue; }
      ATTR_NAME_RE.lastIndex = j;
      const nm = ATTR_NAME_RE.exec(source);
      if (!nm) { j++; continue; }
      j = ATTR_NAME_RE.lastIndex;
      let value = '';
      let k = j;
      while (k < len && isSpace(source[k])) k++;
      if (source[k] === '=') {
        k++;
        while (k < len && isSpace(source[k])) k++;
        const quote = source[k];
        if (quote === '"' || quote === "'") {
          const end = source.indexOf(quote, k + 1);
          value = source.slice(k + 1, end === -1 ? len : end);
          k = end === -1 ? len : end + 1;
        } else {
          BARE_VALUE_RE.lastIndex = k;
          value = BARE_VALUE_RE.exec(source)[0];
          k = BARE_VALUE_RE.lastIndex;
        }
        j = k;
      }
      const key = nm[0].toLowerCase();
      if (!(key in attrs)) attrs[key] = decodeEntities(value);
    }
    i = j;

    flush();

    if (++nodes > LIMITS.nodes) throw new RichTextError(t('rtlib.tooManyNodes', { max: LIMITS.nodes }));

    if (RAW_TEXT.has(name)) {
      // The body is code or style, never markup: read past it and drop it.
      // The element itself is kept, empty, so that the sanitiser refuses it
      // where every other refused tag is refused — and counts it there.
      const close = lower.indexOf(`</${name}`, i);
      const gt = close === -1 ? -1 : source.indexOf('>', close);
      i = gt === -1 ? len : gt + 1;
      const empty = element(name);
      empty.attrs = attrs;
      top().children.push(empty);
      continue;
    }

    // Implicit closing: `<p>a<p>b` is two paragraphs, `<li>a<li>b` two items.
    while (stack.length > 1 && CLOSED_BY[top().tag]?.has(name)) { budget(); stack.pop(); }

    const node = element(name);
    node.attrs = attrs;
    top().children.push(node);
    if (VOID.has(name) || selfClose) continue;
    if (stack.length >= LIMITS.depth) throw new RichTextError(t('rtlib.tooDeep', { max: LIMITS.depth }));
    stack.push(node);
  }
  flush();
  return root;
}

/* ------------------------------- the cleaning ------------------------------- */

/** Reads the declarations of a `style` attribute. Bounded, and never
    interpreted: only the four properties below are looked at, the rest of the
    attribute is thrown away with it. */
function styleMap(value) {
  const out = Object.create(null);
  if (typeof value !== 'string' || !value) return out;
  for (const decl of value.slice(0, 4000).split(';')) {
    const idx = decl.indexOf(':');
    if (idx === -1) continue;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    if (prop) out[prop] = decl.slice(idx + 1).trim().toLowerCase();
  }
  return out;
}

/** The alignment class an element's presentational leftovers imply. */
function alignOf(attrs) {
  const style = styleMap(attrs.style);
  const raw = style['text-align'] || String(attrs.align ?? '').toLowerCase();
  const key = raw === 'start' ? 'left' : raw === 'end' ? 'right' : raw;
  return Object.prototype.hasOwnProperty.call(ALIGN_CLASS, key) ? ALIGN_CLASS[key] : null;
}

/** Emphasis carried by an inline style rather than by a tag — which is how a
    word processor writes bold and italic. It is rebuilt as real tags. */
function decorOf(attrs) {
  const style = styleMap(attrs.style);
  const out = [];
  const weight = style['font-weight'] || '';
  if (weight === 'bold' || weight === 'bolder' || (/^\d{3}$/.test(weight) && Number(weight) >= 600)) out.push('strong');
  if (style['font-style'] === 'italic' || style['font-style'] === 'oblique') out.push('em');
  const deco = style['text-decoration'] || style['text-decoration-line'] || '';
  if (deco.includes('underline')) out.push('u');
  if (deco.includes('line-through')) out.push('s');
  return out;
}

/**
 * Validates a URL by scheme.
 * Control characters are stripped first: a browser ignores them inside a
 * scheme, so `java&#10;script:alert(1)` is a working `javascript:` URL to
 * everything but a naive filter.
 * @returns {string|null} the usable URL, or null when it must not be emitted
 */
export function safeUrl(value) {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!clean) return null;
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(clean);
  if (m) return SCHEMES.has(m[1].toLowerCase()) ? clean : null;
  return clean;                              // relative, anchor or query: harmless
}

/** The attributes an element keeps, once the whitelist has had its say. */
function keepAttrs(tag, attrs, report) {
  const out = Object.create(null);
  const allowed = ATTRS[tag];
  for (const [key, value] of Object.entries(attrs)) {
    if (allowed && allowed.has(key)) {
      if (key === 'href') {
        const url = safeUrl(value);
        if (url === null) { report.attributes++; continue; }
        out.href = url.slice(0, 2000);
        continue;
      }
      if (key === 'start' || key === 'colspan' || key === 'rowspan') {
        const n = parseInt(value, 10);
        if (!Number.isFinite(n) || n < 1 || n > 1000) { report.attributes++; continue; }
        out[key] = String(n);
        continue;
      }
      out[key] = String(value).slice(0, 2000);
    } else if (key !== 'style' && key !== 'align') {
      report.attributes++;      // style and align are consumed, not dropped
    }
  }
  return out;
}

/** Wraps `children` in `tags`, outermost first. */
const wrap = (tags, children) => tags.reduceRight((inner, tag) => {
  const node = element(tag);
  node.children = inner;
  return [node];
}, children);

/** Container tags that carry no meaning of their own: a paragraph when they
    hold a line of text, nothing at all when they hold blocks. */
const WRAPPER = new Set(['div', 'section', 'article', 'main', 'header', 'footer',
  'aside', 'nav', 'figure', 'figcaption', 'details', 'summary']);

/**
 * Applies the whitelist to a parsed tree.
 * @returns {{tree: object, report: {elements: number, attributes: number}}}
 */
export function sanitize(root) {
  const report = { elements: 0, attributes: 0 };

  const walk = (nodes, depth) => {
    if (depth > LIMITS.depth) throw new RichTextError(t('rtlib.tooDeep', { max: LIMITS.depth }));
    const out = [];
    for (const node of nodes) {
      if (isText(node)) { if (node.text) out.push(textNode(node.text)); continue; }

      const raw = node.tag;
      // `o:p`, `v:shape`, `w:sdt`: the namespaced litter of a word processor.
      if (DROP.has(raw) || raw.includes(':')) { report.elements++; continue; }

      const tag = RENAME[raw] || raw;
      // `<center>` says its alignment with its name and nothing else.
      const align = alignOf(node.attrs) || (raw === 'center' ? ALIGN_CLASS.center : null);
      const decor = decorOf(node.attrs);
      const children = walk(node.children, depth + 1);

      // `div` and `center` are the two shapes a paragraph takes when it comes
      // from somewhere else. A `div` holding blocks is only a wrapper: it goes.
      let effective = tag;
      if (WRAPPER.has(tag)) effective = children.some((c) => !isText(c) && isBlock(c.tag)) ? null : 'p';
      else if (tag === 'center') effective = 'p';
      else if (!ALLOWED.has(tag)) effective = null;   // unknown: unwrapped, its text survives

      if (effective === null) {
        report.elements++;
        out.push(...(decor.length ? wrap(decor, children) : children));
        continue;
      }

      const el = element(effective);
      el.attrs = keepAttrs(effective, node.attrs, report);
      // A link whose target was refused is no longer a link: its text stays,
      // the tag goes. Leaving an <a> with no href would be a dead button.
      if (effective === 'a' && !('href' in el.attrs)) {
        report.elements++;
        out.push(...(decor.length ? wrap(decor, children) : children));
        continue;
      }
      const declared = String(node.attrs.class ?? '').trim();
      const cls = align || (ALIGN_CLASSES.has(declared) ? declared : null);
      if (cls && isBlock(effective)) el.attrs.class = cls;
      el.children = children;
      if (raw !== effective) report.elements++;   // rewritten counts as cleaned

      // An element with nothing at all in it says nothing. A blank line is a
      // `p` holding a `br`, not an empty one — and `execCommand` leaves empty
      // paragraphs behind every time it moves a block. Table cells are the
      // exception: an empty cell is still a cell, and holds a column open.
      if (!el.children.length && !VOID.has(effective) && effective !== 'td' && effective !== 'th') {
        report.elements++;
        continue;
      }
      out.push(...(decor.length ? wrap(decor, [el]) : [el]));
    }
    return repair(out, report);
  };

  const tree = element('#root');
  tree.children = walk(root.children, 0);
  return { tree, report };
}

/** Structural repair, once children are known: a list holds items and only
    items. An orphan `li` keeps its text — it is simply no longer an item. */
function repair(nodes, report) {
  const out = [];
  for (const node of nodes) {
    if (isText(node)) { out.push(node); continue; }
    if (node.tag === 'ul' || node.tag === 'ol') {
      const items = [];
      let loose = null;
      for (const child of node.children) {
        if (!isText(child) && child.tag === 'li') { loose = null; items.push(child); continue; }
        if (isText(child) && !child.text.trim()) continue;
        if (!loose) { loose = element('li'); items.push(loose); report.elements++; }
        loose.children.push(child);
      }
      node.children = items;
      if (!items.length) { report.elements++; continue; }
    }
    out.push(node);
  }
  return out;
}

/** Parse, clean and serialise in one go — the shape almost every caller wants. */
export function cleanHtml(source, options = {}) {
  const { tree, report } = sanitize(parseHtml(source));
  return { html: serialize(tree, options), text: toText(tree), tree, report };
}

/* ------------------------------ serialisation ------------------------------ */

const escapeText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s) => escapeText(s).replace(/"/g, '&quot;');

/** Serialises a cleaned tree. Blocks get their own line, inline content
    stays inline: the output is meant to be read, and to be pasted. */
export function serialize(root, { indent = '  ', minify = false } = {}) {
  const lines = [];

  const open = (node) => {
    let out = `<${node.tag}`;
    for (const [k, v] of Object.entries(node.attrs)) out += ` ${k}="${escapeAttr(String(v))}"`;
    return `${out}>`;
  };

  const inline = (nodes, depth) => {
    if (depth > LIMITS.depth) throw new RichTextError(t('rtlib.tooDeep', { max: LIMITS.depth }));
    let out = '';
    for (const node of nodes) {
      if (isText(node)) { out += escapeText(node.text); continue; }
      out += open(node);
      if (VOID.has(node.tag)) continue;
      out += `${inline(node.children, depth + 1)}</${node.tag}>`;
    }
    return out;
  };

  const block = (nodes, depth) => {
    if (depth > LIMITS.depth) throw new RichTextError(t('rtlib.tooDeep', { max: LIMITS.depth }));
    const pad = minify ? '' : indent.repeat(depth);
    // Inline siblings are gathered into a single line: one line per tag would
    // insert whitespace where the document had none, and change what it says.
    let run = [];
    const flushRun = () => {
      if (!run.length) return;
      const line = inline(run, depth);
      const kept = minify ? line : line.trim();
      if (kept) lines.push(pad + kept);
      run = [];
    };

    for (const node of nodes) {
      if (isText(node) || !isBlock(node.tag)) { run.push(node); continue; }
      flushRun();
      const hasBlocks = node.children.some((c) => !isText(c) && isBlock(c.tag));
      if (VOID.has(node.tag)) { lines.push(pad + open(node)); continue; }
      if (!hasBlocks || node.tag === 'pre') {
        lines.push(`${pad}${open(node)}${inline(node.children, depth)}</${node.tag}>`);
        continue;
      }
      lines.push(pad + open(node));
      block(node.children, depth + 1);
      lines.push(`${pad}</${node.tag}>`);
    }
    flushRun();
  };

  block(root.children, 0);
  return minify ? lines.join('') : lines.join('\n');
}

/** The plain text of a cleaned tree: what the reader would have, unformatted.
    Paragraph-level blocks are separated by a blank line, list items and rows
    by a single one, and cells of a row by a tabulation. */
const PARAGRAPH = new Set(['p', 'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'dl', 'table', 'thead', 'tbody', 'tfoot']);
const LINE = new Set(['li', 'dt', 'dd', 'tr']);

export function toText(root) {
  const out = [];
  const walk = (nodes, depth) => {
    if (depth > LIMITS.depth) return;
    for (const node of nodes) {
      if (isText(node)) { out.push(node.text); continue; }
      if (node.tag === 'br') { out.push('\n'); continue; }
      if (node.tag === 'hr') { out.push('\n\n'); continue; }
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
    .replace(/[^\S\n\t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\t\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Counts, for the status line. */
export function stats(root) {
  let elements = 0;
  let links = 0;
  const walk = (nodes, depth) => {
    if (depth > LIMITS.depth) return;
    for (const node of nodes) {
      if (isText(node)) continue;
      elements++;
      if (node.tag === 'a') links++;
      walk(node.children, depth + 1);
    }
  };
  walk(root.children, 0);
  const text = toText(root);
  return { elements, links, characters: text.length, words: text ? text.split(/\s+/).filter(Boolean).length : 0 };
}

/* --------------------------------- the DOM --------------------------------- */

/**
 * Builds real nodes from a cleaned tree, with `createElement` and
 * `textContent` only. This is what keeps the editor off `innerHTML`: nothing
 * that came from outside is ever handed to an HTML sink.
 * @param {object} root a tree that has been through `sanitize`
 * @param {Document} doc the document the nodes belong to
 */
export function toDom(root, doc) {
  const frag = doc.createDocumentFragment();
  const build = (nodes, parent, depth) => {
    if (depth > LIMITS.depth) return;
    for (const node of nodes) {
      if (isText(node)) { parent.appendChild(doc.createTextNode(node.text)); continue; }
      if (!ALLOWED.has(node.tag)) continue;            // belt and braces: only the whitelist
      const el = doc.createElement(node.tag);
      for (const [k, v] of Object.entries(node.attrs)) {
        if (k === 'href') {
          const url = safeUrl(v);
          if (url === null) continue;
          el.setAttribute('href', url);
          el.setAttribute('rel', 'noopener noreferrer nofollow');
        } else if (k === 'class') {
          if (ALIGN_CLASSES.has(v)) el.setAttribute('class', v);
        } else {
          el.setAttribute(k, String(v));
        }
      }
      build(node.children, el, depth + 1);
      parent.appendChild(el);
    }
  };
  build(root.children, frag, 0);
  return frag;
}
