/* Testeur de manette : toute la logique, sans manette ni DOM.

   Un testeur de manette honnête tient dans une question : *est-ce que le stick
   dérive ?* Tout le reste (les boutons s'allument, les gâchettes montent) se
   voit à l'oeil nu et ne demande pas d'outil. La dérive, elle, se mesure, et
   c'est la mesure qui vit ici.

   Quatre décisions valent d'être écrites hors du navigateur, parce que ce sont
   les quatre endroits où un tel outil ment :

   - **La zone morte se mesure au repos, pas à l'arrivée.** Un stick relâché
     rend rarement (0, 0) : il rend un petit nuage. Le rayon de ce nuage, tenu
     trois secondes sans que la main y soit, est le chiffre qui dit s'il faut
     remplacer la manette. Une mesure prise pendant que le stick bouge encore
     est un chiffre inventé, d'où l'invalidation dès que le rayon dépasse
     `REST_MAX` : la fenêtre repart de zéro plutôt que d'absorber le geste.
   - **Deux tours ne se comptent pas en additionnant des angles signés.** Un
     aller-retour rendrait zéro alors que le bord a bien été parcouru. On
     accumule le chemin (la valeur absolue des écarts d'angle) et on exige en
     plus que les seize secteurs aient été visités : sans cela, une oscillation
     rapide au même endroit vaudrait « deux tours ».
   - **Le mapping standard est une convention, pas une garantie.** Une manette
     hors `standard` renvoie des axes dans un ordre arbitraire. Les noms
     (`a`, `l2`, `home`) ne valent donc que pour `mapping === 'standard'` ;
     partout ailleurs, l'index brut est la seule vérité, et c'est lui qui est
     affiché.
   - **Une croix directionnelle peut arriver par un axe.** Beaucoup de manettes
     n'exposent pas quatre boutons mais un « hat » encodé sur un seul axe, en
     huit marches de -1 à 1, la valeur de repos étant hors de cet intervalle.
     `hatDirection()` décode cette convention, ce qui évite d'afficher
     « axe 9 : 3.29 » et d'appeler ça un diagnostic.

   Rien n'est cru sur parole : ce qui vient de la Gamepad API ou du
   `localStorage` traverse un assainisseur avant d'entrer ici. */

/* --------------------------- Le mapping standard -------------------------- */

/** Les dix-sept boutons du mapping `standard`, dans l'ordre de l'API. */
export const STANDARD_BUTTONS = Object.freeze([
  'a', 'b', 'x', 'y', 'l1', 'r1', 'l2', 'r2', 'back', 'start',
  'l3', 'r3', 'up', 'down', 'left', 'right', 'home',
]);

/** Les quatre axes du mapping `standard`, dans l'ordre de l'API. */
export const STANDARD_AXES = Object.freeze(['lx', 'ly', 'rx', 'ry']);

/** Les deux gâchettes analogiques du mapping standard. */
export const TRIGGERS = Object.freeze([
  { key: 'l2', button: 6 },
  { key: 'r2', button: 7 },
]);

/** Les deux sticks : leurs axes, et le bouton du clic. */
export const STICKS = Object.freeze([
  { key: 'left', x: 0, y: 1, button: 10 },
  { key: 'right', x: 2, y: 3, button: 11 },
]);

/** La croix directionnelle du mapping standard, quand elle passe par des boutons. */
export const DPAD_BUTTONS = Object.freeze({ up: 12, down: 13, left: 14, right: 15 });

export const buttonName = (index) => STANDARD_BUTTONS[index] ?? null;
export const axisName = (index) => STANDARD_AXES[index] ?? null;

/**
 * Où poser chaque bouton sur la silhouette, en pourcentage de la boîte.
 *
 * La silhouette ne vaut que pour `mapping === 'standard'` : c'est la seule
 * disposition que la spécification promet. Ailleurs, l'outil montre une grille
 * d'index bruts, ce qui est moins joli et beaucoup plus honnête.
 */
