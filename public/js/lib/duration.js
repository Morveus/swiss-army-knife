/* Durées ISO 8601 : lecture stricte de `P1Y2M3DT4H5M6S`, écriture dans l'autre
   sens, et conversions.

   Tout est pur et tourne hors navigateur : pas de DOM, pas de stockage, pas de
   réseau. Ce qui est collé est réputé hostile — la taille est bornée, la
   boucle de lecture avance d'un caractère au minimum et compte ses tours, rien
   n'est récursif, et aucune clé venue de l'entrée n'indexe un objet ordinaire
   (les désignateurs passent par des `Map`, la pollution de prototype n'a donc
   nulle part où se poser). La lecture ne lève jamais : elle rend soit une
   durée, soit une raison de refus.

   Deux points méritent d'être dits une fois pour toutes :

   - **Les mois et les années ne se convertissent pas.** Un mois vaut 28, 29,
     30 ou 31 jours selon la date où il tombe ; une année, 365 ou 366 jours.
     Sans date de référence, `P1M` n'a pas de durée. Les fonctions d'ici
     séparent donc ce qui est exact (semaines, jours, heures, minutes,
     secondes) de ce qui ne peut être qu'approché, et le disent (`calendar`).
   - **La norme est plus étroite que les API.** ISO 8601 veut les semaines
     seules (`P3W`, jamais `P1W2D`) et la fraction sur le dernier terme
     seulement (`PT1.5H`, jamais `PT1.5H30M`). Ces deux formes se rencontrent
     pourtant ; l'option `tolerant` les accepte en les signalant, elle ne les
     passe jamais sous silence. */

/** Au-delà, l'entrée n'est plus une durée : elle est refusée sans être lue. */
export const MAX_INPUT = 128;
/** Sept unités au maximum, l'ordre strict l'impose déjà ; le compteur est le filet. */
export const MAX_COMPONENTS = 8;
/** Un terme au-delà de mille milliards ne décrit plus rien de représentable. */
export const MAX_VALUE = 1e12;
/** Bornes de la construction depuis un nombre de secondes (≈ 31 700 ans). */
export const MAX_SECONDS = 1e12;
/** La nanoseconde est le dernier chiffre qui survive à un flottant. */
export const MAX_FRACTION_DIGITS = 9;

/** Les sept unités, de la plus grosse à la plus petite : c'est l'ordre ISO. */
export const UNITS = Object.freeze(['years', 'months', 'weeks', 'days', 'hours', 'minutes', 'seconds']);

/** Les unités dont la durée est fixe, donc convertibles sans date de référence. */
export const EXACT_UNITS = Object.freeze(['weeks', 'days', 'hours', 'minutes', 'seconds']);
/** Celles qui dépendent du calendrier, donc jamais convertibles exactement. */
export const CALENDAR_UNITS = Object.freeze(['years', 'months']);

export const SECOND = 1;
export const MINUTE = 60;
export const HOUR = 3600;
export const DAY = 86400;
export const WEEK = 604800;
/** Mois grégorien moyen : 30,436875 jours. Une moyenne, jamais une durée. */
export const MONTH_AVG = 2629746;
/** Année grégorienne moyenne : 365,2425 jours. Même réserve. */
export const YEAR_AVG = 31556952;

/** Secondes d'une unité exacte ; les unités de calendrier n'y figurent pas. */
export const SECONDS_IN = Object.freeze({
  weeks: WEEK, days: DAY, hours: HOUR, minutes: MINUTE, seconds: SECOND,
});

/** La lettre ISO de chaque unité. `M` est ambigu : c'est la place qui tranche. */
export const LETTER = Object.freeze({
  years: 'Y', months: 'M', weeks: 'W', days: 'D', hours: 'H', minutes: 'M', seconds: 'S',
});

/* Des `Map`, jamais des objets littéraux : une lettre venue d'un collage ne
   doit pas pouvoir tomber sur `constructor` ou `__proto__`. */
const DATE_DESIGNATORS = new Map([['Y', 'years'], ['M', 'months'], ['W', 'weeks'], ['D', 'days']]);
const TIME_DESIGNATORS = new Map([['H', 'hours'], ['M', 'minutes'], ['S', 'seconds']]);
const RANK = new Map(UNITS.map((u, i) => [u, i]));

/** Une durée nulle, avec les sept clés et rien d'autre. */
export const zero = () => ({ years: 0, months: 0, weeks: 0, days: 0, hours: 0, minutes: 0, seconds: 0 });

