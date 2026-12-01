/* Photo collage: the composition arithmetic, with no drawing in it.

   Everything here is pure. A grid is a list of rectangles over a `cols × rows`
   lattice; the layout turns it into pixel rectangles for a given output size
   and border settings; `placeImage()` turns a cell and a photo into the affine
   matrix that fills the cell. The tool module does the drawing, and the tests
   cover this file — that separation is the point: a collage that is one pixel
   off, or a merged cell that overlaps its neighbour, is an arithmetic bug and
   has to be catchable without a canvas.

   Two invariants the rest of the tool relies on:

   - a grid is a *tiling*: every lattice square is covered exactly once. A hole
     or an overlap is refused by `validateGrid()`, never rendered.
   - with zero borders the cell rectangles are jointive to the pixel: no
     rounding gap can open a one-pixel line of background between two photos. */

export const MAX_COLS = 12;
export const MAX_ROWS = 12;
export const MAX_CELLS = 64;
export const MAX_SIDE = 8000;
export const MAX_PIXELS = 40e6;
export const MIN_FR = 0.1;
export const MAX_FR = 10;
export const MAX_ZOOM = 8;

const clamp = (n, lo, hi) => (n < lo ? lo : (n > hi ? hi : n));
const isNum = (n) => typeof n === 'number' && Number.isFinite(n);
const int = (n, fallback = 0) => (isNum(n) ? Math.round(n) : fallback);

/* ------------------------------ Output sizes ------------------------------ */

/* Chosen apart from the grid: the same composition is exported square for one
   network and 9:16 for another. A4 is at 300 dpi, the only definition that
   makes a printed collage worth printing. */
export const OUTPUT_PRESETS = [
  { id: 'square', width: 2000, height: 2000 },
  { id: 'portrait45', width: 1600, height: 2000 },
  { id: 'story', width: 1080, height: 1920 },
  { id: 'wide', width: 1920, height: 1080 },
  { id: 'a4', width: 2480, height: 3508 },
  { id: 'custom', width: 1600, height: 1200 },
];

export const outputPreset = (id) => OUTPUT_PRESETS.find((p) => p.id === id) || null;

/**
 * The output size actually used, clamped so that no entry can ask for a canvas
 * the browser will refuse (or that would eat a gigabyte of memory).
 * Returns `{ width, height, clamped }`.
 */
export function outputSize(presetId, custom = {}) {
  const preset = outputPreset(presetId) || outputPreset('square');
  let width = preset.id === 'custom' ? int(custom.width, preset.width) : preset.width;
  let height = preset.id === 'custom' ? int(custom.height, preset.height) : preset.height;
  let clamped = false;
  if (!(width >= 1)) { width = 1; clamped = true; }
  if (!(height >= 1)) { height = 1; clamped = true; }
  if (width > MAX_SIDE) { width = MAX_SIDE; clamped = true; }
  if (height > MAX_SIDE) { height = MAX_SIDE; clamped = true; }
  if (width * height > MAX_PIXELS) {
    const k = Math.sqrt(MAX_PIXELS / (width * height));
    width = Math.max(1, Math.floor(width * k));
    height = Math.max(1, Math.floor(height * k));
    clamped = true;
  }
  return { width, height, clamped };
}

/* --------------------------------- Grids --------------------------------- */

let seq = 0;
/** Cell identity. Stable across edits so a photo keeps its cell. */
const newId = () => `c${(seq += 1).toString(36)}`;

const evenFr = (n) => Array.from({ length: n }, () => 1);

/** A rectangle of the lattice. `c`/`r` are 0-based, `cs`/`rs` are spans ≥ 1. */
export const cell = (c, r, cs = 1, rs = 1) => ({ id: newId(), c, r, cs, rs });

export function uniformGrid(cols, rows) {
  const cells = [];
  for (let r = 0; r < rows; r += 1) for (let c = 0; c < cols; c += 1) cells.push(cell(c, r));
  return { cols, rows, colFr: evenFr(cols), rowFr: evenFr(rows), cells };
}

/* A template is a starting point, not a cage: everything it produces can be
   resized, merged and split afterwards. */
export const TEMPLATES = ['grid2x2', 'grid3x3', 'strip3', 'column3', 'feature', 'mosaic'];

