/* Interactive cropping: the arithmetic of a selection rectangle, and of the
   loupe that lets one aim at a single pixel.

   Everything here is expressed in the pixels of the *source* image, never in
   the pixels the screen happens to be showing. That is the whole point: the
   picture is displayed scaled down to fit a frame, but a crop that came out
   one pixel short because the maths ran on a 0.37 scale factor would be a
   crop nobody can trust. The view converts a pointer position into image
   coordinates once (`toImagePoint`), and from there every function below
   speaks integers of the original.

   Three families live here:

   - the rectangle. Creating it from a drag, moving it, resizing it from one
     of eight handles, holding a ratio, nudging it a pixel at a time with the
     keyboard. All of them answer a rectangle that is inside the image and at
     least one pixel wide, whatever they were handed — a pointer event during
     a fast drag routinely reports a position outside the element;

   - the loupe. Where to put the window so it never sits under the cursor and
     never leaves the frame, and which source rectangle to magnify. The
     second one matters at the edges: `drawImage` silently rescales a source
     rectangle that sticks out of the image, which would distort the zoom
     exactly where precision is needed most. So the clipping is computed
     here, and the destination offset with it;

   - the output. Which format an export should be in, and under which name.

   No DOM, no canvas: the tool draws what these functions describe, and the
   tests check the arithmetic without a browser. */

import { MIME, EXTENSION, outputName as metaOutputName } from './image-meta.js';

/* --------------------------------- limits -------------------------------- */

export const LIMITS = {
  /** Below this, a selection is not a crop; it is a mis-click. */
  minSide: 1,
  /** The loupe's magnification, and the bounds the slider is kept inside. */
  minZoom: 2,
  maxZoom: 24,
  /** The loupe window is square, and this is its side in CSS pixels. */
  loupeSide: 148,
  /** Distance, in displayed pixels, at which a handle answers to the pointer. */
  grabRadius: 12,
};

/** The eight handles, corners first. `inside` is the body of the rectangle. */
export const HANDLES = ['nw', 'ne', 'se', 'sw', 'n', 'e', 's', 'w'];

export const isHandle = (value) => HANDLES.includes(String(value));

/** The offered aspect ratios. `free` is the absence of a constraint. */
export const RATIOS = ['free', '1:1', '4:3', '3:2', '16:9', '9:16'];

export const isRatio = (value) => RATIOS.includes(String(value));

/** The number a ratio id stands for; 0 when there is no constraint. */
export function ratioValue(id) {
  const key = String(id);
  if (!isRatio(key) || key === 'free') return 0;
  const [w, h] = key.split(':').map(Number);
  return h > 0 ? w / h : 0;
}

/* -------------------------------- helpers -------------------------------- */

const finite = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

/** A bounds object made safe: at least 1×1, integers. */
export function normalizeBounds(bounds) {
  const w = Math.max(1, Math.round(finite(bounds?.width ?? bounds?.w, 1)));
  const h = Math.max(1, Math.round(finite(bounds?.height ?? bounds?.h, 1)));
  return { width: w, height: h };
}

/**
 * Any object into a rectangle that is inside `bounds`, integral, and at least
 * `LIMITS.minSide` on each side. A rectangle read back from `localStorage` or
 * produced mid-drag goes through here before anyone draws it.
 */
export function clampRect(rect, bounds) {
  const b = normalizeBounds(bounds);
  const w0 = Math.round(finite(rect?.w, b.width));
  const h0 = Math.round(finite(rect?.h, b.height));
  const w = clamp(Math.abs(w0) || LIMITS.minSide, LIMITS.minSide, b.width);
  const h = clamp(Math.abs(h0) || LIMITS.minSide, LIMITS.minSide, b.height);
  const x = clamp(Math.round(finite(rect?.x, 0)), 0, b.width - w);
  const y = clamp(Math.round(finite(rect?.y, 0)), 0, b.height - h);
  return { x, y, w, h };
}

/** The whole image, as a selection. */
export const fullRect = (bounds) => {
  const b = normalizeBounds(bounds);
  return { x: 0, y: 0, w: b.width, h: b.height };
};

/** A displayed position (CSS pixels inside the frame) into image pixels. */
export function toImagePoint(point, scale, bounds) {
  const b = normalizeBounds(bounds);
  const k = finite(scale, 1) || 1;
  return {
    x: clamp(Math.round(finite(point?.x) / k), 0, b.width),
    y: clamp(Math.round(finite(point?.y) / k), 0, b.height),
  };
}

