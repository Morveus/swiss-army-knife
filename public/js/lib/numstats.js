/* Statistiques d'une liste de nombres.

   À ne pas confondre avec les statistiques de texte, qui comptent des
   caractères et des mots : celui-ci ne mange que des nombres. Il accepte une
   colonne collée depuis un tableur, une liste séparée par des virgules, des
   points-virgules ou des espaces, la virgule décimale comme le point, et les
   séparateurs de milliers. Ce qu'il n'arrive pas à lire, il le signale : une
   ligne avalée en silence, c'est une moyenne fausse qu'on ne verra jamais.

   Écart-type d'échantillon **et** de population sont rendus tous les deux, et
   nommés : la confusion entre les deux est la plus fréquente de la famille.

   Sécurité : l'entrée est réputée hostile. La taille du texte, le nombre de
   jetons et le nombre de valeurs sont bornés ; il n'y a ni récursion, ni
   boucle dont le compte échappe à ces bornes ; le comptage des modes passe par
   un objet sans prototype, donc `__proto__` dans l'entrée ne mène nulle part. */

import { fail, plain, round, safeMap, safeSet } from './mathcore.js';

/** Bornes de l'entrée : au-delà, refus franc plutôt qu'onglet figé. */
export const MAX_TEXT_LENGTH = 400000;
export const MAX_TOKENS = 60000;
export const MAX_VALUES = 50000;

/** Nombre de lignes refusées effectivement listées ; le reste est compté. */
export const MAX_REPORTED_ERRORS = 20;

const DECIMAL_ONLY = /^[+-]?\d+,\d+$/;
const EU_THOUSANDS = /^[+-]?\d{1,3}(\.\d{3})+(,\d+)?$/;
const US_THOUSANDS = /^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/;
const PLAIN_NUMBER = /^[+-]?(\d+(\.\d+)?|\.\d+)([eE][+-]?\d{1,3})?$/;

/**
 * Lit un jeton isolé. Rend un nombre fini, ou `null`.
 * L'ambiguïté de la virgule est tranchée par la forme : `1.234,5` est lu à
 * l'européenne, `1,234.5` à l'américaine, `1,5` comme un décimal.
 */
