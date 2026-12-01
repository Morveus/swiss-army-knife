/* Reading a QR code, written here rather than borrowed.

   The repository already generates QR codes with a vendored library; the
   other direction had no counterpart, and pulling a second library in would
   have added a second origin to audit. So this is a decoder of our own, whose
   only outside input is the normative tables of `qr-tables.js` — themselves
   extracted from the generator already present.

   The pipeline is the classic one, and each stage is a function a test can
   call on its own:

     pixels → luminance → black/white matrix → three finder patterns →
     perspective transform → module matrix → format information →
     codewords → Reed-Solomon → bit stream → text

   Everything here treats its input as hostile. An image is whatever someone
   dropped on the page: every loop is bounded, no recursion is used, a QR that
   makes no sense returns a code instead of throwing, and no size is trusted
   before it has been checked against the version it claims to be. The
   decoding never touches the DOM and never looks at the network, which is
   also what lets it run unchanged inside a Web Worker and inside Node. */

import { ALIGNMENT_POSITIONS, RS_BLOCKS } from './qr-tables.js';

/** Above this, we refuse rather than let a tab spend a minute on one image. */
export const MAX_PIXELS = 4096 * 4096;

/* ------------------------------- bit matrix ------------------------------- */

/** A black-and-white bitmap. `1` is a dark module — ink, not paper. */
export function newMatrix(width, height = width) {
  return { width, height, data: new Uint8Array(width * height) };
}

export const getBit = (m, x, y) =>
  (x < 0 || y < 0 || x >= m.width || y >= m.height) ? 0 : m.data[y * m.width + x];

export const setBit = (m, x, y, v = 1) => {
  if (x < 0 || y < 0 || x >= m.width || y >= m.height) return;
  m.data[y * m.width + x] = v ? 1 : 0;
};

const setRegion = (m, left, top, width, height) => {
  for (let y = top; y < top + height; y++) for (let x = left; x < left + width; x++) setBit(m, x, y, 1);
};

/* ------------------------------ binarisation ------------------------------ */

/** ITU-R BT.601 luminance of an RGBA buffer. Alpha is composited over white:
    a transparent PNG of a QR code is black ink on nothing, and nothing has to
    read as paper rather than as ink. */
export function toLuma({ data, width, height }) {
  const out = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const a = data[p + 3] / 255;
    const r = data[p] * a + 255 * (1 - a);
    const g = data[p + 1] * a + 255 * (1 - a);
    const b = data[p + 2] * a + 255 * (1 - a);
    out[i] = (r * 299 + g * 587 + b * 114) / 1000;
  }
  return out;
}

const BLOCK = 8;

/** Per-block black point, as in the usual hybrid binariser: a photograph is
    never lit evenly, so a single global threshold loses one corner or the
    other. A block with almost no contrast is plain paper and is pushed below
    its neighbours rather than cut in half by noise. */
function blackPoints(luma, width, height) {
  const bw = Math.max(1, Math.ceil(width / BLOCK));
  const bh = Math.max(1, Math.ceil(height / BLOCK));
  const points = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const x0 = bx * BLOCK, y0 = by * BLOCK;
      const x1 = Math.min(width, x0 + BLOCK), y1 = Math.min(height, y0 + BLOCK);
      let sum = 0, min = 255, max = 0, n = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const p = luma[y * width + x];
          sum += p; n++;
          if (p < min) min = p;
          if (p > max) max = p;
        }
      }
      let average = n ? sum / n : 128;
      if (max - min <= 24) {
        average = min / 2;
        if (by > 0 && bx > 0) {
          const around = (points[(by - 1) * bw + bx] + 2 * points[by * bw + bx - 1]
            + points[(by - 1) * bw + bx - 1]) / 4;
          if (min < around) average = around;
        }
      }
      points[by * bw + bx] = average;
    }
  }
  return { points, bw, bh };
}

/**
 * Turns luminance into a bit matrix. `invert` reads the image as light ink on
 * a dark background, which is what a QR code shown on a dark screen looks
 * like once photographed.
 */
export function binarize(luma, width, height, { invert = false } = {}) {
  const m = newMatrix(width, height);
  const { points, bw, bh } = blackPoints(luma, width, height);
  for (let by = 0; by < bh; by++) {
    const y0 = by * BLOCK, y1 = Math.min(height, y0 + BLOCK);
    const ay0 = Math.max(0, Math.min(bh - 3, by - 2));
    for (let bx = 0; bx < bw; bx++) {
      const x0 = bx * BLOCK, x1 = Math.min(width, x0 + BLOCK);
      const ax0 = Math.max(0, Math.min(bw - 3, bx - 2));
      let sum = 0, n = 0;
      for (let y = ay0; y < Math.min(bh, ay0 + 5); y++) {
        for (let x = ax0; x < Math.min(bw, ax0 + 5); x++) { sum += points[y * bw + x]; n++; }
      }
      const threshold = n ? sum / n : 128;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const dark = luma[y * width + x] <= threshold;
          m.data[y * width + x] = (invert ? !dark : dark) ? 1 : 0;
        }
      }
    }
  }
  return m;
}