export function templateGrid(id) {
  switch (id) {
    case 'grid3x3': return uniformGrid(3, 3);
    case 'strip3': return uniformGrid(3, 1);
    case 'column3': return uniformGrid(1, 3);
    case 'feature':
      // One big photo on the left, a column of three thumbnails on the right.
      return {
        cols: 2, rows: 3, colFr: [2.4, 1], rowFr: [1, 1, 1],
        cells: [cell(0, 0, 1, 3), cell(1, 0), cell(1, 1), cell(1, 2)],
      };
    case 'mosaic':
      // A 4×4 lattice broken up: this is what a grid cannot do without merges.
      return {
        cols: 4, rows: 4, colFr: evenFr(4), rowFr: evenFr(4),
        cells: [
          cell(0, 0, 2, 2), cell(2, 0), cell(3, 0), cell(2, 1, 2, 1),
          cell(0, 2), cell(1, 2, 2, 2), cell(3, 2),
          cell(0, 3), cell(3, 3),
        ],
      };
    case 'grid2x2':
    default: return uniformGrid(2, 2);
  }
}

/**
 * Refuses anything that is not a tiling of the lattice.
 * Returns `{ ok: true }` or `{ ok: false, error, at }` — `error` is a key, so
 * that the message is translated by the caller and not by the arithmetic.
 */
export function validateGrid(grid) {
  if (!grid || typeof grid !== 'object') return { ok: false, error: 'shape' };
  const { cols, rows, colFr, rowFr, cells } = grid;
  if (!Number.isInteger(cols) || cols < 1 || cols > MAX_COLS) return { ok: false, error: 'cols' };
  if (!Number.isInteger(rows) || rows < 1 || rows > MAX_ROWS) return { ok: false, error: 'rows' };
  if (!Array.isArray(colFr) || colFr.length !== cols) return { ok: false, error: 'colFr' };
  if (!Array.isArray(rowFr) || rowFr.length !== rows) return { ok: false, error: 'rowFr' };
  for (const f of colFr) if (!isNum(f) || f <= 0) return { ok: false, error: 'colFr' };
  for (const f of rowFr) if (!isNum(f) || f <= 0) return { ok: false, error: 'rowFr' };
  if (!Array.isArray(cells) || cells.length < 1) return { ok: false, error: 'cells' };
  if (cells.length > MAX_CELLS) return { ok: false, error: 'tooManyCells' };

  const seen = new Set();
  const taken = new Uint8Array(cols * rows);
  for (const cl of cells) {
    if (!cl || typeof cl !== 'object') return { ok: false, error: 'shape' };
    if (typeof cl.id !== 'string' || !cl.id) return { ok: false, error: 'id' };
    if (seen.has(cl.id)) return { ok: false, error: 'duplicateId', at: cl.id };
    seen.add(cl.id);
    if (!Number.isInteger(cl.c) || !Number.isInteger(cl.r)) return { ok: false, error: 'shape' };
    if (!Number.isInteger(cl.cs) || !Number.isInteger(cl.rs)) return { ok: false, error: 'shape' };
    if (cl.cs < 1 || cl.rs < 1) return { ok: false, error: 'span' };
    if (cl.c < 0 || cl.r < 0 || cl.c + cl.cs > cols || cl.r + cl.rs > rows) return { ok: false, error: 'bounds', at: cl.id };
    for (let r = cl.r; r < cl.r + cl.rs; r += 1) {
      for (let c = cl.c; c < cl.c + cl.cs; c += 1) {
        if (taken[r * cols + c]) return { ok: false, error: 'overlap', at: cl.id };
        taken[r * cols + c] = 1;
      }
    }
  }
  for (let i = 0; i < taken.length; i += 1) if (!taken[i]) return { ok: false, error: 'hole' };
  return { ok: true };
}

/** Cells in reading order: what "place the photos in import order" means. */
export const orderedCells = (grid) => [...grid.cells]
  .sort((a, b) => (a.r - b.r) || (a.c - b.c));

const covers = (cl, c, r) => c >= cl.c && c < cl.c + cl.cs && r >= cl.r && r < cl.r + cl.rs;
export const cellAt = (grid, c, r) => grid.cells.find((cl) => covers(cl, c, r)) || null;

/* ---------------------------- Editing the grid ---------------------------- */

const cloneGrid = (grid) => ({
  cols: grid.cols, rows: grid.rows,
  colFr: [...grid.colFr], rowFr: [...grid.rowFr],
  cells: grid.cells.map((c) => ({ ...c })),
});

/**
 * Changes the lattice size, keeping what can be kept.
 * Cells that no longer fit are cut back, and any square left uncovered gets a
 * fresh 1×1 cell: resizing must never produce an invalid grid.
 */