export function parseToken(token) {
  if (typeof token !== 'string') return null;
  let s = token.trim().replace(/[\s  '’_]/g, '');
  if (!s || s.length > 32) return null;
  if (s.endsWith('%')) s = s.slice(0, -1);
  if (EU_THOUSANDS.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (US_THOUSANDS.test(s)) s = s.replace(/,/g, '');
  else if (DECIMAL_ONLY.test(s)) s = s.replace(',', '.');
  if (!PLAIN_NUMBER.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * Découpe et lit un texte collé.
 * Rend les valeurs retenues, et le détail de ce qui a été refusé : numéro de
 * ligne et jeton fautif, tronqué pour l'affichage.
 */
export function parseList(text) {
  if (typeof text !== 'string') return { values: [], errors: [], errorCount: 0, truncated: false };
  const truncated = text.length > MAX_TEXT_LENGTH;
  const source = truncated ? text.slice(0, MAX_TEXT_LENGTH) : text;

  const values = [];
  const errors = [];
  let errorCount = 0;
  let tokens = 0;

  const lines = source.split(/\r\n|\r|\n/);
  for (let li = 0; li < lines.length; li++) {
    // Une ligne est d'abord découpée sur les séparateurs qui ne peuvent pas
    // être une virgule décimale, puis chaque morceau sur la virgule s'il n'est
    // pas lui-même un décimal à la française.
    const rough = lines[li].split(/[\s;\t|]+/).filter(Boolean);
    for (const chunk of rough) {
      const pieces = (chunk.includes(',') && !DECIMAL_ONLY.test(chunk) && !EU_THOUSANDS.test(chunk))
        ? chunk.split(',').filter(Boolean)
        : [chunk];
      for (const piece of pieces) {
        if (++tokens > MAX_TOKENS) {
          return { values, errors, errorCount, truncated: true };
        }
        const n = parseToken(piece);
        if (n === null) {
          errorCount++;
          if (errors.length < MAX_REPORTED_ERRORS) errors.push({ line: li + 1, token: piece.slice(0, 24) });
          continue;
        }
        if (values.length >= MAX_VALUES) return { values, errors, errorCount, truncated: true };
        values.push(n);
      }
    }
  }

  return { values, errors, errorCount, truncated };
}

/**
 * Quantile par interpolation linéaire sur les rangs (`(n − 1) · p`), la
 * convention la plus répandue — celle des tableurs et de NumPy. Il en existe
 * d'autres ; celle-ci est écrite ici pour qu'on sache laquelle on lit.
 */
export function quantile(sorted, p) {
  const n = sorted.length;
  if (n === 0) return null;
  if (n === 1) return sorted[0];
  const pos = (n - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (pos - lo) * (sorted[hi] - sorted[lo]);
}

/** Toutes les statistiques d'une liste, en une passe de tri et deux sommes. */
export function stats(values, fmt = plain) {
  if (!Array.isArray(values) || values.length === 0) return fail('empty');
  if (values.length > MAX_VALUES) return fail('tooMany');
  for (const v of values) if (!Number.isFinite(v)) return fail('nonFinite');

  const n = values.length;
  const sorted = [...values].sort((a, b) => a - b);

  let sum = 0;
  for (const v of sorted) sum += v;
  const mean = sum / n;

  let sq = 0;
  for (const v of sorted) sq += (v - mean) * (v - mean);
  const populationVariance = sq / n;
  const sampleVariance = n > 1 ? sq / (n - 1) : null;

  const q1 = quantile(sorted, 0.25);
  const median = quantile(sorted, 0.5);
  const q3 = quantile(sorted, 0.75);
  const iqr = q3 - q1;

  // Tukey : au-delà d'une fois et demie l'écart interquartile de part et
  // d'autre des quartiles. C'est une convention, pas un verdict.
  const lowFence = q1 - 1.5 * iqr;
  const highFence = q3 + 1.5 * iqr;
  const outliers = sorted.filter((v) => v < lowFence || v > highFence);

  // Comptage des modes sur un objet sans prototype : une valeur `__proto__` ne
  // peut pas venir d'un nombre, mais la règle vaut d'être tenue partout.
  const counts = safeMap();
  let bestCount = 0;
  for (const v of sorted) {
    const key = String(v);
    const c = (counts[key] || 0) + 1;
    safeSet(counts, key, c);
    if (c > bestCount) bestCount = c;
  }
  const modes = bestCount > 1
    ? Object.keys(counts).filter((k) => counts[k] === bestCount).map(Number).sort((a, b) => a - b)
    : [];

  return {
    ok: true,
    reason: null,
    n,
    sum,
    mean,
    median,
    modes,
    modeCount: bestCount > 1 ? bestCount : 0,
    populationVariance,
    sampleVariance,
    populationStdDev: Math.sqrt(populationVariance),
    sampleStdDev: sampleVariance === null ? null : Math.sqrt(sampleVariance),
    min: sorted[0],
    max: sorted[n - 1],
    range: sorted[n - 1] - sorted[0],
    q1,
    q3,
    iqr,
    lowFence,
    highFence,
    outliers,
    sorted,
    formula: `Σx ÷ n = ${fmt(sum)} ÷ ${fmt(n)} = ${fmt(mean)}`,
  };
}

/**
 * Répartition en classes, pour l'histogramme. Le nombre de classes est borné
 * et arrondi à la règle de Sturges quand l'appelant n'en impose pas.
 */
export function histogram(values, bins = null) {
  if (!Array.isArray(values) || values.length === 0) return [];
  const n = values.length;
  const count = Math.max(1, Math.min(60, bins ?? Math.ceil(Math.log2(n) + 1)));
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) { if (v < min) min = v; if (v > max) max = v; }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];

  const width = (max - min) / count;
  const buckets = [];
  for (let i = 0; i < count; i++) {
    buckets.push({
      from: round(width === 0 ? min : min + i * width, 6),
      to: round(width === 0 ? max : min + (i + 1) * width, 6),
      count: 0,
    });
  }
  for (const v of values) {
    const idx = width === 0 ? 0 : Math.min(count - 1, Math.floor((v - min) / width));
    buckets[idx].count++;
  }
  return buckets;
}
