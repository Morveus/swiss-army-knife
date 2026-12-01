/* Selective blur: everything that is not DOM.

   The tool blurs a whole picture except the areas painted with a
   highlighter, with soft edges. What lives here, tested under Node:

   - the strengths: a blur and a feather expressed as a share of the
     picture's short side, so the same setting gives the same look on a
     thumbnail and on a 40 megapixel photo;
   - the working scales: the blur is computed on a reduced copy and
     enlarged back, which is invisible once the picture is blurred (a blur
     has no detail left to lose) and keeps the work bounded whatever the
     size of the original;
   - the Gaussian blur itself, as three box passes, on premultiplied RGBA
     (a transparent pixel must not bleed its colour) or on a lone alpha
     channel (the feathered mask);
   - the view: fit, zoom about a point, pinch, pan, and the clamp that
     keeps part of the picture on screen;
   - the mask history: strokes kept as vectors, replayed after an undo;
   - the gesture arbiter: who draws, who pans, who pinches, and why a second
     finger drops the stroke the first one began. */

const finite = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** Highlighter thicknesses, in CSS pixels on screen (zoom in for finer work). */
export const BRUSHES = [8, 16, 32, 64, 128];

export const LIMITS = {
  strength: { min: 1, max: 100, def: 40 },
  feather: { min: 0, max: 100, def: 40 },
  /** The reduced copy that is blurred never exceeds this. */
  blurPixels: 2_000_000,
  /** Nor does the mask the highlighter paints on. */
  maskPixels: 4_000_000,
  /** Sigma, in pixels of the reduced copy, below which it is not reduced further. */
  smallSigma: 4,
  /** Largest picture taken: three canvases of it are kept at full resolution. */
  maxPixels: 50_000_000,
  maxZoom: 16,
  maxOps: 4000,
  maxPoints: 50_000,
};

export const clampStrength = (v) => clamp(Math.round(finite(v, LIMITS.strength.def)), LIMITS.strength.min, LIMITS.strength.max);
export const clampFeather = (v) => clamp(Math.round(finite(v, LIMITS.feather.def)), LIMITS.feather.min, LIMITS.feather.max);
export const clampBrush = (v) => clamp(Math.round(finite(v, 2)), 0, BRUSHES.length - 1);

const shortSide = (w, h) => Math.max(1, Math.min(finite(w, 1), finite(h, 1)));

/** Gaussian sigma of the blur, in pixels of the original: 100 → 4 % of the short side. */
export function blurSigma(strength, width, height) {
  return Math.max(0.5, (clampStrength(strength) * shortSide(width, height)) / 2500);
}

/** Gaussian sigma of the soft edge, in pixels of the original: 100 → 2 % of the short side. */
export function featherSigma(feather, width, height) {
  return (clampFeather(feather) * shortSide(width, height)) / 5000;
}

/** Scale of the mask relative to the original. */
export function maskScale(width, height) {
  const px = Math.max(1, finite(width, 1) * finite(height, 1));
  return Math.min(1, Math.sqrt(LIMITS.maskPixels / px));
}

/** Scale of the reduced copy that is blurred, for a given sigma of the original. */
export function blurScale(width, height, sigma) {
  const px = Math.max(1, finite(width, 1) * finite(height, 1));
  return Math.min(1, Math.sqrt(LIMITS.blurPixels / px), LIMITS.smallSigma / Math.max(0.01, finite(sigma, 1)));
}

/** Integer size of a scaled copy, never under one pixel. */
export const scaledSize = (width, height, scale) => ({
  width: Math.max(1, Math.round(finite(width, 1) * scale)),
  height: Math.max(1, Math.round(finite(height, 1) * scale)),
});

/* ---------------------------------- blur ---------------------------------- */

