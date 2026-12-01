/* Placeholder image generator — pure logic, no DOM, no network.

   The point of the tool is to replace the usual remote placeholder service by
   a locally built SVG: nothing here fetches anything, and the produced markup
   is a static `<rect>` plus an optional `<text>`. Everything that comes from
   the user is either escaped (the label) or matched against a strict pattern
   (colours, font family), because that string ends up inside an XML document
   and inside a `data:` URI. */

export const LIMITS = {
  minDim: 1,
  maxDim: 10000,
  minFont: 4,
  maxFont: 512,
  maxText: 120,
};

/* Usual formats. `id` is a stable identifier, the label lives in the i18n
   catalogues under `ph.preset.<id>`; `group` sorts them in the menu. */
export const PRESETS = [
  { id: 'banner-leaderboard', group: 'banner', w: 728, h: 90 },
  { id: 'banner-billboard', group: 'banner', w: 970, h: 250 },
  { id: 'banner-rectangle', group: 'banner', w: 300, h: 250 },
  { id: 'banner-skyscraper', group: 'banner', w: 160, h: 600 },
  { id: 'banner-hero', group: 'banner', w: 1920, h: 600 },

  { id: 'thumb-small', group: 'thumb', w: 150, h: 150 },
  { id: 'thumb-medium', group: 'thumb', w: 320, h: 240 },
  { id: 'thumb-card', group: 'thumb', w: 400, h: 300 },
  { id: 'thumb-wide', group: 'thumb', w: 640, h: 360 },

  { id: 'avatar-32', group: 'avatar', w: 32, h: 32 },
  { id: 'avatar-64', group: 'avatar', w: 64, h: 64 },
  { id: 'avatar-128', group: 'avatar', w: 128, h: 128 },
  { id: 'avatar-256', group: 'avatar', w: 256, h: 256 },

  { id: 'social-og', group: 'social', w: 1200, h: 630 },
  { id: 'social-square', group: 'social', w: 1080, h: 1080 },
  { id: 'social-portrait', group: 'social', w: 1080, h: 1350 },
  { id: 'social-story', group: 'social', w: 1080, h: 1920 },
  { id: 'social-cover', group: 'social', w: 1500, h: 500 },
  { id: 'social-thumbnail', group: 'social', w: 1280, h: 720 },
];

export const PRESET_GROUPS = ['banner', 'thumb', 'avatar', 'social'];

/** Looks a preset up by id. Never touches inherited properties: an id such as
    `__proto__` or `constructor` returns `null` like any other unknown one. */
export function presetById(id) {
  if (typeof id !== 'string') return null;
  return PRESETS.find((p) => p.id === id) || null;
}

