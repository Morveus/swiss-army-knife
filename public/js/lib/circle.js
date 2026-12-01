/* Cercle et arc, résolus à partir de deux grandeurs quelconques.

   Le cas qui sert vraiment n'est pas « rayon et angle » : c'est retrouver le
   rayon d'un arc à partir de la corde et de la flèche, deux mesures qu'on
   prend au mètre ruban sur une pièce existante — en menuiserie courbe comme
   sur une CNC.

   Le principe de résolution est unique et couvre toutes les paires. Chaque
   grandeur s'écrit `r^d × f(θ)` : `d` vaut 1 pour une longueur, 2 pour une
   aire. Le rapport `X^(dY) / Y^(dX)` ne dépend donc plus du rayon, seulement
   de l'angle : on le résout en θ, puis le rayon tombe. La résolution est un
   balayage à pas fixe suivi d'une dichotomie — nombre d'itérations constant,
   jamais dicté par l'entrée, et toutes les racines sont rendues quand il y en
   a plusieurs plutôt qu'une choisie en douce. */

/** Les grandeurs que l'outil connaît. */
export const QUANTITIES = [
  'radius', 'diameter', 'circumference', 'angle',
  'arc', 'chord', 'sagitta', 'sectorArea', 'segmentArea',
];

/** Nombre de grandeurs à connaître pour que le cercle soit déterminé. */
export const NEEDED = 2;

const TAU = Math.PI * 2;
const EPS = 1e-12;

/** Chaque grandeur : sa dimension en rayon, et sa fonction de l'angle. */
const SHAPE = {
  radius: { dim: 1, f: () => 1 },
  diameter: { dim: 1, f: () => 2 },
  circumference: { dim: 1, f: () => TAU },
  arc: { dim: 1, f: (t) => t },
  chord: { dim: 1, f: (t) => 2 * Math.sin(t / 2) },
  sagitta: { dim: 1, f: (t) => 1 - Math.cos(t / 2) },
  sectorArea: { dim: 2, f: (t) => t / 2 },
  segmentArea: { dim: 2, f: (t) => (t - Math.sin(t)) / 2 },
};

/** Les grandeurs qui fixent le rayon à elles seules, sans connaître l'angle. */
const RADIUS_ONLY = ['radius', 'diameter', 'circumference'];

const degrees = (rad) => rad * 180 / Math.PI;
const radians = (deg) => deg * Math.PI / 180;

/** Toutes les grandeurs d'un cercle, une fois le rayon et l'angle connus. */
export function expand(r, theta) {
  const out = { radius: r, angleRad: theta, angle: degrees(theta) };
  for (const [key, { dim, f }] of Object.entries(SHAPE)) {
    if (key === 'radius') continue;
    out[key] = r ** dim * f(theta);
  }
  out.radius = r;
  out.area = Math.PI * r * r;
  out.apothem = r * Math.cos(theta / 2);
  return out;
}

/**
 * Résout `f(θ) = target` sur `[lo, hi]` par dichotomie. Le nombre
 * d'itérations est une constante : 80 pas ramènent l'intervalle sous le
 * dernier bit d'un double, quelle que soit l'entrée.
 */
function bisect(fn, lo, hi, target) {
  let a = lo; let b = hi;
  let fa = fn(a) - target;
  for (let i = 0; i < 80; i++) {
    const m = (a + b) / 2;
    const fm = fn(m) - target;
    if (fm === 0) return m;
    if ((fa < 0) === (fm < 0)) { a = m; fa = fm; } else { b = m; }
  }
  return (a + b) / 2;
}

/**
 * Résout le cercle à partir de deux grandeurs connues.
 *
 * `known` est un objet `{ nom: valeur }`. Un angle est donné en degrés.
 * Rend `{ ok, solutions }` : une solution est l'objet complet rendu par
 * `expand`, augmenté du rayon et de l'angle. Deux solutions sont possibles —
 * une même corde, par exemple, se lit d'un côté ou de l'autre du diamètre.
 */
