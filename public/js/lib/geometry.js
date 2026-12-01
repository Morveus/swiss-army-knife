/* Aires et volumes : dix formes, et surtout ce qu'on en fait ensuite.

   La formule n'est pas le sujet — un volume de cylindre s'écrit dans n'importe
   quel formulaire. Ce qui manque toujours, c'est la sortie utile : combien de
   litres, combien de pots de peinture, combien de sacs de béton, combien de
   tonnes de terre. Chaque conversion nomme donc l'hypothèse qu'elle prend
   (rendement au mètre carré, rendement d'un sac, masse volumique) et la laisse
   modifiable : une hypothèse cachée est une réponse fausse qui s'ignore.

   Toutes les longueurs sont en mètres, les aires en m², les volumes en m³. */

import { fail, finiteAll, plain } from './mathcore.js';

/** Les formes, dans l'ordre où l'interface les présente. */
export const SHAPES = [
  'rectangle', 'triangle', 'trapezoid', 'circle', 'annulus',
  'box', 'cylinder', 'cone', 'sphere', 'pyramid',
];

/** Les dimensions attendues par forme, dans l'ordre de saisie. */
export const SHAPE_FIELDS = {
  rectangle: ['w', 'h'],
  triangle: ['base', 'height'],
  trapezoid: ['a', 'b', 'height'],
  circle: ['r'],
  annulus: ['R', 'r'],
  box: ['w', 'd', 'h'],
  cylinder: ['r', 'h'],
  cone: ['r', 'h'],
  sphere: ['r'],
  pyramid: ['w', 'd', 'h'],
};

/** Les formes qui rendent un volume ; les autres ne rendent qu'une aire. */
export const SOLIDS = new Set(['box', 'cylinder', 'cone', 'sphere', 'pyramid']);

const PI = Math.PI;

/**
 * Aire, périmètre, volume et surface d'une forme.
 * `dims` porte les clés de `SHAPE_FIELDS[shape]`, en mètres.
 */
export function solveShape(shape, dims, fmt = plain) {
  if (!SHAPES.includes(shape)) return fail('unknownShape');
  const fields = SHAPE_FIELDS[shape];
  const v = {};
  for (const k of fields) {
    const n = dims[k];
    if (n === null || n === undefined || !Number.isFinite(n)) return fail('missing');
    if (n <= 0) return fail('nonPositive');
    v[k] = n;
  }

  switch (shape) {
    case 'rectangle':
      return finiteAll({ area: v.w * v.h, perimeter: 2 * (v.w + v.h) }, {}, fmt,
        [v.w, '×', v.h, '=', v.w * v.h, 'm²']);
    // Le périmètre d'un triangle ou d'un trapèze ne se déduit pas de la base
    // et de la hauteur : il n'est donc pas rendu, plutôt qu'inventé.
    case 'triangle':
      return finiteAll({ area: v.base * v.height / 2 }, {}, fmt,
        [v.base, '×', v.height, '÷ 2 =', v.base * v.height / 2, 'm²']);
    case 'trapezoid':
      return finiteAll({ area: (v.a + v.b) / 2 * v.height }, {}, fmt,
        ['(', v.a, '+', v.b, ') ÷ 2 ×', v.height, '=', (v.a + v.b) / 2 * v.height, 'm²']);
    case 'circle':
      return finiteAll({ area: PI * v.r * v.r, perimeter: 2 * PI * v.r }, {}, fmt,
        ['π ×', v.r, '² =', PI * v.r * v.r, 'm²']);
    case 'annulus': {
      if (v.r >= v.R) return fail('innerRadius');
      return finiteAll({ area: PI * (v.R * v.R - v.r * v.r), perimeter: 2 * PI * (v.R + v.r) }, {}, fmt,
        ['π × (', v.R, '² −', v.r, '²) =', PI * (v.R * v.R - v.r * v.r), 'm²']);
    }
    case 'box':
      return finiteAll({
        volume: v.w * v.d * v.h,
        surface: 2 * (v.w * v.d + v.w * v.h + v.d * v.h),
        area: v.w * v.d,
      }, {}, fmt, [v.w, '×', v.d, '×', v.h, '=', v.w * v.d * v.h, 'm³']);
    case 'cylinder':
      return finiteAll({
        volume: PI * v.r * v.r * v.h,
        surface: 2 * PI * v.r * (v.r + v.h),
        area: PI * v.r * v.r,
      }, {}, fmt, ['π ×', v.r, '² ×', v.h, '=', PI * v.r * v.r * v.h, 'm³']);
    case 'cone': {
      const slant = Math.hypot(v.r, v.h);
      return finiteAll({
        volume: PI * v.r * v.r * v.h / 3,
        surface: PI * v.r * (v.r + slant),
        area: PI * v.r * v.r,
        slant,
      }, {}, fmt, ['π ×', v.r, '² ×', v.h, '÷ 3 =', PI * v.r * v.r * v.h / 3, 'm³']);
    }
    case 'sphere':
      return finiteAll({
        volume: 4 / 3 * PI * Math.pow(v.r, 3),
        surface: 4 * PI * v.r * v.r,
        area: 4 * PI * v.r * v.r,
      }, {}, fmt, ['4 ÷ 3 × π ×', v.r, '³ =', 4 / 3 * PI * Math.pow(v.r, 3), 'm³']);
    case 'pyramid': {
      // Pyramide à base rectangulaire, sommet à l'aplomb du centre : deux
      // apothèmes différentes, une par paire de faces.
      const apW = Math.hypot(v.h, v.d / 2);
      const apD = Math.hypot(v.h, v.w / 2);
      return finiteAll({
        volume: v.w * v.d * v.h / 3,
        area: v.w * v.d,
        surface: v.w * v.d + v.w * apW + v.d * apD,
      }, {}, fmt, [v.w, '×', v.d, '×', v.h, '÷ 3 =', v.w * v.d * v.h / 3, 'm³']);
    }
    default:
      return fail('unknownShape');
  }
}