/** Box widths whose three successive passes approximate a Gaussian of `sigma`. */
export function boxesForGauss(sigma, n = 3) {
  const s = Math.max(0, finite(sigma, 0));
  const ideal = Math.sqrt((12 * s * s) / n + 1);
  let wl = Math.floor(ideal);
  if (wl % 2 === 0) wl -= 1;
  const wu = wl + 2;
  const m = Math.round((12 * s * s - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  return Array.from({ length: n }, (_, i) => (i < m ? wl : wu));
}

/* One box pass along rows (stride = channels) or columns (stride = row
   length), edges extended: the window is clamped to the line, so a border
   keeps its own colour instead of fading to black. */
function boxPass(src, dst, w, h, ch, r, vertical) {
  if (r <= 0) { dst.set(src); return; }
  const inv = 1 / (r + r + 1);
  const lines = vertical ? w : h;
  const n = vertical ? h : w;
  const step = vertical ? w * ch : ch;
  for (let line = 0; line < lines; line++) {
    const base = vertical ? line * ch : line * w * ch;
    for (let c = 0; c < ch; c++) {
      const at = (i) => base + (i < 0 ? 0 : i >= n ? n - 1 : i) * step + c;
      let acc = (r + 1) * src[at(0)];
      for (let j = 0; j < r; j++) acc += src[at(j)];
      for (let i = 0; i < n; i++) {
        acc += src[at(i + r)] - src[at(i - r - 1)];
        dst[base + i * step + c] = acc * inv;
      }
    }
  }
}

/** Gaussian blur of a planar float buffer (`ch` interleaved channels), in place. */
export function gaussBlur(data, w, h, ch, sigma) {
  if (!(sigma > 0) || w < 1 || h < 1) return data;
  const tmp = new Float32Array(data.length);
  for (const size of boxesForGauss(sigma, 3)) {
    const r = (size - 1) / 2;
    boxPass(data, tmp, w, h, ch, r, false);
    boxPass(tmp, data, w, h, ch, r, true);
  }
  return data;
}

/** Blurs RGBA pixels (straight alpha, as `getImageData` gives them). */
export function blurRGBA(pixels, w, h, sigma) {
  const n = w * h;
  const f = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const a = pixels[i * 4 + 3] / 255;
    f[i * 4] = pixels[i * 4] * a;
    f[i * 4 + 1] = pixels[i * 4 + 1] * a;
    f[i * 4 + 2] = pixels[i * 4 + 2] * a;
    f[i * 4 + 3] = pixels[i * 4 + 3];
  }
  gaussBlur(f, w, h, 4, sigma);
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const a = f[i * 4 + 3];
    const k = a > 0.001 ? 255 / a : 0;
    out[i * 4] = f[i * 4] * k;
    out[i * 4 + 1] = f[i * 4 + 1] * k;
    out[i * 4 + 2] = f[i * 4 + 2] * k;
    out[i * 4 + 3] = a;
  }
  return out;
}

/** Feathers a mask: blurs the alpha of RGBA pixels, returns white RGBA with that alpha. */
export function featherMask(pixels, w, h, sigma) {
  const n = w * h;
  const f = new Float32Array(n);
  for (let i = 0; i < n; i++) f[i] = pixels[i * 4 + 3];
  gaussBlur(f, w, h, 1, sigma);
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = 255; out[i * 4 + 1] = 255; out[i * 4 + 2] = 255;
    out[i * 4 + 3] = f[i];
  }
  return out;
}

/* ---------------------------------- view ---------------------------------- */
/* A view maps the picture to the viewport: screen = image × zoom + (x, y),
   in CSS pixels of the viewport. */

/** The view that shows the whole picture, centred, with a margin. */
export function fitView(w, h, vw, vh, margin = 12) {
  const iw = Math.max(1, finite(w, 1));
  const ih = Math.max(1, finite(h, 1));
  const aw = Math.max(1, finite(vw, 1) - 2 * margin);
  const ah = Math.max(1, finite(vh, 1) - 2 * margin);
  const zoom = Math.min(aw / iw, ah / ih);
  return { zoom, x: (finite(vw, 1) - iw * zoom) / 2, y: (finite(vh, 1) - ih * zoom) / 2 };
}

/** Zoom bounds for a picture: a quarter of the fit at least, 16 screen pixels per pixel at most. */
export function zoomLimits(fitZoom) {
  const fz = Math.max(1e-4, finite(fitZoom, 1));
  return { min: Math.min(fz / 4, 1), max: Math.max(LIMITS.maxZoom, fz * 2) };
}

/** The picture point under a viewport point. */
export const toImage = (view, px, py) => ({ x: (px - view.x) / view.zoom, y: (py - view.y) / view.zoom });

/** Zooms to `zoom` (clamped) keeping the picture point under (px, py) where it is. */
export function zoomAt(view, zoom, px, py, limits) {
  const z = clamp(finite(zoom, view.zoom), limits.min, limits.max);
  const p = toImage(view, px, py);
  return { zoom: z, x: px - p.x * z, y: py - p.y * z };
}

/**
 * Two fingers: the zoom follows the ratio of their spread, and the picture
 * point that was under their midpoint at the start stays under their midpoint.
 */
