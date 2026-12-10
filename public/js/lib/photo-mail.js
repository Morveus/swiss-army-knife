/* A photo for an email: no metadata left, and under a size limit.

   The pixels are the browser's business (a canvas decodes and re-encodes);
   what lives here is the arithmetic around them, pure and tested:

   - the search for the largest size that fits under the limit. Encoding is
     the expensive step, so the search is handed an `encode(width, height,
     quality)` callback and spends as few calls as it can: one at full size,
     then a guess from the "bytes grow with the pixel count" model, then a
     bracket narrowed until a few pixels apart;
   - the order of the sacrifices: size first, quality only once the picture is
     already down to a floor where shrinking it more would hurt more than a
     few JPEG points do;
   - the neutral name of the file that comes out, which never repeats the
     original one (a camera name, a date, sometimes a place);
   - the final pass over the produced bytes, which proves that no metadata
     block survived instead of trusting the canvas to have dropped them. */

import { stripMetadata, metadataSegments, readMetadata } from './image-meta.js';

/** 1 MB, counted the way mail servers and file pickers count it. */
export const DEFAULT_TARGET = 1000 * 1000;

/** The quality asked for when nothing has to give. */
export const DEFAULT_QUALITY = 90;

/** Below this, JPEG artefacts start to show on a photo: the last resort stops here. */
export const QUALITY_FLOOR = 70;

/** Step of the quality last resort, in JPEG points. */
export const QUALITY_STEP = 5;

/** The long side the size search goes down to before touching the quality. */
export const SIZE_FLOOR = 1280;

/** Absolute minimum long side, past every other sacrifice. */
export const MIN_LONG_SIDE = 160;

/** Limits accepted for the target, in bytes. */
export const TARGET_MIN = 50 * 1000;
export const TARGET_MAX = 50 * 1000 * 1000;

/** The targets offered as one tap, in bytes. */
export const TARGET_PRESETS = [500 * 1000, 1000 * 1000, 2000 * 1000, 5000 * 1000];

/** Encodes spent on one photo, at most. Each one is a full canvas `toBlob`. */
export const MAX_ENCODES = 14;

const finite = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

/** A target in bytes, kept within bounds. Anything unreadable gives 1 MB. */
export function clampTarget(bytes) {
  const n = Math.round(finite(bytes, DEFAULT_TARGET));
  if (n <= 0) return DEFAULT_TARGET;
  return Math.min(TARGET_MAX, Math.max(TARGET_MIN, n));
}

/** A quality in JPEG points (1 to 100), kept within bounds. */
export function clampQualityPoints(q) {
  const n = Math.round(finite(q, DEFAULT_QUALITY));
  return Math.min(100, Math.max(QUALITY_FLOOR, n));
}

/** Width and height for a long side, the ratio of `width × height` kept. */
export function sizeForLongSide(width, height, longSide) {
  const w = Math.max(1, Math.round(finite(width, 1)));
  const h = Math.max(1, Math.round(finite(height, 1)));
  const long = Math.max(1, Math.round(finite(longSide, Math.max(w, h))));
  if (w >= h) return { width: long, height: Math.max(1, Math.round((long * h) / w)) };
  return { width: Math.max(1, Math.round((long * w) / h)), height: long };
}

/**
 * Finds the largest picture that weighs at most `target` bytes.
 *
 * `encode(width, height, quality)` must resolve to `{ size, ...anything }`;
 * whatever it resolves to is handed back as `result`, so the caller gets the
 * blob it already paid for instead of encoding the winner twice.
 *
 * Order of the sacrifices:
 *   1. the full size at `quality`; if it fits, nothing else is tried;
 *   2. smaller sizes at `quality`, down to `sizeFloor` on the long side;
 *   3. at that floor, the quality lowered by `QUALITY_STEP` down to
 *      `qualityFloor` — and if a lower quality fits, the size is searched
 *      again from the floor upwards at that quality;
 *   4. below the floor at `qualityFloor`, down to `MIN_LONG_SIDE`.
 *
 * Resolves to `{ result, width, height, quality, fits, encodes, steps }`.
 * `fits` is false only when even the smallest picture tried is too heavy:
 * `result` is then the lightest one seen, never nothing.
 */