/** Lecture défensive d'un champ : la clé est connue, la valeur est bornée. */
function field(source, key) {
  if (!source || typeof source !== 'object') return 0;
  if (!Object.prototype.hasOwnProperty.call(source, key)) return 0;
  const v = Number(source[key]);
  if (!Number.isFinite(v)) return 0;
  if (Math.abs(v) > MAX_VALUE) return v < 0 ? -MAX_VALUE : MAX_VALUE;
  return v;
}

/**
 * Ramène n'importe quel objet à une durée aux sept clés.
 * Les clés inconnues sont ignorées, les valeurs illisibles valent zéro : rien
 * de ce qui vient d'une entrée ne traverse cette fonction.
 */
export function normalize(parts) {
  const out = zero();
  for (const u of UNITS) out[u] = field(parts, u);
  return out;
}

/** Arrondi à la nanoseconde, pour que 0,1 + 0,2 ne traîne pas sa queue binaire. */
export function round9(x) {
  if (!Number.isFinite(x)) return 0;
  return Math.abs(x) < 1e15 ? Number(x.toFixed(MAX_FRACTION_DIGITS)) : x;
}

/** Écriture d'un nombre sans zéro décimal inutile : 1,5 → « 1.5 », 2 → « 2 ». */
function numText(v) {
  if (Number.isInteger(v)) return String(v);
  if (!Number.isFinite(v) || Math.abs(v) >= 1e15) return String(v);
  return v.toFixed(MAX_FRACTION_DIGITS).replace(/0+$/, '').replace(/\.$/, '');
}

/* --------------------------------- Lecture -------------------------------- */

/**
 * Lecture stricte d'une durée ISO 8601.
 *
 * Rend `{ ok: true, sign, negative, parts, present, tolerated, input }`, ou
 * `{ ok: false, reason, … }` avec de quoi expliquer le refus — jamais
 * d'exception, pas même sur `null`, `'P'.repeat(1e6)` ou `{}`.
 *
 * `tolerant` accepte deux formes courantes hors norme (semaines mêlées aux
 * autres termes, fraction ailleurs qu'en dernier) et les liste dans
 * `tolerated` : elles sont admises, elles ne sont pas tues.
 */
export function parseDuration(text, { tolerant = false } = {}) {
  const raw = String(text ?? '').trim();
  if (!raw) return { ok: false, reason: 'empty', input: '' };
  if (raw.length > MAX_INPUT) return { ok: false, reason: 'tooLong', max: MAX_INPUT, input: raw.slice(0, MAX_INPUT) };

  const src = raw.toUpperCase();
  let i = 0;
  let sign = 1;
  if (src[i] === '-' || src[i] === '+') { sign = src[i] === '-' ? -1 : 1; i += 1; }
  if (src[i] !== 'P') return { ok: false, reason: 'noP', input: raw };
  i += 1;

  const parts = zero();
  const present = [];
  const tolerated = [];
  let inTime = false;
  let timeCount = 0;
  let lastRank = -1;
  let fractionOn = '';
  let guard = 0;

  while (i < src.length) {
    guard += 1;
    if (guard > MAX_COMPONENTS + 2) return { ok: false, reason: 'tooMany', max: MAX_COMPONENTS, input: raw };

    if (src[i] === 'T') {
      if (inTime) return { ok: false, reason: 'doubleT', input: raw };
      inTime = true;
      i += 1;
      continue;
    }

    // Un terme est admis après un terme fractionnaire seulement en tolérance :
    // la norme veut la fraction sur le dernier, et sur lui seul.
    if (fractionOn) {
      if (!tolerant) return { ok: false, reason: 'fractionNotLast', unit: fractionOn, input: raw };
      if (!tolerated.includes('fractionNotLast')) tolerated.push('fractionNotLast');
    }

    const start = i;
    while (i < src.length && src[i] >= '0' && src[i] <= '9') i += 1;
    if (i === start) return { ok: false, reason: 'charset', char: src[start], input: raw };
    const intPart = src.slice(start, i);
    if (intPart.length > 15) return { ok: false, reason: 'tooBig', max: MAX_VALUE, input: raw };

    let frac = '';
    if (src[i] === '.' || src[i] === ',') {
      i += 1;
      const fracStart = i;
      while (i < src.length && src[i] >= '0' && src[i] <= '9') i += 1;
      frac = src.slice(fracStart, i);
      if (!frac) return { ok: false, reason: 'danglingFraction', input: raw };
      if (frac.length > MAX_FRACTION_DIGITS) return { ok: false, reason: 'tooPrecise', max: MAX_FRACTION_DIGITS, input: raw };
    }

    const letter = src[i];
    if (letter === undefined) return { ok: false, reason: 'noDesignator', value: intPart, input: raw };
    i += 1;

    const unit = (inTime ? TIME_DESIGNATORS : DATE_DESIGNATORS).get(letter);
    if (!unit) {
      return { ok: false, reason: inTime ? 'badTimeLetter' : 'badDateLetter', char: letter, input: raw };
    }

    const rank = RANK.get(unit);
    if (rank <= lastRank) return { ok: false, reason: 'order', char: letter, unit, input: raw };
    lastRank = rank;

    const value = Number(frac ? `${intPart}.${frac}` : intPart);
    if (!Number.isFinite(value) || value > MAX_VALUE) return { ok: false, reason: 'tooBig', max: MAX_VALUE, input: raw };

    parts[unit] = value;
    present.push({ unit, value, letter, fraction: frac.length });
    if (frac) fractionOn = unit;
    if (inTime) timeCount += 1;
  }

  if (!present.length) return { ok: false, reason: 'noComponents', input: raw };
  if (inTime && timeCount === 0) return { ok: false, reason: 'emptyTime', input: raw };

  if (parts.weeks !== 0 && present.length > 1) {
    if (!tolerant) return { ok: false, reason: 'weeksAlone', input: raw };
    tolerated.push('weeksMixed');
  }

  return { ok: true, sign, negative: sign < 0, parts, present, tolerated, input: raw };
}

