/* Palette extraction: median cut over an image's pixels, then everything a
   palette is actually used for — CSS variables, JSON tokens, WCAG contrast.

   Nothing here touches the DOM, and nothing here calls `t()`: the module runs
   unchanged in a Web Worker (where there is no `document` and no
   `localStorage`) and under Node, where the tests read it. Refusals therefore
   carry a `code`, and the interface translates it.

   The histogram is quantised to 5 bits per channel, so it has at most 32 768
   buckets whatever the image: the cost of the cut depends on the number of
   *distinct* colours, never on the number of pixels. */

import { toHex, rgbToHsl, contrast } from './color.js';

export const LIMITS = Object.freeze({
  minColors: 2,
  maxColors: 16,
  /* Pixels actually analysed. Beyond that the image is sub-sampled: a 24 Mpx
     photograph says nothing more about its dominant colours than a 0.24 Mpx
     copy of itself, and costs a hundred times as much to walk. */
  maxPixels: 240000,
  /* Bytes of the dropped file. A larger one is refused rather than decoded. */
  maxBytes: 40 * 1024 * 1024,
  /* Below this, a pixel is too transparent to say anything about the image. */
  minAlpha: 128,
  /* Guard on the cut loop: it can never spin longer than this. */
  maxSplits: 64,
});

export const WHITE = Object.freeze({ r: 255, g: 255, b: 255 });
export const BLACK = Object.freeze({ r: 0, g: 0, b: 0 });

const BITS = 5;                       // 5 bits per channel → 32 768 buckets
const SIDE = 1 << BITS;               // 32 levels per axis
const BUCKETS = SIDE * SIDE * SIDE;

const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};

const clampInt = (value, min, max, fallback) => {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/**
 * How to sub-sample an image so that no more than `maxPixels` are walked.
 * The ratio is kept: a palette read from a squashed image is a different
 * palette, since squashing changes how much surface each colour covers.
 * @returns {{width: number, height: number, scale: number}}
 */
export function samplePlan(width, height, maxPixels = LIMITS.maxPixels) {
  const w = Math.trunc(Number(width)), h = Math.trunc(Number(height));
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) fail('badSize');
  const budget = Math.max(1, Math.trunc(Number(maxPixels)) || LIMITS.maxPixels);
  const total = w * h;
  if (total <= budget) return { width: w, height: h, scale: 1 };
  const scale = Math.sqrt(budget / total);
  let sw = Math.max(1, Math.floor(w * scale));
  let sh = Math.max(1, Math.floor(h * scale));
  // A very long, very thin image floors one side to 1 and would keep the other
  // one whole: the budget is then held on that side alone.
  if (sw * sh > budget) {
    if (sw >= sh) sw = Math.max(1, Math.floor(budget / sh));
    else sh = Math.max(1, Math.floor(budget / sw));
  }
  return { width: sw, height: sh, scale };
}

/**
 * Counts the pixels into 5-bit buckets, keeping the full 8-bit sums so that
 * the colour finally shown is an average of real pixels, not of the bucket
 * they were rounded into.
 * @param {Uint8ClampedArray|Uint8Array|number[]} rgba four bytes per pixel.
 */
export function buildHistogram(rgba) {
  if (!rgba || typeof rgba.length !== 'number') fail('badPixels');
  const len = rgba.length - (rgba.length % 4);
  const counts = new Uint32Array(BUCKETS);
  const sums = new Float64Array(BUCKETS * 3);
  const keys = [];
  let pixels = 0;
  for (let i = 0; i < len; i += 4) {
    if (rgba[i + 3] < LIMITS.minAlpha) continue;
    const r = rgba[i] & 255, g = rgba[i + 1] & 255, b = rgba[i + 2] & 255;
    const key = ((r >> 3) << (BITS * 2)) | ((g >> 3) << BITS) | (b >> 3);
    if (counts[key] === 0) keys.push(key);
    counts[key] += 1;
    sums[key * 3] += r; sums[key * 3 + 1] += g; sums[key * 3 + 2] += b;
    pixels += 1;
  }
  return { keys, counts, sums, pixels };
}

