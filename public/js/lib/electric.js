/* Loi d'Ohm, chute de tension et consommation.

   Trois calculs qu'on refait sans arrêt et qu'on fait mal : le triangle
   `U · I · R · P` dont on ne retient jamais les quatre formes, la chute de
   tension dans un câble un peu long, et ce que coûte réellement un appareil
   qu'on laisse allumé.

   Avertissement tenu par le code comme par l'interface : les repères de
   section sont des ordres de grandeur qui servent à situer un résultat. Ils ne
   remplacent aucune norme d'installation, et le dimensionnement réel dépend du
   mode de pose, de la température, du groupement et de la protection. */

import { fail, finiteAll, plain } from './mathcore.js';

/** Les quatre grandeurs du triangle, dans l'ordre de saisie. */
export const OHM_PARTS = ['U', 'I', 'R', 'P'];

/** Résistivité à 20 °C, en Ω·mm²/m. Table sans prototype : sans quoi un
   matériau nommé `__proto__` rendrait un objet truthy et passerait le
   contrôle, pour finir en `NaN` bien plus loin. */
export const RESISTIVITY = Object.assign(Object.create(null), {
  copper: 0.01724, aluminium: 0.02826,
});

/** La résistivité d'un matériau connu, ou `null`. */
export function resistivityOf(material) {
  if (typeof material !== 'string' || !Object.hasOwn(RESISTIVITY, material)) return null;
  const rho = RESISTIVITY[material];
  return Number.isFinite(rho) && rho > 0 ? rho : null;
}

/** Sections normalisées, en mm². Des ordres de grandeur, pas une norme. */
export const SECTIONS = [0.75, 1, 1.5, 2.5, 4, 6, 10, 16, 25, 35, 50, 70, 95, 120];

/** Les deux régimes de distribution que couvre le calcul de chute. */
export const PHASES = ['single', 'three'];

/**
 * Deux grandeurs saisies parmi `U`, `I`, `R`, `P` : les deux autres suivent.
 * Six couples possibles, tous traités — c'est précisément le tableau qu'on ne
 * retient pas.
 */
export function ohm(known, fmt = plain) {
  const given = OHM_PARTS.filter((k) => known[k] !== null && known[k] !== undefined);
  for (const k of given) {
    if (!Number.isFinite(known[k])) return fail('missing');
    if (known[k] < 0) return fail('negative');
  }
  if (given.length < 2) return fail('missing');
  if (given.length > 2) return fail('tooMany');

  const key = given.slice().sort().join('');
  let U = null;
  let I = null;
  let R = null;
  let parts = [];

  switch (key) {
    case 'IU':
      U = known.U; I = known.I;
      if (I === 0) return fail('zeroCurrent');
      R = U / I;
      parts = ['R =', U, '÷', I, '=', R];
      break;
    case 'RU':
      U = known.U; R = known.R;
      if (R === 0) return fail('zeroResistance');
      I = U / R;
      parts = ['I =', U, '÷', R, '=', I];
      break;
    case 'PU':
      U = known.U;
      if (U === 0) return fail('zeroVoltage');
      I = known.P / U;
      R = U / I;
      parts = ['I =', known.P, '÷', U, '=', I];
      break;
    case 'IR':
      I = known.I; R = known.R;
      U = I * R;
      parts = ['U =', I, '×', R, '=', U];
      break;
    case 'IP':
      I = known.I;
      if (I === 0) return fail('zeroCurrent');
      U = known.P / I;
      R = U / I;
      parts = ['U =', known.P, '÷', I, '=', U];
      break;
    case 'PR': {
      R = known.R;
      if (R === 0) return fail('zeroResistance');
      U = Math.sqrt(known.P * R);
      I = U / R;
      parts = ['U = √(', known.P, '×', R, ') =', U];
      break;
    }
    default:
      return fail('missing');
  }

  const P = U * I;
  return finiteAll({ U, I, R, P }, { given }, fmt, parts);
}

/* ---------------------------- Chute de tension ---------------------------- */

/**
 * Chute de tension dans un câble : `length` en mètres (aller simple),
 * `section` en mm², `current` en ampères, `voltage` la tension nominale.
 * En monophasé le courant fait l'aller et le retour, d'où le facteur 2 ; en
 * triphasé équilibré, le facteur est √3.
 */
export function voltageDrop({ length, section, current, voltage, material = 'copper', phases = 'single' }, fmt = plain) {
  const rho = resistivityOf(material);
  if (!rho) return fail('material');
  if (!PHASES.includes(phases)) return fail('phases');
  if (![length, section, current, voltage].every(Number.isFinite)) return fail('missing');
  if (length <= 0 || section <= 0 || voltage <= 0) return fail('nonPositive');
  if (current < 0) return fail('negative');

  const factor = phases === 'three' ? Math.sqrt(3) : 2;
  const drop = factor * rho * length * current / section;
  const percent = drop / voltage * 100;

  return finiteAll({ drop, percent }, { factor, rho }, fmt,
    [factor === 2 ? '2' : '√3', '×', rho, '×', length, '×', current, '÷', section, '=', drop, 'V']);
}

/**
 * La section minimale pour rester sous une chute donnée, puis la section
 * normalisée immédiatement au-dessus. Ordre de grandeur : le dimensionnement
 * réel relève de la norme d'installation applicable.
 */
export function minimumSection({ length, current, voltage, maxPercent, material = 'copper', phases = 'single' }, fmt = plain) {
  const rho = resistivityOf(material);
  if (!rho) return fail('material');
  if (!PHASES.includes(phases)) return fail('phases');
  if (![length, current, voltage, maxPercent].every(Number.isFinite)) return fail('missing');
  if (length <= 0 || voltage <= 0 || maxPercent <= 0) return fail('nonPositive');
  if (current <= 0) return fail('nonPositive');

  const factor = phases === 'three' ? Math.sqrt(3) : 2;
  const maxDrop = voltage * maxPercent / 100;
  const section = factor * rho * length * current / maxDrop;
  const standard = SECTIONS.find((s) => s >= section) ?? null;

  const result = finiteAll({ section }, { standard, maxDrop }, fmt,
    [factor === 2 ? '2' : '√3', '×', rho, '×', length, '×', current, '÷', maxDrop, '=', section, 'mm²']);
  return result;
}

/* ------------------------------ Consommation ------------------------------ */

/** Nombre de jours d'un mois et d'une année moyens, pour la projection. */
export const DAYS_PER_MONTH = 30.44;
export const DAYS_PER_YEAR = 365.25;

/**
 * Ce que coûte un appareil : `power` en watts, `hoursPerDay` la durée d'usage
 * quotidienne, `price` le prix du kilowattheure.
 */
export function consumption({ power, hoursPerDay, price }, fmt = plain) {
  if (![power, hoursPerDay, price].every(Number.isFinite)) return fail('missing');
  if (power < 0 || price < 0) return fail('negative');
  if (hoursPerDay < 0 || hoursPerDay > 24) return fail('hours');

  const daily = power * hoursPerDay / 1000;
  const values = {
    dailyKwh: daily,
    monthlyKwh: daily * DAYS_PER_MONTH,
    yearlyKwh: daily * DAYS_PER_YEAR,
    dailyCost: daily * price,
    monthlyCost: daily * DAYS_PER_MONTH * price,
    yearlyCost: daily * DAYS_PER_YEAR * price,
  };

  return finiteAll(values, {}, fmt,
    [power, 'W ×', hoursPerDay, 'h ÷ 1000 =', daily, 'kWh/j ×', price, '=', values.dailyCost, '/j']);
}
