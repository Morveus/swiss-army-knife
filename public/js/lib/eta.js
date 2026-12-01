/* Fin d'une tâche répétitive : quand est-ce que ça se termine.

   Trois questions, une seule arithmétique. Combien reste-t-il à faire, à
   quelle cadence, et donc à quelle heure. Le module ne connaît ni le DOM ni
   les catalogues de traduction : il rend des nombres, des instants et des
   codes d'état, et c'est l'outil qui les met en mots.

   La cadence est toujours portée en « unités par milliseconde ». C'est une
   valeur illisible pour un humain, mais c'est la seule qui se compose sans
   arrondi intermédiaire : les conversions vers « par minute » ou « par
   heure » se font au dernier moment, à l'affichage.

   Tout ce qui entre ici vient d'un champ de saisie ou du `localStorage`, donc
   d'une source réputée hostile : chaque valeur est relue et bornée, aucun
   objet n'est recopié depuis l'entrée, et rien n'est construit par récursion. */

/** Au-delà, ce n'est plus une quantité mais une faute de frappe. */
export const MAX_QUANTITY = 1e12;

/** Cent ans : au-delà, annoncer une heure de fin n'a plus de sens. */
export const MAX_HORIZON_MS = 100 * 365.25 * 24 * 3600 * 1000;

/** Bornes du curseur « et si le rythme changeait ». */
export const MIN_SPEED = 0.1;
export const MAX_SPEED = 10;

export const RATE_UNITS = ['second', 'minute', 'hour', 'day'];

export const UNIT_MS = Object.freeze({
  second: 1000,
  minute: 60000,
  hour: 3600000,
  day: 86400000,
});

/**
 * Lit une quantité saisie : entier ou décimal, positif, séparateurs de
 * milliers tolérés, virgule décimale acceptée.
 * Rend `null` plutôt que `NaN` — un appelant qui oublie de tester tombe alors
 * sur une erreur franche et non sur un calcul silencieusement faux.
 */
export function parseQuantity(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 && value <= MAX_QUANTITY ? value : null;
  }
  if (typeof value !== 'string') return null;
  if (value.length > 32) return null;                       // borne d'entrée
  const cleaned = value.trim().replace(/[\s  '_]/g, '').replace(',', '.');
  if (!/^\d{1,15}(\.\d{1,6})?$/.test(cleaned)) return null; // ni signe, ni exposant, ni 0x
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0 || n > MAX_QUANTITY) return null;
  return n;
}

/** Cadence exprimée « par unité » ramenée en unités par milliseconde. */
export function rateToPerMs(rate, unit) {
  const ms = UNIT_MS[Object.hasOwn(UNIT_MS, unit) ? unit : 'second'];
  const n = Number(rate);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n / ms;
}

/** L'inverse, pour l'affichage. */
export function perMsToRate(perMs, unit) {
  const ms = UNIT_MS[Object.hasOwn(UNIT_MS, unit) ? unit : 'second'];
  const n = Number(perMs);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n * ms;
}

/**
 * L'unité qui rend la cadence lisible : la plus fine dont le nombre reste
 * au-dessus de 1. « 0,003 par seconde » devient « 10,8 par heure ».
 */
export function bestRateUnit(perMs) {
  const n = Number(perMs);
  if (!Number.isFinite(n) || n <= 0) return 'minute';
  for (const unit of RATE_UNITS) if (n * UNIT_MS[unit] >= 1) return unit;
  return 'day';
}

/**
 * Cadence observée depuis le départ.
 * Une durée nulle ou négative — l'horloge remise à l'heure, un départ saisi
 * dans le futur — ne donne pas une cadence infinie : elle ne donne rien.
 */
export function observedRate({ done, startedAt, now }) {
  const q = Number(done);
  const from = Number(startedAt);
  const to = Number(now);
  if (!Number.isFinite(q) || !Number.isFinite(from) || !Number.isFinite(to)) return null;
  const elapsed = to - from;
  if (elapsed <= 0) return null;
  if (q <= 0) return null;
  return q / elapsed;
}

/**
 * La projection, cœur de l'outil.
 *
 * `status` vaut :
 * - `invalid` : le total n'est pas une quantité exploitable ;
 * - `finished` : la quantité traitée a rattrapé le total, il n'y a plus rien à attendre ;
 * - `stalled` : la cadence est nulle ou inconnue, donc ça ne se terminera pas ;
 * - `beyond` : ça se termine, mais dans plus d'un siècle ;
 * - `ok` : `endAt` porte l'instant de fin.
 *
 * Chaque champ de l'entrée est lu explicitement : rien n'est recopié depuis
 * l'objet reçu, donc un `__proto__` glissé dedans ne va nulle part.
 */
