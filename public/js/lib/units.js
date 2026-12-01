/* Unit conversion, pure and free of any DOM.

   Two decisions carry the whole file.

   First, a unit is not stored as a single floating factor but as a *ratio*
   `n / d` towards the base unit of its family, plus an offset `off` for the
   scales that do not pass through zero. Converting from A to B is then one
   multiplication and one division by integers — `v * nA * dB / (dA * nB)` —
   instead of two roundings through the base. That is what makes
   `100 cm → 1 m` land on exactly 1, and `1 inch → 2.54 cm` on exactly 2.54,
   where a `v * 0.01 / 0.01` chain drifts on the last digits.

   Second, temperature is affine: `base = v * n / d + off`. Kelvin,
   Celsius, Fahrenheit, Rankine and Réaumur all fit that one formula, so the
   non-linear family needs no special case anywhere else in the file.

   Everything a user types is treated as hostile: the number parser is bounded
   in length and in exponent, refuses anything it does not fully recognise, and
   returns an error rather than `NaN`. Nothing here builds an object from an
   input string, and every lookup goes through a `Map`, so `__proto__` and
   friends are ordinary misses. */

import { t } from '../i18n.js';
import { EN } from '../i18n/en.js';
import { FR } from '../i18n/fr.js';

const PI = Math.PI;

/** Longest accepted number, in characters. Well past any real quantity. */
export const MAX_INPUT = 64;
/** Longest accepted search query. */
export const MAX_QUERY = 64;
/** Largest accepted decimal exponent: beyond, a double is infinite anyway. */
export const MAX_EXPONENT = 308;

export class UnitError extends Error {
  constructor(key, params) {
    super(t(key, params));
    this.name = 'UnitError';
    this.key = key;
  }
}

/* ----------------------------- The catalogue ----------------------------- */

/* Generated from a single table; symbols are language-neutral, the full names
   live in the i18n catalogues under `unitname.<family>.<unit>`. */