export async function fitUnderTarget({
  width, height, target = DEFAULT_TARGET, quality = DEFAULT_QUALITY,
  sizeFloor = SIZE_FLOOR, qualityFloor = QUALITY_FLOOR, maxEncodes = MAX_ENCODES, encode,
} = {}) {
  if (typeof encode !== 'function') throw new TypeError('encode is required');
  const w0 = Math.max(1, Math.round(finite(width, 1)));
  const h0 = Math.max(1, Math.round(finite(height, 1)));
  const limit = clampTarget(target);
  const q0 = clampQualityPoints(quality);
  const qMin = Math.min(q0, clampQualityPoints(qualityFloor));
  const full = Math.max(w0, h0);
  const floor = Math.min(full, Math.max(MIN_LONG_SIDE, Math.round(finite(sizeFloor, SIZE_FLOOR))));
  const budget = Math.max(3, Math.round(finite(maxEncodes, MAX_ENCODES)));

  const seen = new Map();
  const steps = [];
  let lightest = null;
  let encodes = 0;

  /* One cached encode. A size asked twice costs nothing the second time. */
  const tryAt = async (long, q) => {
    const key = `${long}@${q}`;
    if (seen.has(key)) return seen.get(key);
    const dims = sizeForLongSide(w0, h0, long);
    encodes++;
    const result = await encode(dims.width, dims.height, q);
    const size = finite(result?.size, Infinity);
    const entry = { long, quality: q, ...dims, size, fits: size <= limit, result };
    seen.set(key, entry);
    steps.push({ width: dims.width, height: dims.height, quality: q, size, fits: entry.fits });
    if (!lightest || size < lightest.size) lightest = entry;
    return entry;
  };

  /* The largest long side in [lo, hi] that fits at quality q, `lo` known to
     fit (or null), `hi` known not to. Bytes grow roughly with the pixel
     count, so the next guess scales the side by the square root of the
     ratio — two or three encodes usually land within a percent. */
  const search = async (q, hiEntry, loEntry) => {
    let hi = hiEntry;
    let lo = loEntry;
    const close = () => lo && hi && (hi.long - lo.long <= Math.max(8, Math.round(hi.long * 0.01)));
    while (encodes < budget && !close()) {
      let guess;
      if (lo && hi) {
        // Interpolate on √size between the bracket ends, then stay strictly inside.
        const a = Math.sqrt(Math.max(1, lo.size));
        const b = Math.sqrt(Math.max(1, hi.size));
        const t = b > a ? (Math.sqrt(limit) - a) / (b - a) : 0.5;
        guess = Math.round(lo.long + (hi.long - lo.long) * Math.min(0.9, Math.max(0.1, t)));
      } else {
        guess = Math.floor(hi.long * Math.sqrt(limit / Math.max(1, hi.size)) * 0.97);
      }
      const lower = lo ? lo.long + 1 : floor;
      guess = Math.min(hi.long - 1, Math.max(lower, guess));
      if (guess < lower) break;
      const at = await tryAt(guess, q);
      if (at.fits) lo = at;
      else {
        hi = at;
        if (!lo && guess === floor) break;   // the floor itself is too heavy
      }
    }
    return lo;
  };

  const done = (entry, fits) => ({
    result: entry.result, width: entry.width, height: entry.height,
    quality: entry.quality, fits, encodes, steps,
  });

  // 1. As it is.
  const first = await tryAt(full, q0);
  if (first.fits) return done(first, true);

  // 2. Smaller, same quality, down to the floor.
  let best = await search(q0, first, null);
  if (best) return done(best, true);

  // 3. At the floor, give up quality points one step at a time.
  let floorEntry = await tryAt(floor, q0);
  for (let q = q0 - QUALITY_STEP; q >= qMin && !floorEntry.fits && encodes < budget; q -= QUALITY_STEP) {
    floorEntry = await tryAt(floor, q);
  }
  if (floorEntry.fits) {
    // That quality may leave room above the floor: take it back.
    const above = floor < full ? await tryAt(full, floorEntry.quality) : null;
    if (above?.fits) return done(above, true);
    best = above ? await search(floorEntry.quality, above, floorEntry) : floorEntry;
    return done(best || floorEntry, true);
  }

  // 4. Below the floor, at the lowest quality allowed.
  const q = floorEntry.quality;
  const minLong = Math.min(floor, MIN_LONG_SIDE);
  let hi = floorEntry;
  while (encodes < budget && hi.long > minLong) {
    const guess = Math.max(minLong, Math.min(hi.long - 1,
      Math.floor(hi.long * Math.sqrt(limit / Math.max(1, hi.size)) * 0.95)));
    const at = await tryAt(guess, q);
    if (at.fits) return done(at, true);
    hi = at;
  }
  return done(lightest, false);
}

