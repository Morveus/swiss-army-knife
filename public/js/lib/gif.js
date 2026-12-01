/* Pure helpers for the video → GIF converter: option validation, ffmpeg
   argument construction and size estimation.

   Nothing here touches the DOM, ffmpeg or a file. The point is that the two
   command lines handed to ffmpeg.wasm are built *only* from numbers that went
   through `normalizeOptions` and from a closed list of dithering names — never
   by pasting a string that came from the user. That is what the tests cover.

   Timecodes are integer milliseconds, as in `lib/audio.js`, whose
   `parseTimecode` / `formatTimecode` / `extractName` this tool reuses. */

/** Hard ceilings. A GIF is uncompressed video with a 256-colour palette: an
    unbounded one exhausts the tab's memory long before it finishes writing. */
export const LIMITS = {
  minMs: 100,               // below that there is nothing to animate
  maxMs: 30_000,            // 30 s of GIF is already several tens of megabytes
  minFps: 1,
  maxFps: 30,
  minWidth: 64,
  maxWidth: 1280,
  minColors: 2,
  maxColors: 256,
  maxFrames: 600,           // frames × pixels is what actually blows up
  maxPixels: 200_000_000,   // total decoded pixels of the animation
  maxBayerScale: 5,
};

/** The dithering modes of `paletteuse`, and nothing else. */
export const DITHERS = ['none', 'bayer', 'floyd_steinberg', 'sierra2', 'sierra2_4a'];

/** Advisory size thresholds, in bytes. */
export const SIZE_WARN = 8 * 1024 * 1024;
export const SIZE_DANGER = 25 * 1024 * 1024;

const int = (value, fallback) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? n : fallback;
};

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** Seconds with three decimals — never a locale comma, never an exponent. */
const sec = (ms) => (Math.max(0, Math.round(Number(ms) || 0)) / 1000).toFixed(3);

/**
 * Reads a raw option bag into values that are safe to interpolate into an
 * ffmpeg filter chain, and says what it had to clamp.
 *
 * Only named properties are read, so a `__proto__` or `constructor` key in the
 * input is inert: it is never a key we look up, and the result is a fresh
 * object literal.
 *
 * `duration` is the source's length in ms. `sourceWidth` / `sourceHeight`, when
 * known, let the pixel budget shrink the output rather than let the tab die.
 *
 * Returns `{ start, end, fps, width, colors, dither, bayerScale, loop, notes }`
 * where `notes` lists the ceilings that actually bit: `duration`, `fps`,
 * `width`, `colors`, `frames`, `pixels`, `dither`.
 */
export function normalizeOptions(input, duration, { sourceWidth = 0, sourceHeight = 0 } = {}) {
  const o = input && typeof input === 'object' ? input : {};
  const notes = [];

  const dur = Math.max(0, int(duration, 0));

  let start = clamp(Math.max(0, int(o.start, 0)), 0, dur);
  let end = clamp(Math.max(0, int(o.end, dur)), 0, dur);
  if (end < start) [start, end] = [end, start];

  if (end - start < LIMITS.minMs) {
    end = Math.min(dur, start + LIMITS.minMs);
    start = Math.max(0, Math.min(start, end - LIMITS.minMs));
  }
  if (end - start > LIMITS.maxMs) { end = start + LIMITS.maxMs; notes.push('duration'); }

  let fps = clamp(int(o.fps, 12), LIMITS.minFps, LIMITS.maxFps);
  if (fps !== int(o.fps, fps)) notes.push('fps');

  // GIF has no odd-size problem, but `scale=w:-2` keeps the chroma maths happy
  // on the source side and avoids a rounding surprise on the height.
  const askedWidth = int(o.width, 480);
  let width = clamp(askedWidth, LIMITS.minWidth, LIMITS.maxWidth);
  if (width !== askedWidth) notes.push('width');
  if (sourceWidth > 0) width = Math.min(width, Math.max(LIMITS.minWidth, Math.round(sourceWidth)));
  width -= width % 2;

  const askedColors = int(o.colors, 128);
  const colors = clamp(askedColors, LIMITS.minColors, LIMITS.maxColors);
  if (colors !== askedColors) notes.push('colors');

  const dither = DITHERS.includes(o.dither) ? o.dither : 'sierra2_4a';
  if (o.dither !== undefined && dither !== o.dither) notes.push('dither');

  const bayerScale = clamp(int(o.bayerScale, 3), 1, LIMITS.maxBayerScale);
  const loop = o.loop === undefined ? true : !!o.loop;

  // Frame budget: too many frames and the palette pass alone takes minutes.
  let seconds = (end - start) / 1000;
  if (Math.ceil(seconds * fps) > LIMITS.maxFrames) {
    fps = Math.max(LIMITS.minFps, Math.floor(LIMITS.maxFrames / Math.max(seconds, 0.001)));
    if (Math.ceil(seconds * fps) > LIMITS.maxFrames) {
      end = start + Math.round((LIMITS.maxFrames / fps) * 1000);
      seconds = (end - start) / 1000;
    }
    notes.push('frames');
  }

  // Pixel budget: the same number of frames at half the width is four times
  // cheaper, so the width is what gives way.
  const ratio = sourceWidth > 0 && sourceHeight > 0 ? sourceHeight / sourceWidth : 9 / 16;
  const frames = Math.max(1, Math.ceil(seconds * fps));
  if (frames * width * (width * ratio) > LIMITS.maxPixels) {
    const fit = Math.floor(Math.sqrt(LIMITS.maxPixels / (frames * ratio)));
    width = Math.max(LIMITS.minWidth, fit - (fit % 2));
    notes.push('pixels');
  }

  return { start, end, fps, width, colors, dither, bayerScale, loop, notes };
}

