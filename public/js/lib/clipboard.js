/* Pure logic of the clipboard inspector.

   The clipboard is not a string, it is a small table: one entry per MIME
   type, all of them claiming to be the same content. Copying a paragraph
   from a word processor typically fills `text/plain`, `text/html` and, on
   some systems, an image and two proprietary flavours. Whoever pastes picks
   a row; nobody ever sees the table.

   The tool module is the part that needs a browser — the `paste` event, the
   permission prompt, `ClipboardItem`, a blob URL. What lives here is what a
   test can pin down: how a MIME type coming from another operating system is
   made safe, what an entry is called once downloaded, which flavour is text
   and which is bytes, and what a « clean » write actually contains.

   Everything crossing this boundary is hostile by construction. A MIME type
   is written by the application that copied, a file name by a file manager:
   none of it is trusted, all of it is bounded in length, range and count.
   And nothing here keeps a copy of anything — the clipboard may well hold
   the password a manager pasted thirty seconds ago. */

import { parseHtml, toText } from './richtext.js';
import { dumpText } from './hexdump.js';

/* --------------------------------- Limits --------------------------------- */

/** At most this many representations are shown. A clipboard with more is a
    clipboard doing something strange; the extra rows are dropped, not hidden. */
export const MAX_ENTRIES = 64;

/** Bytes kept in memory per representation. Beyond that the entry is listed
    with its size but not previewed: the page is not a file viewer. */
export const MAX_BYTES = 8 * 1024 * 1024;

/** Characters of a text preview actually put in the DOM. */
export const MAX_TEXT_CHARS = 200_000;

/** Bytes of a binary preview turned into a hex dump. */
export const MAX_HEX_BYTES = 4096;

/** Length cap on a MIME type before it is even looked at. */
export const MAX_TYPE_LEN = 255;

/* ---------------------------------- Types --------------------------------- */

/* RFC 2045 tokens, minus the characters no sane subtype uses. Anything else
   — a slash inside the subtype, a NUL, a newline, a path segment — makes the
   type unusable and it falls back to the generic binary one. */
const TOKEN = /^[a-z0-9][a-z0-9!#$&^_.+-]*$/;

export const FALLBACK_TYPE = 'application/octet-stream';

/** A MIME type made safe: lowercased, parameters (`; charset=…`) dropped,
    validated as `type/subtype`. Anything unusable becomes the binary type
    rather than reaching a file name, a `ClipboardItem` or an `<img src>`. */
export function normalizeType(raw) {
  const s = typeof raw === 'string' ? raw : '';
  if (!s || s.length > MAX_TYPE_LEN) return FALLBACK_TYPE;
  const head = s.split(';')[0].trim().toLowerCase();
  const parts = head.split('/');
  if (parts.length !== 2) return FALLBACK_TYPE;
  const [type, sub] = parts;
  if (!TOKEN.test(type) || !TOKEN.test(sub)) return FALLBACK_TYPE;
  return `${type}/${sub}`;
}

/** The `charset=` parameter of a type, when it declares one. Informative
    only: decoding is always attempted as UTF-8, which is what the clipboard
    of every browser actually carries. */
export function charsetOf(raw) {
  const m = /;\s*charset\s*=\s*"?([a-z0-9_.:+-]+)"?/i.exec(typeof raw === 'string' ? raw : '');
  const value = m ? m[1].toLowerCase() : '';
  return value.length <= 40 ? value : '';
}

const TEXTUAL = new Set([
  'application/json', 'application/xml', 'application/xhtml+xml',
  'application/javascript', 'application/ecmascript', 'application/sql',
  'application/x-sh', 'application/rtf', 'image/svg+xml',
]);

/** Which of the four previews an entry deserves. */
export function kindOf(raw) {
  const type = normalizeType(raw);
  if (type === 'text/html') return 'html';
  if (type === 'image/svg+xml') return 'text';          // markup: read as source, never rendered
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('text/')) return 'text';
  if (TEXTUAL.has(type)) return 'text';
  if (type.endsWith('+json') || type.endsWith('+xml')) return 'text';
  return 'binary';
}