export function project({ total, done, ratePerMs, now, speed }) {
  const totalQ = Number(total);
  const doneQ = Math.max(0, Number(done) || 0);
  const at = Number(now);
  const asked = Number(speed);
  const factor = Number.isFinite(asked) ? Math.min(Math.max(asked, MIN_SPEED), MAX_SPEED) : 1;

  const out = {
    status: 'invalid',
    ratePerMs: 0,
    remaining: 0,
    remainingMs: null,
    endAt: null,
    percent: 0,
  };

  if (!Number.isFinite(totalQ) || totalQ <= 0 || totalQ > MAX_QUANTITY || !Number.isFinite(at)) return out;

  out.percent = Math.min(100, (doneQ / totalQ) * 100);
  out.remaining = Math.max(0, totalQ - doneQ);

  if (out.remaining === 0) {
    // Déjà atteint, voire dépassé : la fin, c'est maintenant, pas dans le passé.
    return { ...out, status: 'finished', remainingMs: 0, endAt: at, percent: 100 };
  }

  const effective = Number(ratePerMs) * factor;
  if (!Number.isFinite(effective) || effective <= 0) return { ...out, status: 'stalled' };
  out.ratePerMs = effective;

  const remainingMs = out.remaining / effective;
  if (!Number.isFinite(remainingMs)) return { ...out, status: 'stalled' };
  if (remainingMs > MAX_HORIZON_MS) return { ...out, status: 'beyond', remainingMs };

  out.status = 'ok';
  out.remainingMs = remainingMs;
  out.endAt = at + remainingMs;
  return out;
}

/**
 * Le mode inverse : quelle cadence tenir pour finir à l'heure voulue.
 *
 * `status` vaut `invalid`, `finished` (plus rien à faire), `past` (l'heure
 * visée est déjà passée) ou `ok`.
 */
export function rateForTarget({ total, done, now, targetAt }) {
  const totalQ = Number(total);
  const doneQ = Math.max(0, Number(done) || 0);
  const at = Number(now);
  const target = Number(targetAt);

  const out = { status: 'invalid', ratePerMs: 0, remaining: 0, windowMs: 0 };
  if (!Number.isFinite(totalQ) || totalQ <= 0 || totalQ > MAX_QUANTITY) return out;
  if (!Number.isFinite(at) || !Number.isFinite(target)) return out;

  out.remaining = Math.max(0, totalQ - doneQ);
  if (out.remaining === 0) return { ...out, status: 'finished' };

  const windowMs = target - at;
  // Une fenêtre nulle demanderait une cadence infinie : c'est un refus, pas un ∞.
  if (windowMs <= 0) return { ...out, status: 'past', windowMs };

  return { status: 'ok', ratePerMs: out.remaining / windowMs, remaining: out.remaining, windowMs };
}

/**
 * Une durée découpée en jours, heures, minutes, secondes.
 * Les mots sont l'affaire de l'appelant : ce module ne traduit rien.
 */
export function breakdown(ms) {
  const v = Number(ms);
  if (!Number.isFinite(v) || v < 0) return { days: 0, hours: 0, minutes: 0, seconds: 0, total: 0 };
  const total = Math.floor(v / 1000);
  return {
    days: Math.floor(total / 86400),
    hours: Math.floor(total / 3600) % 24,
    minutes: Math.floor(total / 60) % 60,
    seconds: total % 60,
    total,
  };
}

/**
 * Nombre de jours calendaires entre deux instants, dans le fuseau local.
 * C'est ce qui distingue « à 2 h 10 » de « à 2 h 10, demain » : la comparaison
 * porte sur les minuits locaux, pas sur un écart de 24 heures.
 */
export function dayOffset(fromMs, toMs) {
  const a = new Date(Number(fromMs));
  const b = new Date(Number(toMs));
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((midnight(b) - midnight(a)) / 86400000);
}

const LOCAL_DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * Lit la valeur d'un `input[type=datetime-local]`.
 * `new Date(chaîne)` interpréterait la même chaîne en UTC selon les moteurs,
 * et accepterait des formes qui n'en sont pas ; ici la forme est imposée par
 * une expression rationnelle sans quantificateur imbriqué, puis les champs
 * sont relus après construction — ce qui élimine le 30 février.
 */
export function parseLocalDateTime(text) {
  if (typeof text !== 'string' || text.length > 25) return null;
  const m = LOCAL_DATETIME.exec(text);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1).map((x) => (x === undefined ? 0 : Number(x)));
  if (year < 1970 || year > 2999 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const d = new Date(year, month - 1, day, hour, minute, second, 0);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  return d.getTime();
}

const pad = (n) => String(n).padStart(2, '0');

/** L'écriture qu'attend un `input[type=datetime-local]`, en heure locale. */
export function toLocalDateTime(ms) {
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
