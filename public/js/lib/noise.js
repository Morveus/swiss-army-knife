/* Mesure de bruit ambiant : toute l'arithmétique, sans Web Audio ni DOM.

   L'honnêteté est la fonctionnalité principale de l'outil, et elle se joue
   ici. Aucun navigateur ne connaît le gain du microphone, celui de l'entrée
   ligne du système, ni la réponse du capteur : il n'existe donc **aucun**
   moyen de rendre un niveau absolu en décibels SPL. Ce module rend ce que la
   machine mesure vraiment, un niveau relatif en dBFS, et n'accepte de parler
   en SPL qu'après une calibration explicite contre un sonomètre de référence —
   auquel cas ce n'est plus qu'un décalage constant, ce qui est dit.

   Trois grandeurs, à ne pas confondre :

   - le **niveau instantané**, celui qui saute d'une trame à l'autre ;
   - la **moyenne glissante**, qui lisse les dernières secondes ;
   - le **niveau équivalent** (Leq), la moyenne *énergétique* sur toute la
     mesure. C'est la seule grandeur pertinente pour un bruit variable : la
     moyenne arithmétique de décibels n'a pas de sens physique, parce qu'un
     décibel est un logarithme.

   Les percentiles suivent la convention de l'acoustique : L90 est le niveau
   dépassé 90 % du temps, donc le bruit de fond, et L10 les pointes. Ils sont
   calculés sur un histogramme à pas fixe plutôt que sur la liste des mesures :
   une mesure de huit heures ne doit pas garder huit heures d'échantillons en
   mémoire pour savoir sa médiane. */

/* --------------------------------- Niveaux -------------------------------- */

/** Plancher d'affichage. Sous ce niveau, on mesure le bruit du convertisseur. */
export const DB_FLOOR = -120;

/** Un signal numérique ne dépasse pas la pleine échelle : 0 dBFS est le haut. */
export const DB_CEIL = 0;

/** Un nombre, et rien d'autre : `Number(null)` vaut 0, ce qui ferait entrer un
    trou dans les statistiques comme s'il valait la pleine échelle. */
const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** Encadre un niveau dans ce qu'un signal numérique peut valoir. */
export const clampDb = (db) => {
  const n = Number(db);
  if (!Number.isFinite(n)) return DB_FLOOR;
  return Math.min(DB_CEIL, Math.max(DB_FLOOR, n));
};

/**
 * Valeur efficace d'une trame d'échantillons flottants, dans [-1, 1].
 * Une trame vide ou absurde rend 0 plutôt que `NaN`.
 */
export function rms(samples) {
  if (!samples || typeof samples.length !== 'number' || samples.length === 0) return 0;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = Number(samples[i]);
    if (!Number.isFinite(v)) continue;
    sum += v * v;
    n += 1;
  }
  return n ? Math.sqrt(sum / n) : 0;
}

/** Une valeur efficace en dBFS. Le silence numérique rend le plancher, pas
    `-Infinity` : un outil qui affiche `-∞` a cessé de mesurer. */
export function rmsToDbfs(value) {
  const v = Number(value);
  if (!Number.isFinite(v) || v <= 0) return DB_FLOOR;
  return clampDb(20 * Math.log10(v));
}

/* ------------------------------ Pondération A ----------------------------- */

/** Les pondérations offertes : Z est l'absence de pondération (« zéro »). */
export const WEIGHTINGS = Object.freeze(['A', 'Z']);

/** Vrai si cette chaîne nomme une pondération connue. */
export const isWeighting = (w) => WEIGHTINGS.includes(w);

/**
 * Gain de la pondération A à une fréquence, en dB (CEI 61672-1).
 *
 * La pondération A imite la sensibilité de l'oreille à faible niveau : elle
 * atténue fortement les graves — près de 40 dB à 50 Hz — et laisse passer la
 * zone de la parole. C'est la pondération des seuils réglementaires, mais elle
 * sous-estime volontairement un ronflement de machine : d'où la courbe brute
 * gardée à côté.
 */
