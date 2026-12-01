/* Bingo and loto: the grids, and the numbers as they come out.

   A grid is built column by column, each column drawing from its own band of
   the range — that is what makes a bingo card a bingo card rather than a
   handful of numbers, and it is what the tests check. Two further rules hold:
   no number appears twice on one grid, and no two grids of a print run are
   identical.

   The word version reuses the same machinery with a list instead of a range,
   for the themed evenings where the caller reads "kitchen" rather than "47". */

import { t } from '../i18n.js';
import { randomInt, shuffle } from './draw.js';

/** The two shapes everyone means by "bingo" and by "loto". */
export const PRESETS = [
  { id: 'bingo75', rows: 5, cols: 5, max: 75, free: true },
  { id: 'loto90', rows: 3, cols: 9, max: 90, free: false },
];

export const MIN_MAX = 10;
export const MAX_MAX = 999;
export const MAX_GRIDS = 60;
export const MAX_ROWS = 9;
export const MAX_COLS = 9;
export const MAX_WORDS = 500;

export const presetById = (id) => PRESETS.find((p) => p.id === id) || PRESETS[0];

/**
 * The band a column draws from.
 *
 * The range is split into as many equal bands as there are columns, the
 * remainder going to the first ones, so a 75-number bingo gives the familiar
 * 1–15, 16–30, 31–45, 46–60, 61–75 and a 90-number loto gives nine bands of
 * ten. A column is never wider than the band it owns, which is exactly why a
 * grid can be checked column by column afterwards.
 */
export function bands(max, cols) {
  const size = Math.floor(max / cols);
  const extra = max % cols;
  const out = [];
  let start = 1;
  for (let c = 0; c < cols; c++) {
    const width = size + (c < extra ? 1 : 0);
    out.push({ from: start, to: start + width - 1, width });
    start += width;
  }
  return out;
}

/**
 * One grid.
 *
 * Each column draws `rows` distinct numbers from its band and sorts them —
 * a sorted column is how a player actually reads a card. The centre of an
 * odd-sized grid can be a free square, as bingo has always had.
 */
export function makeGrid({ rows = 5, cols = 5, max = 75, free = true } = {}, rand = randomInt) {
  const r = Math.min(Math.max(Math.round(Number(rows) || 0), 1), MAX_ROWS);
  const c = Math.min(Math.max(Math.round(Number(cols) || 0), 1), MAX_COLS);
  const m = Math.min(Math.max(Math.round(Number(max) || 0), MIN_MAX), MAX_MAX);
  const band = bands(m, c);
  if (band.some((b) => b.width < r)) throw new Error(t('bg.err.tooNarrow', { rows: r, cols: c, max: m }));

  const columns = band.map((b) => {
    const pool = Array.from({ length: b.width }, (_, i) => b.from + i);
    const picked = [];
    for (let i = 0; i < r; i++) {
      const j = i + rand(pool.length - i);
      const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
      picked.push(pool[i]);
    }
    return picked.sort((x, y) => x - y);
  });

  const cells = [];
  for (let y = 0; y < r; y++) {
    const line = [];
    for (let x = 0; x < c; x++) line.push(columns[x][y]);
    cells.push(line);
  }
  const middle = free && r % 2 === 1 && c % 2 === 1
    ? { y: (r - 1) / 2, x: (c - 1) / 2 }
    : null;
  if (middle) cells[middle.y][middle.x] = null;
  return { rows: r, cols: c, max: m, cells, free: middle };
}

/** A grid built from a word list rather than a range. */
export function makeWordGrid(words, { rows = 5, cols = 5, free = true } = {}, rand = randomInt) {
  const pool = Array.from(words || []).map((w) => String(w).trim()).filter(Boolean).slice(0, MAX_WORDS);
  const r = Math.min(Math.max(Math.round(Number(rows) || 0), 1), MAX_ROWS);
  const c = Math.min(Math.max(Math.round(Number(cols) || 0), 1), MAX_COLS);
  const middle = free && r % 2 === 1 && c % 2 === 1 ? { y: (r - 1) / 2, x: (c - 1) / 2 } : null;
  const needed = r * c - (middle ? 1 : 0);
  if (pool.length < needed) throw new Error(t('bg.err.tooFewWords', { n: needed, have: pool.length }));

  const picked = shuffle(pool, rand).slice(0, needed);
  const cells = [];
  let k = 0;
  for (let y = 0; y < r; y++) {
    const line = [];
    for (let x = 0; x < c; x++) {
      line.push(middle && middle.y === y && middle.x === x ? null : picked[k++]);
    }
    cells.push(line);
  }
  return { rows: r, cols: c, max: pool.length, cells, free: middle, words: true };
}

/** The signature that tells two grids apart, whatever their contents. */
export const gridKey = (grid) => grid.cells.map((line) => line.map((v) => (v === null ? '·' : v)).join(',')).join('|');

/**
 * A print run of distinct grids.
 *
 * Distinctness is enforced by drawing again, with a bounded number of tries:
 * asking for sixty grids on a range that only allows twelve must not spin, so
 * the run stops and reports how many it could actually make.
 */
export function makeGrids(count, options = {}, rand = randomInt, words = null) {
  const n = Math.min(Math.max(Math.round(Number(count) || 0), 1), MAX_GRIDS);
  const out = [];
  const seen = new Set();
  const limit = n * 40 + 200;
  for (let i = 0; i < limit && out.length < n; i++) {
    const grid = words ? makeWordGrid(words, options, rand) : makeGrid(options, rand);
    const key = gridKey(grid);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(grid);
  }
  return { grids: out, asked: n, complete: out.length === n };
}

/* --------------------------------- Draws ---------------------------------- */

/** A caller's state: what has come out, and what is left in the bag. */
export function newDraw(max) {
  const m = Math.min(Math.max(Math.round(Number(max) || 0), MIN_MAX), MAX_MAX);
  return { max: m, drawn: [], remaining: Array.from({ length: m }, (_, i) => i + 1) };
}

/**
 * The next number out of the bag.
 * The bag really is a bag: a number drawn is removed, so nothing ever comes
 * out twice and the count of what is left is exact rather than estimated.
 */
export function drawNext(state, rand = randomInt) {
  if (!state.remaining.length) throw new Error(t('bg.err.empty'));
  const pool = state.remaining.slice();
  const i = rand(pool.length);
  const value = pool[i];
  pool.splice(i, 1);
  return { max: state.max, drawn: [...state.drawn, value], remaining: pool };
}

/** Is a number already out? The board of called numbers reads this. */
export const isDrawn = (state, value) => state.drawn.includes(value);

/** The columns of the called-numbers board, laid out like the grids. */
export function board(state, cols = 9) {
  const c = Math.min(Math.max(Math.round(Number(cols) || 0), 1), MAX_COLS);
  const band = bands(state.max, c);
  return band.map((b) => Array.from({ length: b.width }, (_, i) => {
    const value = b.from + i;
    return { value, drawn: state.drawn.includes(value) };
  }));
}
