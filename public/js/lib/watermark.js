/* Watermarking: where the logo lands, and what a stored logo is allowed to be.

   Two jobs live here, both pure, both testable under Node:

   - the geometry. An anchor, a margin and a scale expressed in percent turn
     into a destination rectangle in pixels, and a tiling angle turns into a
     list of tile centres. Nothing here touches a canvas: the tool draws what
     these functions describe, which is what lets the preview (a reduced copy)
     and the export (full resolution) share one arithmetic instead of two;

   - the logo library. What goes into `localStorage` is a data URI written by
     whoever handed us a file, and it comes back out to be put in an `img`
     `src`. So it is validated on the way in *and* on the way back out: an
     image MIME type and nothing else, a bounded size, a bounded count. A
     `javascript:` or a `data:text/html` never becomes an attribute.

   The library also travels as JSON between browsers, which makes it hostile
   input by definition: the parser bounds the document, refuses anything that
   is not the shape it expects, and rebuilds every entry field by field rather
   than letting an import reach `Object.prototype`. */

import { t } from '../i18n.js';

/* --------------------------------- limits -------------------------------- */

export const LIMITS = {
  logoBytes: 2 * 1024 * 1024,       // one logo, as decoded bytes
  libraryChars: 12 * 1024 * 1024,   // a whole JSON library, as text
  logos: 24,
  nameChars: 60,
  tiles: 4000,          // hard cap on the mosaic: a spacing slider at its minimum must not hang the tab
  rasterSide: 1024,     // an imported SVG is rasterised into a box of at most this side
};

/* -------------------------------- geometry ------------------------------- */

export const ANCHORS = [
  'top-left', 'top-center', 'top-right',
  'middle-left', 'middle-center', 'middle-right',
  'bottom-left', 'bottom-center', 'bottom-right',
];

/** Blend modes worth having for a watermark, `source-over` included. */
export const BLEND_MODES = ['source-over', 'multiply', 'screen', 'overlay', 'luminosity'];

export const isAnchor = (value) => ANCHORS.includes(String(value));
export const isBlendMode = (value) => BLEND_MODES.includes(String(value));

const finite = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

export const clampNumber = (value, min, max, fallback = min) => {
  const n = finite(value, fallback);
  return Math.min(max, Math.max(min, n));
};

/** Degrees folded into [0, 360). NaN becomes 0 rather than poisoning a matrix. */
export function normalizeAngle(value) {
  const n = finite(value, 0);
  const mod = n % 360;
  return mod < 0 ? mod + 360 : mod;
}

export const toRadians = (deg) => (normalizeAngle(deg) * Math.PI) / 180;

/**
 * Anchor + margin + scale -> destination rectangle, in the pixels of the image.
 *
 * `scalePct` is read against the image *width*, which is what makes one setting
 * hold on a 1000 px photo and on a 6000 px one; the height follows from the
 * logo's own ratio, so the proportions never move. `marginPct` is read against
 * the smaller side, so a portrait and a landscape get the same visual gutter.
 */
export function placeLogo({
  imageWidth, imageHeight, logoWidth, logoHeight,
  anchor = 'bottom-right', marginPct = 3, scalePct = 20,
} = {}) {
  const iw = Math.max(1, finite(imageWidth, 1));
  const ih = Math.max(1, finite(imageHeight, 1));
  const lw = Math.max(1, finite(logoWidth, 1));
  const lh = Math.max(1, finite(logoHeight, 1));

  const scale = clampNumber(scalePct, 1, 200, 20);
  const margin = (clampNumber(marginPct, 0, 45, 3) / 100) * Math.min(iw, ih);

  let width = (scale / 100) * iw;
  let height = width * (lh / lw);
  // A very tall logo asked to be 200 % of the width would leave the frame
  // entirely; bounding the height keeps the drawing meaningful, and the ratio
  // is preserved by scaling the width back with it.
  const maxHeight = ih * 2;
  if (height > maxHeight) { height = maxHeight; width = height * (lw / lh); }

  const key = isAnchor(anchor) ? String(anchor) : 'bottom-right';
  const [vertical, horizontal] = key.split('-');

  let x;
  if (horizontal === 'left') x = margin;
  else if (horizontal === 'right') x = iw - width - margin;
  else x = (iw - width) / 2;

  let y;
  if (vertical === 'top') y = margin;
  else if (vertical === 'bottom') y = ih - height - margin;
  else y = (ih - height) / 2;

  return {
    x, y, width, height,
    cx: x + width / 2,
    cy: y + height / 2,
    anchor: key,
    margin,
  };
}

/**
 * Mosaic: the centres of every tile, in image pixels.
 *
 * The grid is laid out in a frame rotated by `angleDeg`, over an area wide
 * enough to cover the image whatever the angle (its diagonal), then each point
 * is rotated back. Tiles whose rotated footprint cannot touch the image are
 * dropped, and the whole thing is bounded by `LIMITS.tiles`.
 */
