/* HTML → Markdown: a converter, and nothing else.

   The reading half is not written here. `richtext.js` already holds a
   tolerant HTML tokeniser that runs under Node, bounds what it accepts and
   never touches the DOM — three properties this tool needs and that
   `DOMParser` gives only the first of. The document is therefore parsed into
   a plain tree of `{tag, attrs, children}` and `{text}` objects: nothing is
   executed, nothing is fetched, and nothing is ever inserted into the page.
   The markup pasted by the user reaches the browser as one string, through
   `textContent`, in a `<textarea>`.

   What this file guarantees, and what `test/html-markdown.test.js` pins down:
   - `script`, `style`, `iframe`, `object`, `embed`, `svg`, `canvas`, media and
     form controls are dropped with their whole subtree, never unwrapped —
     a `<script>` body must not become a paragraph;
   - every attribute is dropped except the handful each tag needs, so `on*`
     handlers cannot survive, not even inside kept HTML;
   - `href` and `src` go through `safeUrl`: `javascript:`, `data:`,
     `vbscript:` and anything outside the scheme whitelist are refused, and
     the element degrades to its text;
   - the walk is bounded — depth, node count and step count — and so is what
     it *writes*: a table's emitted area is refused before a cell is rendered,
     because a rectangle is wider than the cells a paste actually holds. A
     hostile document is refused with a message, never by freezing the tab;
   - the tree is built on null-prototype objects by the parser, so `__proto__`
     as a tag or attribute name is a key and never a setter.

   `keepHtml` is the one place raw markup is emitted. It is a whitelist of
   tags and, per tag, a whitelist of attributes, with the same URL check: the
   option widens what Markdown can express, never what may be written. */

import { parseHtml, isText, safeUrl, LIMITS as PARSE_LIMITS } from './richtext.js';
import { t } from '../i18n.js';

export const LIMITS = {
  chars: PARSE_LIMITS.chars,   // the parser's own ceiling, restated for callers
  depth: 64,                   // element nesting the walk will follow
  steps: 2_000_000,            // walk iterations, the last-resort guard
  cells: 20_000,               // cells a single table may hold
};

export class MarkdownError extends Error {
  constructor(message) { super(message); this.name = 'MarkdownError'; }
}

/* ------------------------------ tables of tags ------------------------------ */

/** Removed with their subtree: their content is not prose. Whatever a
    `<script>` or a `<style>` holds, it is never text to be converted. */
const DROP = new Set([
  'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet',
  'link', 'meta', 'base', 'title', 'head', 'noscript', 'template',
  'svg', 'math', 'canvas', 'audio', 'video', 'source', 'track', 'picture',
  'map', 'area', 'portal', 'dialog', 'slot', 'noembed', 'noframes',
  'form', 'input', 'button', 'select', 'option', 'optgroup', 'textarea',
  'label', 'fieldset', 'legend', 'output', 'progress', 'meter', 'datalist',
  'xml', 'colgroup', 'col',
]);

/** Presentational or redundant, rewritten to the tag that says the same thing.
    This is most of what "cleaning a word-processor paste" means in practice. */
const RENAME = {
  __proto__: null,
  b: 'strong', i: 'em', strike: 'del', s: 'del',
  tt: 'code', samp: 'code', var: 'code', kbd: 'code',
  center: 'p', address: 'p', big: 'span', font: 'span', acronym: 'abbr',
};

/** Containers with no meaning of their own: unwrapped, their children stay. */
const UNWRAP = new Set([
  '#root', 'html', 'body', 'div', 'section', 'article', 'main', 'header',
  'footer', 'aside', 'nav', 'figure', 'figcaption', 'span', 'small',
  'details', 'summary', 'hgroup', 'search',
]);

const BLOCK = new Set([
  'p', 'hr', 'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'tr', 'td', 'th',
]);

/** Tags Markdown cannot express, kept as HTML when the option asks for it and
    reduced to their content otherwise. `u` and `mark` have no Markdown; `sub`
    and `sup` neither; `abbr` loses its title either way but keeps its word. */
const KEEP_INLINE = new Set([
  'sub', 'sup', 'u', 'mark', 'ins', 'abbr', 'time', 'q', 'cite', 'dfn', 'bdo',
  'ruby', 'rt', 'rp',
]);

/** Attributes that may reach a kept HTML tag, per tag. Everything else goes —
    `style`, `class`, `on*` and the whole namespaced litter included. */