/**
 * The name of the file that comes out. Never the original one: a phone names
 * its photos after the date and the time, sometimes the place. `base` is what
 * the user typed (sanitised, `photo` when empty); a batch is numbered.
 */
export function neutralName(base, index = 0, count = 1) {
  const safe = String(base ?? '')
    .normalize('NFC')
    .replace(/\.(jpe?g|png|webp|heic|heif|avif|gif)$/i, '')
    .replace(/[^\p{L}\p{N} _-]+/gu, '-')
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 60) || 'photo';
  const n = Math.max(0, Math.round(finite(index, 0)));
  return finite(count, 1) > 1 ? `${safe}-${n + 1}.jpg` : `${safe}.jpg`;
}

/**
 * A size in decimal units, the ones a mail client uses: 1 MB is 1 000 000
 * bytes. Returns the number and a unit id (`b`, `kb`, `mb`) for i18n.
 */
export function decimalSize(bytes) {
  const n = Math.max(0, finite(bytes, 0));
  if (n < 1000) return { value: Math.round(n), unit: 'b' };
  if (n < 1000 * 1000) return { value: Math.round(n / 1000), unit: 'kb' };
  const mb = n / (1000 * 1000);
  return { value: mb < 10 ? Math.round(mb * 100) / 100 : Math.round(mb * 10) / 10, unit: 'mb' };
}

/**
 * What a source file gives away, counted for the "before" column: EXIF, XMP
 * and IPTC entries, whether a GPS fix is in there, and how many blocks of
 * metadata the container holds. Unknown containers (HEIC) report `known:
 * false` — the re-encoding cleans them all the same, but nothing is counted.
 */
export function metadataSummary(input) {
  const report = readMetadata(input);
  const known = report.format === 'jpeg' || report.format === 'png' || report.format === 'webp';
  const blocks = report.segments.filter((s) => s.kind !== 'structure').length;
  const gpsTags = report.exif.filter((e) => e.group === 'gps').length;
  return {
    known,
    format: report.format,
    entries: report.exif.length + report.xmp.length + report.iptc.length,
    blocks,
    gps: !!report.gps || gpsTags > 0,
    gpsText: report.gps?.text || '',
    sensitive: report.sensitiveCount || 0,
    orientation: report.orientation || 1,
  };
}

/**
 * The last pass over the produced JPEG: every metadata block removed again,
 * then the bytes read back. `clean` is what the screen shows, and it is
 * measured on the very bytes that will be downloaded or shared.
 */
export function finalizeJpeg(input) {
  const stripped = stripMetadata(input);
  const left = metadataSegments(stripped.bytes);
  const after = readMetadata(stripped.bytes);
  return {
    bytes: stripped.bytes,
    removed: stripped.removed,
    clean: left.length === 0 && after.exif.length === 0 && !after.gps,
    jpeg: stripped.format === 'jpeg',
  };
}