export function aWeightDb(freq) {
  const f = Number(freq);
  if (!Number.isFinite(f) || f <= 0) return DB_FLOOR;
  const f2 = f * f;
  const num = (12194 ** 2) * f2 * f2;
  const den = (f2 + 20.6 ** 2)
    * Math.sqrt((f2 + 107.7 ** 2) * (f2 + 737.9 ** 2))
    * (f2 + 12194 ** 2);
  if (!(den > 0)) return DB_FLOOR;
  return 20 * Math.log10(num / den) + 2.0;
}

/* --------------------------- Bandes d'octave ------------------------------ */

/** Les fréquences centrales normalisées, de l'infra-grave au sifflement. */
export const OCTAVE_CENTERS = Object.freeze([31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]);

const SQRT2 = Math.SQRT2;

/** Les bornes d'une bande d'octave : centre / √2 et centre × √2. */
export const octaveEdges = (center) => ({ low: center / SQRT2, high: center * SQRT2 });

/** Fréquence centrale du bin `i` d'un spectre de `bins` raies. */
export const binFrequency = (i, bins, sampleRate) => (
  bins > 0 ? (i * (sampleRate / 2)) / bins : 0
);

/**
 * Puissances par bande, à partir des amplitudes linéaires d'un spectre.
 *
 * Les puissances sont rendues telles quelles, sans normalisation : ce qui
 * compte pour l'affichage est leur **rapport** à la puissance totale, ce qui
 * rend le résultat indépendant de la fenêtre et du facteur d'échelle de la
 * FFT — donc comparable au niveau global mesuré dans le domaine temporel.
 */
export function bandPowers(magnitudes, sampleRate, weighting = 'Z') {
  const bins = magnitudes?.length ?? 0;
  const rate = Number(sampleRate);
  const bands = OCTAVE_CENTERS.map((center) => ({ center, ...octaveEdges(center), power: 0, bins: 0 }));
  let total = 0;
  if (!bins || !Number.isFinite(rate) || rate <= 0) return { bands, total };

  const weighted = weighting === 'A';
  for (let i = 1; i < bins; i += 1) {
    const mag = Number(magnitudes[i]);
    if (!Number.isFinite(mag)) continue;
    const freq = binFrequency(i, bins, rate);
    if (freq <= 0) continue;
    let power = mag * mag;
    if (weighted) power *= 10 ** (aWeightDb(freq) / 10);
    total += power;
    for (const band of bands) {
      if (freq >= band.low && freq < band.high) { band.power += power; band.bins += 1; break; }
    }
  }
  return { bands, total };
}

/**
 * Niveaux par bande, ancrés sur le niveau global.
 *
 * Chaque bande vaut `global + 10 log₁₀(part de la bande)`. Les bandes vides —
 * celles qui tombent au-delà de la fréquence de Nyquist, ou sous la résolution
 * du spectre — sont rendues avec `empty: true` plutôt que silencieusement à
 * zéro : une bande absente n'est pas une bande silencieuse.
 */
export function bandLevels(magnitudes, sampleRate, { weighting = 'Z', overallDb = 0 } = {}) {
  const { bands, total } = bandPowers(magnitudes, sampleRate, weighting);
  const base = clampDb(overallDb);
  return bands.map((band) => ({
    center: band.center,
    low: band.low,
    high: band.high,
    empty: band.bins === 0,
    db: (total > 0 && band.power > 0)
      ? clampDb(base + 10 * Math.log10(band.power / total))
      : DB_FLOOR,
  }));
}

/**
 * Écart, en dB, entre le niveau pondéré A et le niveau brut du même spectre.
 *
 * Passer par un rapport de puissances plutôt que par une valeur absolue est ce
 * qui rend la pondération applicable à un niveau global mesuré, lui, sur les
 * échantillons temporels : le facteur d'échelle de la FFT se simplifie.
 */
export function weightingDelta(magnitudes, sampleRate, weighting = 'Z') {
  if (weighting !== 'A') return 0;
  const plain = bandPowers(magnitudes, sampleRate, 'Z').total;
  const a = bandPowers(magnitudes, sampleRate, 'A').total;
  if (!(plain > 0) || !(a > 0)) return 0;
  return 10 * Math.log10(a / plain);
}

/* ------------------------------ Statistiques ------------------------------ */