const RAW_ATTRS = {
  __proto__: null,
  a: ['href', 'title'],
  img: ['src', 'alt', 'title'],
  td: ['colspan', 'rowspan', 'align'],
  th: ['colspan', 'rowspan', 'align', 'scope'],
  ol: ['start'],
  time: ['datetime'],
  abbr: ['title'],
  q: ['cite'],
  blockquote: ['cite'],
  bdo: ['dir'],
};

/** Tags a kept-HTML fragment may carry. Anything else is unwrapped. */
const RAW_OK = new Set([
  'p', 'br', 'hr', 'strong', 'em', 'del', 'code', 'pre', 'a', 'img',
  'sub', 'sup', 'u', 'mark', 'ins', 'abbr', 'time', 'q', 'cite', 'dfn', 'bdo',
  'ruby', 'rt', 'rp', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'blockquote',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
]);

const RAW_VOID = new Set(['br', 'hr', 'img']);
const ALIGNS = new Set(['left', 'center', 'right', 'justify']);
const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const SECTIONING = new Set(['thead', 'tbody', 'tfoot']);

/* --------------------------------- escaping --------------------------------- */

/** Characters that would otherwise start a Markdown construct mid-line. `<`
    and `&` are escaped only where they could be read as markup or as an
    entity: escaping them everywhere would make ordinary prose unreadable. */