export function resizeGrid(grid, cols, rows) {
  const c2 = clamp(int(cols, grid.cols), 1, MAX_COLS);
  const r2 = clamp(int(rows, grid.rows), 1, MAX_ROWS);
  const out = { cols: c2, rows: r2, colFr: [], rowFr: [], cells: [] };
  for (let i = 0; i < c2; i += 1) out.colFr.push(i < grid.colFr.length ? grid.colFr[i] : 1);
  for (let i = 0; i < r2; i += 1) out.rowFr.push(i < grid.rowFr.length ? grid.rowFr[i] : 1);

  for (const cl of grid.cells) {
    if (cl.c >= c2 || cl.r >= r2) continue;
    out.cells.push({ ...cl, cs: Math.min(cl.cs, c2 - cl.c), rs: Math.min(cl.rs, r2 - cl.r) });
  }
  return fillHoles(out);
}

/** Covers every uncovered square with a 1×1 cell. Used after any edit. */
export function fillHoles(grid) {
  const out = cloneGrid(grid);
  const taken = new Uint8Array(out.cols * out.rows);
  const kept = [];
  for (const cl of out.cells) {
    let free = true;
    for (let r = cl.r; r < cl.r + cl.rs && free; r += 1) {
      for (let c = cl.c; c < cl.c + cl.cs && free; c += 1) {
        if (c >= out.cols || r >= out.rows || taken[r * out.cols + c]) free = false;
      }
    }
    if (!free) continue;
    for (let r = cl.r; r < cl.r + cl.rs; r += 1) {
      for (let c = cl.c; c < cl.c + cl.cs; c += 1) taken[r * out.cols + c] = 1;
    }
    kept.push(cl);
  }
  for (let r = 0; r < out.rows; r += 1) {
    for (let c = 0; c < out.cols; c += 1) {
      if (!taken[r * out.cols + c]) { taken[r * out.cols + c] = 1; kept.push(cell(c, r)); }
    }
  }
  out.cells = kept;
  return out;
}

/**
 * Merges a cell one step to the right or down: the neighbouring squares are
 * absorbed only if the result stays a rectangle, otherwise nothing moves.
 * Returns the new grid, or `null` when the merge is impossible.
 */
export function mergeCell(grid, id, dir) {
  const src = grid.cells.find((c) => c.id === id);
  if (!src) return null;
  const wide = dir === 'right';
  const cs = wide ? src.cs + 1 : src.cs;
  const rs = wide ? src.rs : src.rs + 1;
  if (src.c + cs > grid.cols || src.r + rs > grid.rows) return null;

  // Everything the enlarged rectangle touches must be swallowed whole.
  const victims = new Set();
  for (let r = src.r; r < src.r + rs; r += 1) {
    for (let c = src.c; c < src.c + cs; c += 1) {
      const at = cellAt(grid, c, r);
      if (!at) return null;
      if (at.id !== src.id) victims.add(at.id);
    }
  }
  const out = cloneGrid(grid);
  const rect = { c: src.c, r: src.r, cs, rs };
  out.cells = out.cells.filter((c) => !victims.has(c.id));
  const target = out.cells.find((c) => c.id === id);
  Object.assign(target, rect);
  // A victim only partly inside would have left a hole; those are refilled.
  const filled = fillHoles(out);
  return validateGrid(filled).ok ? filled : null;
}

/** Breaks a merged cell back into 1×1 cells. The first one keeps the id. */
export function splitCell(grid, id) {
  const src = grid.cells.find((c) => c.id === id);
  if (!src || (src.cs === 1 && src.rs === 1)) return null;
  const out = cloneGrid(grid);
  const target = out.cells.find((c) => c.id === id);
  const { c: c0, r: r0, cs, rs } = target;
  target.cs = 1;
  target.rs = 1;
  for (let r = r0; r < r0 + rs; r += 1) {
    for (let c = c0; c < c0 + cs; c += 1) {
      if (c === c0 && r === r0) continue;
      out.cells.push(cell(c, r));
    }
  }
  return validateGrid(out).ok ? out : null;
}

/** Sets one column width or row height, in fractions. */
export function setFraction(grid, axis, index, value) {
  const key = axis === 'col' ? 'colFr' : 'rowFr';
  if (!Number.isInteger(index) || index < 0 || index >= grid[key].length) return grid;
  const out = cloneGrid(grid);
  out[key][index] = clamp(isNum(value) ? value : 1, MIN_FR, MAX_FR);
  return out;
}

