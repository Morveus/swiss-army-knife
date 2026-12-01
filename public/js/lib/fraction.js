/* Fractions : lecture, simplification, opérations, et les pouces.

   La partie qui justifie l'outil à elle seule est la dernière : la visserie,
   les forets et le matériel américain se comptent en seizièmes et en
   trente-deuxièmes de pouce, et la conversion se fait mal de tête. On veut
   donc les deux sens — une fraction de pouce vers des millimètres, et une
   mesure métrique vers la fraction de pouce la plus proche, avec l'écart.

   Tout est en entiers : numérateur et dénominateur sont bornés, le PGCD est
   itératif (jamais récursif), et l'approximation d'un décimal passe par les
   fractions continues, avec un nombre d'itérations fixé ici. */

import { fail, plain, round } from './mathcore.js';

/** Au-delà, ce n'est plus une fraction mais un flottant déguisé. */
export const MAX_TERM = 1e12;

/** Dénominateurs de pouce usuels, du demi au soixante-quatrième. */
export const INCH_DENOMINATORS = [2, 4, 8, 16, 32, 64];

/** Un pouce, exactement. */
export const MM_PER_INCH = 25.4;

/** Les quatre opérations, dans l'ordre où l'interface les présente. */
export const OPERATIONS = ['add', 'sub', 'mul', 'div'];

/** PGCD itératif : aucune récursion, donc aucune pile à faire déborder. */
export function gcd(a, b) {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y > 0.5) {
    const r = x % y;
    x = y;
    y = r;
  }
  return x;
}

/** Une fraction réduite, de signe porté par le numérateur. */
export function simplify(n, d) {
  if (!Number.isInteger(n) || !Number.isInteger(d)) return null;
  if (d === 0) return null;
  if (Math.abs(n) > MAX_TERM || Math.abs(d) > MAX_TERM) return null;
  const g = gcd(n, d) || 1;
  const sign = d < 0 ? -1 : 1;
  return { n: sign * n / g, d: Math.abs(d) / g };
}

/**
 * Lit une fraction saisie : `3/4`, `1 3/4`, `-2 1/2`, `7`, `0.75`.
 * La forme mixte (`1 3/4`) est acceptée parce que c'est celle des catalogues
 * de visserie, et le signe porte sur l'ensemble.
 */
export function parseFraction(text) {
  if (typeof text !== 'string') return null;
  const s = text.trim().replace(/[  ]/g, ' ');
  if (!s || s.length > 32) return null;

  let m = /^([+-]?)(\d{1,12})\s+(\d{1,12})\/(\d{1,12})$/.exec(s);
  if (m) {
    const sign = m[1] === '-' ? -1 : 1;
    const whole = Number(m[2]);
    const n = Number(m[3]);
    const d = Number(m[4]);
    if (d === 0) return null;
    return simplify(sign * (whole * d + n), d);
  }

  m = /^([+-]?\d{1,12})\/([+-]?\d{1,12})$/.exec(s);
  if (m) {
    const d = Number(m[2]);
    if (d === 0) return null;
    return simplify(Number(m[1]), d);
  }

  m = /^([+-]?)(\d{0,12})(?:[.,](\d{1,9}))?$/.exec(s);
  if (m && (m[2] || m[3])) {
    const sign = m[1] === '-' ? -1 : 1;
    const intPart = m[2] || '0';
    const frac = m[3] || '';
    const d = Math.pow(10, frac.length);
    return simplify(sign * Number(intPart + frac), d);
  }

  return null;
}

/** L'écriture d'une fraction : `3/4`, ou l'entier quand le dénominateur vaut 1. */
export function formatFraction(f) {
  if (!f) return '-';
  return f.d === 1 ? String(f.n) : `${f.n}/${f.d}`;
}

/** L'écriture mixte : `1 3/4`, celle des catalogues de visserie. */
export function formatMixed(f) {
  if (!f) return '-';
  if (f.d === 1) return String(f.n);
  const sign = f.n < 0 ? '-' : '';
  const a = Math.abs(f.n);
  const whole = Math.floor(a / f.d);
  const rest = a - whole * f.d;
  return whole === 0 ? `${sign}${rest}/${f.d}` : `${sign}${whole} ${rest}/${f.d}`;
}