export function pinchView(start, a0, b0, a1, b1, limits) {
  const d0 = Math.hypot(a0.x - b0.x, a0.y - b0.y) || 1;
  const d1 = Math.hypot(a1.x - b1.x, a1.y - b1.y) || 1;
  const z = clamp(start.zoom * (d1 / d0), limits.min, limits.max);
  const m0 = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 };
  const m1 = { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 };
  const p = toImage(start, m0.x, m0.y);
  return { zoom: z, x: m1.x - p.x * z, y: m1.y - p.y * z };
}

export const panView = (view, dx, dy) => ({ zoom: view.zoom, x: view.x + finite(dx, 0), y: view.y + finite(dy, 0) });

/** Keeps at least `keep` pixels of the picture inside the viewport on each axis. */
export function clampView(view, w, h, vw, vh, keep = 48) {
  const iw = w * view.zoom;
  const ih = h * view.zoom;
  const kx = Math.min(keep, iw, vw);
  const ky = Math.min(keep, ih, vh);
  return { zoom: view.zoom, x: clamp(view.x, kx - iw, vw - kx), y: clamp(view.y, ky - ih, vh - ky) };
}

/* --------------------------------- strokes -------------------------------- */
/* A stroke: { mode: 'paint' | 'erase', size, points: [x0, y0, x1, y1, …] } in
   pixels of the original. A reset is the op { mode: 'clear' }: it stays in the
   history, so it can be undone like a stroke. */

/** Adds a point if it is far enough from the last one; true when added. */
export function addPoint(points, x, y, minStep) {
  const n = points.length;
  if (n >= LIMITS.maxPoints * 2) return false;
  if (n >= 2 && Math.hypot(x - points[n - 2], y - points[n - 1]) < minStep) return false;
  points.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10);
  return true;
}

