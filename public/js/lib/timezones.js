/* Fuseaux horaires : ce que le navigateur sait déjà, et rien d'autre.

   Aucune base de données de fuseaux n'est embarquée ni téléchargée. Tout ce
   que ce module sait des fuseaux, il le demande à `Intl` : la liste vient de
   `Intl.supportedValuesOf('timeZone')`, les décalages et les changements
   d'heure sont *déduits* de ce que `Intl.DateTimeFormat` accepte de dire du
   même instant lu dans deux fuseaux. C'est plus lent qu'une table, mais ça ne
   vieillit jamais et ça ne pèse rien.

   Le module ne connaît ni le DOM ni les catalogues de traduction : il rend
   des nombres, des instants et des codes d'état, et c'est l'outil qui les met
   en mots.

   Ce qui entre ici vient d'un champ de saisie ou du `localStorage`, donc
   d'une source réputée hostile : chaque identifiant de fuseau est validé par
   `Intl` avant usage, les listes sont bornées en nombre comme en longueur,
   aucun objet n'est recopié depuis l'entrée, et toutes les recherches
   d'instant sont bornées en itérations. */

/** Au-delà, comparer ne veut plus rien dire — et la grille ne tient plus. */
export const MAX_ZONES = 10;

/** Un identifiant IANA plus long que ça n'existe pas. */
export const MAX_ZONE_ID = 64;

/** Une requête de recherche plus longue que ça est une erreur de collage. */
export const MAX_QUERY = 64;

/** Le pas du curseur, en minutes : quatre positions par heure. */
export const CURSOR_STEP = 15;

/** Horizon de recherche d'un changement d'heure : un an et un peu plus. */
export const TRANSITION_HORIZON_DAYS = 400;

const MINUTE = 60000;
const HOUR = 3600000;
const DAY = 86400000;

/* --------------------------- Accès à Intl, en cache --------------------------- */

/* `new Intl.DateTimeFormat` coûte cher et la grille en redemande des
   centaines de fois par rendu. Le cache est borné : un identifiant de fuseau
   vient de l'utilisateur, il ne doit pas pouvoir faire enfler une Map sans
   fin. Au plafond, on vide — un rendu plus lent vaut mieux qu'une fuite. */
const MAX_CACHE = 128;
const partsCache = new Map();
const validCache = new Map();

function partsFormatter(zone) {
  const cached = partsCache.get(zone);
  if (cached) return cached;
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  if (partsCache.size >= MAX_CACHE) partsCache.clear();
  partsCache.set(zone, f);
  return f;
}

/** Vide les caches internes. Utile aux tests, inutile à l'application. */
export function resetCaches() {
  partsCache.clear();
  validCache.clear();
}

/**
 * Un identifiant de fuseau est valide si `Intl` l'accepte. C'est la seule
 * autorité : pas de liste en dur, pas d'expression rationnelle qui
 * prétendrait connaître la nomenclature IANA.
 */
export function isValidZone(zone) {
  if (typeof zone !== 'string') return false;
  if (zone.length === 0 || zone.length > MAX_ZONE_ID) return false;
  const cached = validCache.get(zone);
  if (cached !== undefined) return cached;
  let ok = false;
  try {
    // `timeZone` est le seul champ contrôlé : un identifiant inconnu lève.
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    ok = true;
  } catch { ok = false; }
  if (validCache.size >= MAX_CACHE * 8) validCache.clear();
  validCache.set(zone, ok);
  return ok;
}

/** Le fuseau de la machine, tel qu'`Intl` le résout. */
export function localZone() {
  try {
    const z = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof z === 'string' && z ? z : 'UTC';
  } catch { return 'UTC'; }
}

/**
 * La liste des fuseaux connus du navigateur. Sur un moteur trop ancien pour
 * `supportedValuesOf`, on ne se rabat pas sur une table embarquée : on rend
 * le seul fuseau dont on soit sûr, celui de la machine. L'outil reste
 * utilisable, il est simplement moins fourni.
 */
export function listZones() {
  let list = [];
  try {
    if (typeof Intl.supportedValuesOf === 'function') list = Intl.supportedValuesOf('timeZone');
  } catch { list = []; }
  if (!Array.isArray(list) || list.length === 0) {
    const local = localZone();
    return local === 'UTC' ? ['UTC'] : [local, 'UTC'];
  }
  // La liste vient d'Intl, mais on ne la recopie pas telle quelle : filtrer
  // sur le type et la longueur coûte peu et ferme la porte aux surprises.
  return list.filter((z) => typeof z === 'string' && z.length > 0 && z.length <= MAX_ZONE_ID);
}

