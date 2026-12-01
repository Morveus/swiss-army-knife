/* Comparateur de temps d'exécution : la statistique, hors du DOM.

   Une série, c'est un nom et des mesures. Tout est ramené en nanosecondes dès
   la lecture — une durée portée par un seul nombre se compare sans arrondi
   intermédiaire, là où un couple (valeur, unité) traîné jusqu'à l'affichage
   finit toujours par se comparer de travers — et le retour vers une unité
   lisible se fait au dernier moment.

   Ce qui entre ici vient d'un champ de saisie ou du `localStorage`, donc d'une
   source réputée hostile : la taille, le nombre de mesures et le nombre de
   séries sont bornés, la lecture est itérative (aucune récursion), aucun objet
   n'est construit à partir de clés venues de l'entrée, et une valeur illisible
   est comptée puis ignorée plutôt que de faire échouer le lot entier. */

/** Bornes d'entrée. Au-delà, ce n'est plus un banc d'essai mais un déni de service. */
export const MAX_INPUT = 200000;   // caractères par série
export const MAX_VALUES = 20000;   // mesures retenues par série
export const MAX_SERIES = 24;      // séries comparées
export const MAX_NAME = 60;        // caractères d'un nom de série

/** Unités reconnues, de la plus fine à la plus grossière, et leur poids en nanosecondes. */
export const UNITS = ['ns', 'us', 'ms', 's'];

export const UNIT_NS = Object.freeze({ ns: 1, us: 1e3, ms: 1e6, s: 1e9 });

/* Les suffixes tels qu'on les colle : sortie de banc d'essai, de `time`, de
   `console.time`, d'un profileur. Les deux micro d'Unicode (µ U+00B5 et
   μ U+03BC) tombent sur la même unité — personne ne sait lequel il a tapé. */
const SUFFIXES = new Map([
  ['ns', 'ns'], ['nsec', 'ns'], ['nanosecond', 'ns'], ['nanoseconds', 'ns'], ['nanoseconde', 'ns'], ['nanosecondes', 'ns'],
  ['us', 'us'], ['\u00b5s', 'us'], ['\u03bcs', 'us'], ['usec', 'us'], ['microsecond', 'us'], ['microseconds', 'us'], ['microseconde', 'us'], ['microsecondes', 'us'],
  ['ms', 'ms'], ['msec', 'ms'], ['millisecond', 'ms'], ['milliseconds', 'ms'], ['milliseconde', 'ms'], ['millisecondes', 'ms'],
  ['s', 's'], ['sec', 's'], ['secs', 's'], ['second', 's'], ['seconds', 's'], ['seconde', 's'], ['secondes', 's'],
]);

export const isUnit = (unit) => UNITS.includes(unit);
const unitOr = (unit, fallback = 'ms') => (isUnit(unit) ? unit : fallback);

/**
 * Lit une mesure isolée : un nombre, éventuellement suivi de son unité.
 * Rend `null` plutôt que `NaN` — un appelant qui oublie de tester tombe alors
 * sur une erreur franche et non sur une moyenne silencieusement fausse.
 * @returns {{ns: number, unit: string, tagged: boolean}|null}
 */