/* ---------------------------- Les sorties utiles ---------------------------- */

/** Un volume en m³ vers des litres. La seule conversion sans hypothèse. */
export function toLitres(volume, fmt = plain) {
  if (!Number.isFinite(volume) || volume < 0) return fail('missing');
  return finiteAll({ litres: volume * 1000 }, {}, fmt, [volume, 'm³ × 1000 =', volume * 1000, 'L']);
}

/**
 * Peinture : `coverage` est le rendement annoncé sur le pot, en m² par litre,
 * `coats` le nombre de couches, `potSize` la contenance du pot en litres.
 * L'hypothèse est entièrement celle de l'appelant ; l'outil ne la devine pas.
 */
export function paint({ area, coverage, coats, potSize }, fmt = plain) {
  if (![area, coverage, coats, potSize].every((n) => Number.isFinite(n))) return fail('missing');
  if (area <= 0 || coverage <= 0 || potSize <= 0) return fail('nonPositive');
  if (!Number.isInteger(coats) || coats < 1 || coats > 10) return fail('coats');
  const litres = area * coats / coverage;
  const pots = Math.ceil(litres / potSize);
  return finiteAll({ litres, pots }, {}, fmt,
    [area, 'm² ×', coats, '÷', coverage, 'm²/L =', litres, 'L →', pots, 'pot(s)']);
}

/**
 * Béton prêt à l'emploi : `bagYield` est le volume rendu par un sac, en litres.
 * Un sac de 35 kg rend de l'ordre de 17,5 L, mais c'est écrit sur le sac et ça
 * varie : la valeur reste à la main de qui l'utilise.
 */
export function concreteBags({ volume, bagYield }, fmt = plain) {
  if (![volume, bagYield].every((n) => Number.isFinite(n))) return fail('missing');
  if (volume <= 0 || bagYield <= 0) return fail('nonPositive');
  const litres = volume * 1000;
  const bags = Math.ceil(litres / bagYield);
  return finiteAll({ litres, bags }, {}, fmt,
    [litres, 'L ÷', bagYield, 'L/sac =', bags, 'sac(s)']);
}

/**
 * Un volume de matériau en vrac vers une masse : `density` est la masse
 * volumique en tonnes par mètre cube (terre végétale ≈ 1,3, gravier ≈ 1,5).
 */
export function bulkMass({ volume, density }, fmt = plain) {
  if (![volume, density].every((n) => Number.isFinite(n))) return fail('missing');
  if (volume <= 0 || density <= 0) return fail('nonPositive');
  const tonnes = volume * density;
  return finiteAll({ tonnes, kilos: tonnes * 1000 }, {}, fmt,
    [volume, 'm³ ×', density, 't/m³ =', tonnes, 't']);
}