/* ---------------------------- finder patterns ----------------------------- */

/** One row cut into runs of a single colour. The count is capped: a noisy
    photograph must cost a bounded amount of work, not an unbounded one. */
function rowRuns(m, y, x0, x1, cap = 4096) {
  const runs = [];
  let start = x0, colour = getBit(m, x0, y);
  for (let x = x0 + 1; x <= x1; x++) {
    const here = x < x1 ? getBit(m, x, y) : -1;
    if (here !== colour) { runs.push({ start, len: x - start, dark: colour }); start = x; colour = here; }
    if (runs.length >= cap) break;
  }
  return runs;
}

/** The 1:1:3:1:1 signature of a finder pattern, with the usual tolerance. */
function isFinderRun(st) {
  let total = 0;
  for (let i = 0; i < 5; i++) { if (st[i] === 0) return false; total += st[i]; }
  if (total < 7) return false;
  const unit = total / 7;
  const slack = unit / 2;
  return Math.abs(unit - st[0]) < slack && Math.abs(unit - st[1]) < slack
    && Math.abs(3 * unit - st[2]) < 3 * slack
    && Math.abs(unit - st[3]) < slack && Math.abs(unit - st[4]) < slack;
}

const runCenter = (st, end) => end - st[4] - st[3] - st[2] / 2;

/** Re-runs the 1:1:3:1:1 test down a column: a row alone matches far too many
    things, a cross matches almost nothing but a finder pattern. */
function crossVertical(m, startY, centerX, maxCount, rowTotal) {
  const h = m.height;
  const st = [0, 0, 0, 0, 0];
  let y = startY;
  while (y >= 0 && getBit(m, centerX, y)) { st[2]++; y--; }
  if (y < 0) return NaN;
  while (y >= 0 && !getBit(m, centerX, y) && st[1] <= maxCount) { st[1]++; y--; }
  if (y < 0 || st[1] > maxCount) return NaN;
  while (y >= 0 && getBit(m, centerX, y) && st[0] <= maxCount) { st[0]++; y--; }
  if (st[0] > maxCount) return NaN;
  y = startY + 1;
  while (y < h && getBit(m, centerX, y)) { st[2]++; y++; }
  if (y === h) return NaN;
  while (y < h && !getBit(m, centerX, y) && st[3] <= maxCount) { st[3]++; y++; }
  if (y === h || st[3] > maxCount) return NaN;
  while (y < h && getBit(m, centerX, y) && st[4] <= maxCount) { st[4]++; y++; }
  if (st[4] > maxCount) return NaN;
  const total = st[0] + st[1] + st[2] + st[3] + st[4];
  if (5 * Math.abs(total - rowTotal) >= 2 * rowTotal) return NaN;
  return isFinderRun(st) ? runCenter(st, y) : NaN;
}

/** The same, across a row, to refine the horizontal centre. */
function crossHorizontal(m, startX, centerY, maxCount, colTotal) {
  const w = m.width;
  const st = [0, 0, 0, 0, 0];
  let x = startX;
  while (x >= 0 && getBit(m, x, centerY)) { st[2]++; x--; }
  if (x < 0) return NaN;
  while (x >= 0 && !getBit(m, x, centerY) && st[1] <= maxCount) { st[1]++; x--; }
  if (x < 0 || st[1] > maxCount) return NaN;
  while (x >= 0 && getBit(m, x, centerY) && st[0] <= maxCount) { st[0]++; x--; }
  if (st[0] > maxCount) return NaN;
  x = startX + 1;
  while (x < w && getBit(m, x, centerY)) { st[2]++; x++; }
  if (x === w) return NaN;
  while (x < w && !getBit(m, x, centerY) && st[3] <= maxCount) { st[3]++; x++; }
  if (x === w || st[3] > maxCount) return NaN;
  while (x < w && getBit(m, x, centerY) && st[4] <= maxCount) { st[4]++; x++; }
  if (st[4] > maxCount) return NaN;
  const total = st[0] + st[1] + st[2] + st[3] + st[4];
  if (5 * Math.abs(total - colTotal) >= 2 * colTotal) return NaN;
  return isFinderRun(st) ? runCenter(st, x) : NaN;
}

const MAX_CANDIDATES = 64;

