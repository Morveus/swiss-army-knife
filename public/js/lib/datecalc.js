/* Calculs entre deux dates : durée détaillée, arithmétique de dates, jours
   ouvrés, âge et prochain anniversaire.

   Le module ne connaît ni le DOM ni les catalogues de traduction. Un jour
   férié rend une clé (`fr.easterMonday`), jamais un libellé : la traduction
   est l'affaire de l'outil.

   Deux conventions, tenues partout, parce qu'elles décident du résultat :

   - **La ventilation en années / mois / jours se lit à l'horloge murale.**
     Du 1er mars 8 h au 1er avril 8 h il y a un mois, que le changement d'heure
     soit passé par là ou non. C'est ce que dit un calendrier, et c'est ce
     qu'attend celui qui le lit.
   - **Les totaux se comptent en millisecondes réellement écoulées.** La nuit
     du passage à l'heure d'été dure vingt-trois heures : `totals.hours` le
     dit. `totals.calendarDays` reste, lui, une différence de quantièmes,
     insensible au fuseau.

   Rien n'est évalué : une saisie est analysée par expression régulière ou
   refusée. Aucune récursion, et la seule boucle dont la longueur vienne de
   l'entrée — le balayage des jours ouvrés — est bornée par `MAX_SPAN_DAYS`. */

/** Longueur maximale d'une saisie de date : au-delà, refus franc. */
export const MAX_INPUT = 40;

/** Années acceptées. Le calendrier grégorien proleptique au-delà n'a pas de
    sens pour un outil de bureau, et `Date` y devient imprécis. */
export const MIN_YEAR = 1;
export const MAX_YEAR = 9999;

/** Jours balayés au plus par le compteur de jours ouvrés (~137 ans). */
export const MAX_SPAN_DAYS = 50000;

/** Lignes lues au plus dans la liste de jours fériés saisie à la main. */
export const MAX_HOLIDAY_LINES = 400;

/** Bornes de l'arithmétique de dates : au-delà, c'est une faute de frappe. */
export const MAX_UNIT = 100000;

/** Jeux de jours fériés embarqués. */
export const HOLIDAY_SETS = ['none', 'fr', 'us'];

/** Unités de durée, dans l'ordre où on les ajoute. */
export const DURATION_UNITS = ['years', 'months', 'weeks', 'days', 'hours', 'minutes', 'seconds'];

const MS_SECOND = 1000;
const MS_MINUTE = 60 * MS_SECOND;
const MS_HOUR = 60 * MS_MINUTE;
const MS_DAY = 24 * MS_HOUR;

/* --------------------------------- Bases --------------------------------- */

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** Année bissextile au sens grégorien. */
export const isLeapYear = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** Nombre de jours d'un mois (mois 0-11, débordement normalisé). */
export function daysInMonth(year, month) {
  const y = year + Math.floor(month / 12);
  const m = ((month % 12) + 12) % 12;
  if (m === 1) return isLeapYear(y) ? 29 : 28;
  return [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m];
}