/** Moyenne énergétique d'une liste de niveaux — jamais leur moyenne
    arithmétique, qui ne veut rien dire sur une échelle logarithmique. */
export function energyMean(levels) {
  if (!Array.isArray(levels) || levels.length === 0) return null;
  let sum = 0;
  let n = 0;
  for (const level of levels) {
    const db = Number(level);
    if (!Number.isFinite(db)) continue;
    sum += 10 ** (db / 10);
    n += 1;
  }
  return n ? 10 * Math.log10(sum / n) : null;
}

/** Bornes et pas de l'histogramme des niveaux. Un demi-décibel est plus fin
    que la reproductibilité d'une mesure au microphone d'ordinateur. */
export const HIST_MIN = DB_FLOOR;
export const HIST_MAX = DB_CEIL;
export const HIST_STEP = 0.5;
const HIST_BINS = Math.round((HIST_MAX - HIST_MIN) / HIST_STEP) + 1;

/** Un accumulateur de mesure : compteur, énergie, extrêmes et histogramme. */
export function createStats() {
  return {
    count: 0,
    sumPower: 0,
    min: null,
    max: null,
    hist: new Int32Array(HIST_BINS),
  };
}

/** Ajoute un niveau à l'accumulateur. Muté sur place : appelé dix fois par
    seconde pendant des heures, une copie serait un gaspillage certain. */
export function addSample(stats, level) {
  if (!stats || !stats.hist) return stats;
  const db = finite(level);
  if (db === null) return stats;
  const clamped = clampDb(db);
  stats.count += 1;
  stats.sumPower += 10 ** (clamped / 10);
  stats.min = stats.min === null ? clamped : Math.min(stats.min, clamped);
  stats.max = stats.max === null ? clamped : Math.max(stats.max, clamped);
  const index = Math.min(HIST_BINS - 1, Math.max(0, Math.round((clamped - HIST_MIN) / HIST_STEP)));
  stats.hist[index] += 1;
  return stats;
}

/**
 * Le niveau dépassé `p` % du temps, lu dans l'histogramme.
 * L90 est donc le bruit de fond, L10 les pointes, L50 la médiane.
 */
export function percentileLevel(stats, p) {
  if (!stats || !stats.count || !stats.hist) return null;
  const pct = finite(p);
  if (pct === null || pct < 0 || pct > 100) return null;
  const target = (stats.count * pct) / 100;
  let cum = 0;
  for (let i = stats.hist.length - 1; i >= 0; i -= 1) {
    cum += stats.hist[i];
    // `cum > 0` écarte les classes vides du haut : sans lui, L0 rendrait la
    // pleine échelle plutôt que le maximum réellement mesuré.
    if (cum > 0 && cum >= target) return clampDb(HIST_MIN + i * HIST_STEP);
  }
  return stats.min;
}

/** Les percentiles usuels d'une mesure de bruit de fond. */
export const PERCENTILES = Object.freeze([10, 50, 90, 95]);

/** Le résumé d'une mesure : Leq, extrêmes et percentiles. */
export function summarize(stats) {
  if (!stats || !stats.count) {
    return { count: 0, leq: null, min: null, max: null, percentiles: {} };
  }
  const percentiles = {};
  for (const p of PERCENTILES) percentiles[p] = percentileLevel(stats, p);
  return {
    count: stats.count,
    leq: clampDb(10 * Math.log10(stats.sumPower / stats.count)),
    min: stats.min,
    max: stats.max,
    percentiles,
  };
}

/* -------------------------------- Le temps -------------------------------- */

/** Les durées offertes, en secondes : de la minute à la nuit entière. */
export const DURATIONS = Object.freeze([60, 300, 900, 3600, 7200, 14400, 28800]);

/** Nombre de points visés sur la courbe : au-delà, l'écran ne les distingue
    plus, et une mesure de huit heures garderait des mégaoctets pour rien. */
export const TARGET_POINTS = 600;

/** Durée d'un point de la courbe pour une mesure de cette durée. */
export function bucketMs(durationSec) {
  const d = Number(durationSec);
  if (!Number.isFinite(d) || d <= 0) return 1000;
  return Math.min(120000, Math.max(200, Math.round((d * 1000) / TARGET_POINTS)));
}

