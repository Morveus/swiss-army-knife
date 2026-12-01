/* Shannon entropy of a piece of content.

   Pure functions, outside the DOM and covered by the tests: the tool module is
   left with nothing but its interface.

   Two readings of the same content, and they answer different questions:
   - `chars` counts Unicode code points, which is what a human sees;
   - `bytes` counts the UTF-8 bytes, which is what a file or a socket carries —
     the reading that tells compressed or encrypted data (close to 8 bits per
     byte) from prose (around 4).

   Caveat worth stating once: this is the entropy *of the observed
   distribution*, not the entropy of a secret. A password drawn at random then
   pasted here shows the entropy of its own characters, which says nothing
   about how hard it is to guess — `js/lib/secret.js` holds that other measure. */

import { enc } from './codec.js';

/** Symbols of a text, in the requested unit: code points, or UTF-8 bytes. */
export function symbols(text, unit = 'chars') {
  const s = String(text ?? '');
  return unit === 'bytes' ? Array.from(enc.encode(s)) : Array.from(s);
}

/** Occurrence count per symbol, in order of first appearance. */
export function counts(list) {
  const map = new Map();
  for (const s of list) map.set(s, (map.get(s) || 0) + 1);
  return map;
}

/**
 * Shannon entropy of a distribution, in bits per symbol.
 * `H = -Sum(p * log2(p))`. Zero for an empty input and for a single repeated
 * symbol — a symbol carries no information when it is the only one possible.
 */
export function shannon(map) {
  let total = 0;
  for (const n of map.values()) total += n;
  if (total <= 0) return 0;
  let h = 0;
  for (const n of map.values()) {
    if (n <= 0) continue;
    const p = n / total;
    h += -(p * Math.log2(p));
  }
  return h;
}

/** Stable tie-break: bytes compare as numbers, characters as code points. */
function compareSymbols(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

/**
 * Full reading of a content.
 *
 * `perSymbol`    Shannon entropy, in bits per symbol
 * `maxPerSymbol` the most a symbol of this alphabet could carry, log2(distinct)
 * `uniformity`   perSymbol / maxPerSymbol, in [0, 1]: 1 = perfectly flat
 * `totalBits`    perSymbol * length, the information the whole content carries
 * `minBytes`     the size an ideal compressor could not go below
 * `table`        [{ symbol, count, share }], most frequent first
 */
export function analyse(text, unit = 'chars') {
  const list = symbols(text, unit);
  const map = counts(list);
  const length = list.length;
  const distinct = map.size;
  const perSymbol = shannon(map);
  const maxPerSymbol = distinct > 1 ? Math.log2(distinct) : 0;
  const totalBits = perSymbol * length;
  const table = [...map.entries()]
    .map(([symbol, count]) => ({ symbol, count, share: length ? count / length : 0 }))
    .sort((a, b) => b.count - a.count || compareSymbols(a.symbol, b.symbol));
  return {
    unit,
    length,
    distinct,
    perSymbol,
    maxPerSymbol,
    uniformity: maxPerSymbol > 0 ? perSymbol / maxPerSymbol : 0,
    totalBits,
    minBytes: Math.ceil(totalBits / 8),
    table,
  };
}

/**
 * How flat the distribution is, as a coarse verdict the interface can colour.
 * The thresholds are deliberately loose: they qualify a distribution, they
 * certify nothing.
 */
export function level(uniformity) {
  if (uniformity >= 0.95) return 'ok';
  if (uniformity >= 0.75) return 'warn';
  return 'danger';
}