/**
 * Meilleure approximation rationnelle d'un décimal à dénominateur borné, par
 * fractions continues. Le nombre d'itérations est fixé (64) : l'entrée ne
 * choisit jamais combien de tours fait la boucle.
 */
export function approximate(value, maxDenominator = 64) {
  if (!Number.isFinite(value)) return null;
  if (!Number.isInteger(maxDenominator) || maxDenominator < 1 || maxDenominator > MAX_TERM) return null;
  if (Math.abs(value) > MAX_TERM) return null;

  const sign = value < 0 ? -1 : 1;
  let x = Math.abs(value);
  let n0 = 0;
  let d0 = 1;
  let n1 = 1;
  let d1 = 0;

  for (let i = 0; i < 64; i++) {
    const a = Math.floor(x);
    const n2 = a * n1 + n0;
    const d2 = a * d1 + d0;
    if (d2 > maxDenominator) break;
    n0 = n1; d0 = d1; n1 = n2; d1 = d2;
    const frac = x - a;
    if (frac < 1e-12) break;
    x = 1 / frac;
  }

  if (d1 === 0) return null;
  return simplify(sign * n1, d1);
}

/** Les quatre opérations, résultat toujours réduit. */
export function operate(a, b, op, fmt = plain) {
  if (!a || !b) return fail('missing');
  if (!OPERATIONS.includes(op)) return fail('unknownOperation');

  let n;
  let d;
  let symbol;
  switch (op) {
    case 'add': n = a.n * b.d + b.n * a.d; d = a.d * b.d; symbol = '+'; break;
    case 'sub': n = a.n * b.d - b.n * a.d; d = a.d * b.d; symbol = '−'; break;
    case 'mul': n = a.n * b.n; d = a.d * b.d; symbol = '×'; break;
    default:
      if (b.n === 0) return fail('divideByZero');
      n = a.n * b.d; d = a.d * b.n; symbol = '÷';
  }

  const result = simplify(n, d);
  if (!result) return fail('unrepresentable');
  return {
    ok: true,
    reason: null,
    result,
    decimal: result.n / result.d,
    formula: `${formatFraction(a)} ${symbol} ${formatFraction(b)} = ${formatFraction(result)} = ${fmt(result.n / result.d)}`,
  };
}

/** Décimal, pourcentage et écriture mixte d'une fraction. */
export function describe(f, fmt = plain) {
  if (!f) return fail('missing');
  const decimal = f.n / f.d;
  if (!Number.isFinite(decimal)) return fail('unrepresentable');
  return {
    ok: true,
    reason: null,
    simplified: f,
    decimal,
    percent: decimal * 100,
    mixed: formatMixed(f),
    formula: `${formatFraction(f)} = ${fmt(decimal)} = ${fmt(decimal * 100)} %`,
  };
}

/* ---------------------------------- Pouces ---------------------------------- */

/** Une fraction de pouce vers des millimètres. */
export function inchToMm(f, fmt = plain) {
  if (!f) return fail('missing');
  const inches = f.n / f.d;
  const mm = inches * MM_PER_INCH;
  if (!Number.isFinite(mm)) return fail('unrepresentable');
  return {
    ok: true,
    reason: null,
    inches,
    mm,
    formula: `${formatMixed(f)}″ × ${MM_PER_INCH} = ${fmt(mm)} mm`,
  };
}

/**
 * La fraction de pouce la plus proche d'une mesure en millimètres, au
 * dénominateur demandé, avec l'écart signé qu'elle laisse. C'est l'écart qui
 * fait la réponse : « 10 mm ≈ 3/8″ » n'a de valeur que si on voit les 0,475 mm
 * de différence.
 */
export function mmToInchFraction({ mm, denominator = 16 }, fmt = plain) {
  if (!Number.isFinite(mm)) return fail('missing');
  if (!INCH_DENOMINATORS.includes(denominator)) return fail('denominator');
  const inches = mm / MM_PER_INCH;
  const steps = Math.round(inches * denominator);
  const f = simplify(steps, denominator);
  if (!f) return fail('unrepresentable');
  const exactMm = f.n / f.d * MM_PER_INCH;
  return {
    ok: true,
    reason: null,
    inches,
    fraction: f,
    mm: exactMm,
    delta: round(exactMm - mm, 6),
    formula: `${fmt(mm)} mm ÷ ${MM_PER_INCH} = ${fmt(inches)}″ ≈ ${formatMixed(f)}″`,
  };
}