const EXTENSIONS = new Map([
  ['text/plain', 'txt'], ['text/html', 'html'], ['text/rtf', 'rtf'],
  ['application/rtf', 'rtf'], ['text/css', 'css'], ['text/csv', 'csv'],
  ['text/markdown', 'md'], ['text/uri-list', 'uri'], ['text/xml', 'xml'],
  ['application/json', 'json'], ['application/xml', 'xml'],
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/gif', 'gif'],
  ['image/webp', 'webp'], ['image/svg+xml', 'svg'], ['image/bmp', 'bmp'],
  ['image/tiff', 'tif'], ['application/pdf', 'pdf'],
]);

/** A file extension for a type. Unknown but textual types get `.txt`,
    everything else `.bin`: an extension is a convenience, never a claim. */
export function extensionFor(raw) {
  const type = normalizeType(raw);
  const known = EXTENSIONS.get(type);
  if (known) return known;
  if (type.endsWith('+json')) return 'json';
  if (type.endsWith('+xml')) return 'xml';
  return kindOf(type) === 'binary' ? 'bin' : 'txt';
}

/** `2026-08-31T12:04` → `20260831-1204`, the stamp of a download name. */
export function stamp(date = new Date()) {
  const d = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date(0);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getFullYear(), 4)}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

/** The name a representation is downloaded under. Built from the normalised
    type, so no separator, no dot segment and no control character coming
    from another operating system can ever reach it. */
export function fileNameFor(raw, date = new Date()) {
  const type = normalizeType(raw);
  const slug = type.replace('/', '-').replace(/[^a-z0-9+.-]/g, '-').replace(/\.+/g, '.');
  return `clipboard-${stamp(date)}-${slug}.${extensionFor(type)}`;
}

/** A file name written by a file manager, made safe for a download: no path
    separator, no control character, no dot-only name, and bounded. */
export function safeFileName(raw, fallback = 'clipboard-file') {
  const s = typeof raw === 'string' ? raw : '';
  const cleaned = s
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]/g, '-')
    .trim();
  if (!cleaned || /^\.+$/.test(cleaned)) return fallback;
  return cleaned.slice(0, 120);
}

/* --------------------------------- Ordering -------------------------------- */

/* Plain text first because it is what most people believe they copied, HTML
   second because it is the interesting one, images next, the rest by name. */
const RANK = new Map([['text/plain', 0], ['text/html', 1]]);

const rank = (type) => {
  if (RANK.has(type)) return RANK.get(type);
  const kind = kindOf(type);
  if (kind === 'image') return 2;
  if (kind === 'binary') return 4;
  return 3;
};

/** Entries sorted for display, deduplicated by normalised type, capped. */
export function sortEntries(entries) {
  const seen = new Set();
  const out = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry !== 'object') continue;
    const type = normalizeType(entry.type);
    if (seen.has(type)) continue;
    seen.add(type);
    out.push({ ...entry, type, kind: kindOf(type) });
    if (out.length >= MAX_ENTRIES) break;
  }
  return out.sort((a, b) => rank(a.type) - rank(b.type) || a.type.localeCompare(b.type));
}

/* --------------------------------- Previews -------------------------------- */

/** Bytes decoded as UTF-8, replacement characters and all: a representation
    that is not really text still deserves to be shown as what it claims. */
export function decodeText(bytes) {
  if (typeof bytes === 'string') return bytes;
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  return new TextDecoder('utf-8').decode(view);
}

/** A text preview: what goes in the DOM, and whether anything was left out. */
export function clampText(text, max = MAX_TEXT_CHARS) {
  const s = typeof text === 'string' ? text : String(text ?? '');
  const limit = Number.isInteger(max) && max > 0 ? max : MAX_TEXT_CHARS;
  return s.length <= limit
    ? { text: s, truncated: false, shown: s.length, total: s.length }
    : { text: s.slice(0, limit), truncated: true, shown: limit, total: s.length };
}