export function tilePositions({
  imageWidth, imageHeight, tileWidth, tileHeight,
  spacingPct = 40, angleDeg = 30, maxTiles = LIMITS.tiles,
} = {}) {
  const iw = Math.max(1, finite(imageWidth, 1));
  const ih = Math.max(1, finite(imageHeight, 1));
  const tw = Math.max(1, finite(tileWidth, 1));
  const th = Math.max(1, finite(tileHeight, 1));
  const spacing = clampNumber(spacingPct, 0, 400, 40) / 100;
  const cap = Math.max(1, Math.min(LIMITS.tiles, Math.round(clampNumber(maxTiles, 1, LIMITS.tiles, LIMITS.tiles))));

  const stepX = tw * (1 + spacing);
  const stepY = th * (1 + spacing);

  const angle = toRadians(angleDeg);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);

  // Half the diagonal, plus one tile, covers the image at any angle.
  const reach = Math.hypot(iw, ih) / 2 + Math.max(tw, th);
  const cols = Math.floor(reach / stepX);
  const rows = Math.floor(reach / stepY);

  const midX = iw / 2;
  const midY = ih / 2;
  // The tile's own footprint once rotated: what decides whether it can show.
  const spanX = (Math.abs(tw * cos) + Math.abs(th * sin)) / 2;
  const spanY = (Math.abs(tw * sin) + Math.abs(th * cos)) / 2;

  const out = [];
  for (let row = -rows; row <= rows; row++) {
    for (let col = -cols; col <= cols; col++) {
      const ux = col * stepX;
      const uy = row * stepY;
      const x = midX + ux * cos - uy * sin;
      const y = midY + ux * sin + uy * cos;
      if (x + spanX < 0 || x - spanX > iw || y + spanY < 0 || y - spanY > ih) continue;
      out.push({ x, y });
      if (out.length >= cap) return out;
    }
  }
  return out;
}

/**
 * Where a pointer landed, as an anchor-free placement: the tool converts a
 * drag into the margins that would put the logo's centre there, so that a
 * free position stays expressed in percent and survives a change of photo.
 * Returns the offsets of the logo centre, in percent of each side.
 */
export function pointToOffset({ pointX, pointY, imageWidth, imageHeight } = {}) {
  const iw = Math.max(1, finite(imageWidth, 1));
  const ih = Math.max(1, finite(imageHeight, 1));
  return {
    xPct: clampNumber((finite(pointX, 0) / iw) * 100, 0, 100, 50),
    yPct: clampNumber((finite(pointY, 0) / ih) * 100, 0, 100, 50),
  };
}

/** The free-placement counterpart of `placeLogo`: a centre in percent, a size
    in percent of the width, and the same ratio rule. */
export function placeAtOffset({
  imageWidth, imageHeight, logoWidth, logoHeight, xPct = 50, yPct = 50, scalePct = 20,
} = {}) {
  const iw = Math.max(1, finite(imageWidth, 1));
  const ih = Math.max(1, finite(imageHeight, 1));
  const box = placeLogo({
    imageWidth: iw, imageHeight: ih, logoWidth, logoHeight, anchor: 'middle-center', marginPct: 0, scalePct,
  });
  const cx = (clampNumber(xPct, 0, 100, 50) / 100) * iw;
  const cy = (clampNumber(yPct, 0, 100, 50) / 100) * ih;
  return {
    x: cx - box.width / 2,
    y: cy - box.height / 2,
    width: box.width,
    height: box.height,
    cx,
    cy,
    anchor: 'free',
    margin: 0,
  };
}

/* ------------------------------- recolouring ------------------------------ */

/** `#rgb` / `#rrggbb` -> `{r,g,b}`. Anything else is refused, not guessed. */
export function parseHexColor(value) {
  const text = String(value ?? '').trim();
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
  if (!m) return null;
  let hex = m[1];
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
  };
}

/**
 * Paints every pixel a single colour while keeping the original alpha — a black
 * logo becomes a white watermark without an image editor. Mutates the array it
 * is given (that is the point: it runs over a full-resolution `ImageData`) and
 * returns it, so a test can hand it a plain `Uint8ClampedArray`.
 */
export function recolorPixels(data, color) {
  const rgb = typeof color === 'string' ? parseHexColor(color) : color;
  if (!rgb || !data) return data;
  const { r, g, b } = rgb;
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3] === 0) continue;   // fully transparent stays fully transparent
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  }
  return data;
}

/* ------------------------------ the data URI ------------------------------ */

/** MIME types we are willing to keep in storage: rasters only. An SVG is
    rasterised at import, so it never reaches storage as a document. */
export const STORED_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

/** What a file picker may hand us. */
export const ACCEPTED_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']);

export const isStoredMime = (mime) => STORED_MIMES.has(String(mime).toLowerCase());

/**
 * Reads a data URI and says whether it may become an `img` `src`.
 * Returns `null` for everything else — `javascript:`, `data:text/html`,
 * `vbscript:`, a bare path, an http URL, an over-long payload.
 */