export const FAMILIES = [
  { id: 'length', base: "m", pick: 'm', units: [
    { id: 'nm', symbol: "nm", n: 1, d: 1000000000 },
    { id: 'um', symbol: "µm", n: 1, d: 1000000 },
    { id: 'mm', symbol: "mm", n: 1, d: 1000 },
    { id: 'cm', symbol: "cm", n: 1, d: 100 },
    { id: 'dm', symbol: "dm", n: 1, d: 10 },
    { id: 'm', symbol: "m", n: 1, d: 1 },
    { id: 'km', symbol: "km", n: 1000, d: 1 },
    { id: 'thou', symbol: "mil", n: 254, d: 10000000 },
    { id: 'in', symbol: "in", n: 254, d: 10000 },
    { id: 'ft', symbol: "ft", n: 3048, d: 10000 },
    { id: 'yd', symbol: "yd", n: 9144, d: 10000 },
    { id: 'mi', symbol: "mi", n: 1609344, d: 1000 },
    { id: 'nmi', symbol: "NM", n: 1852, d: 1 },
    { id: 'au', symbol: "au", n: 149597870700, d: 1 },
    { id: 'ly', symbol: "al", n: 9460730472580800, d: 1 },
    { id: 'pc', symbol: "pc", n: 30856775814913670, d: 1 },
  ] },
  { id: 'mass', base: "kg", pick: 'kg', units: [
    { id: 'ug', symbol: "µg", n: 1, d: 1000000000 },
    { id: 'mg', symbol: "mg", n: 1, d: 1000000 },
    { id: 'g', symbol: "g", n: 1, d: 1000 },
    { id: 'kg', symbol: "kg", n: 1, d: 1 },
    { id: 't', symbol: "t", n: 1000, d: 1 },
    { id: 'ct', symbol: "ct", n: 2, d: 10000 },
    { id: 'gr', symbol: "gr", n: 6479891, d: 100000000000 },
    { id: 'oz', symbol: "oz", n: 28349523125, d: 1000000000000 },
    { id: 'lb', symbol: "lb", n: 45359237, d: 100000000 },
    { id: 'st', symbol: "st", n: 635029318, d: 100000000 },
    { id: 'ton_us', symbol: "ton (US)", n: 90718474, d: 100000 },
    { id: 'ton_uk', symbol: "ton (UK)", n: 10160469088, d: 10000000 },
  ] },
  { id: 'volume', base: "L", pick: 'l', units: [
    { id: 'ml', symbol: "mL", n: 1, d: 1000 },
    { id: 'cl', symbol: "cL", n: 1, d: 100 },
    { id: 'dl', symbol: "dL", n: 1, d: 10 },
    { id: 'l', symbol: "L", n: 1, d: 1 },
    { id: 'm3', symbol: "m³", n: 1000, d: 1 },
    { id: 'cm3', symbol: "cm³", n: 1, d: 1000 },
    { id: 'in3', symbol: "in³", n: 16387064, d: 1000000000 },
    { id: 'ft3', symbol: "ft³", n: 28316846592, d: 1000000000 },
    { id: 'tsp', symbol: "tsp (US)", n: 492892159375, d: 100000000000000 },
    { id: 'tbsp', symbol: "tbsp (US)", n: 1478676478125, d: 100000000000000 },
    { id: 'floz_us', symbol: "fl oz (US)", n: 295735295625, d: 10000000000000 },
    { id: 'cup_us', symbol: "cup (US)", n: 2365882365, d: 10000000000 },
    { id: 'pt_us', symbol: "pt (US)", n: 473176473, d: 1000000000 },
    { id: 'qt_us', symbol: "qt (US)", n: 946352946, d: 1000000000 },
    { id: 'gal_us', symbol: "gal (US)", n: 3785411784, d: 1000000000 },
    { id: 'floz_uk', symbol: "fl oz (UK)", n: 284130625, d: 10000000000 },
    { id: 'pt_uk', symbol: "pt (UK)", n: 56826125, d: 100000000 },
    { id: 'gal_uk', symbol: "gal (UK)", n: 454609, d: 100000 },
    { id: 'bbl', symbol: "bbl", n: 158987294928, d: 1000000000 },
  ] },
  { id: 'area', base: "m²", pick: 'm2', units: [
    { id: 'mm2', symbol: "mm²", n: 1, d: 1000000 },
    { id: 'cm2', symbol: "cm²", n: 1, d: 10000 },
    { id: 'm2', symbol: "m²", n: 1, d: 1 },
    { id: 'a', symbol: "a", n: 100, d: 1 },
    { id: 'ha', symbol: "ha", n: 10000, d: 1 },
    { id: 'km2', symbol: "km²", n: 1000000, d: 1 },
    { id: 'in2', symbol: "in²", n: 64516, d: 100000000 },
    { id: 'ft2', symbol: "ft²", n: 9290304, d: 100000000 },
    { id: 'yd2', symbol: "yd²", n: 83612736, d: 100000000 },
    { id: 'acre', symbol: "ac", n: 40468564224, d: 10000000 },
    { id: 'mi2', symbol: "mi²", n: 2589988110336, d: 1000000 },
  ] },
  /* The one non-linear family: `base = value * n / d + off`, the offset held
     in kelvin. Writing it that way rather than `(value + off) * n / d` is what
     keeps 0 °C on exactly 273.15 K, and 0 K on exactly -273.15 °C: the two
     scales that share their offset cancel it before anything else happens. */
  { id: 'temperature', base: "K", pick: 'c', units: [
    { id: 'k', symbol: "K", off: 0, n: 1, d: 1 },
    { id: 'c', symbol: "°C", off: 273.15, n: 1, d: 1 },
    { id: 'f', symbol: "°F", off: (459.67 * 5) / 9, n: 5, d: 9 },
    { id: 'r', symbol: "°R", off: 0, n: 5, d: 9 },
    { id: 're', symbol: "°Ré", off: 273.15, n: 5, d: 4 },
  ] },
  { id: 'speed', base: "m/s", pick: 'kmh', units: [
    { id: 'mps', symbol: "m/s", n: 1, d: 1 },
    { id: 'kmh', symbol: "km/h", n: 1000, d: 3600 },
    { id: 'mph', symbol: "mph", n: 1609344, d: 3600000 },
    { id: 'fps', symbol: "ft/s", n: 3048, d: 10000 },
    { id: 'kn', symbol: "kn", n: 1852, d: 3600 },
    { id: 'mach', symbol: "Mach", n: 34029, d: 100, approx: true },
    { id: 'c', symbol: "c", n: 299792458, d: 1 },
  ] },
  { id: 'pressure', base: "Pa", pick: 'bar', units: [
    { id: 'pa', symbol: "Pa", n: 1, d: 1 },
    { id: 'hpa', symbol: "hPa", n: 100, d: 1 },
    { id: 'kpa', symbol: "kPa", n: 1000, d: 1 },
    { id: 'mpa', symbol: "MPa", n: 1000000, d: 1 },
    { id: 'bar', symbol: "bar", n: 100000, d: 1 },
    { id: 'mbar', symbol: "mbar", n: 100, d: 1 },
    { id: 'atm', symbol: "atm", n: 101325, d: 1 },
    { id: 'torr', symbol: "Torr", n: 101325, d: 760 },
    { id: 'mmhg', symbol: "mmHg", n: 133322387415, d: 1000000000 },
    { id: 'inhg', symbol: "inHg", n: 3386388640341, d: 1000000000 },
    { id: 'psi', symbol: "psi", n: 689475729316836, d: 100000000000 },
  ] },
  { id: 'energy', base: "J", pick: 'kwh', units: [
    { id: 'j', symbol: "J", n: 1, d: 1 },
    { id: 'kj', symbol: "kJ", n: 1000, d: 1 },
    { id: 'mj', symbol: "MJ", n: 1000000, d: 1 },
    { id: 'erg', symbol: "erg", n: 1, d: 10000000 },
    { id: 'cal', symbol: "cal", n: 4184, d: 1000 },
    { id: 'kcal', symbol: "kcal", n: 4184, d: 1 },
    { id: 'wh', symbol: "Wh", n: 3600, d: 1 },
    { id: 'kwh', symbol: "kWh", n: 3600000, d: 1 },
    { id: 'mwh', symbol: "MWh", n: 3600000000, d: 1 },
    { id: 'btu', symbol: "BTU", n: 105505585262, d: 100000000 },
    { id: 'ftlb', symbol: "ft·lbf", n: 13558179483314004, d: 10000000000000000 },
    { id: 'ev', symbol: "eV", n: 1.602176634e-19, d: 1 },
    { id: 'tnt', symbol: "t TNT", n: 4184000000, d: 1 },
  ] },
  { id: 'power', base: "W", pick: 'kw', units: [
    { id: 'mw', symbol: "mW", n: 1, d: 1000 },
    { id: 'w', symbol: "W", n: 1, d: 1 },
    { id: 'kw', symbol: "kW", n: 1000, d: 1 },
    { id: 'megw', symbol: "MW", n: 1000000, d: 1 },
    { id: 'gw', symbol: "GW", n: 1000000000, d: 1 },
    { id: 'hp', symbol: "hp", n: 7457, d: 10, approx: true },
    { id: 'ps', symbol: "ch", n: 73549875, d: 100000 },
    { id: 'btuh', symbol: "BTU/h", n: 105505585262, d: 360000000000 },
    { id: 'cals', symbol: "cal/s", n: 4184, d: 1000 },
  ] },
  { id: 'angle', base: "rad", pick: 'deg', units: [
    { id: 'rad', symbol: "rad", n: 1, d: 1 },
    { id: 'mrad', symbol: "mrad", n: 1, d: 1000 },
    { id: 'deg', symbol: "°", n: PI, d: 180 },
    { id: 'grad', symbol: "gon", n: PI, d: 200 },
    { id: 'arcmin', symbol: "′", n: PI, d: 10800 },
    { id: 'arcsec', symbol: "″", n: PI, d: 648000 },
    { id: 'turn', symbol: "tr", n: 2 * PI, d: 1 },
  ] },
  { id: 'duration', base: "s", pick: 's', units: [
    { id: 'ns', symbol: "ns", n: 1, d: 1000000000 },
    { id: 'us', symbol: "µs", n: 1, d: 1000000 },
    { id: 'ms', symbol: "ms", n: 1, d: 1000 },
    { id: 's', symbol: "s", n: 1, d: 1 },
    { id: 'min', symbol: "min", n: 60, d: 1 },
    { id: 'h', symbol: "h", n: 3600, d: 1 },
    { id: 'd', symbol: "d", n: 86400, d: 1 },
    { id: 'wk', symbol: "wk", n: 604800, d: 1 },
    { id: 'mo', symbol: "mo", n: 2629746, d: 1, approx: true },
    { id: 'yr', symbol: "yr", n: 31556952, d: 1, approx: true },
  ] },
  { id: 'data', base: "B", pick: 'mb', units: [
    { id: 'bit', symbol: "bit", n: 1, d: 8 },
    { id: 'b', symbol: "o", n: 1, d: 1 },
    { id: 'kb', symbol: "ko", n: 1000, d: 1 },
    { id: 'mb', symbol: "Mo", n: 1000000, d: 1 },
    { id: 'gb', symbol: "Go", n: 1000000000, d: 1 },
    { id: 'tb', symbol: "To", n: 1000000000000, d: 1 },
    { id: 'pb', symbol: "Po", n: 1000000000000000, d: 1 },
    { id: 'kib', symbol: "Kio", n: 1024, d: 1 },
    { id: 'mib', symbol: "Mio", n: 1048576, d: 1 },
    { id: 'gib', symbol: "Gio", n: 1073741824, d: 1 },
    { id: 'tib', symbol: "Tio", n: 1099511627776, d: 1 },
    { id: 'pib', symbol: "Pio", n: 1125899906842624, d: 1 },
    { id: 'kbit', symbol: "kbit", n: 125, d: 1 },
    { id: 'mbit', symbol: "Mbit", n: 125000, d: 1 },
    { id: 'gbit', symbol: "Gbit", n: 125000000, d: 1 },
  ] },
];