/** Output height for a given source, keeping the aspect ratio and staying even. */
export function outputHeight(width, sourceWidth, sourceHeight) {
  const w = Math.max(1, Math.round(Number(width) || 0));
  const sw = Math.round(Number(sourceWidth) || 0);
  const sh = Math.round(Number(sourceHeight) || 0);
  if (sw <= 0 || sh <= 0) return Math.max(2, Math.round(w * 9 / 16) & ~1);
  const h = Math.round((w * sh) / sw);
  return Math.max(2, h - (h % 2));
}

/** Number of frames the animation will hold. */
export function frameCount({ start, end, fps }) {
  const seconds = Math.max(0, (Number(end) || 0) - (Number(start) || 0)) / 1000;
  return Math.max(1, Math.ceil(seconds * Math.max(1, Math.round(Number(fps) || 1))));
}

/** The shared part of both passes: sampling rate then scaling. */
export function filterChain({ fps, width }) {
  const f = clamp(Math.round(Number(fps) || 1), LIMITS.minFps, LIMITS.maxFps);
  const w = clamp(Math.round(Number(width) || LIMITS.minWidth), LIMITS.minWidth, LIMITS.maxWidth);
  return `fps=${f},scale=${w - (w % 2)}:-2:flags=lanczos`;
}

/** `paletteuse`'s `dither=` value, Bayer carrying its scale. */
export function ditherSpec({ dither, bayerScale }) {
  const name = DITHERS.includes(dither) ? dither : 'sierra2_4a';
  if (name !== 'bayer') return name;
  return `bayer:bayer_scale=${clamp(Math.round(Number(bayerScale) || 3), 1, LIMITS.maxBayerScale)}`;
}

/**
 * First pass: a palette computed over the extract itself, which is what makes
 * the difference between a decent GIF and a muddy one.
 */
export function paletteArgs(options, { input = 'input', palette = 'palette.png' } = {}) {
  const o = options;
  return [
    '-ss', sec(o.start), '-t', sec(o.end - o.start),
    '-i', input,
    '-vf', `${filterChain(o)},palettegen=max_colors=${clamp(Math.round(Number(o.colors) || 128), LIMITS.minColors, LIMITS.maxColors)}:stats_mode=full`,
    '-frames:v', '1',
    '-y', palette,
  ];
}

/** Second pass: the same extract, mapped onto that palette. */
export function gifArgs(options, { input = 'input', palette = 'palette.png', output = 'output.gif' } = {}) {
  const o = options;
  return [
    '-ss', sec(o.start), '-t', sec(o.end - o.start),
    '-i', input, '-i', palette,
    '-lavfi', `${filterChain(o)}[v];[v][1:v]paletteuse=dither=${ditherSpec(o)}`,
    '-loop', o.loop ? '0' : '-1',
    '-an', '-y', output,
  ];
}

/**
 * Rough weight of the result, before spending a minute producing it.
 *
 * A GIF frame is LZW over palette indices: the cost per pixel follows the
 * palette depth, and dithering — which sprinkles noise the compressor cannot
 * factor out — inflates it by roughly half. The estimate is deliberately an
 * order of magnitude, not a promise; it exists to catch "that is going to be
 * 200 MB" before the fact.
 */
export function estimateBytes({ width, height, fps, start, end, colors, dither }) {
  const w = Math.max(1, Math.round(Number(width) || 0));
  const h = Math.max(1, Math.round(Number(height) || 0));
  const frames = frameCount({ start, end, fps });
  const palette = clamp(Math.round(Number(colors) || 128), LIMITS.minColors, LIMITS.maxColors);
  const bits = Math.max(1, Math.ceil(Math.log2(palette)));
  const perPixel = (bits / 8) * (dither && dither !== 'none' ? 0.62 : 0.42);
  return Math.round(800 + palette * 3 + frames * w * h * perPixel);
}

/** `ok` under 8 MB, `warn` under 25 MB, `danger` beyond. */
export function sizeVerdict(bytes) {
  const n = Number(bytes) || 0;
  if (n >= SIZE_DANGER) return 'danger';
  if (n >= SIZE_WARN) return 'warn';
  return 'ok';
}