/** Un point de la courbe en cours de constitution. */
export const createBucket = (startMs) => ({
  start: Number(startMs) || 0, count: 0, sumPower: 0, min: null, max: null,
});

/** Ajoute un niveau au point courant. */
export function addToBucket(bucket, level) {
  if (!bucket) return bucket;
  const db = finite(level);
  if (db === null) return bucket;
  const clamped = clampDb(db);
  bucket.count += 1;
  bucket.sumPower += 10 ** (clamped / 10);
  bucket.min = bucket.min === null ? clamped : Math.min(bucket.min, clamped);
  bucket.max = bucket.max === null ? clamped : Math.max(bucket.max, clamped);
  return bucket;
}

/** Ferme un point et rend son résumé, ou `null` s'il n'a rien reçu. */
export function closeBucket(bucket) {
  if (!bucket || !bucket.count) return null;
  return {
    start: bucket.start,
    leq: clampDb(10 * Math.log10(bucket.sumPower / bucket.count)),
    min: bucket.min,
    max: bucket.max,
    count: bucket.count,
  };
}

/**
 * Les `count` pointes de la courbe, horodatées.
 *
 * Une pointe voisine d'une autre n'en est pas une seconde : sans écart
 * minimal, une seule porte qui claque occuperait toute la liste.
 */
export function peaks(points, count = 3, minGapMs = 0) {
  if (!Array.isArray(points) || points.length === 0) return [];
  const wanted = Math.max(0, Math.min(16, Math.floor(Number(count)) || 0));
  const gap = Math.max(0, Number(minGapMs) || 0);
  const sorted = points
    .filter((x) => x && Number.isFinite(Number(x.max)))
    .slice()
    .sort((a, b) => b.max - a.max || a.start - b.start);
  const out = [];
  for (const point of sorted) {
    if (out.length >= wanted) break;
    if (out.some((kept) => Math.abs(kept.start - point.start) < gap)) continue;
    out.push(point);
  }
  return out.sort((a, b) => a.start - b.start);
}

/** `1:23:45` — la durée écoulée, lisible d'un coup d'œil. */
export function formatClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/* ------------------------------- Calibration ------------------------------ */

/** Bornes d'un niveau de référence lu sur un sonomètre. En dessous de 0 dB SPL
    on est sous le seuil d'audition, au-dessus de 140 on casse le micro. */
export const MIN_SPL = 0;
export const MAX_SPL = 140;

/** Bornes du décalage de calibration, qui n'est qu'une différence des deux. */
export const MIN_OFFSET = MIN_SPL - DB_CEIL;
export const MAX_OFFSET = MAX_SPL - DB_FLOOR;

/**
 * Le décalage déduit d'un point de calibration : « le sonomètre affiche 62 dB
 * pendant que la machine mesure −38 dBFS » donne +100.
 *
 * Ce décalage vaut pour ce microphone, ce réglage de gain système et ce
 * niveau. Il ne rend pas la mesure absolue : il la rend *comparable* à une
 * référence, ce que l'interface doit dire à côté de chaque chiffre SPL.
 * Une entrée hors bornes rend `null` — l'outil n'affiche alors aucun SPL.
 */
export function calibrationOffset(referenceSpl, measuredDbfs) {
  const ref = finite(referenceSpl);
  const measured = finite(measuredDbfs);
  if (ref === null || ref < MIN_SPL || ref > MAX_SPL) return null;
  if (measured === null || measured < DB_FLOOR || measured > DB_CEIL) return null;
  const offset = ref - measured;
  return offset >= MIN_OFFSET && offset <= MAX_OFFSET ? offset : null;
}

/**
 * Lit le niveau saisi dans le champ de calibration.
 *
 * Un champ vide rend `null`, et non zéro : `Number('')` vaut 0, ce qui
 * calibrerait en silence sur « 0 dB SPL » — soit le seuil d'audition — au
 * premier clic sur un formulaire vierge. La virgule décimale est acceptée.
 */
export function parseReference(raw) {
  if (typeof raw === 'number') return finite(raw);
  if (typeof raw !== 'string') return null;
  const text = raw.trim().replace(',', '.');
  if (!/^[+-]?\d+(\.\d+)?$/.test(text)) return null;
  return finite(Number.parseFloat(text));
}

