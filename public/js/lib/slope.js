/* Pente et inclinaison : quatre écritures d'une seule grandeur.

   Une pente se dit en pourcentage sur un panneau de route, en degrés sur un
   rapporteur, en ratio `1:12` dans une norme d'accessibilité et en millimètres
   par mètre sur une évacuation. Ce sont quatre écritures d'un seul nombre, et
   c'est de passer de l'une à l'autre qu'on se trompe.

   L'autre entrée est géométrique : deux longueurs parmi la hauteur, la
   longueur horizontale et la longueur développée (celle qu'on mesure au
   décamètre le long du plan incliné, pas au sol). */

import { fail, finiteAll, toDeg, toRad, plain } from './mathcore.js';

/** Les quatre écritures, dans l'ordre où l'interface les présente. */
export const SLOPE_UNITS = ['percent', 'degrees', 'ratio', 'mmPerM'];

/** Les trois longueurs du triangle de pente. */
export const LENGTHS = ['rise', 'run', 'slant'];

/** Au-delà de la verticale, ce n'est plus une pente. */
const MAX_DEGREES = 89.999;

/** Toutes les écritures, à partir d'un pourcentage. */
function spread(percent, fmt, parts) {
  const degrees = toDeg(Math.atan(percent / 100));
  const result = finiteAll({ percent, degrees, mmPerM: percent * 10 }, {}, fmt, parts);
  if (!result.ok) return result;
  // Une pente nulle n'a pas de ratio `1:x` : on le dit en ne le rendant pas,
  // plutôt qu'en affichant un infini.
  const ratio = percent === 0 ? null : 100 / percent;
  return { ...result, ratio: Number.isFinite(ratio) ? ratio : null };
}

/**
 * Conversion depuis l'une des quatre écritures. `unit` dit laquelle est saisie.
 * Un ratio est le `x` de `1:x` : plus il est grand, plus la pente est douce.
 */
export function fromUnit({ unit, value }, fmt = plain) {
  if (!SLOPE_UNITS.includes(unit)) return fail('unknownUnit');
  if (!Number.isFinite(value)) return fail('missing');

  switch (unit) {
    case 'percent':
      if (value < 0) return fail('negative');
      return spread(value, fmt, [value, '% → arctan(', value, '÷ 100) =', toDeg(Math.atan(value / 100)), '°']);
    case 'degrees': {
      if (value < 0) return fail('negative');
      if (value > MAX_DEGREES) return fail('vertical');
      const percent = Math.tan(toRad(value)) * 100;
      return spread(percent, fmt, ['tan', `${fmt(value)}°`, '× 100 =', percent, '%']);
    }
    case 'ratio': {
      if (value <= 0) return fail('nonPositive');
      const percent = 100 / value;
      return spread(percent, fmt, ['1 :', value, '→ 100 ÷', value, '=', percent, '%']);
    }
    default: {
      if (value < 0) return fail('negative');
      const percent = value / 10;
      return spread(percent, fmt, [value, 'mm/m ÷ 10 =', percent, '%']);
    }
  }
}

/**
 * Pente déduite de deux longueurs parmi hauteur, longueur horizontale et
 * longueur développée. La troisième est rendue avec.
 */
export function fromLengths(lengths, fmt = plain) {
  const given = LENGTHS.filter((k) => Number.isFinite(lengths[k]));
  for (const k of given) if (lengths[k] <= 0) return fail('nonPositive');
  if (given.length < 2) return fail('missing');
  if (given.length > 2) return fail('tooMany');

  let { rise, run, slant } = lengths;
  let parts = [];

  if (given.includes('rise') && given.includes('run')) {
    slant = Math.hypot(rise, run);
    parts = ['√(', rise, '² +', run, '²) =', slant];
  } else if (given.includes('rise') && given.includes('slant')) {
    if (rise >= slant) return fail('slantTooShort');
    run = Math.sqrt(slant * slant - rise * rise);
    parts = ['√(', slant, '² −', rise, '²) =', run];
  } else {
    if (run >= slant) return fail('slantTooShort');
    rise = Math.sqrt(slant * slant - run * run);
    parts = ['√(', slant, '² −', run, '²) =', rise];
  }

  const percent = rise / run * 100;
  const spreadResult = spread(percent, fmt, parts);
  if (!spreadResult.ok) return spreadResult;
  return { ...spreadResult, rise, run, slant };
}

/**
 * Repères usuels. Ce sont des ordres de grandeur qui permettent de situer un
 * résultat, pas une norme : la valeur applicable est celle du texte en vigueur
 * là où on construit. Les libellés vivent dans les catalogues de traduction.
 */
export const BENCHMARKS = [
  { id: 'ramp', percent: 5 },
  { id: 'rampShort', percent: 8 },
  { id: 'wasteWater', percent: 1 },
  { id: 'flatRoof', percent: 2 },
  { id: 'tiledRoof', percent: 30 },
  { id: 'solarWinter', percent: 70 },
  { id: 'stairs', percent: 58 },
];

/** Le repère le plus proche d'une pente donnée, pour situer sans normer. */
export function nearestBenchmark(percent) {
  if (!Number.isFinite(percent)) return null;
  let best = null;
  for (const b of BENCHMARKS) {
    const d = Math.abs(b.percent - percent);
    if (best === null || d < best.distance) best = { ...b, distance: d };
  }
  return best;
}