function escapeInline(s) {
  return s
    .replace(/([\\`*_[\]])/g, '\\$1')
    .replace(/<(?=[A-Za-z/!?])/g, '\\<')
    .replace(/&(?=#?[A-Za-z0-9]{1,32};)/g, '\\&');
}

/** The same, for what only bites at the start of a line: a `#` is a heading,
    a `-` a list item, a `>` a quote, a `1.` an ordered item. */
function escapeLineStarts(text) {
  return text.split('\n').map((line) => line
    .replace(/^(\s{0,3})(#{1,6})(\s|$)/, '$1\\$2$3')
    .replace(/^(\s{0,3})([-+])(\s)/, '$1\\$2$3')
    .replace(/^(\s{0,3})(>)/, '$1\\$2')
    .replace(/^(\s{0,3})(\d{1,9})([.)])(\s)/, '$1$2\\$3$4')
    .replace(/^(\s{0,3})(={2,}|-{2,}|_{3,})\s*$/, '$1\\$2'))
    .join('\n');
}

const escapeHtmlText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeHtmlAttr = (s) => escapeHtmlText(s).replace(/"/g, '&quot;');

/** A URL inside a Markdown target. Spaces and parentheses would close the
    target early, so those go inside angle brackets. */
function mdUrl(url) {
  if (!/[\s()<>]/.test(url)) return url;
  return `<${url.replace(/</g, '%3C').replace(/>/g, '%3E')}>`;
}

/** Wraps with an emphasis marker, keeping the surrounding spaces outside:
    `* a *` is not emphasis, `*a*` is. */
function wrapEmphasis(inner, marker) {
  const m = /^([ \t\n]*)([\s\S]*?)([ \t\n]*)$/.exec(inner);
  if (!m || !m[2]) return inner ? ' ' : '';
  return `${m[1]}${marker}${m[2]}${marker}${m[3]}`;
}

/** A backtick run long enough to hold the content, per CommonMark. */
function fenceFor(code, min = 1) {
  let longest = 0;
  for (const run of code.match(/`+/g) || []) longest = Math.max(longest, run.length);
  return '`'.repeat(Math.max(min, longest + 1));
}

/* --------------------------------- the walk --------------------------------- */

const attr = (node, name) => {
  const v = node.attrs[name];
  return typeof v === 'string' ? v : '';
};

/** The declared language of a code block: `language-js`, `lang-js`, `js`, or
    the `data-lang` a few editors write instead. Letters and digits only, so
    the fence info string can never carry a newline or a backtick. */
function codeLanguage(node, inner) {
  for (const el of [inner, node]) {
    if (!el) continue;
    const raw = `${attr(el, 'class')} ${attr(el, 'data-lang')}`;
    for (const token of raw.split(/[\s;]+/)) {
      const m = /^(?:language-|lang-|brush:)?([A-Za-z][A-Za-z0-9+#._-]{0,29})$/.exec(token);
      if (m && !/^(?:highlight|hljs|prettyprint|prism|code|pre|notranslate|linenums)$/i.test(m[1])) return m[1];
    }
  }
  return '';
}

/** The text of a subtree, entities already decoded by the parser, whitespace
    untouched. This is what a `<pre>` holds. */
function rawText(node, ctx) {
  let out = '';
  const stack = [node];
  while (stack.length) {
    ctx.budget();
    const cur = stack.pop();
    if (isText(cur)) { out += cur.text; continue; }
    if (DROP.has(cur.tag)) continue;
    if (cur.tag === 'br') { out += '\n'; continue; }
    for (let i = cur.children.length - 1; i >= 0; i--) stack.push(cur.children[i]);
  }
  return out;
}

/** Serialises a subtree as HTML, through the tag and attribute whitelists.
    This is the only place raw markup leaves the converter. */
function rawHtml(nodes, ctx, depth) {
  if (depth > LIMITS.depth) throw new MarkdownError(t('mdlib.tooDeep', { max: LIMITS.depth }));
  let out = '';
  for (const node of nodes) {
    ctx.budget();
    if (isText(node)) { out += escapeHtmlText(node.text); continue; }
    const tag = RENAME[node.tag] || node.tag;
    if (DROP.has(tag) || node.tag.includes(':')) { ctx.report.dropped++; continue; }
    if (!RAW_OK.has(tag)) { ctx.report.unwrapped++; out += rawHtml(node.children, ctx, depth + 1); continue; }

    const allowed = RAW_ATTRS[tag] || [];
    let open = `<${tag}`;
    for (const name of allowed) {
      const value = attr(node, name);
      if (!value) continue;
      let kept = null;
      if (name === 'href' || name === 'src' || name === 'cite') kept = safeUrl(value);
      else if (name === 'colspan' || name === 'rowspan' || name === 'start') kept = /^\d{1,4}$/.test(value) ? value : null;
      else if (name === 'align') kept = ALIGNS.has(value.toLowerCase()) ? value.toLowerCase() : null;
      else if (name === 'scope') kept = /^(row|col|rowgroup|colgroup)$/i.test(value) ? value.toLowerCase() : null;
      else if (name === 'dir') kept = /^(ltr|rtl|auto)$/i.test(value) ? value.toLowerCase() : null;
      else kept = value.slice(0, 1024).replace(/[\u0000-\u001F\u007F]/g, " ");
      if (kept === null) { ctx.report.refused++; continue; }
      open += ` ${name}="${escapeHtmlAttr(kept)}"`;
    }
    // Every attribute not named above is gone, `on*` first among them.
    for (const name of Object.keys(node.attrs)) if (!allowed.includes(name)) ctx.report.attributes++;

    if (RAW_VOID.has(tag)) { out += `${open}>`; continue; }
    out += `${open}>${rawHtml(node.children, ctx, depth + 1)}</${tag}>`;
  }
  return out;
}

/** Inline conversion. Returns a single line of Markdown, `<br>` excepted. */
function inline(nodes, ctx, depth) {
  if (depth > LIMITS.depth) throw new MarkdownError(t('mdlib.tooDeep', { max: LIMITS.depth }));
  let out = '';
  for (const node of nodes) {
    ctx.budget();
    if (isText(node)) {
      // The escape of `|` comes after the others, or the backslash it adds
      // would itself be escaped a second time.
      const text = escapeInline(node.text.replace(/[ \t\r\n\f]+/g, ' '));
      out += ctx.cell ? text.replace(/\|/g, '\\|') : text;
      continue;
    }

    const tag = RENAME[node.tag] || node.tag;
    if (DROP.has(tag) || node.tag.includes(':')) { ctx.report.dropped++; continue; }

    switch (tag) {
      case 'br':
        ctx.report.breaks++;
        out += ctx.cell ? (ctx.opts.keepHtml ? '<br>' : ' ') : '  \n';
        continue;
      case 'strong': out += wrapEmphasis(inline(node.children, ctx, depth + 1), '**'); continue;
      case 'em': out += wrapEmphasis(inline(node.children, ctx, depth + 1), '*'); continue;
      case 'del': out += wrapEmphasis(inline(node.children, ctx, depth + 1), '~~'); continue;
      case 'code': {
        let code = rawText(node, ctx).replace(/\r?\n/g, ' ');
        if (!code) continue;
        if (ctx.cell) code = code.replace(/\|/g, '\\|');
        const fence = fenceFor(code);
        const pad = code.startsWith('`') || code.endsWith('`') || /^\s|\s$/.test(code) ? ' ' : '';
        out += `${fence}${pad}${code}${pad}${fence}`;
        continue;
      }
      case 'a': {
        const body = inline(node.children, ctx, depth + 1);
        const raw = attr(node, 'href');
        const href = safeUrl(raw);
        if (!href) { if (raw) ctx.report.refused++; out += body; continue; }
        const title = attr(node, 'title').replace(/["\n\r]/g, ' ').trim();
        ctx.report.links++;
        out += `[${body || escapeInline(href)}](${mdUrl(href)}${title ? ` "${title}"` : ''})`;
        continue;
      }
      case 'img': {
        const raw = attr(node, 'src');
        const src = safeUrl(raw);
        const alt = attr(node, 'alt').replace(/[\r\n]+/g, ' ').replace(/([[\]\\])/g, '\\$1');
        if (!src) { if (raw) ctx.report.refused++; out += alt; continue; }
        const title = attr(node, 'title').replace(/["\n\r]/g, ' ').trim();
        ctx.report.images++;
        out += `![${alt}](${mdUrl(src)}${title ? ` "${title}"` : ''})`;
        continue;
      }
      default: break;
    }

    if (KEEP_INLINE.has(tag)) {
      if (ctx.opts.keepHtml) { ctx.report.kept++; out += rawHtml([node], ctx, depth + 1); continue; }
      ctx.report.unwrapped++;
      out += inline(node.children, ctx, depth + 1);
      continue;
    }

    // A block met where inline was expected: its text survives, its shape does
    // not. This is what a `<div>` inside a `<td>` amounts to.
    if (!UNWRAP.has(tag)) ctx.report.unwrapped++;
    out += inline(node.children, ctx, depth + 1);
  }
  return out;
}

/* ---------------------------------- tables ---------------------------------- */

const isElement = (node, tag) => !isText(node) && node.tag === tag;

/** The rows of a table, `thead`/`tbody`/`tfoot` flattened away. `head` says
    the row came from a `thead`, which GFM needs and `th` does not always say. */
function tableRows(node, ctx) {
  const rows = [];
  const visit = (children, depth, head) => {
    if (depth > LIMITS.depth) throw new MarkdownError(t('mdlib.tooDeep', { max: LIMITS.depth }));
    for (const child of children) {
      ctx.budget();
      if (isText(child) || DROP.has(child.tag)) continue;
      if (child.tag === 'tr') { rows.push({ row: child, head }); continue; }
      if (SECTIONING.has(child.tag)) visit(child.children, depth + 1, head || child.tag === 'thead');
    }
  };
  visit(node.children, 0, false);
  return rows;
}

const cellsOf = (row) => row.children.filter((c) => isElement(c, 'td') || isElement(c, 'th'));

/** A table Markdown can hold: no spanned cell, and no block inside a cell.
    Anything else is either kept as HTML or flattened, per the option. */
function simpleTable(rows, ctx) {
  let cells = 0;
  for (const { row } of rows) {
    for (const cell of cellsOf(row)) {
      if (++cells > LIMITS.cells) throw new MarkdownError(t('mdlib.tooManyCells', { max: LIMITS.cells }));
      for (const name of ['colspan', 'rowspan']) {
        const span = attr(cell, name);
        if (span && span.trim() !== '1' && span.trim() !== '') return false;
      }
      const stack = [...cell.children];
      let seen = 0;
      while (stack.length) {
        ctx.budget();
        if (++seen > 500) return false;
        const n = stack.pop();
        if (isText(n)) continue;
        const tag = RENAME[n.tag] || n.tag;
        if (BLOCK.has(tag) && tag !== 'p') return false;
        for (const c of n.children) stack.push(c);
      }
    }
  }
  return true;
}

function alignOf(cell) {
  const declared = attr(cell, 'align').toLowerCase();
  if (ALIGNS.has(declared)) return declared;
  const m = /text-align\s*:\s*(left|center|right|justify)/i.exec(attr(cell, 'style'));
  return m ? m[1].toLowerCase() : '';
}

function renderTable(node, ctx, depth) {
  const rows = tableRows(node, ctx);
  if (!rows.length) return '';

  if (!simpleTable(rows, ctx)) {
    if (ctx.opts.keepHtml) { ctx.report.kept++; return rawHtml([node], ctx, depth); }
    ctx.report.flattened++;
  }

  // A Markdown table is a rectangle: every row emits as many cells as the
  // widest one. Bounding the *source* cells is therefore not enough — a
  // thousand empty rows beside a thousand-cell row are a million cells to
  // write, from a paste of a few kilobytes. The emitted area is what has to
  // be refused, and it is refused before a single cell is rendered.
  let width = 0;
  for (const { row } of rows) width = Math.max(width, cellsOf(row).length);
  if (!width) return '';
  if (rows.length * width > LIMITS.cells) throw new MarkdownError(t('mdlib.tooManyCells', { max: LIMITS.cells }));

  const grid = rows.map(({ row, head }) => ({
    head: head || cellsOf(row).some((c) => c.tag === 'th'),
    cells: cellsOf(row).map((cell) => ({
      text: inline(cell.children, { ...ctx, cell: true }, depth + 1).replace(/\s+/g, ' ').trim(),
      align: alignOf(cell),
    })),
  }));

  // GFM has no table without a header row. When the source has none, an empty
  // one is written rather than losing the first row of data.
  const header = grid[0].head ? grid.shift().cells : [];
  const aligns = [];
  for (let i = 0; i < width; i++) {
    aligns.push((header[i] && header[i].align) || (grid[0] && grid[0].cells[i] && grid[0].cells[i].align) || '');
  }

  const line = (cells) => `| ${Array.from({ length: width }, (_, i) => (cells[i] ? cells[i].text : '')).join(' | ')} |`;
  const bar = (a) => (a === 'center' ? ':---:' : a === 'right' ? '---:' : a === 'left' ? ':---' : '---');

  ctx.report.tables++;
  return [line(header), `| ${aligns.map(bar).join(' | ')} |`, ...grid.map((r) => line(r.cells))].join('\n');
}

/* ---------------------------------- blocks ---------------------------------- */

const isListBlock = (s) => /^\s*(?:[-*+] |\d{1,9}[.)] )/.test(s);

/** Joins a run of blocks: a blank line between them, except around a list
    inside an item, which stays glued to the line it belongs to. */
function joinBlocks(list, tight = false) {
  let out = '';
  for (let i = 0; i < list.length; i++) {
    if (i) out += tight && (isListBlock(list[i]) || isListBlock(list[i - 1])) ? '\n' : '\n\n';
    out += list[i];
  }
  return out;
}

function renderList(node, ctx, depth) {
  const ordered = node.tag === 'ol';
  const start = /^\d{1,9}$/.test(attr(node, 'start').trim()) ? Number(attr(node, 'start')) : 1;
  const items = node.children.filter((c) => isElement(c, 'li'));
  // A list whose items the source forgot to open still holds text: what is
  // there becomes one item rather than nothing at all.
  const all = items.length ? items : [{ tag: 'li', attrs: Object.create(null), children: node.children }];

  const out = [];
  all.forEach((li, i) => {
    ctx.budget();
    const marker = ordered ? `${start + i}. ` : `${ctx.opts.bullet} `;
    const body = joinBlocks(blocks(li.children, ctx, depth + 1), true);
    if (!body && !items.length) return;
    const pad = ' '.repeat(marker.length);
    out.push(marker + body.split('\n').map((l, k) => (k ? (l ? pad + l : '') : l)).join('\n'));
  });
  if (!out.length) return '';
  ctx.report.lists++;
  return out.join('\n');
}

const hasBlockChild = (node) => node.children.some((c) => !isText(c)
  && (BLOCK.has(RENAME[c.tag] || c.tag) || HEADINGS.has(RENAME[c.tag] || c.tag) || UNWRAP.has(c.tag)));

/** Converts a sequence of nodes at block level into a list of blocks. */
function blocks(nodes, ctx, depth) {
  if (depth > LIMITS.depth) throw new MarkdownError(t('mdlib.tooDeep', { max: LIMITS.depth }));
  const out = [];
  let loose = [];                            // inline run not yet in a paragraph

  const flush = () => {
    // Trailing whitespace before a newline is noise, except the two spaces a
    // `<br>` left behind: those are the hard line break itself.
    const run = loose.join('').replace(/[ \t]*\n/g, (m) => (m.length > 2 ? '  \n' : '\n'));
    const text = escapeLineStarts(run.trim());
    if (text) out.push(text);
    loose = [];
  };

  for (const node of nodes) {
    ctx.budget();
    if (isText(node)) { loose.push(inline([node], ctx, depth)); continue; }

    const tag = RENAME[node.tag] || node.tag;
    if (DROP.has(tag) || node.tag.includes(':')) { ctx.report.dropped++; continue; }

    if (UNWRAP.has(tag) || SECTIONING.has(tag)) {
      // A wrapper holding blocks is only a wrapper; holding text alone, it is
      // a paragraph in disguise and its text joins the run being gathered.
      if (tag !== '#root') ctx.report.unwrapped++;
      if (hasBlockChild(node)) { flush(); out.push(...blocks(node.children, ctx, depth + 1)); }
      else loose.push(inline(node.children, ctx, depth + 1));
      continue;
    }

    if (!BLOCK.has(tag) && !HEADINGS.has(tag)) { loose.push(inline([node], ctx, depth)); continue; }
    flush();

    if (HEADINGS.has(tag)) {
      const text = inline(node.children, ctx, depth + 1).replace(/\s+/g, ' ').trim();
      if (text) { out.push(`${'#'.repeat(Number(tag[1]))} ${text}`); ctx.report.headings++; }
      continue;
    }

    switch (tag) {
      case 'hr': out.push('---'); continue;
      case 'p': case 'dd': case 'li': case 'td': case 'th': case 'tr': {
        // A stray item or cell, met outside its list or its table, keeps its
        // words; only its shape is lost.
        out.push(...blocks(node.children, ctx, depth + 1));
        continue;
      }
      case 'dt': {
        const inner = blocks(node.children, ctx, depth + 1);
        if (inner.length) out.push(`**${inner.join(' ').replace(/\n+/g, ' ')}**`);
        continue;
      }
      case 'blockquote': {
        const inner = joinBlocks(blocks(node.children, ctx, depth + 1));
        if (!inner) continue;
        ctx.report.quotes++;
        out.push(inner.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n'));
        continue;
      }
      case 'pre': {
        const inner = node.children.find((c) => isElement(c, 'code'));
        const code = rawText(node, ctx).replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
        if (!code) continue;
        const fence = fenceFor(code, 3);
        ctx.report.code++;
        out.push(`${fence}${codeLanguage(node, inner)}\n${code}\n${fence}`);
        continue;
      }
      case 'ul': case 'ol': {
        const list = renderList(node, ctx, depth);
        if (list) out.push(list);
        continue;
      }
      case 'table': {
        const table = renderTable(node, ctx, depth);
        if (table) out.push(table);
        continue;
      }
      default: {           // dl, and anything else block-shaped: unwrapped
        out.push(...blocks(node.children, ctx, depth + 1));
        continue;
      }
    }
  }
  flush();
  return out;
}

/* -------------------------------- entry point -------------------------------- */

const DEFAULTS = { keepHtml: false, bullet: '-' };
export const BULLETS = ['-', '*', '+'];

/**
 * Converts an HTML document to Markdown. The source is considered hostile:
 * it is parsed, never executed, and the walk is bounded in depth and steps.
 * @param {string} source the markup to convert
 * @param {{keepHtml?: boolean, bullet?: string}} [options]
 * @returns {{markdown: string, report: object}}
 */
export function convert(source, options = {}) {
  if (typeof source !== 'string') throw new MarkdownError(t('mdlib.notText'));
  const opts = { ...DEFAULTS, ...options };
  if (!BULLETS.includes(opts.bullet)) opts.bullet = '-';

  const report = {
    dropped: 0, unwrapped: 0, attributes: 0, refused: 0, kept: 0, flattened: 0,
    links: 0, images: 0, headings: 0, lists: 0, tables: 0, code: 0, quotes: 0, breaks: 0,
  };
  let steps = 0;
  const ctx = {
    opts,
    report,
    cell: false,
    budget() { if (++steps > LIMITS.steps) throw new MarkdownError(t('mdlib.tooComplex')); },
  };

  const markdown = joinBlocks(blocks(parseHtml(source).children, ctx, 0))
    // A trailing pair of spaces is a hard line break and stays; any other
    // trailing whitespace is noise the source left behind.
    .replace(/[ \t]+$/gm, (run) => (run === '  ' ? run : ''))
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { markdown: markdown ? `${markdown}\n` : '', report };
}

/** The shape most callers want: the Markdown alone. */
export const htmlToMarkdown = (source, options) => convert(source, options).markdown;