export function parseMeasure(token, defaultUnit = 'ms') {
  if (typeof token !== 'string') return null;
  const raw = token.trim();
  if (!raw || raw.length > 40) return null;                        // borne d'entrée
  // Espaces de milliers (y compris insécables) et virgule décimale tolérés.
  const cleaned = raw.replace(/[\s\u00a0\u202f'_]/g, '').replace(',', '.');
  const m = /^([0-9]{1,15}(?:\.[0-9]{1,9})?)([a-z\u00b5\u03bc]{0,12})$/i.exec(cleaned);
  if (!m) return null;                                             // ni signe, ni exposant, ni 0x
  const value = Number(m[1]);
  if (!Number.isFinite(value)) return null;
  const suffix = m[2].toLowerCase();
  const unit = suffix ? SUFFIXES.get(suffix) : unitOr(defaultUnit);
  if (!unit) return null;
  const ns = value * UNIT_NS[unit];
  if (!Number.isFinite(ns)) return null;
  return { ns, unit, tagged: suffix.length > 0 };
}

/**
 * La virgule est ambiguë : séparateur de liste pour les uns, séparateur
 * décimal pour les autres, et « 12,4 » se lit dans les deux sens. Plutôt que
 * de deviner mesure par mesure — ce qui donnerait deux lectures différentes
 * dans un même collage — la décision est prise une fois, sur tout le bloc :
 *
 *  - une virgule qui n'est pas entre deux chiffres sépare (« 10, 20 ») ;
 *  - deux virgules sur une même ligne séparent (« 1,2,3 ») ;
 *  - un point décimal déjà présent ailleurs fait de la virgule un séparateur ;
 *  - sinon, elle est décimale (« 12,4 » par ligne, la sortie d'un banc français).
 *
 * Le résultat est rendu à l'appelant, qui peut donc dire comment il a lu.
 */
export function detectDecimalComma(text) {
  const body = typeof text === 'string' ? text : '';
  if (!body.includes(',')) return false;
  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const commas = (trimmed.match(/,/g) || []).length;
    if (commas >= 2) return false;
    if (commas && !/\d,\d/.test(trimmed)) return false;
    if (commas && /\d\.\d/.test(trimmed)) return false;
  }
  return true;
}

/**
 * Lit un bloc de mesures : une par ligne, ou séparées par des virgules, des
 * points-virgules, des tabulations ou des espaces. Ce qui n'est pas lisible
 * est compté, pas deviné. Une ligne qui commence par « # » est un commentaire.
 */
export function parseValues(text, { unit = 'ms' } = {}) {
  const source = typeof text === 'string' ? text : '';
  const truncated = source.length > MAX_INPUT;
  const body = truncated ? source.slice(0, MAX_INPUT) : source;

  const values = [];
  const invalid = [];
  const detected = new Set();
  let invalidCount = 0;
  let capped = false;

  const decimalComma = detectDecimalComma(body);
  const separators = decimalComma ? /[;\t ]+/ : /[,;\t ]+/;

  const lines = body.split('\n');
  for (let i = 0; i < lines.length && !capped; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    for (const token of line.split(separators)) {
      if (!token) continue;
      if (values.length >= MAX_VALUES) { capped = true; break; }
      const parsed = parseMeasure(token, unit);
      if (parsed === null) {
        invalidCount++;
        if (invalid.length < 8) invalid.push(token.slice(0, 40));
        continue;
      }
      if (parsed.tagged) detected.add(parsed.unit);
      values.push(parsed.ns);
    }
  }
  return { values, invalid, invalidCount, truncated, capped, decimalComma, detectedUnits: [...detected] };
}

/** Le nom d'une série : borné, sans caractère de contrôle, jamais vide. */
export function cleanName(name, fallback = '?') {
  const text = typeof name === 'string' ? name : '';
  const stripped = text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  return stripped || fallback;
}

/**
 * Statistiques d'une série de mesures (en nanosecondes).
 * Une série vide rend `null` partout plutôt que `NaN` : l'affichage n'a alors
 * qu'un seul cas à traiter, et aucune comparaison ne devient vraie par hasard.
 * L'écart-type est celui de l'échantillon (n − 1) ; avec une seule mesure il
 * vaut 0, parce qu'une mesure ne disperse pas.
 */
export function stats(values) {
  const clean = (Array.isArray(values) ? values : [])
    .filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  const n = clean.length;
  if (!n) return { count: 0, mean: null, median: null, min: null, max: null, stdev: null, total: null };

  const sorted = [...clean].sort((a, b) => a - b);
  let sum = 0;
  for (const v of sorted) sum += v;
  const mean = sum / n;
  const mid = n >> 1;
  const median = n % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;

  let sq = 0;
  for (const v of sorted) sq += (v - mean) ** 2;
  const stdev = n > 1 ? Math.sqrt(sq / (n - 1)) : 0;

  return { count: n, mean, median, min: sorted[0], max: sorted[n - 1], stdev, total: sum };
}

/**
 * Compare des séries `{name, values}` : rang, rapport et écart relatif à la
 * plus rapide, la moyenne faisant foi. Les séries sans mesure exploitable
 * restent dans la liste, sans rang : les oublier serait mentir sur ce qui a
 * été saisi. Une série dont la moyenne est nulle n'a pas de rapport calculable
 * et n'est donc pas classée, plutôt que de rendre un rapport infini.
 */
export function compare(series) {
  const list = (Array.isArray(series) ? series : []).slice(0, MAX_SERIES);
  const rows = list.map((entry, i) => ({
    name: cleanName(entry && entry.name, `#${i + 1}`),
    index: i,
    stats: stats(entry && entry.values),
    rank: null,
    ratio: null,
    delta: null,
  }));

  const ranked = rows.filter((r) => r.stats.count > 0 && r.stats.mean > 0);
  ranked.sort((a, b) => a.stats.mean - b.stats.mean || a.index - b.index);
  const fastest = ranked.length ? ranked[0].stats.mean : null;
  ranked.forEach((row, i) => {
    row.rank = i + 1;
    row.ratio = row.stats.mean / fastest;
    row.delta = (row.stats.mean - fastest) / fastest;
  });

  const slowest = ranked.length ? ranked[ranked.length - 1].stats.mean : null;
  return { rows, ranked, fastest, slowest, comparable: ranked.length };
}

/** L'unité la plus lisible pour une durée : celle qui garde un chiffre devant la virgule. */
export function bestUnit(ns) {
  const v = Number(ns);
  if (!Number.isFinite(v) || v <= 0) return 'ms';
  if (v < 1e3) return 'ns';
  if (v < 1e6) return 'us';
  if (v < 1e9) return 'ms';
  return 's';
}

/**
 * Une durée en nanosecondes rendue dans l'unité demandée, ou dans la plus
 * lisible. Le nombre de décimales suit la grandeur : trois chiffres utiles
 * suffisent partout, et « 1234,000 ms » ne renseigne personne.
 */
export function formatDuration(ns, unit = null, digits = 3) {
  const v = Number(ns);
  if (ns === null || ns === undefined || !Number.isFinite(v)) return null;
  const u = isUnit(unit) ? unit : bestUnit(v);
  const value = v / UNIT_NS[u];
  const abs = Math.abs(value);
  const decimals = abs >= 100 ? 1 : abs >= 10 ? 2 : digits;
  return { value, unit: u, text: String(Number(value.toFixed(decimals))) };
}

/* -------------------------------- Exports --------------------------------- */

/** Un champ CSV : tout est cité, les guillemets sont doublés (RFC 4180). */
const csvCell = (value) => `"${String(value ?? '').split('"').join('""')}"`;

/** Une cellule Markdown : ni barre ni retour à la ligne ne cassent la table. */
const mdCell = (value) => String(value ?? '').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');

const headersOf = (table) => (Array.isArray(table && table.headers) ? table.headers : []);
const rowsOf = (table) => (Array.isArray(table && table.rows) ? table.rows : []);

/**
 * Table (en-têtes + lignes de chaînes) vers CSV. La fonction ne connaît ni la
 * langue ni les unités : c'est l'appelant qui a déjà mis les nombres en mots.
 */
export function toCsv(table) {
  return [headersOf(table).map(csvCell).join(','),
    ...rowsOf(table).map((r) => (Array.isArray(r) ? r : []).map(csvCell).join(','))].join('\r\n');
}

/** La même table, en Markdown. Les lignes plus courtes que l'en-tête sont complétées. */
export function toMarkdown(table) {
  const headers = headersOf(table);
  if (!headers.length) return '';
  const line = (cells) => `| ${headers.map((_, i) => mdCell(cells[i])).join(' | ')} |`;
  return [line(headers), `|${headers.map(() => ' --- ').join('|')}|`,
    ...rowsOf(table).map((r) => line(Array.isArray(r) ? r : []))].join('\n');
}
