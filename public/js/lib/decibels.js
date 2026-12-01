/* Décibels : l'addition qui n'en est pas une.

   Deux sources à 60 dB ne font pas 120 dB, elles font 63. C'est exactement
   pour ça que l'outil existe : le décibel est logarithmique, donc rien de ce
   qu'on fait de tête avec des niveaux n'est juste.

   Le module couvre l'addition et la soustraction de niveaux, la moyenne
   énergétique, l'atténuation avec la distance en champ libre, les rapports de
   puissances et de tensions, et les conversions entre les échelles qui
   portent une référence (dBu, dBV, dBm, dBFS).

   Les repères de niveaux sont des ordres de grandeur, pas des seuils
   réglementaires : le module les rend comme des identifiants, l'interface les
   traduit et le dit. */

/** Bornes de saisie : au-delà, ce n'est plus un niveau acoustique. */
export const MIN_LEVEL = -200;
export const MAX_LEVEL = 300;
export const MAX_SOURCES = 64;

/** Les échelles à référence, et leur référence en volts ou en watts. */
export const SCALES = ['dBu', 'dBV', 'dBm', 'dBFS'];

/** 0 dBu = 0,7746 V (1 mW sur 600 Ω), 0 dBV = 1 V. */
export const DBU_REF_VOLTS = Math.sqrt(1e-3 * 600);      // ≈ 0,774597 V
export const DBV_REF_VOLTS = 1;
export const DBM_REF_WATTS = 1e-3;

/** Repères d'ordre de grandeur, en dB(A). Identifiants stables, pas des seuils. */
export const LANDMARKS = [
  { id: 'breathing', level: 10 },
  { id: 'library', level: 35 },
  { id: 'conversation', level: 60 },
  { id: 'street', level: 75 },
  { id: 'vacuum', level: 80 },
  { id: 'concert', level: 105 },
  { id: 'jackhammer', level: 110 },
  { id: 'jet', level: 130 },
];

const valid = (x) => typeof x === 'number' && Number.isFinite(x) && x >= MIN_LEVEL && x <= MAX_LEVEL;

const toPower = (level) => 10 ** (level / 10);
const toLevel = (power) => 10 * Math.log10(power);

/**
 * Somme énergétique de plusieurs niveaux : `10 log₁₀ Σ 10^(Lᵢ/10)`.
 * C'est l'opération que tout le monde fait mal.
 */
export function sumLevels(levels) {
  if (!Array.isArray(levels) || levels.length === 0 || levels.length > MAX_SOURCES) {
    return { ok: false, reason: 'levels' };
  }
  if (!levels.every(valid)) return { ok: false, reason: 'range' };
  const total = levels.reduce((acc, l) => acc + toPower(l), 0);
  const result = toLevel(total);
  const max = Math.max(...levels);
  return {
    ok: true, reason: null,
    level: result,
    // L'écart au plus fort des niveaux : c'est ce qui surprend, et c'est
    // borné — additionner deux sources égales ajoute toujours 3,01 dB.
    gainOverLoudest: result - max,
    loudest: max,
    count: levels.length,
  };
}

/** Moyenne énergétique (Leq d'une série de niveaux de même durée). */
export function averageLevels(levels) {
  const s = sumLevels(levels);
  if (!s.ok) return s;
  return { ok: true, reason: null, level: s.level - 10 * Math.log10(levels.length), count: levels.length };
}

/**
 * Soustraction de niveaux : retirer un bruit de fond `background` d'une mesure
 * `total`. Refuse quand le fond est supérieur ou trop proche — la mesure ne
 * porte alors plus d'information sur la source.
 */
export function subtractLevels({ total, background }) {
  if (!valid(total) || !valid(background)) return { ok: false, reason: 'range' };
  if (background >= total) return { ok: false, reason: 'backgroundLouder' };
  const diff = total - background;
  const power = toPower(total) - toPower(background);
  if (power <= 0) return { ok: false, reason: 'backgroundLouder' };
  return {
    ok: true, reason: null,
    level: toLevel(power),
    difference: diff,
    // Sous 3 dB d'écart, la correction dépasse ce que la mesure sait dire.
    unreliable: diff < 3,
  };
}