export const BUTTON_LAYOUT = Object.freeze([
  { x: 78, y: 54 },   // 0  a
  { x: 85, y: 44 },   // 1  b
  { x: 71, y: 44 },   // 2  x
  { x: 78, y: 34 },   // 3  y
  { x: 20, y: 14 },   // 4  l1
  { x: 80, y: 14 },   // 5  r1
  { x: 20, y: 4 },    // 6  l2
  { x: 80, y: 4 },    // 7  r2
  { x: 42, y: 42 },   // 8  back
  { x: 58, y: 42 },   // 9  start
  { x: 22, y: 42 },   // 10 l3
  { x: 66, y: 66 },   // 11 r3
  { x: 34, y: 66 },   // 12 up
  { x: 34, y: 80 },   // 13 down
  { x: 27, y: 73 },   // 14 left
  { x: 41, y: 73 },   // 15 right
  { x: 50, y: 52 },   // 16 home
]);

/** La place d'un bouton sur la silhouette, ou `null` s'il n'y en a pas. */
export const buttonSpot = (index) => BUTTON_LAYOUT[index] ?? null;

/* -------------------------------- Outils --------------------------------- */

/** Un nombre, ou `null`. `NaN`, `Infinity` et les chaînes ne passent pas. */
export function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));

/** Arrondi à `digits` décimales, `null` si la valeur n'est pas un nombre. */
export function round(value, digits = 2) {
  const n = finite(value);
  if (n === null) return null;
  const f = 10 ** clamp(Math.trunc(digits), 0, 6);
  return Math.round(n * f) / f;
}

export const radius = (x, y) => Math.hypot(finite(x) ?? 0, finite(y) ?? 0);

/** Un rayon de course (0 à 1) en pourcentage lisible. */
export const percent = (value, digits = 1) => round((finite(value) ?? 0) * 100, digits);

/* --------------------------- Lire une manette ---------------------------- */

/** Longueur maximale retenue de la chaîne `id` : elle vient du pilote. */
export const ID_MAX = 200;

/** Nombre maximal d'axes et de boutons retenus : au-delà, c'est du bruit. */
export const CHANNEL_MAX = 64;

function readButton(raw) {
  if (typeof raw === 'number') {
    const value = clamp(finite(raw) ?? 0, 0, 1);
    return { pressed: value >= 0.5, touched: false, value };
  }
  const value = clamp(finite(raw?.value) ?? 0, 0, 1);
  return {
    pressed: raw?.pressed === true,
    touched: raw?.touched === true,
    value,
  };
}

/**
 * Ce que sait faire le moteur de vibration de cette manette, s'il existe.
 *
 * Deux navigateurs, deux formes : Chrome expose `effects`, Firefox un `type`.
 * L'absence pure et simple est le troisième cas, et le plus fréquent.
 */
export function vibrationSupport(raw) {
  const actuator = raw?.vibrationActuator;
  if (!actuator || typeof actuator.playEffect !== 'function') {
    return { available: false, effects: [] };
  }
  const list = Array.isArray(actuator.effects)
    ? actuator.effects.filter((x) => typeof x === 'string')
    : (typeof actuator.type === 'string' ? [actuator.type] : []);
  const effects = [...new Set(list)];
  return { available: true, effects: effects.length ? effects : ['dual-rumble'] };
}

/**
 * Un instantané assaini d'un objet `Gamepad`.
 *
 * L'objet rendu ne partage rien avec l'original : la Gamepad API rend des
 * instantanés qui, selon les navigateurs, sont recyclés d'une image à l'autre.
 */