/* --------------------------------- Layout --------------------------------- */

const DEFAULT_STYLE = { outer: 0, inner: 0, radius: 0 };

/**
 * Turns the grid into pixel rectangles.
 *
 * Column edges are computed once, cumulatively, and every cell reads its edges
 * from that table. That is what makes zero-border collages jointive: the right
 * edge of a cell *is* the left edge of the next one, so rounding cannot open a
 * hairline of background between two photos.
 */
export function layout(grid, opts = {}) {
  const v = validateGrid(grid);
  if (!v.ok) return { ok: false, error: v.error, cells: [] };

  const width = int(opts.width, 0);
  const height = int(opts.height, 0);
  if (width < 1 || height < 1) return { ok: false, error: 'size', cells: [] };

  const style = { ...DEFAULT_STYLE, ...opts };
  const outer = Math.max(0, int(style.outer, 0));
  const inner = Math.max(0, int(style.inner, 0));

  const availW = width - 2 * outer - (grid.cols - 1) * inner;
  const availH = height - 2 * outer - (grid.rows - 1) * inner;
  if (availW < grid.cols || availH < grid.rows) return { ok: false, error: 'tooSmall', cells: [] };

  const edges = (fr, avail, count) => {
    const total = fr.reduce((a, b) => a + b, 0);
    const out = [0];
    let cum = 0;
    for (let i = 0; i < count; i += 1) {
      cum += fr[i];
      out.push(Math.round((avail * cum) / total));
    }
    out[count] = avail;   // no rounding drift at the far edge
    return out;
  };

  const cx = edges(grid.colFr, availW, grid.cols).map((p, i) => outer + inner * i + p);
  const cy = edges(grid.rowFr, availH, grid.rows).map((p, i) => outer + inner * i + p);

  const maxRadius = Math.max(0, int(style.radius, 0));
  const cells = orderedCells(grid).map((cl) => {
    const x = cx[cl.c];
    const y = cy[cl.r];
    // `- inner` in every case: at the far edge the table already carries the
    // gutter that does not exist there, so the two arithmetics coincide.
    const w = cx[cl.c + cl.cs] - inner - x;
    const h = cy[cl.r + cl.rs] - inner - y;
    return { id: cl.id, c: cl.c, r: cl.r, cs: cl.cs, rs: cl.rs, x, y, w, h, radius: Math.min(maxRadius, w / 2, h / 2) };
  });
  return { ok: true, width, height, cells };
}

/* ------------------------------- Cropping -------------------------------- */

export const DEFAULT_VIEW = { zoom: 1, ox: 0, oy: 0, rotate: 0, flipH: false, flipV: false };

/** Brings a stored or user-typed view back inside its bounds. */
export function normalizeView(view = {}) {
  return {
    zoom: clamp(isNum(view.zoom) ? view.zoom : 1, 1, MAX_ZOOM),
    ox: clamp(isNum(view.ox) ? view.ox : 0, -1, 1),
    oy: clamp(isNum(view.oy) ? view.oy : 0, -1, 1),
    rotate: ((int(view.rotate, 0) % 4) + 4) % 4,
    flipH: !!view.flipH,
    flipV: !!view.flipV,
  };
}

const COS = [1, 0, -1, 0];
const SIN = [0, 1, 0, -1];

/**
 * The affine matrix that draws a photo into a cell, in the cell's own
 * coordinates (draw the image at 0,0 with its natural size afterwards).
 *
 * The photo always *covers* the cell — that is the whole point of a collage
 * cell: it is a window, and the view says what part of the photo is behind it.
 * `ox`/`oy` are in −1…1 of the freedom the cover leaves, so a stored crop
 * survives a change of output size, which is why they are not pixels.
 */