/** Population, 5-bit extent and 8-bit average of a slice of the key array. */
function boxOf(hist, start, end) {
  const { keys, counts, sums } = hist;
  let pop = 0, sr = 0, sg = 0, sb = 0;
  const lo = [SIDE, SIDE, SIDE], hi = [-1, -1, -1];
  for (let i = start; i < end; i++) {
    const k = keys[i], c = counts[k];
    pop += c;
    sr += sums[k * 3]; sg += sums[k * 3 + 1]; sb += sums[k * 3 + 2];
    const axes = [(k >> (BITS * 2)) & (SIDE - 1), (k >> BITS) & (SIDE - 1), k & (SIDE - 1)];
    for (let a = 0; a < 3; a++) {
      if (axes[a] < lo[a]) lo[a] = axes[a];
      if (axes[a] > hi[a]) hi[a] = axes[a];
    }
  }
  const spread = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const axis = spread.indexOf(Math.max(...spread));
  return {
    start, end, pop, axis,
    volume: (spread[0] + 1) * (spread[1] + 1) * (spread[2] + 1),
    color: pop ? { r: Math.round(sr / pop), g: Math.round(sg / pop), b: Math.round(sb / pop) } : { r: 0, g: 0, b: 0 },
  };
}

const axisOf = (key, axis) => (axis === 0 ? (key >> (BITS * 2)) & (SIDE - 1)
  : axis === 1 ? (key >> BITS) & (SIDE - 1) : key & (SIDE - 1));

/** Splits a box at the median of its population along its widest axis. */
function split(hist, box) {
  const { keys, counts } = hist;
  const slice = keys.slice(box.start, box.end).sort((a, b) => axisOf(a, box.axis) - axisOf(b, box.axis));
  for (let i = 0; i < slice.length; i++) keys[box.start + i] = slice[i];
  let seen = 0, cut = box.start + 1;
  for (let i = box.start; i < box.end - 1; i++) {
    seen += counts[keys[i]];
    cut = i + 1;
    if (seen * 2 >= box.pop) break;
  }
  return [boxOf(hist, box.start, cut), boxOf(hist, cut, box.end)];
}

/**
 * Median cut. Returns the dominant colours, most covered first.
 * @param {Uint8ClampedArray|Uint8Array|number[]} rgba
 * @param {number} count how many colours are wanted (clamped to LIMITS).
 * @returns {{colors: Array<{r,g,b,count,share}>, pixels: number, distinct: number}}
 */
export function quantize(rgba, count = 6) {
  const wanted = clampInt(count, LIMITS.minColors, LIMITS.maxColors, 6);
  const hist = buildHistogram(rgba);
  if (!hist.pixels) fail('noPixels');

  let boxes = [boxOf(hist, 0, hist.keys.length)];
  // Bounded on both sides: a box only ever splits into two, and the loop stops
  // the moment nothing is splittable — a flat image never spins here.
  for (let guard = 0; guard < LIMITS.maxSplits && boxes.length < wanted; guard++) {
    let pick = -1, best = 0;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (b.end - b.start < 2 || b.volume < 2) continue;
      const score = b.pop * b.volume;
      if (score > best) { best = score; pick = i; }
    }
    if (pick < 0) break;
    boxes = boxes.slice(0, pick).concat(split(hist, boxes[pick]), boxes.slice(pick + 1));
  }

  const colors = boxes
    .filter((b) => b.pop > 0)
    .map((b) => ({ ...b.color, count: b.pop, share: b.pop / hist.pixels }))
    .sort((a, b) => b.count - a.count || b.share - a.share);
  return { colors, pixels: hist.pixels, distinct: hist.keys.length };
}

/* ------------------------------ WCAG verdicts ----------------------------- */

/** The four WCAG 2.1 thresholds, from the same ratio. */
export function wcag(ratio) {
  return {
    ratio,
    aaNormal: ratio >= 4.5,
    aaLarge: ratio >= 3,
    aaaNormal: ratio >= 7,
    aaaLarge: ratio >= 4.5,
  };
}

/** Best readable ink on this colour used as a background: white or black. */
export function bestInk(color) {
  const onWhite = contrast(color, WHITE), onBlack = contrast(color, BLACK);
  return onWhite >= onBlack ? { ink: WHITE, ratio: onWhite } : { ink: BLACK, ratio: onBlack };
}

/**
 * One swatch, everything the interface needs to print about it.
 * @param {{r,g,b,count?,share?}} color
 * @param {number} index its rank in the palette, from 0.
 */
export function describeSwatch(color, index = 0) {
  const rgb = { r: color.r, g: color.g, b: color.b };
  const hsl = rgbToHsl(rgb);
  return {
    index,
    rgb,
    share: typeof color.share === 'number' ? color.share : 0,
    count: typeof color.count === 'number' ? color.count : 0,
    hex: toHex(rgb),
    rgbText: `rgb(${rgb.r} ${rgb.g} ${rgb.b})`,
    hsl,
    hslText: `hsl(${hsl.h} ${hsl.s}% ${hsl.l}%)`,
    onWhite: wcag(contrast(rgb, WHITE)),
    onBlack: wcag(contrast(rgb, BLACK)),
    ink: bestInk(rgb).ink,
  };
}