export function solveCircle(known) {
  const entries = Object.entries(known || {})
    .filter(([k, v]) => QUANTITIES.includes(k) && typeof v === 'number' && Number.isFinite(v));
  if (entries.length < NEEDED) return { ok: false, reason: 'needTwo', solutions: [] };
  if (entries.length > NEEDED) return { ok: false, reason: 'tooMany', solutions: [] };
  for (const [, v] of entries) if (v <= 0) return { ok: false, reason: 'positive', solutions: [] };

  const map = new Map(entries);
  const keys = entries.map(([k]) => k);

  // Deux grandeurs qui ne fixent que le rayon ne disent rien de l'angle.
  if (keys.every((k) => RADIUS_ONLY.includes(k))) return { ok: false, reason: 'sameFamily', solutions: [] };

  // 1. L'angle est connu : le rayon se lit directement de l'autre grandeur.
  if (map.has('angle')) {
    const theta = radians(map.get('angle'));
    if (theta <= 0 || theta > TAU) return { ok: false, reason: 'angleRange', solutions: [] };
    const [key] = keys.filter((k) => k !== 'angle');
    const { dim, f } = SHAPE[key];
    const shape = f(theta);
    if (!Number.isFinite(shape) || Math.abs(shape) < EPS) return { ok: false, reason: 'degenerate', solutions: [] };
    const r = (map.get(key) / shape) ** (1 / dim);
    if (!Number.isFinite(r) || r <= 0) return { ok: false, reason: 'degenerate', solutions: [] };
    return { ok: true, reason: null, solutions: [expand(r, theta)] };
  }

  // 2. Le rayon est connu : l'angle se résout sur l'autre grandeur.
  const radiusKey = keys.find((k) => RADIUS_ONLY.includes(k));
  if (radiusKey) {
    const r = map.get(radiusKey) / SHAPE[radiusKey].f(0);
    const [key] = keys.filter((k) => k !== radiusKey);
    const { dim, f } = SHAPE[key];
    const target = map.get(key) / r ** dim;
    const found = rootsOf(f, target).map((t) => expand(r, t));
    // Une corde plus longue que le diamètre, par exemple : ça ne se dessine
    // pas, et l'outil le dit plutôt que de rendre une liste vide en silence.
    if (!found.length) return { ok: false, reason: 'noSolution', solutions: [] };
    return { ok: true, reason: null, solutions: found };
  }

  // 3. Ni rayon ni angle : le rapport sans dimension donne l'angle, puis le rayon.
  const [k1, k2] = keys;
  const s1 = SHAPE[k1]; const s2 = SHAPE[k2];
  const v1 = map.get(k1); const v2 = map.get(k2);
  const ratio = v1 ** s2.dim / v2 ** s1.dim;
  const shapeRatio = (t) => s1.f(t) ** s2.dim / s2.f(t) ** s1.dim;

  const solutions = [];
  for (const theta of rootsOf(shapeRatio, ratio)) {
    const shape = s1.f(theta);
    if (Math.abs(shape) < EPS) continue;
    const r = (v1 / shape) ** (1 / s1.dim);
    if (Number.isFinite(r) && r > 0) solutions.push(expand(r, theta));
  }
  if (!solutions.length) return { ok: false, reason: 'noSolution', solutions: [] };
  return { ok: true, reason: null, solutions };
}

/**
 * Toutes les racines de `f(θ) = target` sur `]0, 2π]`, trouvées par balayage
 * puis dichotomie. Le pas est fixe (2000 points) : le coût ne dépend pas de
 * l'entrée, et deux racines très proches sont signalées comme une seule
 * plutôt que manquées silencieusement.
 */
function rootsOf(f, target) {
  const steps = 2000;
  const lo = 1e-9;
  const out = [];
  let prevT = lo;
  let prevV = f(prevT) - target;
  for (let i = 1; i <= steps; i++) {
    const t = lo + (TAU - lo) * i / steps;
    const v = f(t) - target;
    if (v === 0) { out.push(t); prevT = t; prevV = v; continue; }
    if ((prevV < 0) !== (v < 0) && Number.isFinite(prevV) && Number.isFinite(v)) {
      out.push(bisect(f, prevT, t, target));
    }
    prevT = t; prevV = v;
  }
  // Deux racines à moins d'un millionième l'une de l'autre sont la même.
  const unique = [];
  for (const t of out.sort((a, b) => a - b)) {
    if (!unique.length || Math.abs(t - unique[unique.length - 1]) > 1e-6) unique.push(t);
  }
  return unique.filter((t) => t > 0 && t <= TAU + EPS);
}

/**
 * Le cas de menuiserie, en direct et en forme fermée : rayon d'un arc à partir
 * de la corde et de la flèche. `r = (c²/4 + f²) / (2 f)`.
 */
export function radiusFromChordSagitta(chord, sagitta) {
  if (![chord, sagitta].every((x) => typeof x === 'number' && Number.isFinite(x) && x > 0)) return null;
  const r = (chord * chord / 4 + sagitta * sagitta) / (2 * sagitta);
  if (!Number.isFinite(r) || r <= 0 || sagitta > 2 * r + EPS) return null;
  return r;
}

/** La formule correspondante, écrite avec les nombres employés. */
export function chordSagittaFormula(chord, sagitta, fmt = (n) => String(n)) {
  const r = radiusFromChordSagitta(chord, sagitta);
  if (r === null) return '';
  return `(${fmt(chord)}² ÷ 4 + ${fmt(sagitta)}²) ÷ (2 × ${fmt(sagitta)}) = ${fmt(r)}`;
}