/**
 * Atténuation en champ libre : une source ponctuelle perd 6 dB à chaque
 * doublement de distance. `L₂ = L₁ − 20 log₁₀(d₂/d₁)`.
 */
export function distanceAttenuation({ level, from, to }) {
  if (!valid(level)) return { ok: false, reason: 'range' };
  if (![from, to].every((d) => typeof d === 'number' && Number.isFinite(d) && d > 0 && d <= 1e6)) {
    return { ok: false, reason: 'distance' };
  }
  const attenuation = 20 * Math.log10(to / from);
  return {
    ok: true, reason: null,
    level: level - attenuation,
    attenuation,
    doublings: Math.log2(to / from),
  };
}

/** Rapport de puissances en décibels : `10 log₁₀(P₂/P₁)`. */
export function powerRatio(p1, p2) {
  if (![p1, p2].every((x) => typeof x === 'number' && Number.isFinite(x) && x > 0)) {
    return { ok: false, reason: 'positive' };
  }
  return { ok: true, reason: null, db: 10 * Math.log10(p2 / p1), ratio: p2 / p1 };
}

/** Rapport de tensions (ou de pressions) en décibels : `20 log₁₀(V₂/V₁)`. */
export function voltageRatio(v1, v2) {
  if (![v1, v2].every((x) => typeof x === 'number' && Number.isFinite(x) && x > 0)) {
    return { ok: false, reason: 'positive' };
  }
  return { ok: true, reason: null, db: 20 * Math.log10(v2 / v1), ratio: v2 / v1 };
}

/** Le rapport que représente un nombre de décibels, dans les deux lectures. */
export function fromDb(db) {
  if (!valid(db)) return { ok: false, reason: 'range' };
  return { ok: true, reason: null, power: 10 ** (db / 10), amplitude: 10 ** (db / 20) };
}

/**
 * Conversion entre les échelles à référence.
 *
 * dBFS est une échelle relative au plein niveau numérique : la relier aux
 * autres demande de dire à quel niveau analogique correspond 0 dBFS, d'où
 * `headroom` (par convention, +18 dBu en Europe, +24 dBu aux États-Unis).
 */
export function convertScale({ value, from, to, headroomDbu = 18, impedance = 600 }) {
  if (!SCALES.includes(from) || !SCALES.includes(to)) return { ok: false, reason: 'scale' };
  if (typeof value !== 'number' || !Number.isFinite(value) || value < MIN_LEVEL || value > MAX_LEVEL) {
    return { ok: false, reason: 'range' };
  }
  if (typeof impedance !== 'number' || !Number.isFinite(impedance) || impedance <= 0) {
    return { ok: false, reason: 'impedance' };
  }
  if (typeof headroomDbu !== 'number' || !Number.isFinite(headroomDbu)) {
    return { ok: false, reason: 'headroom' };
  }

  // Tout passe par les dBu, qui servent de pivot.
  const toDbu = (v, scale) => {
    if (scale === 'dBu') return v;
    if (scale === 'dBV') return v + 20 * Math.log10(DBV_REF_VOLTS / DBU_REF_VOLTS);
    if (scale === 'dBFS') return v + headroomDbu;
    // dBm : une puissance, donc l'impédance entre en jeu.
    const watts = DBM_REF_WATTS * 10 ** (v / 10);
    const volts = Math.sqrt(watts * impedance);
    return 20 * Math.log10(volts / DBU_REF_VOLTS);
  };
  const fromDbu = (dbu, scale) => {
    if (scale === 'dBu') return dbu;
    if (scale === 'dBV') return dbu - 20 * Math.log10(DBV_REF_VOLTS / DBU_REF_VOLTS);
    if (scale === 'dBFS') return dbu - headroomDbu;
    const volts = DBU_REF_VOLTS * 10 ** (dbu / 20);
    const watts = volts * volts / impedance;
    return 10 * Math.log10(watts / DBM_REF_WATTS);
  };

  const dbu = toDbu(value, from);
  const result = fromDbu(dbu, to);
  if (!Number.isFinite(result)) return { ok: false, reason: 'unrepresentable' };
  return {
    ok: true, reason: null,
    value: result,
    dbu,
    volts: DBU_REF_VOLTS * 10 ** (dbu / 20),
  };
}