/* Lookup tables. A `Map` rather than a plain object: an identifier read back
   from storage or typed by a user can be `__proto__` or `constructor` without
   ever resolving to anything. */
const FAMILY_BY_ID = new Map(FAMILIES.map((f) => [f.id, f]));
const UNIT_BY_KEY = new Map();
for (const family of FAMILIES) {
  for (const unit of family.units) UNIT_BY_KEY.set(`${family.id}.${unit.id}`, { family, unit });
}

/** The stable identifier of a unit, family included: `length.km`. */
export const unitKey = (familyId, unitId) => `${familyId}.${unitId}`;

export const familyById = (id) => FAMILY_BY_ID.get(String(id)) ?? null;

/** Resolves a `family.unit` key, or null. Never throws on a hostile string. */
export function unitByKey(key) {
  const found = UNIT_BY_KEY.get(String(key));
  return found ? { ...found, key: String(key) } : null;
}

export const DEFAULT_FAMILY = FAMILIES[0].id;

/* ------------------------------ Translation ------------------------------ */

export const familyName = (familyId) => t(`unitfam.${familyId}`);
export const unitName = (familyId, unitId) => t(`unitname.${familyId}.${unitId}`);

/* -------------------------------- Numbers -------------------------------- */

/* Separators a human may type or paste: ordinary space, non-breaking space,
   narrow non-breaking space, thin space, underscore, apostrophe. */