/* ------------------------------ Lecture d'un instant ------------------------------ */

/**
 * Le même instant, lu dans un fuseau : année, mois, jour, heure, minute,
 * seconde. Les nombres sont ceux de l'horloge murale du fuseau.
 */
export function zoneParts(zone, ms) {
  const at = Number(ms);
  if (!Number.isFinite(at)) throw new TypeError('instant non fini');
  const out = { year: 0, month: 1, day: 1, hour: 0, minute: 0, second: 0 };
  for (const part of partsFormatter(zone).formatToParts(new Date(at))) {
    if (part.type === 'year') out.year = Number(part.value);
    else if (part.type === 'month') out.month = Number(part.value);
    else if (part.type === 'day') out.day = Number(part.value);
    else if (part.type === 'hour') out.hour = Number(part.value) % 24;   // « 24:00 » existe chez certains moteurs
    else if (part.type === 'minute') out.minute = Number(part.value);
    else if (part.type === 'second') out.second = Number(part.value);
  }
  return out;
}

/** Le numéro de jour absolu (jours depuis l'époque) de l'horloge murale. */
export function zoneDayNumber(zone, ms) {
  const p = zoneParts(zone, ms);
  return Math.floor(Date.UTC(p.year, p.month - 1, p.day) / DAY);
}

/**
 * Décalage du fuseau par rapport à UTC, en minutes, à cet instant précis.
 * Positif à l'est de Greenwich. Déduit de l'écart entre l'horloge murale du
 * fuseau et celle d'UTC — aucune table n'est consultée.
 */
export function offsetMinutes(zone, ms) {
  const p = zoneParts(zone, ms);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - ms) / MINUTE);
}

/** « UTC+02:00 », « UTC−05:30 », « UTC±00:00 ». */
export function formatOffset(minutes, { utcPrefix = true } = {}) {
  const n = Number(minutes);
  const rounded = Number.isFinite(n) ? Math.round(n) : 0;
  const sign = rounded === 0 ? '±' : (rounded > 0 ? '+' : '−');
  const abs = Math.abs(rounded);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `${utcPrefix ? 'UTC' : ''}${sign}${hh}:${mm}`;
}

/** Écart entre deux fuseaux au même instant, en minutes. */
export function offsetDelta(zone, reference, ms) {
  return offsetMinutes(zone, ms) - offsetMinutes(reference, ms);
}

/**
 * L'instant correspondant à une horloge murale dans un fuseau donné.
 *
 * Il n'existe pas de formule : le décalage dépend de l'instant, et l'instant
 * de ce qu'on cherche. Deux passes suffisent — la première approche, la
 * seconde corrige un éventuel saut d'heure d'été. Bornées par construction :
 * aucune boucle, aucune récursion.
 *
 * Pendant le saut de printemps, l'heure demandée n'existe pas ; on rend alors
 * l'instant décalé du saut, ce qui replace l'utilisateur juste après.
 */
export function instantFromWallClock(zone, { year, month, day, hour = 0, minute = 0, second = 0 }) {
  const wall = Date.UTC(
    Number(year), Number(month) - 1, Number(day),
    Number(hour), Number(minute), Number(second),
  );
  if (!Number.isFinite(wall)) throw new TypeError('horloge murale non finie');
  const first = wall - offsetMinutes(zone, wall) * MINUTE;
  return wall - offsetMinutes(zone, first) * MINUTE;
}

/** Minuit, dans ce fuseau, ce jour-là. */
export function startOfDay(zone, { year, month, day }) {
  return instantFromWallClock(zone, { year, month, day, hour: 0, minute: 0, second: 0 });
}

/** Le jour d'après, à minuit, dans ce fuseau. */
export function startOfNextDay(zone, { year, month, day }) {
  const next = new Date(Date.UTC(year, month - 1, day) + DAY);
  return startOfDay(zone, {
    year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate(),
  });
}

/**
 * Combien d'heures dure cette journée-là dans ce fuseau : 24 d'ordinaire, 23
 * le jour où l'on avance les pendules, 25 le jour où on les recule. La bande
 * comparative s'en sert pour couvrir la journée réelle, pas une journée
 * théorique de vingt-quatre heures qui s'arrêterait avant le soir.
 */