export function readPad(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const index = Number.isInteger(raw.index) && raw.index >= 0 && raw.index < 1024 ? raw.index : 0;
  const buttons = (Array.isArray(raw.buttons) ? raw.buttons : []).slice(0, CHANNEL_MAX).map(readButton);
  const axes = (Array.isArray(raw.axes) ? raw.axes : []).slice(0, CHANNEL_MAX)
    .map((v) => finite(v) ?? 0);
  return {
    index,
    id: typeof raw.id === 'string' ? raw.id.slice(0, ID_MAX) : '',
    mapping: raw.mapping === 'standard' ? 'standard' : '',
    rawMapping: typeof raw.mapping === 'string' ? raw.mapping.slice(0, 32) : '',
    connected: raw.connected !== false,
    timestamp: finite(raw.timestamp) ?? 0,
    buttons,
    axes,
    vibration: vibrationSupport(raw),
  };
}

/** Les manettes réellement branchées, dans l'ordre des ports. */
export function readPads(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const pad = readPad(raw);
    if (pad && pad.connected) out.push(pad);
  }
  return out.sort((a, b) => a.index - b.index);
}

/** L'identité d'une manette pour les onglets : le port, puis son nom. */
export const padKey = (pad) => `${pad?.index ?? 0}:${pad?.id ?? ''}`;

/** Vrai si la position des axes est celle que le mapping standard promet. */
export const isStandard = (pad) => pad?.mapping === 'standard';

/* ------------------------ Lire un axe de croix (hat) ---------------------- */

/** Les huit marches d'un axe de croix directionnelle, de -1 à 1. */
export const HAT_STEPS = Object.freeze([
  'up', 'upRight', 'right', 'downRight', 'down', 'downLeft', 'left', 'upLeft',
]);

/**
 * Décode un axe qui porte une croix directionnelle plutôt qu'un stick.
 *
 * La convention est ancienne et répandue : huit directions réparties de -1
 * (haut) à 1 (haut-gauche) par pas de 2/7, et une valeur de repos placée hors
 * de l'intervalle (souvent 3.2857). Rend `null` quand la valeur ne tombe sur
 * aucune marche : c'est alors un vrai axe analogique, pas une croix.
 *
 * La tolérance est serrée (0.06 marche, soit 0.017 en valeur d'axe) parce
 * qu'un axe analogique traverse forcément le voisinage des marches : large,
 * elle ferait passer un stick pour une croix à chaque mouvement.
 */
export const HAT_TOLERANCE = 0.06;

export function hatDirection(value) {
  const v = finite(value);
  if (v === null || v < -1.02 || v > 1.02) return null;
  const step = (v + 1) * 3.5;
  const i = Math.round(step);
  if (Math.abs(step - i) > HAT_TOLERANCE) return null;
  return HAT_STEPS[i] ?? null;
}

/** Les quatre composantes cardinales d'une direction de croix. */
export function hatVector(direction) {
  const name = typeof direction === 'string' ? direction.toLowerCase() : '';
  return {
    up: name.includes('up'),
    down: name.includes('down'),
    left: name.includes('left'),
    right: name.includes('right'),
  };
}

/* ------------------------------- La trace -------------------------------- */

/** Durée de la trace affichée derrière un stick, en millisecondes. */
export const TRACE_MS = 4000;

/** Nombre maximal de points gardés : au-delà, la trace coûte plus qu'elle ne dit. */
export const TRACE_MAX = 480;

export const createTrace = (windowMs = TRACE_MS) => ({
  windowMs: clamp(finite(windowMs) ?? TRACE_MS, 200, 60000),
  points: [],
});

/** Ajoute un point et oublie ce qui est sorti de la fenêtre. */
export function pushTrace(trace, x, y, at) {
  if (!trace || !Array.isArray(trace.points)) return trace;
  const time = finite(at);
  if (time === null) return trace;
  trace.points.push({
    x: clamp(finite(x) ?? 0, -1.5, 1.5),
    y: clamp(finite(y) ?? 0, -1.5, 1.5),
    t: time,
  });
  const floor = time - trace.windowMs;
  let cut = 0;
  while (cut < trace.points.length && trace.points[cut].t < floor) cut += 1;
  if (cut) trace.points.splice(0, cut);
  if (trace.points.length > TRACE_MAX) trace.points.splice(0, trace.points.length - TRACE_MAX);
  return trace;
}