const GROUPING = /[\s\u00a0\u202f\u2009_'\u2019]/g;
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * Reads a number the way a user writes one, and refuses everything else.
 * Bounded in length and in exponent: no input can make this loop or overflow.
 */
export function parseNumber(text) {
  const raw = String(text ?? '');
  if (raw.length > MAX_INPUT) throw new UnitError('units.errTooLong', { n: MAX_INPUT });
  let s = raw.replace(GROUPING, '');
  if (!s) throw new UnitError('units.errEmpty');
  // "1,5" is a decimal comma; "1,234.5" is grouped, the commas are noise.
  s = s.includes('.') ? s.replace(/,/g, '') : s.replace(',', '.');
  if (!NUMBER.test(s)) throw new UnitError('units.errNumber');
  const exp = /[eE]([+-]?\d+)/.exec(s);
  if (exp && Math.abs(Number(exp[1])) > MAX_EXPONENT) throw new UnitError('units.errExponent', { n: MAX_EXPONENT });
  const value = Number(s);
  if (!Number.isFinite(value)) throw new UnitError('units.errNumber');
  return value;
}

/* A double carries about 15.95 decimal digits. The last two are where the
   noise of a conversion collects: `0 °C → °F` lands on 32.00000000000007, and
   `1° → arcmin` on 60.00000000000001, because the offsets and the factors that
   involve π are not representable. Snapping the result to 14 significant
   digits wipes exactly that, and only that: 14 digits is far beyond the
   twelve any unit is displayed with, and beyond the accuracy of any physical
   quantity a person types here.

   What the snap must never do is invent a difference where the ratio is
   already exact, which is why the linear path is written as one ratio of
   integers, `v * nA * dB / (dA * nB)`: 100 cm reaches 1 m before any rounding
   is involved. */
const DIGITS = 14;
const snap = (x) => (Number.isFinite(x) && x !== 0 ? Number(x.toPrecision(DIGITS)) : x);

/** Plain text for a value: no grouping, so that a copy pastes back as a number. */
export function formatValue(x, digits = 12) {
  if (!Number.isFinite(x)) return '-';
  if (x === 0) return '0';
  return String(Number(x.toPrecision(digits)));
}

/* ------------------------------ Conversions ------------------------------ */

const resolve = (key) => {
  const found = unitByKey(key);
  if (!found) throw new UnitError('units.errUnknownUnit', { id: String(key).slice(0, 40) });
  return found;
};

/**
 * Converts a value between two units of the same family.
 *
 * Linear units keep their ratio whole — `v * nA * dB / (dA * nB)` — so the
 * integer factors cancel exactly whenever they can. Affine scales go through
 * the base of the family, which is unavoidable and is where the offsets live.
 */
export function convert(value, fromKey, toKey) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new UnitError('units.errNumber');
  const from = resolve(fromKey);
  const to = resolve(toKey);
  if (from.family.id !== to.family.id) throw new UnitError('units.errFamily');
  if (from.key === to.key) return value;

  const a = from.unit;
  const b = to.unit;
  if (!a.off && !b.off) return snap((value * a.n * b.d) / (a.d * b.n));
  const base = (value * a.n) / a.d + (a.off ?? 0);
  return snap(((base - (b.off ?? 0)) * b.d) / b.n);
}