export function hoursInDay(zone, date) {
  const from = startOfDay(zone, date);
  const to = startOfNextDay(zone, date);
  const hours = Math.round((to - from) / HOUR);
  return hours >= 1 && hours <= 48 ? hours : 24;
}

/* --------------------------- Changements d'heure --------------------------- */

/** Dichotomie à la minute entre deux instants de décalages différents. */
function refineTransition(zone, lo, loOff, hi, hiOff) {
  let a = lo;
  let b = hi;
  // La borne d'itérations est large — bien plus que ce qu'une dichotomie
  // demande — mais elle est là pour qu'aucune entrée ne fasse tourner sans fin.
  for (let i = 0; i < 64 && b - a > MINUTE; i++) {
    const mid = a + Math.floor((b - a) / 2 / MINUTE) * MINUTE;
    if (mid <= a || mid >= b) break;
    if (offsetMinutes(zone, mid) === loOff) a = mid; else b = mid;
  }
  return { at: b, before: loOff, after: hiOff, delta: hiOff - loOff };
}

/**
 * Le premier instant, dans `[startMs, endMs]`, où le décalage du fuseau
 * change — à la minute près. La recherche est un balayage à pas grossier
 * suivi d'une dichotomie : les deux sont bornés, et le nombre d'appels à
 * `Intl` est plafonné par `maxSteps` quelle que soit la largeur demandée.
 *
 * Rend `null` s'il n'y a pas de changement, sinon
 * `{ at, before, after, delta }` — `at` étant la première minute du nouveau
 * décalage.
 */
export function findTransition(zone, startMs, endMs, { step = HOUR, maxSteps = 4096 } = {}) {
  const from = Number(startMs);
  const to = Number(endMs);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null;
  const coarse = Math.max(MINUTE, Math.min(Number(step) || HOUR, DAY));
  const cap = Math.max(1, Math.min(Math.trunc(Number(maxSteps)) || 4096, 100000));

  let lo = from;
  let loOff = offsetMinutes(zone, lo);
  for (let steps = 0; lo < to && steps < cap; steps++) {
    const hi = Math.min(lo + coarse, to);
    const hiOff = offsetMinutes(zone, hi);
    if (hiOff !== loOff) return refineTransition(zone, lo, loOff, hi, hiOff);
    if (hi === to) break;
    lo = hi;
    loOff = hiOff;
  }
  return null;
}

/**
 * Le prochain changement d'heure du fuseau après `fromMs`, cherché sur
 * `TRANSITION_HORIZON_DAYS` jours. Balayage journalier puis dichotomie :
 * au plus quelques centaines d'appels à `Intl`, quelle que soit la réponse.
 */
export function nextTransition(zone, fromMs, { days = TRANSITION_HORIZON_DAYS } = {}) {
  const from = Number(fromMs);
  if (!Number.isFinite(from)) return null;
  const horizon = Math.max(1, Math.min(Number(days) || TRANSITION_HORIZON_DAYS, 4000));
  return findTransition(zone, from, from + horizon * DAY, { step: DAY, maxSteps: horizon + 2 });
}

/** Le fuseau observe-t-il un décalage saisonnier dans l'année qui vient ? */
export function observesDst(zone, fromMs) {
  return nextTransition(zone, fromMs) !== null;
}

/* ------------------------------ Liste de fuseaux ------------------------------ */

/* `__proto__`, `constructor` et `prototype` ne sont pas des fuseaux, mais ce
   sont des clés qui font des dégâts quand une liste relue du `localStorage`
   sert à construire un objet. On les refuse au seuil. */
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Nettoie une liste de fuseaux relue d'une source hostile : uniquement des
 * chaînes, uniquement des identifiants qu'`Intl` reconnaît, sans doublon, et
 * jamais plus de `MAX_ZONES`.
 */
export function sanitizeZones(value, { max = MAX_ZONES } = {}) {
  if (!Array.isArray(value)) return [];
  const limit = Math.max(1, Math.min(Math.trunc(Number(max)) || MAX_ZONES, MAX_ZONES));
  const out = [];
  const seen = new Set();
  // La liste elle-même est bornée avant la boucle : un tableau d'un million
  // d'entrées ne doit pas coûter un million de validations.
  for (const raw of value.slice(0, MAX_ZONES * 20)) {
    if (typeof raw !== 'string') continue;
    const zone = raw.trim();
    if (UNSAFE.has(zone) || seen.has(zone)) continue;
    if (!isValidZone(zone)) continue;
    seen.add(zone);
    out.push(zone);
    if (out.length >= limit) break;
  }
  return out;
}