/** A stroke or reset read back from storage, made safe, or null. */
export function normalizeOp(op, bounds) {
  if (!op || typeof op !== 'object') return null;
  if (op.mode === 'clear') return { mode: 'clear' };
  if (op.mode !== 'paint' && op.mode !== 'erase') return null;
  const w = Math.max(1, finite(bounds?.width, 1));
  const h = Math.max(1, finite(bounds?.height, 1));
  const size = clamp(finite(op.size, 0), 0.5, Math.max(w, h) * 2);
  if (!Array.isArray(op.points) || op.points.length < 2) return null;
  const points = [];
  const raw = op.points.slice(0, LIMITS.maxPoints * 2);
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const x = Number(raw[i]);
    const y = Number(raw[i + 1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    points.push(clamp(x, -size, w + size), clamp(y, -size, h + size));
  }
  return points.length >= 2 ? { mode: op.mode, size, points } : null;
}

export function normalizeOps(list, bounds) {
  if (!Array.isArray(list)) return [];
  return list.slice(-LIMITS.maxOps).map((op) => normalizeOp(op, bounds)).filter(Boolean);
}

/** The ops that still shape the mask: those after the last reset. */
export function liveOps(ops) {
  let start = 0;
  for (let i = ops.length - 1; i >= 0; i--) if (ops[i].mode === 'clear') { start = i + 1; break; }
  return ops.slice(start);
}

/** True when the mask has at least one painted stroke. */
export const hasPaint = (ops) => liveOps(ops).some((op) => op.mode === 'paint');

/* A history is { ops, redo }: undo moves the last op to `redo`, a new op
   empties `redo`. Pure: every call returns a new history. */
export const emptyHistory = () => ({ ops: [], redo: [] });
export function commit(history, op) {
  // A reset over an empty mask would only be an undo step that does nothing.
  if (op.mode === 'clear' && !liveOps(history.ops).length) return history;
  return { ops: [...history.ops, op].slice(-LIMITS.maxOps), redo: [] };
}
export function undo(history) {
  if (!history.ops.length) return history;
  return { ops: history.ops.slice(0, -1), redo: [...history.redo, history.ops[history.ops.length - 1]] };
}
export function redo(history) {
  if (!history.redo.length) return history;
  return { ops: [...history.ops, history.redo[history.redo.length - 1]], redo: history.redo.slice(0, -1) };
}

/* -------------------------------- gestures -------------------------------- */
/* Pointer arbiter. It receives pointer events reduced to
   { id, type: 'mouse' | 'pen' | 'touch', x, y, button, pan } and answers a
   list of actions for the tool:

     { kind: 'draw-start', id, x, y }  { kind: 'draw-move', x, y }
     { kind: 'draw-end' }              { kind: 'draw-cancel' }
     { kind: 'pinch-start', a, b }     { kind: 'pinch', a, b }
     { kind: 'pan', dx, dy }

   The rules, which are the whole point:
   - a mouse draws with its main button; the middle button, or `pan` (space
     held), drags the view;
   - a pen draws, and while it touches the screen fingers are ignored: the
     palm resting on a tablet must not pinch nor draw;
   - one finger draws; a second finger drops that stroke (it was the start of
     a pinch, not a line) and the two pinch and pan together;
   - when one of the two lifts, the other one only pans, until every finger
     is up: a pinch never ends in a stray line. */
export function createGestures() {
  const touches = new Map();     // id -> { x, y }
  let drawer = null;             // { id, type }
  let panner = null;             // { id, x, y }
  let pinch = null;              // [idA, idB]
  let penDown = false;
  let afterPinch = false;        // fingers still down after a pinch: pan only

  const pair = () => pinch.map((id) => ({ ...touches.get(id) }));

  return {
    get drawing() { return !!drawer; },
    get pinching() { return !!pinch; },
    down(p) {
      if (p.type === 'touch') {
        if (penDown || (drawer && drawer.type !== 'touch')) return [];
        touches.set(p.id, { x: p.x, y: p.y });
        if (pinch) return [];
        if (touches.size === 1 && !afterPinch) {
          drawer = { id: p.id, type: 'touch' };
          return [{ kind: 'draw-start', id: p.id, x: p.x, y: p.y }];
        }
        if (touches.size >= 2) {
          const out = [];
          if (drawer) { out.push({ kind: 'draw-cancel' }); drawer = null; }
          panner = null;
          pinch = [...touches.keys()].slice(0, 2);
          const [a, b] = pair();
          out.push({ kind: 'pinch-start', a, b });
          return out;
        }
        panner = { id: p.id, x: p.x, y: p.y };
        return [];
      }
      // A pen landing while a finger draws takes over: the finger was a palm.
      if (p.type === 'pen' && drawer?.type === 'touch' && !pinch) {
        drawer = null; panner = null; penDown = true;
        return [{ kind: 'draw-cancel' }, ...this.down(p)];
      }
      if (drawer || panner || pinch) return [];
      if (p.type === 'pen') penDown = true;
      if (p.type === 'mouse' && (p.button === 1 || p.pan)) {
        panner = { id: p.id, x: p.x, y: p.y };
        return [];
      }
      if (p.button !== undefined && p.button !== 0) { if (p.type === 'pen') penDown = false; return []; }
      drawer = { id: p.id, type: p.type };
      return [{ kind: 'draw-start', id: p.id, x: p.x, y: p.y }];
    },
    move(p) {
      if (touches.has(p.id)) touches.set(p.id, { x: p.x, y: p.y });
      if (pinch && pinch.includes(p.id)) { const [a, b] = pair(); return [{ kind: 'pinch', a, b }]; }
      if (drawer && drawer.id === p.id) return [{ kind: 'draw-move', x: p.x, y: p.y }];
      if (panner && panner.id === p.id) {
        const dx = p.x - panner.x;
        const dy = p.y - panner.y;
        panner.x = p.x; panner.y = p.y;
        return dx || dy ? [{ kind: 'pan', dx, dy }] : [];
      }
      return [];
    },
    up(p, cancelled = false) {
      const wasTouch = touches.delete(p.id);
      if (p.type === 'pen' || (drawer && drawer.id === p.id && drawer.type === 'pen')) penDown = false;
      if (drawer && drawer.id === p.id) {
        drawer = null;
        return [{ kind: cancelled ? 'draw-cancel' : 'draw-end' }];
      }
      if (pinch && pinch.includes(p.id)) {
        pinch = null;
        afterPinch = true;
        const [rest] = [...touches.entries()];
        panner = rest ? { id: rest[0], x: rest[1].x, y: rest[1].y } : null;
      } else if (panner && panner.id === p.id) panner = null;
      if (wasTouch && !touches.size) { afterPinch = false; panner = panner?.id === p.id ? null : panner; }
      return [];
    },
    reset() { touches.clear(); drawer = null; panner = null; pinch = null; penDown = false; afterPinch = false; },
  };
}

/* --------------------------------- export --------------------------------- */

/** Export format: the JPEG and WebP of the source stay lossy, the rest is PNG. */
export function exportFormat(sourceFormat) {
  return sourceFormat === 'jpeg' || sourceFormat === 'webp' ? sourceFormat : 'png';
}