/**
 * The factor the image is displayed at so it fits `frame`. Never enlarges:
 * a picture smaller than the frame is shown at its own size, because an
 * upscaled preview would invite aiming at pixels that do not exist.
 */
export function fitScale(imageWidth, imageHeight, frameWidth, frameHeight) {
  const iw = Math.max(1, finite(imageWidth, 1));
  const ih = Math.max(1, finite(imageHeight, 1));
  const fw = Math.max(1, finite(frameWidth, 1));
  const fh = Math.max(1, finite(frameHeight, 1));
  return Math.min(1, fw / iw, fh / ih);
}

/* ------------------------------- the drag -------------------------------- */

/**
 * Two corners of a drag into a rectangle. The points arrive in whatever order
 * the pointer went, so both are ordered here; a drag that never moved gives
 * the minimum rectangle rather than an empty one.
 */
export function rectFromPoints(a, b, bounds, ratio = 0) {
  const box = normalizeBounds(bounds);
  const ax = clamp(Math.round(finite(a?.x)), 0, box.width);
  const ay = clamp(Math.round(finite(a?.y)), 0, box.height);
  const bx = clamp(Math.round(finite(b?.x)), 0, box.width);
  const by = clamp(Math.round(finite(b?.y)), 0, box.height);

  const handle = `${by < ay ? 'n' : 's'}${bx < ax ? 'w' : 'e'}`;
  const base = {
    x: Math.min(ax, bx),
    y: Math.min(ay, by),
    w: Math.max(LIMITS.minSide, Math.abs(bx - ax)),
    h: Math.max(LIMITS.minSide, Math.abs(by - ay)),
  };
  const r = ratioValue(ratio) || finite(ratio, 0);
  if (r > 0) return withRatio(base, handle, r, box);
  return clampRect(base, box);
}

/* ------------------------------ moving it -------------------------------- */

/** The rectangle translated, its size untouched, kept inside the image. */
export function moveRect(rect, dx, dy, bounds) {
  const b = normalizeBounds(bounds);
  const r = clampRect(rect, b);
  return {
    x: clamp(r.x + Math.round(finite(dx)), 0, b.width - r.w),
    y: clamp(r.y + Math.round(finite(dy)), 0, b.height - r.h),
    w: r.w,
    h: r.h,
  };
}

/* ----------------------------- resizing it ------------------------------- */

/* A ratio constraint has to know what stays put. Dragging the east edge keeps
   the west edge where it is and grows the height around the centre; dragging
   a corner keeps the opposite corner. Once the ideal size is known it is
   shrunk — never moved — until it fits the image, so the anchor really is an
   anchor. */
function withRatio(rect, handle, ratio, bounds) {
  const b = normalizeBounds(bounds);
  const key = isHandle(handle) ? String(handle) : 'se';
  const west = key.includes('w');
  const north = key.includes('n');
  const horizontal = west || key.includes('e');
  const vertical = north || key.includes('s');

  let w = Math.max(LIMITS.minSide, rect.w);
  let h = Math.max(LIMITS.minSide, rect.h);
  // A corner and a horizontal edge are driven by the width; a vertical edge
  // by the height. For a corner the width leads, which is what makes dragging
  // a corner feel like scaling rather than like fighting the constraint.
  if (horizontal) h = w / ratio;
  else w = h * ratio;

  // Where the shape hangs from, and how much room it has in that direction.
  const fixedX = west ? rect.x + rect.w : rect.x;
  const fixedY = north ? rect.y + rect.h : rect.y;
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;

  const roomX = horizontal ? (west ? fixedX : b.width - fixedX) : 2 * Math.min(cx, b.width - cx);
  const roomY = vertical ? (north ? fixedY : b.height - fixedY) : 2 * Math.min(cy, b.height - cy);

  const shrink = Math.min(1, roomX / w, roomY / h);
  if (shrink < 1 && shrink > 0) { w *= shrink; h *= shrink; }

  const x = horizontal ? (west ? fixedX - w : fixedX) : cx - w / 2;
  const y = vertical ? (north ? fixedY - h : fixedY) : cy - h / 2;

  return clampRect({ x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) }, b);
}

/**
 * One handle dragged to `point`. The opposite side stays where it is, the
 * rectangle never turns inside out (a west handle pushed past the east edge
 * stops one pixel short of it), and `ratio` — a number or a ratio id — holds
 * the shape if there is one.
 */