/** « Europe/Paris » → « Paris ». Le libellé affiché reste du texte, jamais du HTML. */
export function cityOf(zone) {
  if (typeof zone !== 'string') return '';
  const last = zone.split('/').pop() || zone;
  return last.replace(/_/g, ' ');
}

/** « Europe/Paris » → « Europe ». Vide pour « UTC ». */
export function regionOf(zone) {
  if (typeof zone !== 'string') return '';
  const parts = zone.split('/');
  return parts.length > 1 ? parts[0].replace(/_/g, ' ') : '';
}

const foldable = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/**
 * Recherche dans une liste de fuseaux. Tous les termes doivent être trouvés,
 * la ville pèse plus que la région, et le résultat est borné : une requête
 * vide ne doit pas rendre les six cents fuseaux d'un coup.
 */
export function searchZones(zones, query, { limit = 60 } = {}) {
  const all = Array.isArray(zones) ? zones : [];
  const cap = Math.max(1, Math.min(Math.trunc(Number(limit)) || 60, 300));
  const q = typeof query === 'string' ? query.slice(0, MAX_QUERY).trim() : '';
  if (!q) return all.slice(0, cap);
  const terms = foldable(q).split(/[\s/_,]+/).filter(Boolean).slice(0, 8);
  if (terms.length === 0) return all.slice(0, cap);

  const scored = [];
  for (const zone of all) {
    const city = foldable(cityOf(zone));
    const full = foldable(zone).replace(/_/g, ' ');
    let score = 0;
    let ok = true;
    for (const term of terms) {
      if (city.startsWith(term)) score += 10;
      else if (city.includes(term)) score += 6;
      else if (full.includes(term)) score += 2;
      else { ok = false; break; }
    }
    if (ok) scored.push({ zone, score });
  }
  scored.sort((a, b) => b.score - a.score || a.zone.localeCompare(b.zone));
  return scored.slice(0, cap).map((x) => x.zone);
}

/* --------------------------------- La grille --------------------------------- */

function clampHour(value, fallback) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) && n >= 0 && n <= 24 ? n : fallback;
}

/**
 * Une heure est ouvrable si elle tombe dans `[start, end[`. Une plage qui
 * enjambe minuit (22 → 6) est acceptée et lue comme telle.
 */
export function isBusinessHour(hour, start, end) {
  const a = clampHour(start, 9);
  const b = clampHour(end, 18);
  // Le type compte : « 9 » n'est pas 9. Une chaîne qui arrive ici vient d'un
  // chemin qui n'a pas fait son travail, et on ne la rattrape pas en douce.
  if (typeof hour !== 'number' || !Number.isInteger(hour) || hour < 0 || hour > 23) return false;
  const h = hour;
  if (a === b) return false;                       // plage vide, pas plage pleine
  return a < b ? (h >= a && h < b) : (h >= a || h < b);
}

/**
 * La bande comparative : `hours` colonnes d'une heure, à partir de
 * `dayStartMs`, lues dans chacun des fuseaux.
 *
 * Une colonne porte son instant ; une cellule porte l'horloge murale du
 * fuseau à cet instant, si elle est ouvrable, de combien de jours elle est
 * décalée par rapport au fuseau de référence, et le changement d'heure qui
 * tombe éventuellement dedans.
 *
 * `atMs` est l'instant auquel les décalages de ligne sont lus — celui du
 * curseur, et non le début de la journée : un fuseau qui change d'heure en
 * cours de journée n'a pas le même décalage à minuit et à midi, et c'est
 * celui de l'heure regardée qui doit s'afficher.
 */