/**
 * The three big squares in the corners. Returns the accumulated candidates,
 * each with the module size it implies and how many rows voted for it.
 */
export function findFinders(m) {
  const found = [];
  for (let y = 0; y < m.height; y++) {
    const runs = rowRuns(m, y, 0, m.width);
    for (let i = 0; i + 4 < runs.length; i++) {
      if (!runs[i].dark) continue;
      const st = [runs[i].len, runs[i + 1].len, runs[i + 2].len, runs[i + 3].len, runs[i + 4].len];
      if (!isFinderRun(st)) continue;
      handleCandidate(m, st, runs[i + 4].start + runs[i + 4].len, y, found);
    }
    if (found.length > MAX_CANDIDATES) break;
  }
  return found;
}

function handleCandidate(m, st, end, y, found) {
  const total = st[0] + st[1] + st[2] + st[3] + st[4];
  const centerX = runCenter(st, end);
  const centerY = crossVertical(m, y, Math.floor(centerX), st[2], total);
  if (Number.isNaN(centerY)) return;
  const refinedX = crossHorizontal(m, Math.floor(centerX), Math.floor(centerY), st[2], total);
  if (Number.isNaN(refinedX)) return;
  const size = total / 7;
  for (const c of found) {
    if (Math.abs(c.x - refinedX) <= c.size && Math.abs(c.y - centerY) <= c.size
      && Math.abs(c.size - size) <= Math.max(1, c.size)) {
      const n = c.count + 1;
      c.x = (c.x * c.count + refinedX) / n;
      c.y = (c.y * c.count + centerY) / n;
      c.size = (c.size * c.count + size) / n;
      c.count = n;
      return;
    }
  }
  if (found.length <= MAX_CANDIDATES) found.push({ x: refinedX, y: centerY, size, count: 1 });
}