export const FONT_STACKS = [
  { id: 'sans', stack: 'system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif' },
  { id: 'serif', stack: 'Georgia, Cambria, Times New Roman, Times, serif' },
  { id: 'mono', stack: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' },
];

export const fontStackById = (id) => (FONT_STACKS.find((f) => f.id === id) || FONT_STACKS[0]).stack;

/* ------------------------------- Sanitising ------------------------------- */

const XML = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

/* XML 1.0 simply forbids these control characters: left in place they make the
   document unparsable, which is a cheap way to confuse whatever consumes it. */
const CONTROL = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

/** XML escaping of the five significant characters, controls removed. */
export function escapeXml(value) {
  return String(value ?? '').replace(CONTROL, '').replace(/[&<>"']/g, (c) => XML[c]);
}

/** An integer clamped between `min` and `max`; anything unreadable falls back
    on `fallback` (never NaN, never Infinity, never a fractional pixel). */
export function clampInt(value, min, max, fallback) {
  let n = value;
  if (typeof n !== 'number') {
    const text = String(n ?? '').trim();
    // An empty field is not a zero: it means "unchanged", hence the fallback.
    if (text === '') return fallback;
    n = Number(text);
  }
  // Only a value that is not a number at all falls back. An overflow — `1e999`
  // parses as Infinity — is a number that is too big, so it clamps like any
  // other, and never leaks a NaN into an attribute.
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export const clampDim = (value, fallback = 600) => clampInt(value, LIMITS.minDim, LIMITS.maxDim, fallback);
export const clampFont = (value, fallback = 16) => clampInt(value, LIMITS.minFont, LIMITS.maxFont, fallback);

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNCTIONAL = /^(?:rgb|rgba|hsl|hsla)\(\s*[0-9a-z.,%/\s-]{1,60}\)$/i;
const NAMED = /^[a-z]{3,24}$/i;

/** A colour is accepted only if it matches one of the three CSS shapes we
    allow. Everything else — `url(#x)`, an unbalanced parenthesis, a
    `javascript:` scheme — falls back on the default rather than reaching the
    document. */
export function safeColor(value, fallback = '#cccccc') {
  const v = String(value ?? '').trim();
  if (!v) return fallback;
  if (HEX.test(v)) return v.toLowerCase();
  if (FUNCTIONAL.test(v) || NAMED.test(v)) return v;
  return fallback;
}

/** A font family is rebuilt rather than filtered: only letters, digits,
    spaces, hyphens, dots and separating commas survive, so nothing can close
    the attribute or smuggle a URL into the document. */
export function safeFontFamily(value, fallback = FONT_STACKS[0].stack) {
  const cleaned = String(value ?? '')
    .replace(/[^A-Za-z0-9 ,._-]/g, ' ')
    .split(',')
    .map((part) => part.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .slice(0, 8)
    .join(', ')
    .slice(0, 120);
  return cleaned || fallback;
}

/** The label: whitespace collapsed onto a single line, then bounded. A very
    long paste must not produce a megabyte of SVG. */
export function safeText(value, max = LIMITS.maxText) {
  const flat = String(value ?? '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  return [...flat].slice(0, max).join('');
}

/* -------------------------------- Geometry -------------------------------- */

export const defaultLabel = (w, h) => `${w}×${h}`;

/* Average advance of a bold glyph, in em. The estimate is deliberately on the
   wide side: the actual face depends on the machine — DejaVu Sans Bold sets
   digits at 0.70 em where Roboto Bold sets them at 0.57 — and a label that
   overflows its own box is worse than one that is a little small. */
const ADVANCE = 0.68;
const USABLE = 0.82;

/** A size that fits both the height and the width of the box. It is only the
    default: the user remains free to pin a size of their own. */
export function autoFontSize(w, h, label) {
  const len = Math.max(1, [...String(label ?? '')].length);
  const byHeight = h * 0.32;
  const byWidth = (w * USABLE) / (len * ADVANCE);
  return clampFont(Math.min(byHeight, byWidth), LIMITS.minFont);
}

/* ------------------------------ Normalisation ----------------------------- */

/**
 * Reads a loose options bag and returns the fully resolved, safe description
 * of the image. Only known keys are read: an object built from a hostile input
 * cannot add anything to the result.
 */
export function normalize(options = {}) {
  const o = options && typeof options === 'object' ? options : {};
  const width = clampDim(o.width, 600);
  const height = clampDim(o.height, 400);
  const label = safeText(o.text) || defaultLabel(width, height);
  const fontFamily = safeFontFamily(o.fontFamily);
  const fontSize = o.autoFontSize === false
    ? clampFont(o.fontSize, autoFontSize(width, height, label))
    : autoFontSize(width, height, label);
  return {
    width,
    height,
    background: safeColor(o.background, '#cccccc'),
    color: safeColor(o.color, '#333333'),
    text: label,
    showText: o.showText !== false,
    fontFamily,
    fontSize,
  };
}

/* -------------------------------- Rendering ------------------------------- */

const NS = 'http://www.w3.org/2000/svg';

/** The SVG document, indented, ready to be read or written to a file. */
export function buildSvg(options = {}) {
  const o = normalize(options);
  const lines = [
    `<svg xmlns="${NS}" width="${o.width}" height="${o.height}" viewBox="0 0 ${o.width} ${o.height}"`
    + ` role="img" aria-label="${escapeXml(o.text)}">`,
    `  <title>${escapeXml(o.text)}</title>`,
    `  <rect width="${o.width}" height="${o.height}" fill="${escapeXml(o.background)}"/>`,
  ];
  if (o.showText && o.text) {
    lines.push(
      `  <text x="${o.width / 2}" y="${o.height / 2}" fill="${escapeXml(o.color)}"`
      + ` font-family="${escapeXml(o.fontFamily)}" font-size="${o.fontSize}" font-weight="600"`
      + ` text-anchor="middle" dominant-baseline="central">${escapeXml(o.text)}</text>`,
    );
  }
  lines.push('</svg>');
  return lines.join('\n');
}

/** Percent encoding of the whole document. `encodeURIComponent` leaves a few
    characters alone that would break a `url('…')`: we finish its work. */
export function percentEncode(svg) {
  return encodeURIComponent(String(svg))
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export const toDataUri = (svg) => `data:image/svg+xml,${percentEncode(svg)}`;
export const toCssUrl = (svg) => `url("${toDataUri(svg)}")`;

/** The complete `<img>` tag. The `alt` carries the label, escaped like the
    rest: it is HTML here rather than XML, but the same five characters
    matter. */
export function toImgTag(options = {}) {
  const o = normalize(options);
  return `<img src="${toDataUri(buildSvg(options))}" width="${o.width}" height="${o.height}"`
    + ` alt="${escapeXml(o.text)}">`;
}

/** Everything a caller needs at once, so the interface computes it once. */
export function render(options = {}) {
  const resolved = normalize(options);
  const svg = buildSvg(options);
  const dataUri = toDataUri(svg);
  return {
    ...resolved,
    svg,
    dataUri,
    cssUrl: `url("${dataUri}")`,
    imgTag: toImgTag(options),
    bytes: new TextEncoder().encode(svg).length,
  };
}

/** A file name that cannot escape the download directory: it is rebuilt from
    the two numbers, never from the label. */
export function fileName(options = {}) {
  const o = normalize(options);
  return `placeholder-${o.width}x${o.height}.svg`;
}