/** Clé `YYYY-MM-DD` d'une date, lue dans le fuseau local. */
export const dayKey = (d) => `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Clé `YYYY-MM-DD` à partir de composantes déjà valides. */
export const partsKey = (y, m, d) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

/** Numéro de jour absolu, indépendant du fuseau et de l'heure d'été.
    Sert à compter des quantièmes, jamais des durées. */
const dayNumber = (d) => Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / MS_DAY);

/** Différence en jours de calendrier : deux quantièmes, pas deux instants. */
export const calendarDays = (a, b) => dayNumber(b) - dayNumber(a);

/* ------------------------------- Lecture --------------------------------- */

/* Formats acceptés, et eux seuls : `new Date("…")` sur du texte libre est
   défini par l'implémentation, donc inutilisable ici. Le `T` peut être une
   espace, l'heure et les secondes sont facultatives. */
const DATE_RE = /^(\d{1,4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/;

/**
 * Lit une date locale. Rend un `Date` ou `null` : jamais d'exception, jamais
 * de `Date` invalide qui contaminerait la suite.
 */
export function parseDate(input) {
  if (typeof input !== 'string') return null;
  if (input.length > MAX_INPUT) return null;
  const m = DATE_RE.exec(input.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const [h, mi, sec] = [Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0)];
  if (y < MIN_YEAR || y > MAX_YEAR) return null;
  if (mo < 1 || mo > 12) return null;
  if (d < 1 || d > daysInMonth(y, mo - 1)) return null;      // 2023-02-29 est refusé
  if (h > 23 || mi > 59 || sec > 59) return null;
  const out = new Date(y, mo - 1, d, h, mi, sec, 0);
  // Les années à deux chiffres sont décalées par le constructeur : on remet.
  if (y < 100) out.setFullYear(y);
  return Number.isNaN(out.getTime()) ? null : out;
}

/** Lit un entier borné. Refuse le vide, la notation exponentielle, l'infini. */
export function parseCount(input, { min = 0, max = MAX_UNIT } = {}) {
  if (typeof input !== 'string') return null;
  const v = input.trim();
  if (!v || v.length > MAX_INPUT) return null;
  if (!/^-?\d+$/.test(v)) return null;                        // ni « 1e9 », ni « ٣ »
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < min || n > max) return null;
  return n;
}

/* --------------------------- Durée entre deux dates ---------------------- */

/**
 * Ajoute `n` mois en rabotant le quantième : 31 janvier + 1 mois = 28 ou 29
 * février. L'heure est conservée telle quelle (horloge murale).
 */
export function addMonths(date, n) {
  const total = date.getFullYear() * 12 + date.getMonth() + n;
  const y = Math.floor(total / 12);
  const m = ((total % 12) + 12) % 12;
  const d = Math.min(date.getDate(), daysInMonth(y, m));
  const out = new Date(y, m, d, date.getHours(), date.getMinutes(), date.getSeconds(), date.getMilliseconds());
  if (y < 100) out.setFullYear(y);
  return out;
}

/**
 * Ventilation d'une durée entre deux instants.
 *
 * Rend `{ negative, years, months, days, hours, minutes, seconds, totals }`.
 * La partie calendaire se lit à l'horloge murale, les totaux en temps écoulé.
 */
export function breakdown(a, b) {
  if (!(a instanceof Date) || !(b instanceof Date)) return null;
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return null;
  const negative = b.getTime() < a.getTime();
  const start = negative ? b : a;
  const end = negative ? a : b;

  // Mois entiers : on vise, puis on recule d'un cran si on a dépassé. Un seul
  // ajustement suffit, le rabotage ne pouvant faire perdre qu'un mois.
  let months = (end.getFullYear() - start.getFullYear()) * 12 + (end.getMonth() - start.getMonth());
  if (addMonths(start, months).getTime() > end.getTime()) months -= 1;
  if (months < 0) months = 0;
  const anchor = addMonths(start, months);

  let ms = end.getMilliseconds() - anchor.getMilliseconds();
  let seconds = end.getSeconds() - anchor.getSeconds();
  let minutes = end.getMinutes() - anchor.getMinutes();
  let hours = end.getHours() - anchor.getHours();
  if (ms < 0) { ms += 1000; seconds -= 1; }
  if (seconds < 0) { seconds += 60; minutes -= 1; }
  if (minutes < 0) { minutes += 60; hours -= 1; }
  let borrow = 0;
  if (hours < 0) { hours += 24; borrow = 1; }
  const days = calendarDays(anchor, end) - borrow;

  const elapsed = end.getTime() - start.getTime();
  return {
    negative,
    years: Math.floor(months / 12),
    months: months % 12,
    days,
    hours,
    minutes,
    seconds,
    milliseconds: ms,
    totals: {
      years: Math.floor(months / 12),
      months,
      weeks: Math.floor(elapsed / MS_DAY / 7),
      days: Math.floor(elapsed / MS_DAY),
      calendarDays: calendarDays(start, end),
      hours: Math.floor(elapsed / MS_HOUR),
      minutes: Math.floor(elapsed / MS_MINUTE),
      seconds: Math.floor(elapsed / MS_SECOND),
      milliseconds: elapsed,
    },
  };
}

/* ------------------------ Ajout / retrait d'une durée -------------------- */

/**
 * Ajoute (ou retire, `sign = -1`) une durée à une date. Les mois d'abord, en
 * rabotant, puis les jours, puis le temps : c'est cet ordre qui rend « + 1
 * mois + 1 jour » stable. Rend `null` si une composante sort des bornes.
 */
export function addDuration(date, parts, sign = 1) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  if (sign !== 1 && sign !== -1) return null;
  const get = (name) => {
    const v = parts && Object.prototype.hasOwnProperty.call(parts, name) ? parts[name] : 0;
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    if (!Number.isSafeInteger(v) || Math.abs(v) > MAX_UNIT) return null;
    return v;
  };
  const values = Object.create(null);
  for (const unit of DURATION_UNITS) {
    const v = get(unit);
    if (v === null) return null;
    values[unit] = v * sign;
  }
  let out = addMonths(date, values.years * 12 + values.months);
  out = new Date(out.getTime() + (values.weeks * 7 + values.days) * MS_DAY);
  out = new Date(out.getTime()
    + values.hours * MS_HOUR + values.minutes * MS_MINUTE + values.seconds * MS_SECOND);
  if (Number.isNaN(out.getTime())) return null;
  if (out.getFullYear() < MIN_YEAR || out.getFullYear() > MAX_YEAR) return null;
  return out;
}

/* ------------------------------ Jours fériés ----------------------------- */

/**
 * Dimanche de Pâques (grégorien), algorithme de Meeus / Butcher. Rend
 * `{ month, day }`, mois 1-12. Purement arithmétique : aucune boucle.
 */
export function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

/** Décale une date de `n` jours, en quantièmes (jamais en millisecondes). */
function shiftDays(year, month, day, n) {
  const d = new Date(Date.UTC(year, month - 1, day + n));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

/** Jour de la semaine (0 = dimanche) d'un quantième, sans fuseau. */
const weekdayOf = (year, month, day) => new Date(Date.UTC(year, month - 1, day)).getUTCDay();

/** `n`-ième `weekday` du mois (n ≥ 1), ou le dernier si `n` vaut -1. */
function nthWeekday(year, month, weekday, n) {
  if (n === -1) {
    const last = daysInMonth(year, month - 1);
    return last - ((weekdayOf(year, month, last) - weekday + 7) % 7);
  }
  const first = weekdayOf(year, month, 1);
  return 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
}

/**
 * Jours fériés d'une année pour un jeu embarqué.
 * Rend `[{ date: 'YYYY-MM-DD', key }]` trié, ou `[]` pour un jeu inconnu.
 *
 * Le jeu américain applique la règle de report fédérale (samedi → vendredi,
 * dimanche → lundi) : c'est elle qui décide du jour chômé. Le jeu français
 * n'en a pas — un férié tombé un dimanche est perdu.
 */
export function holidaysFor(setId, year) {
  if (!Number.isInteger(year) || year < MIN_YEAR || year > MAX_YEAR) return [];
  if (setId === 'fr') return frenchHolidays(year);
  if (setId === 'us') return usHolidays(year);
  return [];
}

function frenchHolidays(year) {
  const e = easterSunday(year);
  const fromEaster = (n) => shiftDays(year, e.month, e.day, n);
  const fixed = (month, day, key) => ({ year, month, day, key });
  const out = [
    fixed(1, 1, 'fr.newYear'),
    { ...fromEaster(1), key: 'fr.easterMonday' },
    fixed(5, 1, 'fr.labour'),
    fixed(5, 8, 'fr.victory1945'),
    { ...fromEaster(39), key: 'fr.ascension' },
    { ...fromEaster(50), key: 'fr.whitMonday' },
    fixed(7, 14, 'fr.bastille'),
    fixed(8, 15, 'fr.assumption'),
    fixed(11, 1, 'fr.allSaints'),
    fixed(11, 11, 'fr.armistice'),
    fixed(12, 25, 'fr.christmas'),
  ].map((x) => ({ date: partsKey(x.year, x.month, x.day), key: x.key }));
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** Report fédéral américain : un férié tombé le week-end est chômé à côté. */
function observed(year, month, day) {
  const w = weekdayOf(year, month, day);
  if (w === 6) return shiftDays(year, month, day, -1);
  if (w === 0) return shiftDays(year, month, day, 1);
  return { year, month, day };
}

function usHolidays(year) {
  const fixed = (m, d, key) => {
    const o = observed(year, m, d);
    return { date: partsKey(o.year, o.month, o.day), key };
  };
  const nth = (m, weekday, n, key) => ({ date: partsKey(year, m, nthWeekday(year, m, weekday, n)), key });
  const out = [
    fixed(1, 1, 'us.newYear'),
    nth(1, 1, 3, 'us.mlk'),
    nth(2, 1, 3, 'us.presidents'),
    nth(5, 1, -1, 'us.memorial'),
    fixed(6, 19, 'us.juneteenth'),
    fixed(7, 4, 'us.independence'),
    nth(9, 1, 1, 'us.labor'),
    nth(10, 1, 2, 'us.columbus'),
    fixed(11, 11, 'us.veterans'),
    nth(11, 4, 4, 'us.thanksgiving'),
    fixed(12, 25, 'us.christmas'),
  ];
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

/**
 * Lit une liste de jours fériés saisie à la main : une date par ligne, le
 * reste de la ligne étant ignoré (un libellé ne gêne pas). Ce qui n'est pas
 * une date est simplement laissé de côté ; le nombre de lignes est borné.
 */
export function parseHolidayList(text) {
  const dates = new Set();
  const rejected = [];
  if (typeof text !== 'string') return { dates, rejected, truncated: false };
  const lines = text.split('\n');
  const truncated = lines.length > MAX_HOLIDAY_LINES;
  for (const line of lines.slice(0, MAX_HOLIDAY_LINES)) {
    const raw = line.trim();
    if (!raw || raw.startsWith('#')) continue;
    const head = raw.slice(0, MAX_INPUT).split(/[\s,;]/)[0];
    const d = parseDate(head);
    if (d) dates.add(dayKey(d));
    else if (rejected.length < 20) rejected.push(raw.slice(0, 40));
  }
  return { dates, rejected, truncated };
}

/* ------------------------------ Jours ouvrés ----------------------------- */

/** Jours de la semaine chômés par défaut : samedi et dimanche. */
export const DEFAULT_WEEKEND = [0, 6];

/** Normalise un jeu de jours chômés venu du stockage ou de l'interface. */
export function normalizeWeekend(input) {
  const out = new Set();
  if (Array.isArray(input)) {
    for (const v of input.slice(0, 7)) if (Number.isInteger(v) && v >= 0 && v <= 6) out.add(v);
  }
  return out;
}

/**
 * Compte les jours ouvrés entre deux dates.
 *
 * Les deux bornes sont incluses par défaut (`includeEnd`), parce que « du
 * lundi au vendredi » fait cinq jours pour tout le monde. Le balayage est
 * borné par `MAX_SPAN_DAYS` : au-delà, refus franc plutôt qu'un onglet figé.
 *
 * Rend `{ ok: true, total, business, weekend, holidays, holidayDates }`, ou
 * `{ ok: false, reason }`.
 */
export function countBusinessDays(a, b, options = {}) {
  if (!(a instanceof Date) || !(b instanceof Date)) return { ok: false, reason: 'badDate' };
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return { ok: false, reason: 'badDate' };
  const swapped = calendarDays(a, b) < 0;
  const start = swapped ? b : a;
  const end = swapped ? a : b;
  const includeEnd = options.includeEnd !== false;
  const span = calendarDays(start, end) + (includeEnd ? 1 : 0);
  if (span > MAX_SPAN_DAYS) return { ok: false, reason: 'tooLong' };
  if (span <= 0) {
    return { ok: true, swapped, total: 0, business: 0, weekend: 0, holidays: 0, holidayDates: [] };
  }

  const weekend = normalizeWeekend(options.weekend ?? DEFAULT_WEEKEND);
  const holidays = options.holidays instanceof Set ? options.holidays : new Set();

  let business = 0;
  let weekendDays = 0;
  let holidayDays = 0;
  const holidayDates = [];
  // Le curseur avance en quantièmes UTC : un passage à l'heure d'été ne peut
  // ni sauter ni redoubler un jour, ce que « + 86 400 000 ms » ferait.
  let cursor = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
  for (let i = 0; i < span; i++) {
    const d = new Date(cursor);
    const key = partsKey(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    if (weekend.has(d.getUTCDay())) weekendDays += 1;
    else if (holidays.has(key)) { holidayDays += 1; holidayDates.push(key); }
    else business += 1;
    cursor += MS_DAY;
  }
  return { ok: true, swapped, total: span, business, weekend: weekendDays, holidays: holidayDays, holidayDates };
}

/**
 * Réunit les jours fériés utiles à un intervalle : le jeu embarqué pour
 * chaque année traversée, plus ceux saisis à la main.
 */
export function holidaySet(setId, start, end, extra = null) {
  const out = new Set();
  if (!(start instanceof Date) || !(end instanceof Date)) return out;
  const from = Math.min(start.getFullYear(), end.getFullYear());
  const to = Math.max(start.getFullYear(), end.getFullYear());
  if (HOLIDAY_SETS.includes(setId) && setId !== 'none' && to - from <= 200) {
    for (let y = from; y <= to; y++) for (const holiday of holidaysFor(setId, y)) out.add(holiday.date);
  }
  if (extra instanceof Set) for (const d of extra) out.add(d);
  return out;
}

/* --------------------------- Âge et anniversaire ------------------------- */

/**
 * Âge à une date donnée, et prochain anniversaire.
 *
 * Un 29 février se fête le 28 dans les années communes : c'est le même
 * rabotage que partout ailleurs dans ce module, et le seul qui ne fasse pas
 * sauter un anniversaire par-dessus le 1er mars.
 */
export function age(birth, at) {
  const b = breakdown(birth, at);
  if (!b || b.negative) return null;
  const target = (year) => {
    const day = Math.min(birth.getDate(), daysInMonth(year, birth.getMonth()));
    const out = new Date(year, birth.getMonth(), day, 0, 0, 0, 0);
    if (year < 100) out.setFullYear(year);
    return out;
  };
  const today = new Date(at.getFullYear(), at.getMonth(), at.getDate());
  const thisYear = target(at.getFullYear());
  let next = thisYear;
  if (calendarDays(today, next) <= 0) next = target(at.getFullYear() + 1);
  return {
    years: b.years,
    months: b.months,
    days: b.days,
    totalDays: b.totals.calendarDays,
    totalMonths: b.totals.months,
    nextBirthday: next,
    daysToNext: calendarDays(today, next),
    turning: next.getFullYear() - birth.getFullYear(),
    isBirthday: calendarDays(today, thisYear) === 0,
  };
}
