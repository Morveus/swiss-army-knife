/* Règle de trois et échelles : la même égalité, lue dans les quatre sens.

   `a / b = c / d` : trois valeurs connues, la quatrième se déduit — et il n'y a
   aucune raison que ce soit toujours la dernière. L'outil résout donc celle qui
   manque, quelle qu'elle soit.

   Les échelles sont la même égalité sous un autre nom : une maquette au 1:87
   est une proportion dont un des termes vaut 1. Les trois questions qu'on se
   pose devant un plan — quelle taille réelle, quelle taille sur le plan,
   quelle échelle — sont donc trois lectures d'un seul calcul. */

import { fail, finiteAll, plain } from './mathcore.js';

/** Les quatre termes de la proportion, dans l'ordre de lecture. */
export const TERMS = ['a', 'b', 'c', 'd'];

/** Échelles usuelles, offertes en un clic. Ce ne sont que des raccourcis. */
export const COMMON_SCALES = [10, 20, 32, 50, 72, 87, 100, 200, 500, 1000];

/**
 * Résout `a / b = c / d` sur les trois valeurs connues.
 * `values` porte les quatre clés, à `null` pour celle qu'on cherche.
 */
export function solveProportion(values, fmt = plain) {
  const missing = TERMS.filter((k) => values[k] === null || values[k] === undefined);
  const known = TERMS.filter((k) => !missing.includes(k));
  for (const k of known) if (!Number.isFinite(values[k])) return fail('missing');

  if (missing.length === 0) return fail('nothingToSolve');
  if (missing.length > 1) return fail('missing');

  const { a, b, c, d } = values;
  let value = null;
  let parts = [];

  switch (missing[0]) {
    case 'a':
      if (d === 0) return fail('divideByZero');
      value = b * c / d;
      parts = ['a =', b, '×', c, '÷', d, '=', value];
      break;
    case 'b':
      if (c === 0) return fail('divideByZero');
      value = a * d / c;
      parts = ['b =', a, '×', d, '÷', c, '=', value];
      break;
    case 'c':
      if (b === 0) return fail('divideByZero');
      value = a * d / b;
      parts = ['c =', a, '×', d, '÷', b, '=', value];
      break;
    default:
      if (a === 0) return fail('divideByZero');
      value = b * c / a;
      parts = ['d =', b, '×', c, '÷', a, '=', value];
  }

  return finiteAll({ value }, { solvedFor: missing[0] }, fmt, parts);
}

/* --------------------------------- Échelles --------------------------------- */

/** Une mesure relevée sur un plan au 1:`ratio`, ramenée au réel. */
export function drawnToReal({ drawn, ratio }, fmt = plain) {
  if (![drawn, ratio].every(Number.isFinite)) return fail('missing');
  if (ratio <= 0) return fail('nonPositive');
  const real = drawn * ratio;
  return finiteAll({ real }, {}, fmt, [drawn, '×', ratio, '=', real]);
}

/** Une mesure réelle, ramenée au plan au 1:`ratio`. */
export function realToDrawn({ real, ratio }, fmt = plain) {
  if (![real, ratio].every(Number.isFinite)) return fail('missing');
  if (ratio <= 0) return fail('nonPositive');
  const drawn = real / ratio;
  return finiteAll({ drawn }, {}, fmt, [real, '÷', ratio, '=', drawn]);
}

/**
 * L'échelle déduite d'une distance connue : ce qu'on fait devant un plan sans
 * cartouche, en mesurant quelque chose dont on connaît la taille réelle.
 * Les deux mesures doivent être dans la même unité.
 */
export function scaleFromPair({ drawn, real }, fmt = plain) {
  if (![drawn, real].every(Number.isFinite)) return fail('missing');
  if (drawn <= 0 || real <= 0) return fail('nonPositive');
  const ratio = real / drawn;
  return finiteAll({ ratio }, { label: `1:${fmt(ratio)}` }, fmt,
    [real, '÷', drawn, '= 1 :', ratio]);
}