export const clearTrace = (trace) => { if (trace) trace.points = []; return trace; };

/** Le rayon du nuage tracé : ce que l'oeil voit, chiffré. */
export const traceRadius = (trace) => (trace?.points || [])
  .reduce((max, p) => Math.max(max, radius(p.x, p.y)), 0);

/* --------------------------- La zone morte -------------------------------- */

/** Durée d'immobilité exigée avant d'annoncer un rayon de repos. */
export const REST_MS = 3000;

/** Au-delà de ce rayon, on considère que la main est sur le stick. */
export const REST_MAX = 0.35;

/**
 * Les paliers de dérive, en pourcentage de course.
 *
 * Ils ne viennent d'aucune norme : ce sont des repères d'usage. Un stick neuf
 * tient sous 2 %, un stick fatigué se voit à partir de 5 %, et au-delà de
 * 12 % la dérive se ressent en jeu sans instrument.
 */
export const DRIFT_LEVELS = Object.freeze([
  { id: 'clean', max: 2 },
  { id: 'slight', max: 5 },
  { id: 'worn', max: 12 },
  { id: 'bad', max: Infinity },
]);

export function driftLevel(pct) {
  const value = finite(pct);
  if (value === null || value < 0) return null;
  return (DRIFT_LEVELS.find((level) => value <= level.max)
    || DRIFT_LEVELS[DRIFT_LEVELS.length - 1]).id;
}

export const createRest = () => ({ since: null, samples: 0, radius: 0, measured: null, stable: false });

/**
 * Alimente la mesure de repos d'un stick.
 *
 * Tant que le rayon reste sous `REST_MAX`, la fenêtre grandit et retient le
 * pire rayon vu. Dès qu'il le dépasse, la fenêtre est jetée : une mesure prise
 * pendant un geste ne vaut rien, et un chiffre faux est pire qu'un chiffre
 * absent.
 */
export function feedRest(rest, x, y, at) {
  if (!rest) return rest;
  const time = finite(at);
  if (time === null) return rest;
  const r = radius(x, y);
  if (r > REST_MAX) {
    rest.since = null;
    rest.samples = 0;
    rest.radius = 0;
    rest.stable = false;
    return rest;
  }
  if (rest.since === null || time < rest.since) { rest.since = time; rest.samples = 0; rest.radius = 0; }
  rest.samples += 1;
  rest.radius = Math.max(rest.radius, r);
  if (time - rest.since >= REST_MS) {
    rest.stable = true;
    rest.measured = rest.radius;
  }
  return rest;
}

export function resetRest(rest) {
  if (!rest) return rest;
  rest.since = null; rest.samples = 0; rest.radius = 0; rest.measured = null; rest.stable = false;
  return rest;
}

/** Avancement de la fenêtre de repos, de 0 à 1. */
export function restProgress(rest, at) {
  const time = finite(at);
  if (!rest || rest.since === null || time === null) return 0;
  return clamp((time - rest.since) / REST_MS, 0, 1);
}

/* ------------------------------ La course -------------------------------- */

/** Au-dessus de cette valeur absolue, on considère la butée atteinte. */
export const FULL_TRAVEL = 0.98;

export const createRange = (count = 0) => ({
  min: Array.from({ length: Math.max(0, Math.trunc(finite(count) ?? 0)) }, () => 0),
  max: Array.from({ length: Math.max(0, Math.trunc(finite(count) ?? 0)) }, () => 0),
});

export function feedRange(range, axes) {
  if (!range) return range;
  const list = Array.isArray(axes) ? axes : [];
  for (let i = 0; i < list.length; i += 1) {
    const v = finite(list[i]);
    if (v === null) continue;
    if (range.min[i] === undefined) { range.min[i] = 0; range.max[i] = 0; }
    range.min[i] = Math.min(range.min[i], v);
    range.max[i] = Math.max(range.max[i], v);
  }
  return range;
}

