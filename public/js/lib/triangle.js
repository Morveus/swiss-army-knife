/* Triangle rectangle : deux valeurs connues, tout le reste en découle.

   Il n'y a pas de champ « entrée » et de champ « sortie » : on saisit ce qu'on
   connaît parmi les trois côtés et les deux angles aigus, et l'outil résout.
   Sept combinaisons possibles, et trois refus francs — moins de deux valeurs,
   plus de deux, ou deux angles (le triangle est alors défini à l'échelle près,
   ce qui se dit plutôt que de s'inventer).

   Convention, la même partout : `a` et `b` sont les deux côtés de l'angle
   droit, `c` l'hypoténuse, `A` l'angle opposé à `a` et `B` celui opposé à `b`.
   Les angles sont en degrés, parce que c'est ce qu'on lit sur un rapporteur. */

import { fail, finiteAll, toDeg, toRad, plain } from './mathcore.js';

/** Les cinq grandeurs du triangle, dans l'ordre où l'interface les présente. */
export const PARTS = ['a', 'b', 'c', 'A', 'B'];

const SIDES = ['a', 'b', 'c'];
const ANGLES = ['A', 'B'];

/** Un angle aigu, strictement : ni 0, ni 90, sinon il n'y a plus de triangle. */
const acute = (deg) => Number.isFinite(deg) && deg > 0 && deg < 90;

/**
 * Résout le triangle à partir des valeurs non nulles de `known`.
 * `known` porte les cinq clés, à `null` quand la valeur n'est pas saisie.
 * Rend les cinq grandeurs, l'aire, le périmètre, et la formule employée.
 */
export function solveTriangle(known, fmt = plain) {
  const given = PARTS.filter((k) => known[k] !== null && known[k] !== undefined);

  for (const k of given) {
    if (!Number.isFinite(known[k])) return fail('missing');
    if (known[k] <= 0) return fail('nonPositive');
  }

  if (given.length < 2) return fail('missing');
  if (given.length > 2) return fail('tooMany');

  const angles = given.filter((k) => ANGLES.includes(k));
  const sides = given.filter((k) => SIDES.includes(k));

  if (angles.length === 2) return fail('twoAngles');
  for (const k of angles) if (!acute(known[k])) return fail('angleRange');

  let a = null;
  let b = null;
  let c = null;
  let parts = [];

  if (sides.length === 2) {
    // Deux côtés : Pythagore, dans un sens ou dans l'autre.
    if (sides.includes('a') && sides.includes('b')) {
      a = known.a; b = known.b;
      c = Math.hypot(a, b);
      parts = ['c = √(', a, '² +', b, '²) =', c];
    } else {
      c = known.c;
      const leg = sides.includes('a') ? known.a : known.b;
      if (leg >= c) return fail('hypotenuse');
      const other = Math.sqrt(c * c - leg * leg);
      if (sides.includes('a')) { a = leg; b = other; } else { b = leg; a = other; }
      parts = [sides.includes('a') ? 'b' : 'a', '= √(', c, '² −', leg, '²) =', other];
    }
  } else {
    // Un côté et un angle : sinus, cosinus ou tangente selon le côté connu.
    const angleA = angles[0] === 'A' ? known.A : 90 - known.B;
    const rad = toRad(angleA);
    const side = sides[0];
    if (side === 'c') {
      c = known.c;
      a = c * Math.sin(rad);
      b = c * Math.cos(rad);
      parts = ['a =', c, '× sin', `${fmt(angleA)}° =`, a];
    } else if (side === 'a') {
      a = known.a;
      c = a / Math.sin(rad);
      b = a / Math.tan(rad);
      parts = ['c =', a, '÷ sin', `${fmt(angleA)}° =`, c];
    } else {
      b = known.b;
      c = b / Math.cos(rad);
      a = b * Math.tan(rad);
      parts = ['c =', b, '÷ cos', `${fmt(angleA)}° =`, c];
    }
  }

  if (!(a > 0) || !(b > 0) || !(c > 0)) return fail('unrepresentable');

  const A = toDeg(Math.atan2(a, b));
  const B = 90 - A;
  const area = a * b / 2;
  const perimeter = a + b + c;

  return finiteAll({ a, b, c, A, B, area, perimeter }, { given }, fmt, parts);
}

/**
 * Équerrage : le triangle 3-4-5 mis à l'échelle d'une longueur de référence.
 * Un cas d'usage à lui seul, et le seul qui n'a pas besoin de résolution.
 */
export function squaringTriple(base, fmt = plain) {
  if (!Number.isFinite(base) || base <= 0) return fail('nonPositive');
  const k = base / 3;
  return finiteAll({ a: base, b: 4 * k, c: 5 * k }, {}, fmt,
    [base, ': 3 · 4 · 5 ×', k, '→', base, ',', 4 * k, ',', 5 * k]);
}