export const describePalette = (colors) => colors.map((c, i) => describeSwatch(c, i));

/**
 * Text-on-background pairs that clear AA (4.5:1). White and black join the
 * candidates, because a palette that reads nowhere against itself still has to
 * offer something usable.
 * @returns {Array<{fg: string, bg: string, ratio: number, aaaNormal: boolean}>}
 */
export function aaPairs(swatches, { min = 4.5, limit = 12 } = {}) {
  const pool = [
    ...swatches.map((s) => ({ hex: s.hex, rgb: s.rgb })),
    { hex: toHex(WHITE), rgb: WHITE },
    { hex: toHex(BLACK), rgb: BLACK },
  ];
  const seen = new Set();
  const out = [];
  for (const bg of pool) {
    for (const fg of pool) {
      if (fg.hex === bg.hex) continue;
      const key = `${fg.hex}>${bg.hex}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const ratio = contrast(fg.rgb, bg.rgb);
      if (ratio >= min) out.push({ fg: fg.hex, bg: bg.hex, ratio, aaaNormal: ratio >= 7 });
    }
  }
  out.sort((a, b) => b.ratio - a.ratio || (a.fg + a.bg < b.fg + b.bg ? -1 : 1));
  return out.slice(0, Math.max(0, Math.trunc(limit) || 0));
}

/* -------------------------------- Exports -------------------------------- */

/** Anything that could become a CSS identifier or a JSON key is filtered down
    to `[a-z0-9-]`: a prefix typed by the user never becomes syntax, and never
    becomes `__proto__` either. */
export function safePrefix(prefix, fallback = 'color') {
  const cleaned = String(prefix ?? '').toLowerCase().normalize('NFKD')
    .replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return /^[a-z]/.test(cleaned) ? cleaned : fallback;
}

const named = (swatches, prefix) => swatches.map((s, i) => ({ name: `${prefix}-${i + 1}`, swatch: s }));

export function toCssVars(swatches, prefix = 'color') {
  const p = safePrefix(prefix);
  const lines = named(swatches, p).map(({ name, swatch }) => `  --${name}: ${swatch.hex};`);
  return `:root {\n${lines.join('\n')}\n}`;
}

export function toScssVars(swatches, prefix = 'color') {
  const p = safePrefix(prefix);
  return named(swatches, p).map(({ name, swatch }) => `$${name}: ${swatch.hex};`).join('\n');
}

/**
 * Design-token object. Built on a null prototype, so a crafted prefix cannot
 * reach `Object.prototype` on the way through.
 */
export function toTokens(swatches, prefix = 'color') {
  const p = safePrefix(prefix);
  const colors = Object.create(null);
  for (const { name, swatch } of named(swatches, p)) {
    if (name === '__proto__' || name === 'constructor' || name === 'prototype') continue;
    colors[name] = {
      value: swatch.hex,
      rgb: [swatch.rgb.r, swatch.rgb.g, swatch.rgb.b],
      hsl: [swatch.hsl.h, swatch.hsl.s, swatch.hsl.l],
      share: Math.round(swatch.share * 10000) / 10000,
      contrast: {
        white: Math.round(swatch.onWhite.ratio * 100) / 100,
        black: Math.round(swatch.onBlack.ratio * 100) / 100,
      },
    };
  }
  return { color: colors };
}

export const toJson = (swatches, prefix = 'color') =>
  JSON.stringify(toTokens(swatches, prefix), null, 2);

export const toHexList = (swatches) => swatches.map((s) => s.hex).join('\n');

export const toRgbList = (swatches) => swatches.map((s) => s.rgbText).join('\n');

export const toHslList = (swatches) => swatches.map((s) => s.hslText).join('\n');

export const FORMATS = Object.freeze(['hex', 'rgb', 'hsl', 'css', 'scss', 'json']);

/** One entry point for the interface: format id → text. */
export function formatPalette(swatches, format, prefix = 'color') {
  switch (format) {
    case 'rgb': return toRgbList(swatches);
    case 'hsl': return toHslList(swatches);
    case 'css': return toCssVars(swatches, prefix);
    case 'scss': return toScssVars(swatches, prefix);
    case 'json': return toJson(swatches, prefix);
    case 'hex':
    default: return toHexList(swatches);
  }
}