export function placeImage(cellRect, image, view = DEFAULT_VIEW) {
  const cw = Math.max(1, cellRect.w);
  const ch = Math.max(1, cellRect.h);
  const iw = Math.max(1, image.width || 1);
  const ih = Math.max(1, image.height || 1);
  const v = normalizeView(view);

  const quarter = v.rotate % 2 === 1;
  const ew = quarter ? ih : iw;   // the photo's footprint once rotated
  const eh = quarter ? iw : ih;

  const scale = Math.max(cw / ew, ch / eh) * v.zoom;
  const drawW = ew * scale;
  const drawH = eh * scale;
  const freeX = Math.max(0, (drawW - cw) / 2);
  const freeY = Math.max(0, (drawH - ch) / 2);
  const centreX = cw / 2 + v.ox * freeX;
  const centreY = ch / 2 + v.oy * freeY;

  const fx = v.flipH ? -1 : 1;
  const fy = v.flipV ? -1 : 1;
  const cos = COS[v.rotate];
  const sin = SIN[v.rotate];

  // T(centre) · S(mirror) · R(quarter turn) · S(scale) · T(−half the image)
  const a = fx * cos * scale;
  const c = -fx * sin * scale;
  const b = fy * sin * scale;
  const d = fy * cos * scale;
  const e = centreX + a * (-iw / 2) + c * (-ih / 2);
  const f = centreY + b * (-iw / 2) + d * (-ih / 2);

  return { a, b, c, d, e, f, scale, drawW, drawH, freeX, freeY };
}

/** The four image corners in cell coordinates — used by the tests. */
export function imageCorners(matrix, image) {
  const { a, b, c, d, e, f } = matrix;
  const iw = image.width;
  const ih = image.height;
  return [[0, 0], [iw, 0], [iw, ih], [0, ih]]
    .map(([x, y]) => ({ x: a * x + c * y + e, y: b * x + d * y + f }));
}

/* ------------------------------- Placement -------------------------------- */

/**
 * Photos in import order into the free cells, in reading order.
 * `placement` maps a cell id to a photo id; it is left untouched for the cells
 * that already hold something.
 */
export function autoPlace(grid, placement, photoIds) {
  const out = { ...placement };
  const used = new Set(Object.values(out));
  const free = orderedCells(grid).filter((c) => !out[c.id]);
  let i = 0;
  for (const id of photoIds) {
    if (used.has(id)) continue;
    if (i >= free.length) break;
    out[free[i].id] = id;
    used.add(id);
    i += 1;
  }
  return out;
}

/** Drag one photo onto another cell: a move onto an empty cell, a swap otherwise. */
export function movePhoto(placement, fromCellId, toCellId) {
  if (fromCellId === toCellId) return { ...placement };
  const out = { ...placement };
  const a = out[fromCellId];
  const b = out[toCellId];
  if (!a) return out;
  out[toCellId] = a;
  if (b) out[fromCellId] = b; else delete out[fromCellId];
  return out;
}

/** Empties a cell. The cell stays: removing a photo must not break the grid. */
export function removePhoto(placement, cellId) {
  const out = { ...placement };
  delete out[cellId];
  return out;
}

/** Drops the entries pointing at cells or photos that no longer exist. */
export function prunePlacement(grid, placement, photoIds) {
  const cells = new Set(grid.cells.map((c) => c.id));
  const photos = new Set(photoIds);
  const out = {};
  for (const [cellId, photoId] of Object.entries(placement || {})) {
    if (cells.has(cellId) && photos.has(photoId)) out[cellId] = photoId;
  }
  return out;
}

/* ------------------------------- Restoring -------------------------------- */

/* A stored composition is hostile input: `localStorage` is writable by anything
   that ever ran on this origin, and the parser is the only thing between it and
   the rest of the tool. Hence bounded sizes, no recursion, no key taken from
   the input as a property name without filtering, and a refusal that returns a
   default composition rather than throwing. */

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_PLACEMENT = 256;

const hex = /^#[0-9a-fA-F]{6}$/;
export const safeColor = (value, fallback) => (typeof value === 'string' && hex.test(value) ? value.toLowerCase() : fallback);

export const DEFAULT_STYLE_STATE = {
  outer: 24, inner: 12, radius: 8,
  border: '#ffffff', bg1: '#e6e8ec', bg2: '#c8cdd6', gradient: false, angle: 90,
  shadow: false, shadowBlur: 18, shadowAlpha: 0.35,
};

export function defaultComposition() {
  return {
    grid: templateGrid('grid2x2'),
    template: 'grid2x2',
    output: 'square',
    customWidth: 1600,
    customHeight: 1200,
    style: { ...DEFAULT_STYLE_STATE },
    placement: {},
    views: [],
  };
}

const pickNumber = (value, lo, hi, fallback) => (isNum(value) ? clamp(value, lo, hi) : fallback);