/** A hex dump of the head of a representation. */
export function hexPreview(bytes, max = MAX_HEX_BYTES) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  const limit = Number.isInteger(max) && max > 0 ? max : MAX_HEX_BYTES;
  const head = view.subarray(0, limit);
  return {
    text: dumpText(head, { columns: 16 }),
    truncated: view.length > head.length,
    shown: head.length,
    total: view.length,
  };
}

/** Whether a representation is small enough to be previewed at all. */
export const previewable = (size, max = MAX_BYTES) =>
  Number.isFinite(size) && size >= 0 && size <= (Number.isFinite(max) ? max : MAX_BYTES);

/* ------------------------------- Plain text -------------------------------- */

/** Markup reduced to its text, without ever building a DOM: the parser of the
    rich-text tool is a tokeniser, so it runs under Node and under a locked-down
    page alike, and it drops `<script>` and `<style>` contents on the way. */
export function htmlToText(source) {
  const s = typeof source === 'string' ? source : '';
  if (!s) return '';
  try { return toText(parseHtml(s)); }
  catch { return ''; }        // over a limit or malformed: no text rather than a guess
}

/** The plain-text version of a clipboard: its own `text/plain` when there is
    one, the text of its HTML otherwise. This is what the « clean » button
    writes back — the styles, the tracked changes and the metadata a word
    processor hides in `text/html` do not survive it. */
export function plainTextOf(entries) {
  const list = sortEntries(entries);
  const plain = list.find((e) => e.type === 'text/plain');
  if (plain && typeof plain.text === 'string') return plain.text;
  const html = list.find((e) => e.type === 'text/html');
  if (html && typeof html.text === 'string') return htmlToText(html.text);
  const text = list.find((e) => e.kind === 'text' && typeof e.text === 'string');
  return text ? text.text : '';
}

/* --------------------------------- Writing --------------------------------- */

/* What `ClipboardItem` accepts without a browser flag. Everything else is
   refused before the call rather than after, so the error can name the type. */
const WRITABLE = new Set(['text/plain', 'text/html', 'image/png']);

export const isWritableType = (raw) => WRITABLE.has(normalizeType(raw));

/**
 * The plan of a write: which representations will be posted, and why the
 * others will not. Nothing is dropped silently — an unwritable image type is
 * a rejection with a name, not an empty clipboard.
 *
 * @param {{text?: string, html?: string, image?: {type: string, size?: number}}} draft
 * @returns {{entries: {type: string, kind: string}[], rejected: {type: string, reason: string}[]}}
 */
export function writePlan(input = {}) {
  const draft = input && typeof input === 'object' ? input : {};
  const entries = [];
  const rejected = [];
  const text = typeof draft.text === 'string' ? draft.text : '';
  const html = typeof draft.html === 'string' ? draft.html : '';
  if (text) entries.push({ type: 'text/plain', kind: 'text' });
  if (html) entries.push({ type: 'text/html', kind: 'html' });
  const image = draft.image;
  if (image && typeof image === 'object') {
    const type = normalizeType(image.type);
    if (!isWritableType(type)) rejected.push({ type, reason: 'type' });
    else if (!previewable(Number(image.size))) rejected.push({ type, reason: 'size' });
    else entries.push({ type, kind: 'image' });
  }
  return { entries, rejected };
}

/* --------------------------------- Sources --------------------------------- */

/** The two ways a table can have been obtained. Which one produced it
    matters: the `paste` event exposes every flavour the source application
    offered, `navigator.clipboard.read()` only the handful the browser
    sanctions — so a missing type may mean « not copied » or « not readable ». */
export const SOURCES = Object.freeze(['paste', 'read']);

export const isSource = (v) => SOURCES.includes(v);