export function resetRange(range, count) {
  const fresh = createRange(count ?? (range?.min?.length || 0));
  if (!range) return fresh;
  range.min = fresh.min; range.max = fresh.max;
  return range;
}

/** Ce qu'on peut dire d'un axe une fois la manette promenée. */
export function rangeReport(range, index) {
  const min = finite(range?.min?.[index]);
  const max = finite(range?.max?.[index]);
  if (min === null || max === null) return null;
  return {
    min,
    max,
    span: max - min,
    hitsNegative: min <= -FULL_TRAVEL,
    hitsPositive: max >= FULL_TRAVEL,
    complete: min <= -FULL_TRAVEL && max >= FULL_TRAVEL,
  };
}

/* ------------------------------ Les tours -------------------------------- */

/** Tours complets demandés pour juger la course utile. */
export const SWEEP_TURNS = 2;

/** En deçà de ce rayon, le stick est trop près du centre pour donner un angle. */
export const SWEEP_MIN_R = 0.5;

/** Secteurs à visiter pour qu'un tour soit un tour, et non une oscillation. */
export const SWEEP_SECTORS = 16;

export const createSweep = () => ({ last: null, travel: 0, sectors: 0 });

/**
 * Accumule le chemin angulaire parcouru par un stick.
 *
 * Le chemin est pris en valeur absolue : un aller-retour compte pour deux
 * demi-tours, ce qui est bien ce que la main a fait. La couverture des
 * secteurs, elle, interdit qu'une oscillation sur place passe pour un tour.
 */
export function feedSweep(sweep, x, y) {
  if (!sweep) return sweep;
  const r = radius(x, y);
  if (r < SWEEP_MIN_R) { sweep.last = null; return sweep; }
  const angle = Math.atan2(finite(y) ?? 0, finite(x) ?? 0);
  if (sweep.last !== null) {
    let delta = angle - sweep.last;
    while (delta > Math.PI) delta -= 2 * Math.PI;
    while (delta < -Math.PI) delta += 2 * Math.PI;
    sweep.travel += Math.abs(delta);
  }
  sweep.last = angle;
  const sector = Math.floor(((angle + Math.PI) / (2 * Math.PI)) * SWEEP_SECTORS);
  sweep.sectors |= 1 << clamp(sector, 0, SWEEP_SECTORS - 1);
  return sweep;
}

export function resetSweep(sweep) {
  if (!sweep) return sweep;
  sweep.last = null; sweep.travel = 0; sweep.sectors = 0;
  return sweep;
}

export const sweepTurns = (sweep) => (finite(sweep?.travel) ?? 0) / (2 * Math.PI);

export function sweepCoverage(sweep) {
  const mask = finite(sweep?.sectors) ?? 0;
  let bits = 0;
  for (let i = 0; i < SWEEP_SECTORS; i += 1) if (mask & (1 << i)) bits += 1;
  return bits / SWEEP_SECTORS;
}

export const sweepProgress = (sweep) => Math.min(
  clamp(sweepTurns(sweep) / SWEEP_TURNS, 0, 1),
  sweepCoverage(sweep),
);

export const sweepDone = (sweep) => sweepTurns(sweep) >= SWEEP_TURNS && sweepCoverage(sweep) >= 1;

/* ----------------------------- Les gâchettes ------------------------------ */

export const createTrigger = () => ({ rest: null, max: 0, pressAt: null, wasPressed: false });

/**
 * Alimente la mesure d'une gâchette analogique.
 *
 * `pressAt` est la valeur lue à l'image où `pressed` est devenu vrai : c'est
 * une borne supérieure du seuil, pas le seuil exact, puisque rien ne garantit
 * qu'une image tombe pile dessus. L'interface le dit.
 */
