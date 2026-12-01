/**
 * Unicode character names, blocks and labels.
 *
 * The names come from the Unicode Character Database, vendored under
 * `unicode/` by `scripts/fetch-unicode-names.mjs`. Nothing is downloaded at
 * run time: the tables are ordinary modules, and the biggest ones (a plane of
 * names) are imported on demand — reading a line of Latin text never fetches
 * the 22 000 names of plane 1.
 *
 * Three families of code point never appear in those tables:
 *
 *   - the algorithmic ranges (CJK ideographs, Hangul syllables, Tangut), whose
 *     name is a formula given in UAX #44 §4.8 and Unicode 3.12 for Hangul;
 *   - the control codes, which carry no name at all — what everyone calls
 *     LINE FEED is a `control` alias, kept in `unicode/controls.js`;
 *   - what has no name to give (surrogates, private use, unassigned), for
 *     which UAX #44 defines a bracketed *label*: `<surrogate-D800>`.
 *
 * `nameOf()` is synchronous and answers with what is loaded; `loadNames()`
 * brings in the planes a text needs. The tool renders once without the tables,
 * then again once they are there — nothing ever waits on a network that is not
 * even involved.
 */

import { BLOCKS } from './unicode/blocks.js';
import { RANGES } from './unicode/ranges.js';
import { CONTROLS } from './unicode/controls.js';

/** The planes a name table exists for. Anything else is unassigned. */
export const PLANES = [0, 1, 2, 14];

const loaded = new Map();      // plane -> Map(cp -> name)
const loading = new Map();     // plane -> Promise

/**
 * Reads a front-coded plane back into a Map.
 * Entry: `<gap>|<sharedPrefixLen><suffix>`, both numbers in base 36, the gap
 * empty when the code point simply follows the previous one.
 */
export function decodePlane(data, first) {
  const out = new Map();
  let cp = first - 1;
  let prev = '';
  for (const entry of data.split('\n')) {
    const bar = entry.indexOf('|');
    if (bar < 0) continue;
    cp += 1 + (bar === 0 ? 0 : parseInt(entry.slice(0, bar), 36));
    const shared = parseInt(entry[bar + 1], 36);
    prev = prev.slice(0, shared) + entry.slice(bar + 2);
    out.set(cp, prev);
  }
  return out;
}

/** Loads (exactly once) the name table of a plane. An unknown plane is a no-op. */
export async function loadPlane(plane) {
  if (!PLANES.includes(plane)) return null;
  if (loaded.has(plane)) return loaded.get(plane);
  if (!loading.has(plane)) {
    loading.set(plane, import(`./unicode/plane${plane}.js`).then((m) => {
      const table = decodePlane(m.DATA, m.PLANE << 16);
      loaded.set(plane, table);
      return table;
    }));
  }
  return loading.get(plane);
}

/** Loads every plane the given code points fall into. */
export function loadNames(codePoints) {
  const wanted = new Set();
  for (const cp of codePoints) wanted.add(cp >> 16);
  return Promise.all([...wanted].map((p) => loadPlane(p)));
}

/** True once the tables needed by these code points are in memory. */
export const namesReady = (codePoints) =>
  [...new Set([...codePoints].map((cp) => cp >> 16))]
    .every((p) => !PLANES.includes(p) || loaded.has(p));

/* --------------------------- Algorithmic names --------------------------- */

/* Hangul syllables: the name spells the jamo out (UAX #44, Unicode 3.12). */
const L_JAMO = ['G', 'GG', 'N', 'D', 'DD', 'R', 'M', 'B', 'BB', 'S', 'SS', '', 'J', 'JJ', 'C', 'K', 'T', 'P', 'H'];
const V_JAMO = ['A', 'AE', 'YA', 'YAE', 'EO', 'E', 'YEO', 'YE', 'O', 'WA', 'WAE', 'OE', 'YO', 'U', 'WEO', 'WE', 'WI', 'YU', 'EU', 'YI', 'I'];
const T_JAMO = ['', 'G', 'GG', 'GS', 'N', 'NJ', 'NH', 'D', 'L', 'LG', 'LM', 'LB', 'LS', 'LT', 'LP', 'LH', 'M', 'B', 'BS', 'S', 'SS', 'NG', 'J', 'C', 'K', 'T', 'P', 'H'];

export function hangulName(cp) {
  const i = cp - 0xac00;
  const l = Math.floor(i / (21 * 28));
  const v = Math.floor((i % (21 * 28)) / 28);
  const t = i % 28;
  return `HANGUL SYLLABLE ${L_JAMO[l]}${V_JAMO[v]}${T_JAMO[t]}`;
}

const hex = (cp) => cp.toString(16).toUpperCase().padStart(4, '0');

/** The range a code point falls into, or `null`. The table is small and sorted. */
function rangeOf(cp) {
  for (const r of RANGES) if (cp >= r[0] && cp <= r[1]) return r;
  return null;
}

/** The block name of a code point, or `null` when it belongs to none. */
export function blockOf(cp) {
  let lo = 0;
  let hi = BLOCKS.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const b = BLOCKS[mid];
    if (cp < b[0]) hi = mid - 1;
    else if (cp > b[1]) lo = mid + 1;
    else return b[2];
  }
  return null;
}

/**
 * The name of a code point, or `null` when the plane holding it is not loaded
 * yet. `labelOf()` always answers, name or bracketed label.
 */
export function nameOf(cp) {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return null;
  const range = rangeOf(cp);
  if (range) {
    if (range[2] === 'cjk') return `CJK UNIFIED IDEOGRAPH-${hex(cp)}`;
    if (range[2] === 'tangut') return `TANGUT IDEOGRAPH-${hex(cp)}`;
    if (range[2] === 'hangul') return hangulName(cp);
    return null;                                   // surrogate, private use: a label, not a name
  }
  const control = CONTROLS.get(cp);
  if (control) return control;
  const plane = cp >> 16;
  if (!PLANES.includes(plane)) return null;        // no table: unassigned plane
  const table = loaded.get(plane);
  return table ? (table.get(cp) ?? null) : null;
}

/**
 * What to display for a code point: its name, or the bracketed label UAX #44
 * defines when there is no name (`<control-0000>`, `<unassigned-0378>`…).
 * Never `null`, never an empty string.
 */
export function labelOf(cp) {
  const name = nameOf(cp);
  if (name) return name;
  const range = rangeOf(cp);
  if (range && range[2] === 'surrogate') return `<surrogate-${hex(cp)}>`;
  if (range && range[2] === 'private') return `<private-use-${hex(cp)}>`;
  if (cp >= 0 && cp <= 0x10ffff) {
    if (!namesReady([cp])) return `<U+${hex(cp)}>`;        // table not loaded yet
    return `<unassigned-${hex(cp)}>`;
  }
  return `<invalid-${hex(cp)}>`;
}

/** True when the code point has no name and never will (surrogate, private use). */
export const isNameless = (cp) => {
  const range = rangeOf(cp);
  return !!range && (range[2] === 'surrogate' || range[2] === 'private');
};
