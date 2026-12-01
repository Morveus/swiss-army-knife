/* Builds the `<head>` block of a page: description, Open Graph, Twitter card,
   canonical link.

   Everything here is pure and string-only. Nothing is fetched, nothing is
   parsed as HTML, nothing is written to the DOM: the module takes a plain
   object of typed-in fields and returns an ordered list of tag descriptors,
   plus the HTML those tags render to. The caller displays that text.

   Two rules shape the code:

   - Every value that reaches the output is escaped for the five HTML-special
     characters, in text nodes as in attributes. There is a single escape
     function, applied without exception.
   - `href` and `src` are validated by scheme before they are ever emitted:
     only `http:` and `https:` survive, so `javascript:`, `data:text/html` and
     `vbscript:` cannot reach an attribute at all.

   Input is treated as hostile: keys are read from a fixed whitelist (never
   iterated from the object, which keeps `__proto__` and friends out), every
   field is capped, and the only loops are bounded by `LIMITS`. */

import { t } from '../i18n.js';

export const LIMITS = {
  field: 2000,        // a description, not a document
  url: 2048,          // the practical ceiling of browsers and crawlers
  keywords: 24,       // article tags / product keywords
  keyword: 80,
};

export const TYPES = ['website', 'article', 'product'];
export const ROBOTS = ['index, follow', 'noindex, follow', 'index, nofollow', 'noindex, nofollow'];
export const SAFE_SCHEMES = ['http:', 'https:'];

/** Lengths search engines and social networks actually display. Advisory only:
    nothing here ever refuses a value, it only reports on it. */
export const ADVICE = {
  title: { min: 30, max: 60 },
  description: { min: 70, max: 160 },
  imageAlt: { min: 10, max: 120 },
};

/* -------------------------------- Escaping ------------------------------- */

const ESCAPES = [['&', '&amp;'], ['<', '&lt;'], ['>', '&gt;'], ['"', '&quot;'], ["'", '&#39;']];

/**
 * Escapes the five HTML-special characters. The same function serves text
 * nodes and attribute values: over-escaping `'` inside a `<title>` is
 * harmless, under-escaping `"` inside an attribute is not.
 */
export function escapeHtml(value) {
  let out = String(value ?? '');
  for (const [char, entity] of ESCAPES) out = out.split(char).join(entity);
  return out;
}

/* ------------------------------ Normalisation ---------------------------- */

// Control characters would end up invisible in the output and could split a
// generated line in two. They become spaces before anything else happens.
const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;