/** Keeps the three most-voted candidates whose module sizes agree. */
export function bestThree(found) {
  if (found.length < 3) return null;
  const sizes = found.map((c) => c.size).sort((a, b) => a - b);
  const median = sizes[sizes.length >> 1];
  const kept = found.filter((c) => Math.abs(c.size - median) <= median * 0.6);
  const pool = (kept.length >= 3 ? kept : found).slice().sort((a, b) => b.count - a.count);
  return pool.slice(0, 3);
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Names the three corners. The right angle of the L sits on the top-left one,
 * so it is simply the corner opposite the longest side; which of the other
 * two is on the right then follows from the sign of the cross product, and
 * that is what makes a code read the same whichever way round it was held.
 */
export function orderFinders([a, b, c]) {
  const ab = dist(a, b), bc = dist(b, c), ac = dist(a, c);
  let topLeft, p, q;
  if (bc >= ab && bc >= ac) { topLeft = a; p = b; q = c; }
  else if (ac >= ab && ac >= bc) { topLeft = b; p = a; q = c; }
  else { topLeft = c; p = a; q = b; }
  const cross = (p.x - topLeft.x) * (q.y - topLeft.y) - (p.y - topLeft.y) * (q.x - topLeft.x);
  return cross < 0 ? { topLeft, topRight: q, bottomLeft: p } : { topLeft, topRight: p, bottomLeft: q };
}

/** The module count of the symbol, snapped to the only legal shape: 4n + 17. */
export function estimateDimension({ topLeft, topRight, bottomLeft }, moduleSize) {
  if (!(moduleSize > 0)) return null;
  const across = dist(topLeft, topRight) / moduleSize;
  const down = dist(topLeft, bottomLeft) / moduleSize;
  let dimension = Math.round((across + down) / 2) + 7;
  switch (dimension & 0x03) {
    case 0: dimension++; break;
    case 2: dimension--; break;
    case 3: return null;
    default: break;
  }
  if (dimension < 21 || dimension > 177) return null;
  return dimension;
}

/* --------------------------- alignment pattern ---------------------------- */

const near = (run, unit) => run > 0 && Math.abs(run - unit) <= Math.max(1, unit * 0.6);

/**
 * The small 5×5 square near the bottom-right corner. Along its middle row it
 * reads dark, light, dark, light, dark of one module each; requiring the
 * middle three to be that size, and the outer two merely to exist, is what
 * tells it apart from data that happens to look striped.
 */
export function findAlignment(m, estX, estY, moduleSize) {
  const allow = Math.max(3, Math.floor(moduleSize * 5));
  const x0 = Math.max(0, Math.floor(estX - allow));
  const x1 = Math.min(m.width, Math.ceil(estX + allow));
  const y0 = Math.max(0, Math.floor(estY - allow));
  const y1 = Math.min(m.height, Math.ceil(estY + allow));
  if (x1 - x0 < 3 || y1 - y0 < 3) return null;
  let best = null;
  for (let y = y0; y < y1; y++) {
    const runs = rowRuns(m, y, x0, x1);
    for (let i = 0; i + 4 < runs.length; i++) {
      const [r0, r1, r2, r3, r4] = runs.slice(i, i + 5);
      if (!r0.dark || r1.dark || !r2.dark || r3.dark || !r4.dark) continue;
      if (!near(r1.len, moduleSize) || !near(r2.len, moduleSize) || !near(r3.len, moduleSize)) continue;
      const cx = r2.start + r2.len / 2;
      const d = Math.hypot(cx - estX, y - estY);
      if (!best || d < best.d) best = { x: cx, y: y + 0.5, d };
    }
  }
  if (!best) return null;
  // Vertical confirmation, and a better centre while we are at it.
  const col = Math.round(best.x);
  let top = Math.round(best.y);
  while (top > 0 && getBit(m, col, top - 1)) top--;
  let bottom = Math.round(best.y);
  while (bottom < m.height - 1 && getBit(m, col, bottom + 1)) bottom++;
  if (!near(bottom - top + 1, moduleSize)) return null;
  return { x: best.x, y: (top + bottom + 1) / 2 };
}

/* --------------------------- perspective transform ------------------------ */

/* A 3×3 homography, applied as
     x' = (a11·x + a21·y + a31) / (a13·x + a23·y + a33)
   which is the shape that makes the two helpers below short. */

function squareToQuad(x0, y0, x1, y1, x2, y2, x3, y3) {
  const dx3 = x0 - x1 + x2 - x3;
  const dy3 = y0 - y1 + y2 - y3;
  if (dx3 === 0 && dy3 === 0) {
    return { a11: x1 - x0, a21: x2 - x1, a31: x0, a12: y1 - y0, a22: y2 - y1, a32: y0, a13: 0, a23: 0, a33: 1 };
  }
  const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2;
  const denom = dx1 * dy2 - dx2 * dy1;
  if (denom === 0) return null;
  const a13 = (dx3 * dy2 - dx2 * dy3) / denom;
  const a23 = (dx1 * dy3 - dx3 * dy1) / denom;
  return {
    a11: x1 - x0 + a13 * x1, a21: x3 - x0 + a23 * x3, a31: x0,
    a12: y1 - y0 + a13 * y1, a22: y3 - y0 + a23 * y3, a32: y0,
    a13, a23, a33: 1,
  };
}

const adjoint = (t) => ({
  a11: t.a22 * t.a33 - t.a23 * t.a32, a21: t.a23 * t.a31 - t.a21 * t.a33, a31: t.a21 * t.a32 - t.a22 * t.a31,
  a12: t.a13 * t.a32 - t.a12 * t.a33, a22: t.a11 * t.a33 - t.a13 * t.a31, a32: t.a12 * t.a31 - t.a11 * t.a32,
  a13: t.a12 * t.a23 - t.a13 * t.a22, a23: t.a13 * t.a21 - t.a11 * t.a23, a33: t.a11 * t.a22 - t.a12 * t.a21,
});

const times = (t, o) => ({
  a11: t.a11 * o.a11 + t.a21 * o.a12 + t.a31 * o.a13,
  a21: t.a11 * o.a21 + t.a21 * o.a22 + t.a31 * o.a23,
  a31: t.a11 * o.a31 + t.a21 * o.a32 + t.a31 * o.a33,
  a12: t.a12 * o.a11 + t.a22 * o.a12 + t.a32 * o.a13,
  a22: t.a12 * o.a21 + t.a22 * o.a22 + t.a32 * o.a23,
  a32: t.a12 * o.a31 + t.a22 * o.a32 + t.a32 * o.a33,
  a13: t.a13 * o.a11 + t.a23 * o.a12 + t.a33 * o.a13,
  a23: t.a13 * o.a21 + t.a23 * o.a22 + t.a33 * o.a23,
  a33: t.a13 * o.a31 + t.a23 * o.a32 + t.a33 * o.a33,
});

/** Maps the unit-square-based grid quadrilateral onto the image one. */
export function quadToQuad(from, to) {
  const a = squareToQuad(...from);
  const b = squareToQuad(...to);
  if (!a || !b) return null;
  return times(b, adjoint(a));
}

export function applyTransform(t, x, y) {
  const denom = t.a13 * x + t.a23 * y + t.a33;
  if (denom === 0) return null;
  return { x: (t.a11 * x + t.a21 * y + t.a31) / denom, y: (t.a12 * x + t.a22 * y + t.a32) / denom };
}

/** Reads one module per grid cell, at the centre of the cell. */
export function sampleGrid(m, transform, dimension) {
  const out = newMatrix(dimension);
  for (let y = 0; y < dimension; y++) {
    for (let x = 0; x < dimension; x++) {
      const p = applyTransform(transform, x + 0.5, y + 0.5);
      if (!p) return null;
      const px = Math.floor(p.x), py = Math.floor(p.y);
      if (px < 0 || py < 0 || px >= m.width || py >= m.height) return null;
      out.data[y * dimension + x] = m.data[py * m.width + px];
    }
  }
  return out;
}

/* --------------------------- format information --------------------------- */

/* The 15 bits are a BCH(15, 5) word masked with 0x5412. Rather than paste the
   thirty-two legal words in, we compute them: the encoder is four lines, and
   a table that is derived cannot drift from the rule it came from. */
const FORMAT_WORDS = (() => {
  const out = [];
  for (let data = 0; data < 32; data++) {
    let rem = data << 10;
    for (let i = 14; i >= 10; i--) if (rem & (1 << i)) rem ^= 0x537 << (i - 10);
    out.push({ data, bits: ((data << 10) | (rem & 0x3ff)) ^ 0x5412 });
  }
  return out;
})();

const EC_LEVELS = ['M', 'L', 'H', 'Q'];   // by the two bits of the format word

const popcount = (n) => { let c = 0; while (n) { n &= n - 1; c++; } return c; };

/** Nearest legal format word, or null when even that is too far away. */
export function decodeFormat(...words) {
  let best = null;
  for (const word of words) {
    if (word === null || word === undefined) continue;
    for (const cand of FORMAT_WORDS) {
      const d = popcount(word ^ cand.bits);
      if (!best || d < best.d) best = { d, data: cand.data };
    }
  }
  if (!best || best.d > 3) return null;
  return { ecLevel: EC_LEVELS[(best.data >> 3) & 0x03], mask: best.data & 0x07 };
}

function readFormatWords(m) {
  const dim = m.width;
  const grab = (cells) => cells.reduce((acc, [x, y]) => (acc << 1) | (getBit(m, x, y) ? 1 : 0), 0);
  const first = [];
  for (let i = 0; i <= 5; i++) first.push([i, 8]);
  first.push([7, 8], [8, 8], [8, 7]);
  for (let j = 5; j >= 0; j--) first.push([8, j]);
  const second = [];
  for (let j = dim - 1; j >= dim - 7; j--) second.push([8, j]);
  for (let i = dim - 8; i < dim; i++) second.push([i, 8]);
  return [grab(first), grab(second)];
}

/* ------------------------------- data masks ------------------------------- */

const MASKS = [
  (i, j) => ((i + j) & 1) === 0,
  (i) => (i & 1) === 0,
  (i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (((i >> 1) + Math.floor(j / 3)) & 1) === 0,
  (i, j) => ((i * j) & 1) + ((i * j) % 3) === 0,
  (i, j) => ((((i * j) & 1) + ((i * j) % 3)) & 1) === 0,
  (i, j) => ((((i + j) & 1) + ((i * j) % 3)) & 1) === 0,
];

/* ---------------------------- function patterns --------------------------- */

/** Everything that is structure rather than data, for a given version. */
export function functionPattern(version) {
  const dim = version * 4 + 17;
  const m = newMatrix(dim);
  setRegion(m, 0, 0, 9, 9);
  setRegion(m, dim - 8, 0, 8, 9);
  setRegion(m, 0, dim - 8, 9, 8);
  const centers = ALIGNMENT_POSITIONS[version - 1] || [];
  const last = centers.length - 1;
  for (let a = 0; a <= last; a++) {
    for (let b = 0; b <= last; b++) {
      const corner = (a === 0 && b === 0) || (a === 0 && b === last) || (a === last && b === 0);
      if (corner) continue;
      setRegion(m, centers[b] - 2, centers[a] - 2, 5, 5);
    }
  }
  setRegion(m, 6, 9, 1, dim - 17);
  setRegion(m, 9, 6, dim - 17, 1);
  if (version > 6) {
    setRegion(m, dim - 11, 0, 3, 6);
    setRegion(m, 0, dim - 11, 6, 3);
  }
  return m;
}

/** Walks the two-module-wide zigzag from the bottom right, unmasking as it
    goes, and returns the raw codewords in the order the standard writes them. */
export function extractCodewords(m, version, mask) {
  const dim = version * 4 + 17;
  const skip = functionPattern(version);
  const masked = MASKS[mask];
  const out = [];
  let byte = 0, bits = 0, up = true;
  for (let j = dim - 1; j > 0; j -= 2) {
    if (j === 6) j--;                              // the vertical timing column
    for (let count = 0; count < dim; count++) {
      const i = up ? dim - 1 - count : count;
      for (let col = 0; col < 2; col++) {
        const x = j - col;
        if (getBit(skip, x, i)) continue;
        let bit = getBit(m, x, i);
        if (masked(i, x)) bit ^= 1;
        byte = (byte << 1) | bit;
        if (++bits === 8) { out.push(byte); byte = 0; bits = 0; }
      }
    }
    up = !up;
  }
  return out;
}

/* -------------------------------- Galois GF(256) -------------------------- */

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

const mul = (a, b) => (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]];
const inv = (a) => EXP[255 - LOG[a]];

const polyEval = (poly, x) => {
  let y = 0;
  for (const c of poly) y = mul(y, x) ^ c;
  return y;
};

/**
 * Reed-Solomon correction of one block, most significant coefficient first.
 * Returns the corrected block, or null when the damage exceeds what `nsym`
 * check symbols can repair — which is the honest answer, not a guess.
 */
export function rsCorrect(block, nsym) {
  const msg = Array.from(block);
  if (msg.length > 255 || nsym <= 0 || nsym >= msg.length) return null;
  const synd = new Array(nsym);
  let clean = true;
  for (let i = 0; i < nsym; i++) {
    synd[i] = polyEval(msg, EXP[i]);
    if (synd[i] !== 0) clean = false;
  }
  if (clean) return msg;

  // Berlekamp-Massey: the error locator polynomial.
  let lambda = [1], prev = [1], L = 0, m = 1, b = 1;
  for (let n = 0; n < nsym; n++) {
    let d = synd[n];
    for (let i = 1; i <= L; i++) d ^= mul(lambda[i] || 0, synd[n - i]);
    if (d === 0) { m++; continue; }
    const coef = mul(d, inv(b));
    const before = lambda.slice();
    while (lambda.length < prev.length + m) lambda.push(0);
    for (let i = 0; i < prev.length; i++) lambda[i + m] ^= mul(coef, prev[i]);
    if (2 * L <= n) { L = n + 1 - L; prev = before; b = d; m = 1; } else m++;
  }
  if (L > nsym / 2) return null;

  // Chien search: the positions those errors sit at.
  const positions = [];
  for (let i = 0; i < msg.length; i++) {
    let sum = 0;
    for (let k = 0; k < lambda.length; k++) sum ^= mul(lambda[k], EXP[(255 - ((i * k) % 255)) % 255]);
    if (sum === 0) positions.push(i);
  }
  if (positions.length !== L) return null;

  // Forney: the magnitude of each error. Ω = S·Λ mod x^nsym.
  const omega = new Array(nsym).fill(0);
  for (let i = 0; i < nsym; i++) {
    for (let k = 0; k <= i && k < lambda.length; k++) omega[i] ^= mul(synd[i - k], lambda[k]);
  }
  for (const pos of positions) {
    const xInv = EXP[(255 - ((pos * 1) % 255)) % 255];       // X⁻¹ = α^(-pos)
    let num = 0;
    for (let i = nsym - 1; i >= 0; i--) num = mul(num, xInv) ^ omega[i];
    let den = 0;
    for (let k = 1; k < lambda.length; k += 2) den ^= mul(lambda[k], EXP[((255 - ((pos * (k - 1)) % 255)) % 255)]);
    if (den === 0) return null;
    const magnitude = mul(mul(EXP[pos % 255], num), inv(den));
    msg[msg.length - 1 - pos] ^= magnitude;
  }
  // Trust nothing: recompute the syndromes rather than assume success.
  for (let i = 0; i < nsym; i++) if (polyEval(msg, EXP[i]) !== 0) return null;
  return msg;
}

/* --------------------------- blocks and codewords ------------------------- */

/** The block layout of a version and level: how many, how long, how much of
    that is data. */
export function blockLayout(version, ecLevel) {
  const spec = RS_BLOCKS[version - 1]?.[ecLevel];
  if (!spec) return null;
  const blocks = [];
  for (let i = 0; i + 2 < spec.length; i += 3) {
    for (let n = 0; n < spec[i]; n++) blocks.push({ total: spec[i + 1], data: spec[i + 2] });
  }
  return blocks;
}

/**
 * Undoes the interleaving, then corrects each block. The codewords of a QR
 * code are spread round-robin across the blocks precisely so that a stain on
 * the paper damages a little of each rather than all of one.
 */
export function deinterleave(codewords, blocks) {
  const total = blocks.reduce((n, b) => n + b.total, 0);
  if (codewords.length < total) return null;
  const out = blocks.map((b) => new Array(b.total).fill(0));
  const shortTotal = blocks[0].total;
  const ec = blocks[0].total - blocks[0].data;
  let longerFrom = blocks.length;
  while (longerFrom > 0 && blocks[longerFrom - 1].total !== shortTotal) longerFrom--;
  const shortData = shortTotal - ec;
  let at = 0;
  for (let i = 0; i < shortData; i++) for (let j = 0; j < blocks.length; j++) out[j][i] = codewords[at++];
  for (let j = longerFrom; j < blocks.length; j++) out[j][shortData] = codewords[at++];
  for (let i = shortData; i < shortTotal; i++) {
    for (let j = 0; j < blocks.length; j++) out[j][j < longerFrom ? i : i + 1] = codewords[at++];
  }
  return out;
}

/* ------------------------------- bit stream ------------------------------- */

const ALPHANUMERIC = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

function reader(bytes) {
  let pos = 0;
  return {
    left: () => bytes.length * 8 - pos,
    read(n) {
      if (n <= 0 || pos + n > bytes.length * 8) return null;
      let v = 0;
      for (let i = 0; i < n; i++, pos++) v = (v << 1) | ((bytes[pos >> 3] >> (7 - (pos & 7))) & 1);
      return v;
    },
  };
}

const countBits = (version, sizes) => sizes[version <= 9 ? 0 : version <= 26 ? 1 : 2];

const latin1 = (bytes) => Array.from(bytes, (b) => String.fromCharCode(b)).join('');

/** UTF-8 when the bytes really are UTF-8, ISO-8859-1 otherwise. A QR code
    rarely says which, and guessing wrong is visible immediately. */
export function bytesToText(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes));
  } catch {
    return latin1(bytes);
  }
}

