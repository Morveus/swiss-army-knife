/* Escalier droit et formule de Blondel.

   Le calcul tient en deux lignes, mais la difficulté n'est pas là : le nombre
   de marches est un entier, donc la hauteur de marche ne se choisit pas, elle
   se subit. Ce module énumère les répartitions possibles, les qualifie, et
   laisse l'appelant montrer pourquoi telle valeur est confortable et telle
   autre non.

   Toutes les longueurs sont en centimètres, les angles en degrés. Aucune
   récursion, aucune boucle non bornée : le nombre de marches examiné est
   borné par `MAX_STEPS`. */

/** La relation de Blondel : 2 h + g, en centimètres. */
export const BLONDEL_MIN = 60;
export const BLONDEL_MAX = 64;
export const BLONDEL_IDEAL = 63;

/** Le domaine de confort d'une hauteur de marche et d'un giron. */
export const RISE_IDEAL = 17.5;
export const RISE_COMFORT_MIN = 16;
export const RISE_COMFORT_MAX = 19;
export const GOING_COMFORT_MIN = 21;

/** Au-delà, ce n'est plus un escalier inconfortable, c'est une échelle. */
export const RISE_MAX = 22;
export const GOING_MIN = 15;
export const ANGLE_MAX = 45;

/** L'échappée réglementaire courante, en centimètres. */
export const HEADROOM_MIN = 190;

/** Bornes de saisie : au-delà, ce n'est plus un escalier. */
export const MAX_RISE_TOTAL = 2000;
export const MAX_RUN = 5000;
export const MAX_STEPS = 60;

/** Les trois verdicts, du meilleur au pire. */
export const GRADES = ['comfort', 'uncomfortable', 'impassable'];

const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/**
 * Qualifie une volée. `impassable` est réservé à ce qu'on ne monte pas
 * normalement : marche trop haute, giron trop court, pente d'échelle. Entre
 * les deux, `uncomfortable` — ça se monte, mais Blondel n'est pas respecté.
 */
export function grade({ rise, going, angle }) {
  if (!Number.isFinite(rise) || !Number.isFinite(going)) return 'impassable';
  if (rise > RISE_MAX || going < GOING_MIN || angle > ANGLE_MAX) return 'impassable';
  const b = 2 * rise + going;
  if (b >= BLONDEL_MIN && b <= BLONDEL_MAX
    && rise >= RISE_COMFORT_MIN && rise <= RISE_COMFORT_MAX
    && going >= GOING_COMFORT_MIN) return 'comfort';
  return 'uncomfortable';
}

/**
 * Une répartition en `steps` contremarches.
 *
 * Un escalier droit qui relie deux niveaux compte `steps` hauteurs et
 * `steps - 1` girons : la dernière marche est le plancher d'arrivée. Le recul
 * disponible, s'il est donné, impose donc le giron ; sinon c'est Blondel qui
 * le propose, à la valeur idéale de 63.
 */
function layout({ totalRise, steps, run, tremie, floorThickness }) {
  const rise = totalRise / steps;
  const treads = Math.max(1, steps - 1);
  const going = run !== null ? run / treads : BLONDEL_IDEAL - 2 * rise;
  const totalRun = going * treads;
  const angle = Math.atan2(rise, going) * 180 / Math.PI;
  const blondel = 2 * rise + going;
  const flight = Math.hypot(totalRise, totalRun);

  // Échappée : la trémie descend de `tremie` en horizontale depuis l'arrivée,
  // donc le nez de marche critique est `tremie / going` marches plus bas, et
  // le dessous du plancher est à `floorThickness` sous le niveau d'arrivée.
  const headroom = tremie !== null && going > 0
    ? (tremie / going) * rise - (floorThickness ?? 0)
    : null;
  // Sans trémie donnée, la question utile s'inverse : quelle trémie faut-il ?
  const tremieNeeded = rise > 0 ? going * (HEADROOM_MIN + (floorThickness ?? 0)) / rise : null;

  return {
    steps,
    treads,
    rise: round(rise),
    going: round(going),
    totalRun: round(totalRun),
    angle: round(angle, 1),
    blondel: round(blondel),
    flight: round(flight),
    headroom: headroom === null ? null : round(headroom),
    tremieNeeded: tremieNeeded === null ? null : round(tremieNeeded),
    deviation: round(Math.abs(blondel - BLONDEL_IDEAL)),
    riseDeviation: round(Math.abs(rise - RISE_IDEAL)),
    grade: grade({ rise, going, angle }),
  };
}

/**
 * Toutes les répartitions plausibles pour une hauteur donnée, classées : les
 * confortables d'abord, puis les inconfortables, puis les infranchissables,
 * et à qualité égale la plus proche de 63.
 *
 * `run` (le recul disponible) et `tremie` sont facultatifs et valent `null`
 * quand ils ne sont pas connus.
 */
export function stairSolutions({ totalRise, run = null, tremie = null, floorThickness = null }) {
  if (!Number.isFinite(totalRise) || totalRise <= 0 || totalRise > MAX_RISE_TOTAL) {
    return { ok: false, reason: 'rise', solutions: [], best: null };
  }
  if (run !== null && (!Number.isFinite(run) || run <= 0 || run > MAX_RUN)) {
    return { ok: false, reason: 'run', solutions: [], best: null };
  }
  if (tremie !== null && (!Number.isFinite(tremie) || tremie < 0 || tremie > MAX_RUN)) {
    return { ok: false, reason: 'tremie', solutions: [], best: null };
  }

  const solutions = [];
  for (let steps = 2; steps <= MAX_STEPS; steps++) {
    const rise = totalRise / steps;
    if (rise > RISE_MAX + 6) continue;          // encore trop haut, on continue
    if (rise < 10) break;                       // plus bas, ce ne sont plus des marches
    const l = layout({ totalRise, steps, run, tremie, floorThickness });
    if (l.going <= 0) continue;                 // Blondel propose un giron négatif
    solutions.push(l);
  }

  const rank = (s) => GRADES.indexOf(s.grade);
  // À qualité égale, la plus proche de 63 ; puis, comme le giron libre place
  // toutes les volées exactement sur 63, celle dont la marche est la plus
  // proche de la hauteur usuelle.
  solutions.sort((a, b) => rank(a) - rank(b)
    || a.deviation - b.deviation
    || a.riseDeviation - b.riseDeviation
    || a.steps - b.steps);
  return {
    ok: true,
    reason: null,
    solutions,
    best: solutions.length ? solutions[0] : null,
  };
}

/** La formule de Blondel écrite avec les nombres réellement employés. */
export function blondelFormula(s, fmt = (n) => String(n)) {
  return `2 × ${fmt(s.rise)} + ${fmt(s.going)} = ${fmt(round(2 * s.rise + s.going))} cm`;
}

/** La hauteur de marche, écrite pareil. */
export function riseFormula(totalRise, s, fmt = (n) => String(n)) {
  return `${fmt(totalRise)} ÷ ${s.steps} = ${fmt(s.rise)} cm`;
}