/** The whole family at once: what the tool shows under the input. */
export function convertAll(value, fromKey) {
  const from = resolve(fromKey);
  return from.family.units.map((unit) => {
    const key = unitKey(from.family.id, unit.id);
    return { key, family: from.family, unit, value: convert(value, from.key, key) };
  });
}

/* -------------------------------- Search --------------------------------- */

const deaccent = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const fold = (s) => deaccent(String(s).toLowerCase()).replace(/[()]/g, ' ').trim();

/* Both catalogues feed the index: looking for "kilometre" must work while the
   interface is in French, and "octet" while it is in English. */
const HAYSTACK = new Map();
for (const [key, { family, unit }] of UNIT_BY_KEY) {
  const words = [
    unit.symbol, unit.id.replace(/_/g, ' '), family.id,
    EN[`unitname.${key}`], FR[`unitname.${key}`],
    EN[`unitfam.${family.id}`], FR[`unitfam.${family.id}`],
  ];
  HAYSTACK.set(key, fold(words.filter(Boolean).join(' ')));
}

/**
 * Finds units by symbol, by name in either language, or by family.
 * The query is bounded and only ever compared as text: nothing is compiled.
 */
export function searchUnits(query, { limit = 60, family = null } = {}) {
  const q = fold(String(query ?? '').slice(0, MAX_QUERY));
  const out = [];
  for (const [key, hay] of HAYSTACK) {
    const found = unitByKey(key);
    if (family && found.family.id !== family) continue;
    if (!q) { out.push({ ...found, score: 0 }); continue; }
    const symbol = fold(found.unit.symbol);
    const at = hay.indexOf(q);
    if (at < 0) continue;
    const score = symbol === q ? 3 : (symbol.startsWith(q) ? 2 : (at === 0 ? 1 : 0));
    out.push({ ...found, score });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, Math.max(0, limit));
}