/** Turns the corrected data codewords into text. Every mode is bounded by the
    stream that is left, so a truncated or hostile stream stops rather than
    spins. */
export function decodeBitStream(data, version) {
  const bits = reader(data);
  const segments = [];
  const bytes = [];
  let text = '';
  let guard = 0;
  while (bits.left() >= 4 && ++guard < 4096) {
    const mode = bits.read(4);
    if (mode === null || mode === 0) break;              // terminator
    if (mode === 7) {                                    // ECI: read and ignore
      const first = bits.read(8);
      if (first === null) return null;
      if (first >= 0xc0) { if (bits.read(16) === null) return null; }
      else if (first >= 0x80) { if (bits.read(8) === null) return null; }
      continue;
    }
    if (mode === 3) { if (bits.read(16) === null) return null; continue; }   // structured append
    if (mode === 5) { if (bits.read(8) === null) return null; continue; }    // FNC1, second position
    if (mode === 9) continue;                                                // FNC1, first position
    if (mode === 1) {
      const n = bits.read(countBits(version, [10, 12, 14]));
      if (n === null) return null;
      let out = '';
      for (let i = 0; i + 3 <= n; i += 3) {
        const v = bits.read(10);
        if (v === null || v > 999) return null;
        out += String(v).padStart(3, '0');
      }
      const rest = n % 3;
      if (rest === 1) { const v = bits.read(4); if (v === null || v > 9) return null; out += String(v); }
      if (rest === 2) { const v = bits.read(7); if (v === null || v > 99) return null; out += String(v).padStart(2, '0'); }
      text += out;
      for (const ch of out) bytes.push(ch.charCodeAt(0));
      segments.push({ mode: 'numeric', length: n });
      continue;
    }
    if (mode === 2) {
      const n = bits.read(countBits(version, [9, 11, 13]));
      if (n === null) return null;
      let out = '';
      for (let i = 0; i + 2 <= n; i += 2) {
        const v = bits.read(11);
        if (v === null || v >= 45 * 45) return null;
        out += ALPHANUMERIC[Math.floor(v / 45)] + ALPHANUMERIC[v % 45];
      }
      if (n % 2) { const v = bits.read(6); if (v === null || v >= 45) return null; out += ALPHANUMERIC[v]; }
      text += out;
      for (const ch of out) bytes.push(ch.charCodeAt(0));
      segments.push({ mode: 'alphanumeric', length: n });
      continue;
    }
    if (mode === 4) {
      const n = bits.read(countBits(version, [8, 16, 16]));
      if (n === null) return null;
      const chunk = [];
      for (let i = 0; i < n; i++) { const v = bits.read(8); if (v === null) return null; chunk.push(v); }
      text += bytesToText(chunk);
      bytes.push(...chunk);
      segments.push({ mode: 'byte', length: n });
      continue;
    }
    if (mode === 8) {
      const n = bits.read(countBits(version, [8, 10, 12]));
      if (n === null) return null;
      const chunk = [];
      for (let i = 0; i < n; i++) {
        const v = bits.read(13);
        if (v === null) return null;
        // Back to the Shift-JIS two-byte value the mode compresses.
        let sjis = (Math.floor(v / 0xc0) << 8) | (v % 0xc0);
        sjis += sjis < 0x1f00 ? 0x8140 : 0xc140;
        chunk.push(sjis >> 8, sjis & 0xff);
      }
      let decoded = null;
      try { decoded = new TextDecoder('shift_jis', { fatal: true }).decode(Uint8Array.from(chunk)); }
      catch { decoded = null; }
      text += decoded ?? '�'.repeat(n);
      bytes.push(...chunk);
      segments.push({ mode: 'kanji', length: n });
      continue;
    }
    return null;                                          // an unknown mode: refuse
  }
  return { text, bytes: Uint8Array.from(bytes), segments };
}