export function resizeRect(rect, handle, point, bounds, ratio = 0) {
  const b = normalizeBounds(bounds);
  const r = clampRect(rect, b);
  const key = isHandle(handle) ? String(handle) : 'se';
  const px = clamp(Math.round(finite(point?.x)), 0, b.width);
  const py = clamp(Math.round(finite(point?.y)), 0, b.height);

  let left = r.x;
  let top = r.y;
  let right = r.x + r.w;
  let bottom = r.y + r.h;

  if (key.includes('w')) left = Math.min(px, right - LIMITS.minSide);
  if (key.includes('e')) right = Math.max(px, left + LIMITS.minSide);
  if (key.includes('n')) top = Math.min(py, bottom - LIMITS.minSide);
  if (key.includes('s')) bottom = Math.max(py, top + LIMITS.minSide);

  const box = { x: left, y: top, w: right - left, h: bottom - top };
  const value = ratioValue(ratio) || finite(ratio, 0);
  if (value > 0) return withRatio(box, key, value, b);
  return clampRect(box, b);
}

/** A ratio imposed on an existing selection, hung from its top-left corner. */
export function applyRatio(rect, ratio, bounds) {
  const b = normalizeBounds(bounds);
  const r = clampRect(rect, b);
  const value = ratioValue(ratio) || finite(ratio, 0);
  if (!(value > 0)) return r;
  return withRatio(r, 'se', value, b);
}

/**
 * A keyboard nudge: the arrows move the whole rectangle when nothing is held,
 * and the active handle when one is. One pixel of the source, per press.
 */
export function nudgeRect(rect, handle, dx, dy, bounds, ratio = 0) {
  const b = normalizeBounds(bounds);
  const r = clampRect(rect, b);
  if (!isHandle(handle)) return moveRect(r, dx, dy, b);
  const point = handlePoint(r, handle);
  return resizeRect(r, handle, { x: point.x + Math.round(finite(dx)), y: point.y + Math.round(finite(dy)) }, b, ratio);
}

/* ------------------------------- hit testing ----------------------------- */

/** Where a handle sits, in image pixels. */
export function handlePoint(rect, handle) {
  const r = {
    x: finite(rect?.x), y: finite(rect?.y),
    w: Math.max(1, finite(rect?.w, 1)), h: Math.max(1, finite(rect?.h, 1)),
  };
  const key = isHandle(handle) ? String(handle) : 'se';
  const x = key.includes('w') ? r.x : key.includes('e') ? r.x + r.w : r.x + r.w / 2;
  const y = key.includes('n') ? r.y : key.includes('s') ? r.y + r.h : r.y + r.h / 2;
  return { x: Math.round(x), y: Math.round(y) };
}

/**
 * What the pointer is over: a handle id, `'inside'`, or `null`.
 *
 * `tolerance` is given in image pixels (the caller divides its grab radius by
 * the display scale), so the handles stay equally easy to grab on a photo
 * shown at 1:1 and on one shown at 1:8. Corners are tested before edges: at a
 * corner both answer, and the corner is the one the user meant.
 */
export function hitTest(rect, point, tolerance = 8) {
  const r = {
    x: finite(rect?.x), y: finite(rect?.y),
    w: Math.max(1, finite(rect?.w, 1)), h: Math.max(1, finite(rect?.h, 1)),
  };
  const px = finite(point?.x);
  const py = finite(point?.y);
  const tol = Math.max(1, finite(tolerance, 8));

  for (const key of HANDLES) {
    const p = handlePoint(r, key);
    if (key.length === 2) {
      if (Math.abs(px - p.x) <= tol && Math.abs(py - p.y) <= tol) return key;
    } else if (key === 'n' || key === 's') {
      if (Math.abs(py - p.y) <= tol && px >= r.x - tol && px <= r.x + r.w + tol) return key;
    } else if (Math.abs(px - p.x) <= tol && py >= r.y - tol && py <= r.y + r.h + tol) return key;
  }
  if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) return 'inside';
  return null;
}

/** The CSS cursor a handle deserves. */
export function cursorFor(handle) {
  if (handle === 'inside') return 'move';
  if (!isHandle(handle)) return 'crosshair';
  if (handle === 'n' || handle === 's') return 'ns-resize';
  if (handle === 'e' || handle === 'w') return 'ew-resize';
  if (handle === 'nw' || handle === 'se') return 'nwse-resize';
  return 'nesw-resize';
}