/* -------------------------------- Écriture -------------------------------- */

/**
 * Écriture ISO d'une durée. Une durée nulle s'écrit `PT0S` : la norme veut au
 * moins un terme, et c'est la forme retenue partout.
 */
export function formatIso(parts, { sign = 1 } = {}) {
  const p = normalize(parts);
  const chunk = (units) => units
    .filter((u) => p[u] !== 0)
    .map((u) => numText(Math.abs(p[u])) + LETTER[u])
    .join('');
  const date = chunk(['years', 'months', 'weeks', 'days']);
  const time = chunk(['hours', 'minutes', 'seconds']);
  if (!date && !time) return 'PT0S';
  return `${sign < 0 ? '-' : ''}P${date}${time ? `T${time}` : ''}`;
}

/**
 * Découpe d'un nombre de secondes en jours, heures, minutes et secondes — et
 * en semaines si on le demande. Ni mois ni années : ils n'ont pas de durée.
 */
export function fromSeconds(total, { weeks = false } = {}) {
  const raw = typeof total === 'number' ? total : String(total ?? '').trim().replace(',', '.');
  if (raw === '') return { ok: false, reason: 'notNumber' };
  const v = Number(raw);
  if (!Number.isFinite(v)) return { ok: false, reason: 'notNumber' };
  if (Math.abs(v) > MAX_SECONDS) return { ok: false, reason: 'tooBig', max: MAX_SECONDS };

  const sign = v < 0 ? -1 : 1;
  let rest = round9(Math.abs(v));
  const parts = zero();
  for (const u of weeks ? ['weeks', 'days', 'hours', 'minutes'] : ['days', 'hours', 'minutes']) {
    parts[u] = Math.floor(rest / SECONDS_IN[u]);
    rest = round9(rest - parts[u] * SECONDS_IN[u]);
  }
  parts.seconds = round9(rest);
  return { ok: true, sign, negative: sign < 0, parts, text: formatIso(parts, { sign }) };
}

/* ------------------------------- Conversions ------------------------------ */

/**
 * Secondes d'une durée.
 * `exact` ne compte que ce qui a une durée fixe ; `calendar` dit si des mois
 * ou des années ont été laissés de côté, et `approx` les ajoute au moyen des
 * moyennes grégoriennes — un ordre de grandeur, jamais un résultat.
 */
export function toSeconds(parts) {
  const p = normalize(parts);
  let exact = 0;
  for (const u of EXACT_UNITS) exact += p[u] * SECONDS_IN[u];
  const calendar = p.years !== 0 || p.months !== 0;
  const approx = exact + p.months * MONTH_AVG + p.years * YEAR_AVG;
  return { exact: round9(exact), approx: round9(approx), calendar, months: p.months, years: p.years };
}

/**
 * La même durée dite en secondes, minutes, heures, jours et semaines.
 * `calendar` reste vrai tant que des mois ou des années restent hors du compte.
 */
export function convert(parts) {
  const { exact, approx, calendar } = toSeconds(parts);
  const table = (base) => ({
    seconds: round9(base),
    minutes: round9(base / MINUTE),
    hours: round9(base / HOUR),
    days: round9(base / DAY),
    weeks: round9(base / WEEK),
  });
  return { calendar, exact: table(exact), approx: table(approx) };
}

/** Les termes non nuls, dans l'ordre ISO : de quoi dire la durée en toutes lettres. */
export function humanize(parts) {
  const p = normalize(parts);
  return UNITS.filter((u) => p[u] !== 0).map((u) => ({ unit: u, value: p[u] }));
}