/** A single-line, whitespace-collapsed, length-capped value. */
export function cleanText(value, max = LIMITS.field) {
  return String(value ?? '')
    .slice(0, max + 1)
    .replace(CONTROL, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/**
 * Validates a URL by scheme and returns `{ ok, url, reason }`.
 * An empty value is `{ ok: true, url: '' }`: absent is not an error.
 * Anything that is not an absolute `http(s)` URL is refused rather than
 * emitted — `javascript:`, `data:text/html` and `vbscript:` included.
 */
export function safeUrl(value) {
  const raw = cleanText(value, LIMITS.url);
  if (!raw) return { ok: true, url: '', reason: '' };
  let parsed;
  try { parsed = new URL(raw); }
  catch { return { ok: false, url: '', reason: 'urlRelative' }; }
  if (!SAFE_SCHEMES.includes(parsed.protocol)) return { ok: false, url: '', reason: 'urlScheme' };
  if (!parsed.hostname) return { ok: false, url: '', reason: 'urlHost' };
  return { ok: true, url: parsed.href, reason: '' };
}

/** The host a share card shows under the title. Empty when the URL is unusable. */
export function displayHost(value) {
  const { ok, url } = safeUrl(value);
  if (!ok || !url) return '';
  try { return new URL(url).hostname.replace(/^www\./, ''); }
  catch { return ''; }
}

/** BCP-47 as typed (`fr-FR`) versus the underscore form Open Graph expects. */
export function ogLocale(value) {
  // Validated rather than stripped: a value that is not a language tag is
  // dropped whole, so no leftover of a hostile string reaches `og:locale`.
  const m = /^([A-Za-z]{2,3})(?:-([A-Za-z]{2}|[0-9]{3}))?$/.exec(cleanText(value, 35));
  if (!m) return '';
  return m[2] ? `${m[1].toLowerCase()}_${m[2].toUpperCase()}` : m[1].toLowerCase();
}

/** Comma-separated keywords, deduplicated, bounded in count and in length. */
export function keywordList(value) {
  const out = [];
  const seen = new Set();
  for (const piece of cleanText(value, LIMITS.field).split(',')) {
    if (out.length >= LIMITS.keywords) break;
    const word = cleanText(piece, LIMITS.keyword);
    if (!word || seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    out.push(word);
  }
  return out;
}

/* --------------------------- Length advice (live) ------------------------- */

/**
 * `{ length, min, max, state }` where state is `empty`, `short`, `ok` or
 * `long`. Advisory: the tag is generated whatever the verdict.
 */
export function advise(kind, value) {
  const range = ADVICE[Object.prototype.hasOwnProperty.call(ADVICE, kind) ? kind : ''];
  const length = cleanText(value).length;
  if (!range) return { length, min: 0, max: 0, state: length ? 'ok' : 'empty' };
  const state = length === 0 ? 'empty' : (length < range.min ? 'short' : (length > range.max ? 'long' : 'ok'));
  return { length, min: range.min, max: range.max, state };
}

/* ------------------------------ Field intake ------------------------------ */

/* Read from a fixed list rather than by iterating the object: a tampered-with
   storage entry carrying `__proto__` or `constructor` simply has no effect. */
const TEXT_FIELDS = ['title', 'description', 'siteName', 'author', 'imageAlt', 'section', 'keywords',
  'publishedTime', 'modifiedTime', 'price', 'currency', 'availability', 'twitterSite', 'twitterCreator'];
const URL_FIELDS = ['canonical', 'image'];

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k) ? o[k] : '';

export function normalize(raw) {
  const input = (raw && typeof raw === 'object') ? raw : {};
  const out = Object.create(null);
  for (const key of TEXT_FIELDS) out[key] = cleanText(own(input, key));
  for (const key of URL_FIELDS) out[key] = cleanText(own(input, key), LIMITS.url);
  const type = cleanText(own(input, 'type'), 32);
  out.type = TYPES.includes(type) ? type : TYPES[0];
  const robots = cleanText(own(input, 'robots'), 64);
  out.robots = ROBOTS.includes(robots) ? robots : '';
  out.lang = cleanText(own(input, 'lang'), 35);
  return Object.assign({}, out);
}

/** `@handle`, without a doubled `@` and without a URL slipped in. */
const handle = (value) => {
  const clean = cleanText(value, 64).replace(/^@+/, '').replace(/[^A-Za-z0-9_]/g, '');
  return clean ? `@${clean}` : '';
};

/* ------------------------------ Tag building ------------------------------ */

/* A tag is `{ tag, attrs, text }`; `attrs` is an array of pairs so the
   attribute order is as stable as the tag order. */
const meta = (name, content) => ({ tag: 'meta', attrs: [['name', name], ['content', content]], text: '' });
const prop = (property, content) => ({ tag: 'meta', attrs: [['property', property], ['content', content]], text: '' });

/**
 * The ordered tag list, plus the warnings worth showing.
 * Returns `{ tags, warnings, card, host, fields }`; a warning is
 * `{ key, params }`, translated by the caller.
 */
export function buildTags(raw) {
  const f = normalize(raw);
  const tags = [];
  const warnings = [];
  const warn = (key, params) => warnings.push({ key, params: params || {} });

  const canonical = safeUrl(f.canonical);
  const image = safeUrl(f.image);
  if (!canonical.ok) warn(canonical.reason, { field: 'canonical' });
  if (!image.ok) warn(image.reason, { field: 'image' });

  if (!f.title) warn('titleMissing');
  if (!f.description) warn('descriptionMissing');
  if (!image.url) warn('imageMissing');
  else if (!f.imageAlt) warn('imageWithoutAlt');
  if (f.type === 'article' && !f.publishedTime) warn('articleNoDate');
  if (f.type === 'product' && f.price && !f.currency) warn('productNoCurrency');

  const card = image.url ? 'summary_large_image' : 'summary';
  const words = keywordList(f.keywords);

  /* --- Standard head --- */
  if (f.title) tags.push({ tag: 'title', attrs: [], text: f.title });
  if (f.description) tags.push(meta('description', f.description));
  if (f.author) tags.push(meta('author', f.author));
  if (f.robots) tags.push(meta('robots', f.robots));
  if (canonical.url) tags.push({ tag: 'link', attrs: [['rel', 'canonical'], ['href', canonical.url]], text: '' });

  /* --- Open Graph --- */
  tags.push(prop('og:type', f.type));
  if (f.siteName) tags.push(prop('og:site_name', f.siteName));
  if (f.title) tags.push(prop('og:title', f.title));
  if (f.description) tags.push(prop('og:description', f.description));
  if (canonical.url) tags.push(prop('og:url', canonical.url));
  if (image.url) {
    tags.push(prop('og:image', image.url));
    if (f.imageAlt) tags.push(prop('og:image:alt', f.imageAlt));
  }
  const locale = ogLocale(f.lang);
  if (locale) tags.push(prop('og:locale', locale));

  /* --- Type variants --- */
  if (f.type === 'article') {
    if (f.publishedTime) tags.push(prop('article:published_time', f.publishedTime));
    if (f.modifiedTime) tags.push(prop('article:modified_time', f.modifiedTime));
    if (f.author) tags.push(prop('article:author', f.author));
    if (f.section) tags.push(prop('article:section', f.section));
    for (const word of words) tags.push(prop('article:tag', word));
  } else if (f.type === 'product') {
    if (f.price) tags.push(prop('product:price:amount', f.price));
    if (f.currency) tags.push(prop('product:price:currency', f.currency.toUpperCase()));
    if (f.availability) tags.push(prop('product:availability', f.availability));
    if (f.siteName) tags.push(prop('product:brand', f.siteName));
  } else if (words.length) {
    tags.push(meta('keywords', words.join(', ')));
  }

  /* --- Twitter card --- */
  tags.push(meta('twitter:card', card));
  const site = handle(f.twitterSite);
  const creator = handle(f.twitterCreator);
  if (site) tags.push(meta('twitter:site', site));
  if (creator) tags.push(meta('twitter:creator', creator));
  if (f.title) tags.push(meta('twitter:title', f.title));
  if (f.description) tags.push(meta('twitter:description', f.description));
  if (image.url) {
    tags.push(meta('twitter:image', image.url));
    if (f.imageAlt) tags.push(meta('twitter:image:alt', f.imageAlt));
  }

  return { tags, warnings, card, host: displayHost(f.canonical), fields: f };
}

/** One tag, rendered. Every value goes through `escapeHtml`. */
export function renderTag(tag) {
  const attrs = tag.attrs.map(([name, value]) => ` ${name}="${escapeHtml(value)}"`).join('');
  if (tag.tag === 'title') return `<title>${escapeHtml(tag.text)}</title>`;
  if (tag.tag === 'link') return `<link${attrs}>`;
  return `<meta${attrs}>`;
}

/** The whole block, one tag per line, in the order `buildTags` fixed. */
export function renderHead(raw) {
  return buildTags(raw).tags.map(renderTag).join('\n');
}

/**
 * What a share card would show, computed locally.
 * The image is never loaded: only its alternative text and its host travel,
 * so the preview stays a drawing and never becomes a network request.
 */
export function previewModel(raw) {
  const { fields: f, card } = buildTags(raw);
  const image = safeUrl(f.image);
  return {
    host: displayHost(f.canonical) || displayHost(f.image),
    title: f.title,
    description: f.description,
    imageAlt: f.imageAlt,
    imageHost: displayHost(f.image),
    hasImage: Boolean(image.url),
    large: card === 'summary_large_image',
    card,
    type: f.type,
  };
}

/** The advisory message shown next to a field, already translated. */
export function adviceLabel(kind, value) {
  const a = advise(kind, value);
  return t(`meta.advice.${a.state}`, { n: a.length, min: a.min, max: a.max });
}