export function feedTrigger(trigger, value, pressed) {
  if (!trigger) return trigger;
  const v = clamp(finite(value) ?? 0, 0, 1);
  trigger.rest = trigger.rest === null ? v : Math.min(trigger.rest, v);
  trigger.max = Math.max(trigger.max, v);
  const now = pressed === true;
  if (now && !trigger.wasPressed) {
    trigger.pressAt = trigger.pressAt === null ? v : Math.min(trigger.pressAt, v);
  }
  trigger.wasPressed = now;
  return trigger;
}

export function resetTrigger(trigger) {
  if (!trigger) return trigger;
  trigger.rest = null; trigger.max = 0; trigger.pressAt = null; trigger.wasPressed = false;
  return trigger;
}

/* ---------------------- Les boutons jamais pressés ------------------------ */

export const createSeen = (count = 0) => Array.from(
  { length: Math.max(0, Math.trunc(finite(count) ?? 0)) }, () => false,
);

export function feedSeen(seen, buttons) {
  if (!Array.isArray(seen)) return seen;
  const list = Array.isArray(buttons) ? buttons : [];
  for (let i = 0; i < list.length; i += 1) {
    if (i >= seen.length) seen[i] = false;
    if (list[i]?.pressed) seen[i] = true;
  }
  return seen;
}

export const neverPressed = (seen) => (Array.isArray(seen) ? seen : [])
  .map((hit, i) => (hit ? -1 : i)).filter((i) => i >= 0);

export const pressedCount = (seen) => (Array.isArray(seen) ? seen : []).filter(Boolean).length;

/* ------------------------------ La vibration ------------------------------ */

/** Durées de test proposées, en millisecondes. */
export const DURATIONS = Object.freeze([200, 500, 1000, 2000]);

export const DEFAULTS = Object.freeze({ strong: 0.8, weak: 0.4, duration: 500, trace: true });

/** Les paramètres d'un `playEffect()`, bornés quoi qu'on leur donne. */
export function effectParams(strong, weak, duration) {
  return {
    startDelay: 0,
    duration: clamp(Math.round(finite(duration) ?? DEFAULTS.duration), 50, 5000),
    strongMagnitude: clamp(finite(strong) ?? 0, 0, 1),
    weakMagnitude: clamp(finite(weak) ?? 0, 0, 1),
  };
}

/** L'effet à jouer, parmi ceux annoncés par le moteur. */
export function pickEffect(support) {
  const effects = Array.isArray(support?.effects) ? support.effects : [];
  if (effects.includes('dual-rumble')) return 'dual-rumble';
  return effects[0] || 'dual-rumble';
}

/* ------------------------------- Réglages -------------------------------- */

/** Assainit les réglages relus du `localStorage`, qui est modifiable à la main. */
export function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const duration = Math.round(finite(source.duration) ?? DEFAULTS.duration);
  return {
    strong: round(clamp(finite(source.strong) ?? DEFAULTS.strong, 0, 1), 2),
    weak: round(clamp(finite(source.weak) ?? DEFAULTS.weak, 0, 1), 2),
    duration: DURATIONS.includes(duration) ? duration : DEFAULTS.duration,
    trace: source.trace === undefined ? DEFAULTS.trace : Boolean(source.trace),
  };
}

/* ------------------------ L'état complet d'un stick ----------------------- */

/** L'état suivi pour un stick : trace, repos, tours. */
export const createStickState = () => ({
  trace: createTrace(),
  rest: createRest(),
  sweep: createSweep(),
});

export function feedStick(state, x, y, at) {
  if (!state) return state;
  pushTrace(state.trace, x, y, at);
  feedRest(state.rest, x, y, at);
  feedSweep(state.sweep, x, y);
  return state;
}

export function resetStick(state) {
  if (!state) return state;
  clearTrace(state.trace);
  resetRest(state.rest);
  resetSweep(state.sweep);
  return state;
}