/** Rebuilds a grid from stored data without trusting a single field of it. */
function parseGrid(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const cols = Number.isInteger(raw.cols) ? clamp(raw.cols, 1, MAX_COLS) : null;
  const rows = Number.isInteger(raw.rows) ? clamp(raw.rows, 1, MAX_ROWS) : null;
  if (cols === null || rows === null) return null;
  const fr = (list, n) => (Array.isArray(list) && list.length === n
    ? list.map((x) => (isNum(x) ? clamp(x, MIN_FR, MAX_FR) : 1))
    : evenFr(n));
  if (!Array.isArray(raw.cells) || raw.cells.length > MAX_CELLS) return null;

  const cells = [];
  const seenIds = new Set();
  for (const item of raw.cells) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const c = clamp(int(item.c, 0), 0, cols - 1);
    const r = clamp(int(item.r, 0), 0, rows - 1);
    const cs = clamp(int(item.cs, 1), 1, cols - c);
    const rs = clamp(int(item.rs, 1), 1, rows - r);
    let id = typeof item.id === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(item.id) ? item.id : newId();
    if (UNSAFE_KEYS.has(id) || seenIds.has(id)) id = newId();
    seenIds.add(id);
    cells.push({ id, c, r, cs, rs });
  }
  if (!cells.length) return null;
  // Overlaps from a tampered store are dropped, holes refilled: whatever comes
  // in, what comes out is a tiling.
  const grid = fillHoles({ cols, rows, colFr: fr(raw.colFr, cols), rowFr: fr(raw.rowFr, rows), cells });
  return validateGrid(grid).ok ? grid : null;
}

function parseStyle(raw) {
  const s = { ...DEFAULT_STYLE_STATE };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return s;
  s.outer = pickNumber(raw.outer, 0, 400, s.outer);
  s.inner = pickNumber(raw.inner, 0, 400, s.inner);
  s.radius = pickNumber(raw.radius, 0, 400, s.radius);
  s.angle = pickNumber(raw.angle, 0, 360, s.angle);
  s.shadowBlur = pickNumber(raw.shadowBlur, 0, 120, s.shadowBlur);
  s.shadowAlpha = pickNumber(raw.shadowAlpha, 0, 1, s.shadowAlpha);
  s.border = safeColor(raw.border, s.border);
  s.bg1 = safeColor(raw.bg1, s.bg1);
  s.bg2 = safeColor(raw.bg2, s.bg2);
  s.gradient = !!raw.gradient;
  s.shadow = !!raw.shadow;
  return s;
}

function parsePlacement(raw, grid) {
  const known = new Set(grid.cells.map((c) => c.id));
  const out = Object.create(null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...out };
  let n = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (n >= MAX_PLACEMENT) break;
    n += 1;
    if (UNSAFE_KEYS.has(key) || !known.has(key)) continue;
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(value)) continue;
    out[key] = value;
  }
  return { ...out };
}

/**
 * The whole composition, read back from storage.
 * Never throws, never returns something `layout()` would refuse.
 */
export function parseComposition(raw) {
  const base = defaultComposition();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;

  const grid = parseGrid(raw.grid);
  if (grid) base.grid = grid;
  if (typeof raw.template === 'string' && TEMPLATES.includes(raw.template)) base.template = raw.template;
  if (typeof raw.output === 'string' && outputPreset(raw.output)) base.output = raw.output;
  base.customWidth = clamp(int(raw.customWidth, base.customWidth), 1, MAX_SIDE);
  base.customHeight = clamp(int(raw.customHeight, base.customHeight), 1, MAX_SIDE);
  base.style = parseStyle(raw.style);
  base.placement = parsePlacement(raw.placement, base.grid);
  base.views = Array.isArray(raw.views)
    ? raw.views.slice(0, MAX_PLACEMENT).map((v) => normalizeView(v && typeof v === 'object' ? v : {}))
    : [];
  return base;
}

/* -------------------------------- Sundries -------------------------------- */

/** The preview scale: a working image, never the full-resolution one. */
export function previewScale(width, height, maxSide = 900) {
  const k = Math.min(1, maxSide / Math.max(width, height));
  return k > 0 ? k : 1;
}

/** Border widths are given for the *output*, so the preview scales them down. */
export function scaleStyle(style, k) {
  return {
    ...style,
    outer: Math.round(style.outer * k),
    inner: Math.round(style.inner * k),
    radius: Math.round(style.radius * k),
    shadowBlur: Math.round((style.shadowBlur || 0) * k),
  };
}

/** `collage-2026-08-31.png`, in the local calendar of whoever is exporting. */
export function outputName(date, format) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const p = (n) => String(n).padStart(2, '0');
  const ext = format === 'jpeg' ? 'jpg' : 'png';
  return `collage-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.${ext}`;
}