/** Vrai si ce nombre peut servir de décalage de calibration. */
export const isOffset = (value) => (
  typeof value === 'number' && Number.isFinite(value) && value >= MIN_OFFSET && value <= MAX_OFFSET
);

/** Le niveau estimé en dB SPL, ou `null` sans calibration : sans décalage,
    aucun chiffre SPL n'est affiché, pas même approximatif. */
export function toSpl(dbfs, offset) {
  const db = Number(dbfs);
  if (!Number.isFinite(db) || !isOffset(offset)) return null;
  return db + offset;
}

/* ------------------------------ Préférences ------------------------------- */

export const DEFAULTS = Object.freeze({
  duration: 300,
  weighting: 'A',
  offset: null,
  wakeLock: false,
});

/**
 * Les préférences relues du stockage, validées. Le `localStorage` est
 * modifiable à la main : une durée, une pondération ou un décalage qui en
 * ressortent sont des entrées comme les autres.
 */
export function normalizeSettings(raw) {
  const s = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const has = (key) => Object.prototype.hasOwnProperty.call(s, key);
  const duration = has('duration') && DURATIONS.includes(Number(s.duration))
    ? Number(s.duration) : DEFAULTS.duration;
  const weighting = has('weighting') && isWeighting(s.weighting) ? s.weighting : DEFAULTS.weighting;
  const offset = has('offset') && isOffset(s.offset) ? s.offset : DEFAULTS.offset;
  return {
    duration,
    weighting,
    offset,
    wakeLock: has('wakeLock') && typeof s.wakeLock === 'boolean' ? s.wakeLock : DEFAULTS.wakeLock,
  };
}

/* --------------------------------- Export --------------------------------- */

/* `Math.round` arrondit vers +∞ : −50,25 y devient −50,2 quand +50,25 devient
   +50,3. Un export de niveaux, tous négatifs, mérite mieux qu'un biais. */
const round1 = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return ((Math.sign(n) * Math.round(Math.abs(n) * 10)) / 10).toFixed(1);
};

/**
 * La mesure en CSV, produite ici et téléchargée depuis la mémoire : rien ne
 * part sur le réseau, comme le reste de l'application.
 *
 * Toutes les cellules sont produites par ce module — un horodatage ISO et des
 * nombres formatés. Aucune saisie n'y est recopiée, donc aucune cellule ne
 * peut commencer par `=` : le CSV ouvert dans un tableur ne porte pas de
 * formule. Les colonnes SPL n'existent que si une calibration a eu lieu.
 */
export function toCsv(points, { weighting = 'Z', offset = null, startedAt = 0 } = {}) {
  const w = isWeighting(weighting) ? weighting.toLowerCase() : 'z';
  const calibrated = isOffset(offset);
  const head = ['timestamp_iso', 'elapsed_s', `leq_dbfs_${w}`, `min_dbfs_${w}`, `max_dbfs_${w}`];
  if (calibrated) head.push(`leq_db_spl_est_${w}`, `min_db_spl_est_${w}`, `max_db_spl_est_${w}`);
  const rows = [head.join(',')];
  const origin = Number(startedAt) || 0;
  for (const point of Array.isArray(points) ? points : []) {
    if (!point || !Number.isFinite(Number(point.leq))) continue;
    const start = Number(point.start) || 0;
    const iso = new Date(start).toISOString();
    const cells = [
      iso,
      ((start - origin) / 1000).toFixed(1),
      round1(point.leq), round1(point.min), round1(point.max),
    ];
    if (calibrated) {
      cells.push(round1(toSpl(point.leq, offset)), round1(toSpl(point.min, offset)), round1(toSpl(point.max, offset)));
    }
    rows.push(cells.join(','));
  }
  return `${rows.join('\n')}\n`;
}

const pad = (n, size = 2) => String(n).padStart(size, '0');

/** `bruit-2026-08-31-142530.csv`. Pas de nom de périphérique : un nom de
    fichier est souvent la première chose partagée. */
export function csvName(date) {
  const d = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date();
  return `bruit-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    + `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.csv`;
}