export function buildGrid({ zones, reference, dayStartMs, atMs, hours = 24, business = { start: 9, end: 18 } }) {
  const list = Array.isArray(zones) ? zones.slice(0, MAX_ZONES) : [];
  const ref = isValidZone(reference) ? reference : 'UTC';
  const start = Number(dayStartMs);
  if (!Number.isFinite(start)) throw new TypeError('début de journée non fini');
  const count = Math.max(1, Math.min(Math.trunc(Number(hours)) || 24, 48));
  const bStart = clampHour(business?.start, 9);
  const bEnd = clampHour(business?.end, 18);

  const columns = [];
  for (let i = 0; i < count; i++) columns.push({ index: i, at: start + i * HOUR });

  const refDay = zoneDayNumber(ref, start);
  const at = Number.isFinite(Number(atMs)) ? Number(atMs) : start;
  const refOffset = offsetMinutes(ref, at);

  const rows = list.filter(isValidZone).map((zone) => {
    const offset = offsetMinutes(zone, at);
    const cells = columns.map((col) => {
      const p = zoneParts(zone, col.at);
      return {
        hour: p.hour,
        minute: p.minute,
        business: isBusinessHour(p.hour, bStart, bEnd),
        dayOffset: Math.floor(Date.UTC(p.year, p.month - 1, p.day) / DAY) - refDay,
        offsetMinutes: offsetMinutes(zone, col.at),
        // Un changement d'heure qui tombe *dans* la journée affichée doit se
        // voir : on le cherche heure par heure, au quart d'heure près.
        transition: findTransition(zone, col.at, col.at + HOUR, { step: 15 * MINUTE, maxSteps: 8 }),
      };
    });
    return { zone, offsetMinutes: offset, deltaMinutes: offset - refOffset, cells };
  });

  // Un créneau ne vaut que si *tout le monde* peut. Sans fuseau, aucun.
  const commonHours = columns.map((col) => rows.length > 0 && rows.every((r) => r.cells[col.index].business));

  return { columns, rows, commonHours, reference: ref, business: { start: bStart, end: bEnd } };
}

/**
 * Les plages contiguës où tout le monde est disponible, en index de colonnes.
 * Rendues telles quelles : c'est l'outil qui les met en heures.
 */
export function commonSlots(commonHours) {
  const flags = Array.isArray(commonHours) ? commonHours : [];
  const out = [];
  let from = -1;
  for (let i = 0; i <= flags.length; i++) {
    if (i < flags.length && flags[i]) { if (from === -1) from = i; }
    else if (from !== -1) { out.push({ from, to: i - 1 }); from = -1; }
  }
  return out;
}

/* --------------------------------- Formats --------------------------------- */

const pad2 = (n) => String(n).padStart(2, '0');

/** « 14:30 », ou « 2:30 PM » quand l'affichage sur douze heures est demandé. */
export function formatClock(hour, minute, { hour12 = false } = {}) {
  const h = Number(hour);
  const m = Number(minute);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return '--:--';
  const hh = ((Math.trunc(h) % 24) + 24) % 24;
  const mm = ((Math.trunc(m) % 60) + 60) % 60;
  if (!hour12) return `${pad2(hh)}:${pad2(mm)}`;
  const suffix = hh < 12 ? 'AM' : 'PM';
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${h12}:${pad2(mm)} ${suffix}`;
}

/** Le décalage de date d'une cellule : « +1 », « −1 », ou rien du tout. */
export function formatDayOffset(days) {
  const n = Math.trunc(Number(days));
  if (!Number.isFinite(n) || n === 0) return '';
  return n > 0 ? `+${n}` : `−${Math.abs(n)}`;
}

/** Une date ISO « AAAA-MM-JJ » lue sans passer par `new Date` (qui décale). */
export function parseIsoDate(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Un 31 février est refusé : `Date.UTC` le reporte silencieusement.
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return { year, month, day };
}

export function formatIsoDate({ year, month, day }) {
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Le curseur, en minutes *écoulées* depuis le début de la journée de
 * référence, ramené sur son pas et dans la journée.
 *
 * Compter en temps écoulé plutôt qu'en horloge murale est ce qui rend le
 * curseur juste les jours de changement d'heure : la journée dure alors 23 ou
 * 25 heures, et une position se traduit toujours en un instant unique.
 */
export function clampCursor(minutes, { step = CURSOR_STEP, hours = 24 } = {}) {
  const rawStep = Math.trunc(Number(step));
  const s = Number.isFinite(rawStep) && rawStep > 0 ? Math.min(rawStep, 720) : CURSOR_STEP;
  const rawHours = Math.trunc(Number(hours));
  const span = (Number.isFinite(rawHours) && rawHours > 0 ? Math.min(rawHours, 48) : 24) * 60;
  const last = Math.floor((span - 1) / s) * s;
  const n = Math.trunc(Number(minutes));
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(Math.round(n / s) * s, last));
}