/* --------------------------------- loupe --------------------------------- */

/**
 * Where the loupe goes: beside the cursor, never under it, never outside the
 * frame. The four diagonal placements are tried in turn — above-right first —
 * and the first one that fits entirely wins. A frame too small for any of
 * them gets the window clamped inside it, and says so in `fits`.
 */
export function magnifierPlacement({ x, y, frameWidth, frameHeight, size = LIMITS.loupeSide, gap = 18 } = {}) {
  const px = finite(x);
  const py = finite(y);
  const fw = Math.max(1, finite(frameWidth, 1));
  const fh = Math.max(1, finite(frameHeight, 1));
  const side = Math.max(1, finite(size, LIMITS.loupeSide));
  const g = Math.max(0, finite(gap, 18));

  const candidates = [
    { x: px + g, y: py - g - side },
    { x: px - g - side, y: py - g - side },
    { x: px + g, y: py + g },
    { x: px - g - side, y: py + g },
  ];
  for (const c of candidates) {
    if (c.x >= 0 && c.y >= 0 && c.x + side <= fw && c.y + side <= fh) {
      return { x: Math.round(c.x), y: Math.round(c.y), size: side, fits: true };
    }
  }
  return {
    x: Math.round(clamp(candidates[0].x, 0, Math.max(0, fw - side))),
    y: Math.round(clamp(candidates[0].y, 0, Math.max(0, fh - side))),
    size: side,
    fits: false,
  };
}

/** The zoom slider's value, kept inside what the loupe can honestly show. */
export const clampZoom = (value) => clamp(Math.round(finite(value, 8)), LIMITS.minZoom, LIMITS.maxZoom);

/**
 * What the loupe shows: the source rectangle to lift out of the image, and
 * where to put it in the window.
 *
 * At the edges the source rectangle is *clipped*, not slid back inside: the
 * aimed pixel has to stay at the centre of the crosshair, or the loupe lies
 * about what is under the cursor. `drawImage` would rescale an overflowing
 * source rectangle instead of clipping it, which is why the destination
 * offset is computed here rather than left to the canvas.
 */
export function magnifierView({ x, y, imageWidth, imageHeight, zoom = 8, size = LIMITS.loupeSide } = {}) {
  const iw = Math.max(1, Math.round(finite(imageWidth, 1)));
  const ih = Math.max(1, Math.round(finite(imageHeight, 1)));
  const z = clampZoom(zoom);
  const side = Math.max(1, finite(size, LIMITS.loupeSide));
  const span = side / z;                      // source pixels the window covers

  // The crosshair sits on the centre of the aimed pixel, not on its corner.
  const cx = clamp(finite(x), 0, iw) + 0.5;
  const cy = clamp(finite(y), 0, ih) + 0.5;
  const sx = cx - span / 2;
  const sy = cy - span / 2;

  const x0 = Math.max(0, sx);
  const y0 = Math.max(0, sy);
  const x1 = Math.min(iw, sx + span);
  const y1 = Math.min(ih, sy + span);
  if (x1 <= x0 || y1 <= y0) {
    return { sx: 0, sy: 0, sw: 0, sh: 0, dx: 0, dy: 0, dw: 0, dh: 0, zoom: z, size: side, empty: true };
  }
  return {
    sx: x0, sy: y0, sw: x1 - x0, sh: y1 - y0,
    dx: (x0 - sx) * z, dy: (y0 - sy) * z,
    dw: (x1 - x0) * z, dh: (y1 - y0) * z,
    zoom: z, size: side, empty: false,
  };
}

/* -------------------------------- output --------------------------------- */

/** JPEG in, JPEG out; anything else lands on PNG, which loses nothing. */
export function outputFormat(sourceFormat) {
  return String(sourceFormat) === 'jpeg' ? 'jpeg' : 'png';
}

/** The MIME type an export is encoded as. */
export const outputMime = (format) => MIME.get(outputFormat(format)) || 'image/png';

/** The extension that goes with it. */
export const outputExtension = (format) => EXTENSION.get(outputFormat(format)) || 'png';

/** The exported file's name: the original stem, `-crop`, the new extension. */
export function outputName(name, format) {
  return metaOutputName(name, outputFormat(format), 'crop');
}
