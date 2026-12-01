/* Chiffres significatifs, notations, et propagation d'incertitude.

   L'arrondi et les notations sont la partie visible ; la vraie raison de
   l'outil est la propagation. `12,3 ± 0,2` multiplié par `4,50 ± 0,05`, ça
   donne quoi, et surtout avec combien de chiffres — parce qu'on n'écrit pas
   `55,35 ± 1,03`, on écrit `55,4 ± 1,0`.

   La règle appliquée est celle du BIPM telle qu'elle se pratique : l'incertitude
   est arrondie à un chiffre significatif, deux quand le premier est un 1 ou un
   2 (sinon l'arrondi coûte plus de 25 % de l'information), et la valeur est
   arrondie au même rang décimal. Rien d'autre n'est raisonnable à afficher.

   Module pur, sans DOM, sans récursion. */

/** Bornes : au-delà, l'affichage n'a plus de sens. */
export const MAX_SIGFIGS = 15;
export const MIN_SIGFIGS = 1;

/** Les opérations dont l'incertitude se propage. */
export const OPERATIONS = ['add', 'sub', 'mul', 'div', 'pow'];

/** Le nombre de chiffres significatifs d'une écriture décimale. */
export function significantDigits(text) {
  if (typeof text !== 'string') return null;
  const cleaned = text.trim().replace(/[\s  '_]/g, '').replace(',', '.');
  const m = /^[+-]?(\d*)(?:\.(\d*))?(?:[eE][+-]?\d{1,3})?$/.exec(cleaned);
  if (!m || (!m[1] && !m[2])) return null;
  const intPart = m[1] ?? '';
  const fracPart = m[2] ?? '';
  const digits = `${intPart}${fracPart}`;
  const trimmed = digits.replace(/^0+/, '');
  // Que des zéros : c'est le nombre zéro, et il compte pour un chiffre.
  if (trimmed === '') return 1;
  // Les zéros finaux d'un entier sans point décimal sont ambigus : on ne les
  // compte pas, et l'outil le dit plutôt que de trancher en silence.
  if (!fracPart && !cleaned.includes('.')) return trimmed.replace(/0+$/, '').length || 1;
  return trimmed.length;
}

/** Arrondi à `digits` chiffres significatifs. */
export function roundSig(value, digits) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (!Number.isInteger(digits) || digits < MIN_SIGFIGS || digits > MAX_SIGFIGS) return null;
  if (value === 0) return 0;
  return Number(value.toPrecision(digits));
}

/** L'exposant décimal d'un nombre : la puissance de dix de son premier chiffre. */
export function exponentOf(value) {
  if (!Number.isFinite(value) || value === 0) return 0;
  return Math.floor(Math.log10(Math.abs(value)));
}

/** Notation scientifique : une mantisse dans [1, 10) et une puissance de dix. */
export function scientific(value, digits = 6) {
  if (!Number.isFinite(value)) return null;
  const d = Math.min(MAX_SIGFIGS, Math.max(MIN_SIGFIGS, digits));
  if (value === 0) return { mantissa: 0, exponent: 0, text: '0' };
  const exponent = exponentOf(value);
  const mantissa = Number((value / 10 ** exponent).toPrecision(d));
  return { mantissa, exponent, text: `${mantissa} × 10^${exponent}` };
}

/** Notation d'ingénieur : l'exposant est un multiple de trois. */
export function engineering(value, digits = 6) {
  if (!Number.isFinite(value)) return null;
  const d = Math.min(MAX_SIGFIGS, Math.max(MIN_SIGFIGS, digits));
  if (value === 0) return { mantissa: 0, exponent: 0, prefix: '', text: '0' };
  const exponent = Math.floor(exponentOf(value) / 3) * 3;
  const mantissa = Number((value / 10 ** exponent).toPrecision(d));
  return { mantissa, exponent, prefix: SI_PREFIX.get(exponent) ?? '', text: `${mantissa} × 10^${exponent}` };
}

/** Les préfixes du SI, de yocto à yotta. */
export const SI_PREFIX = new Map([
  [-24, 'y'], [-21, 'z'], [-18, 'a'], [-15, 'f'], [-12, 'p'], [-9, 'n'], [-6, 'µ'],
  [-3, 'm'], [0, ''], [3, 'k'], [6, 'M'], [9, 'G'], [12, 'T'], [15, 'P'], [18, 'E'],
  [21, 'Z'], [24, 'Y'],
]);

/* --------------------------- Propagation d'incertitude --------------------------- */

/**
 * Le rang décimal auquel arrondir, pour une incertitude donnée : un chiffre
 * significatif, deux quand le premier vaut 1 ou 2.
 */
export function uncertaintyPlace(uncertainty) {
  if (!Number.isFinite(uncertainty) || uncertainty <= 0) return null;
  const exp = exponentOf(uncertainty);
  const lead = Math.floor(Math.abs(uncertainty) / 10 ** exp);
  const digits = lead <= 2 ? 2 : 1;
  return exp - (digits - 1);
}

/**
 * Le couple (valeur, incertitude) écrit correctement : les deux arrondis au
 * même rang décimal, celui que l'incertitude autorise.
 */
export function formatMeasure(value, uncertainty) {
  if (!Number.isFinite(value)) return null;
  if (!Number.isFinite(uncertainty) || uncertainty <= 0) {
    return { value, uncertainty: 0, place: null, text: String(value), decimals: 0 };
  }
  const place = uncertaintyPlace(uncertainty);
  const decimals = Math.min(20, Math.max(0, -place));
  const round = (n) => Number((Math.round(n / 10 ** place) * 10 ** place).toFixed(decimals));
  const v = round(value);
  const u = round(uncertainty);
  return {
    value: v,
    uncertainty: u,
    place,
    decimals,
    text: `${v.toFixed(decimals)} ± ${u.toFixed(decimals)}`,
  };
}

const rel = (v, u) => (v === 0 ? (u === 0 ? 0 : Infinity) : Math.abs(u / v));

/**
 * Propage l'incertitude d'une opération sur deux mesures indépendantes.
 *
 * Somme et différence : les incertitudes absolues s'ajoutent en quadrature.
 * Produit et quotient : ce sont les incertitudes relatives. Puissance :
 * l'incertitude relative est multipliée par l'exposant.
 */
export function propagate({ a, ua, b, ub, operation }) {
  if (!OPERATIONS.includes(operation)) return { ok: false, reason: 'operation' };
  if (![a, ua].every((x) => typeof x === 'number' && Number.isFinite(x))) return { ok: false, reason: 'missing' };
  if (ua < 0 || (typeof ub === 'number' && ub < 0)) return { ok: false, reason: 'negativeUncertainty' };
  if (operation !== 'pow' && ![b, ub].every((x) => typeof x === 'number' && Number.isFinite(x))) {
    return { ok: false, reason: 'missing' };
  }
  if (operation === 'pow' && (typeof b !== 'number' || !Number.isFinite(b))) {
    return { ok: false, reason: 'missing' };
  }

  let value; let uncertainty; let formula;
  switch (operation) {
    case 'add':
      value = a + b;
      uncertainty = Math.hypot(ua, ub);
      formula = `√(${ua}² + ${ub}²)`;
      break;
    case 'sub':
      value = a - b;
      uncertainty = Math.hypot(ua, ub);
      formula = `√(${ua}² + ${ub}²)`;
      break;
    case 'mul':
      value = a * b;
      uncertainty = Math.abs(value) * Math.hypot(rel(a, ua), rel(b, ub));
      formula = `|${value}| × √((${ua}/${a})² + (${ub}/${b})²)`;
      break;
    case 'div':
      if (b === 0) return { ok: false, reason: 'divideByZero' };
      value = a / b;
      uncertainty = Math.abs(value) * Math.hypot(rel(a, ua), rel(b, ub));
      formula = `|${value}| × √((${ua}/${a})² + (${ub}/${b})²)`;
      break;
    case 'pow':
      if (a === 0 && b < 0) return { ok: false, reason: 'divideByZero' };
      value = a ** b;
      uncertainty = Math.abs(value) * Math.abs(b) * rel(a, ua);
      formula = `|${value}| × |${b}| × (${ua}/${a})`;
      break;
    default:
      return { ok: false, reason: 'operation' };
  }

  if (!Number.isFinite(value) || !Number.isFinite(uncertainty)) {
    return { ok: false, reason: 'unrepresentable' };
  }
  const formatted = formatMeasure(value, uncertainty);
  return {
    ok: true,
    reason: null,
    value,
    uncertainty,
    relative: rel(value, uncertainty),
    formula,
    formatted,
  };
}