/* ------------------------------ full pipeline ----------------------------- */

/**
 * Decodes a module matrix that has already been sampled.
 * @returns {{ok: true, text: string, bytes: Uint8Array, version: number,
 *            ecLevel: string, mask: number, segments: object[]}
 *          | {ok: false, code: string}}
 */
export function decodeMatrix(m) {
  const dim = m.width;
  if (m.height !== dim || dim < 21 || dim > 177 || (dim - 17) % 4 !== 0) return { ok: false, code: 'notFound' };
  const version = (dim - 17) / 4;
  const format = decodeFormat(...readFormatWords(m));
  if (!format) return { ok: false, code: 'corrupt' };
  const blocks = blockLayout(version, format.ecLevel);
  if (!blocks) return { ok: false, code: 'corrupt' };
  const codewords = extractCodewords(m, version, format.mask);
  const split = deinterleave(codewords, blocks);
  if (!split) return { ok: false, code: 'corrupt' };
  const data = [];
  for (let i = 0; i < split.length; i++) {
    const fixed = rsCorrect(split[i], blocks[i].total - blocks[i].data);
    if (!fixed) return { ok: false, code: 'corrupt' };
    for (let k = 0; k < blocks[i].data; k++) data.push(fixed[k]);
  }
  const decoded = decodeBitStream(data, version);
  if (!decoded) return { ok: false, code: 'corrupt' };
  return { ok: true, version, ecLevel: format.ecLevel, mask: format.mask, ...decoded };
}