export function parseImageDataUri(value, { mimes = STORED_MIMES, maxBytes = LIMITS.logoBytes } = {}) {
  const text = String(value ?? '');
  if (text.length > maxBytes * 2) return null;   // base64 inflates by 4/3; twice is slack, and bounded
  const m = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(text);
  if (!m) return null;
  const mime = m[1].toLowerCase();
  if (!mimes.has(mime)) return null;
  const bytes = Math.floor((m[2].length * 3) / 4);
  if (bytes <= 0 || bytes > maxBytes) return null;
  return { mime, bytes, uri: text };
}

/* ------------------------------- the library ------------------------------ */

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g;

/** Trims a user-supplied name to something printable and bounded. Bidi
    overrides and zero-width characters go: a logo name is drawn next to a
    delete button, and a name that can reorder what sits around it is a trap. */
export function cleanName(value, fallback = 'logo') {
  const text = String(value ?? '')
    .replace(CONTROL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LIMITS.nameChars);
  return text || fallback;
}

/** A stored id: ours are generated, but an imported file supplies its own. */
const cleanId = (value) => (
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(value) && !UNSAFE_KEYS.has(value)
    ? value : ''
);

/** Cryptographic ids only — `Math.random` has no business naming anything. */
export function newId() {
  const bytes = new Uint8Array(9);
  globalThis.crypto?.getRandomValues?.(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * One library entry, or `null`. Everything is rebuilt field by field on a
 * null-prototype object: nothing an import carries survives except what is
 * named here, which closes prototype pollution rather than filtering for it.
 */
export function normalizeLogo(entry, { maxBytes = LIMITS.logoBytes } = {}) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const src = parseImageDataUri(entry.uri, { maxBytes });
  if (!src) return null;
  const out = Object.create(null);
  out.id = cleanId(entry.id) || newId();
  out.name = cleanName(entry.name);
  out.uri = src.uri;
  out.mime = src.mime;
  out.width = Math.round(clampNumber(entry.width, 0, 100000, 0));
  out.height = Math.round(clampNumber(entry.height, 0, 100000, 0));
  return Object.assign({}, out);
}

/** Keeps a list of entries valid, deduplicated by id and bounded. */
export function normalizeLibrary(list, { max = LIMITS.logos, maxBytes = LIMITS.logoBytes } = {}) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list.slice(0, max * 4)) {
    const logo = normalizeLogo(raw, { maxBytes });
    if (!logo || seen.has(logo.id)) continue;
    seen.add(logo.id);
    out.push(logo);
    if (out.length >= max) break;
  }
  return out;
}

export const LIBRARY_FORMAT = 'swiss-army-knife.logos';

export function serializeLibrary(logos) {
  return JSON.stringify({
    format: LIBRARY_FORMAT,
    version: 1,
    logos: normalizeLibrary(logos),
  }, null, 2);
}

/**
 * Reads a library file. Throws a translated message rather than letting a
 * `JSON.parse` stack trace out, and refuses anything oversized before parsing
 * it, so a huge file is a refusal and not a frozen tab.
 */
export function parseLibrary(text, { maxChars = LIMITS.libraryChars } = {}) {
  const source = String(text ?? '');
  if (!source.trim()) throw new Error(t('wm.err.empty'));
  if (source.length > maxChars) throw new Error(t('wm.err.tooBig'));
  let payload;
  try { payload = JSON.parse(source); } catch { throw new Error(t('wm.err.badJson')); }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error(t('wm.err.badFormat'));
  if (payload.format !== LIBRARY_FORMAT) throw new Error(t('wm.err.badFormat'));
  const logos = normalizeLibrary(payload.logos);
  if (!logos.length) throw new Error(t('wm.err.noLogo'));
  return logos;
}

/* -------------------------------- filenames ------------------------------- */

const EXTENSION = new Map([['png', 'png'], ['jpeg', 'jpg']]);
export const OUTPUT_FORMATS = ['png', 'jpeg'];
export const OUTPUT_MIME = new Map([['png', 'image/png'], ['jpeg', 'image/jpeg']]);

/** `holidays/photo.heic` + jpeg -> `photo-watermark.jpg`. */
export function outputName(name, format, suffix = 'watermark') {
  const base = String(name ?? 'image')
    .split(/[\\/]/).pop()
    .replace(/\.[A-Za-z0-9]{1,8}$/, '')
    .replace(CONTROL_CHARS, '')
    .replace(/["*:<>?|]/g, '')
    .trim()
    .slice(0, 80) || 'image';
  return `${base}-${suffix}.${EXTENSION.get(format) || 'png'}`;
}

/** 0-100 from a slider -> the 0-1 a canvas encoder wants. */
export const clampQuality = (q) => Math.min(1, Math.max(0.05, Number.isFinite(Number(q)) ? Number(q) / 100 : 0.9));
export const clampOpacity = (value) => clampNumber(value, 0, 100, 100) / 100;