/** Locates and samples a symbol inside an already-binarised image. */
export function extractMatrix(bw) {
  const finders = bestThree(findFinders(bw));
  if (!finders) return null;
  const corners = orderFinders(finders);
  const moduleSize = (corners.topLeft.size + corners.topRight.size + corners.bottomLeft.size) / 3;
  const dimension = estimateDimension(corners, moduleSize);
  if (!dimension) return null;
  const { topLeft: tl, topRight: tr, bottomLeft: bl } = corners;
  const brX = tr.x + bl.x - tl.x;
  const brY = tr.y + bl.y - tl.y;
  let from = [3.5, 3.5, dimension - 3.5, 3.5, dimension - 3.5, dimension - 3.5, 3.5, dimension - 3.5];
  let to = [tl.x, tl.y, tr.x, tr.y, brX, brY, bl.x, bl.y];
  if (dimension > 21) {
    const correction = 1 - 3 / (dimension - 7);
    const align = findAlignment(bw,
      tl.x + correction * (brX - tl.x), tl.y + correction * (brY - tl.y), moduleSize);
    if (align) {
      from = [3.5, 3.5, dimension - 3.5, 3.5, dimension - 6.5, dimension - 6.5, 3.5, dimension - 3.5];
      to = [tl.x, tl.y, tr.x, tr.y, align.x, align.y, bl.x, bl.y];
    }
  }
  const transform = quadToQuad(from, to);
  if (!transform) return null;
  return sampleGrid(bw, transform, dimension);
}

/**
 * The whole road, from an `ImageData`-shaped object to text.
 *
 * A dark-on-light reading is tried first and a light-on-dark one second: a
 * code photographed off a screen in dark mode is otherwise invisible to the
 * finder-pattern search, and one extra pass is cheaper than an interface that
 * asks the user to invert their own image.
 */
export function decodeImage(image) {
  if (!image || !image.data || !image.width || !image.height) return { ok: false, code: 'empty' };
  const { width, height } = image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 21 || height < 21) {
    return { ok: false, code: 'empty' };
  }
  if (width * height > MAX_PIXELS) return { ok: false, code: 'tooLarge' };
  if (image.data.length < width * height * 4) return { ok: false, code: 'empty' };
  const luma = toLuma(image);
  let last = { ok: false, code: 'notFound' };
  for (const invert of [false, true]) {
    const bw = binarize(luma, width, height, { invert });
    const matrix = extractMatrix(bw);
    if (!matrix) continue;
    const result = decodeMatrix(matrix);
    if (result.ok) return { ...result, inverted: invert };
    last = result;
  }
  return last;
}
