/* Ratios d'aspect et règles de trois de dimensions.

   Trois questions, une seule arithmétique. Quel est le rapport de deux
   dimensions, quelle est la quatrième valeur quand trois sont connues, et
   que faut-il rogner ou ajouter pour passer d'un rapport à un autre.

   Le module ne connaît ni le DOM ni les catalogues de traduction : il rend
   des nombres et des codes d'état, et c'est l'outil qui les met en mots.

   Tout ce qui entre ici vient d'un champ de saisie ou du `localStorage`,
   donc d'une source réputée hostile : chaque valeur est relue et bornée,
   aucun objet n'est recopié depuis l'entrée, et aucune boucle n'est laissée
   sans compteur de tours. */

/** Au-delà, ce n'est plus une dimension mais une faute de frappe. */
export const MAX_DIMENSION = 1e7;

/** Décimales retenues d'une dimension saisie : le dixième de pixel suffit. */
export const DECIMALS = 4;
const SCALE = 10 ** DECIMALS;

/** Dénominateur maximal du rapport « lisible » : au-delà, 16:9 devient du bruit. */
export const MAX_DENOMINATOR = 1000;

/** Tolérance relative de reconnaissance d'un préréglage (0,5 %). */
export const PRESET_TOLERANCE = 0.005;

/* Les rapports qu'on retape tous les jours. `w`/`h` sont entiers — le 1,85:1
   du cinéma s'écrit 37:20, le 21:9 s'écrit 64:27 — et `label` porte l'écriture
   sous laquelle le métier les nomme, qui n'est pas toujours la fraction. */
export const PRESETS = Object.freeze([
  { id: '1-1', w: 1, h: 1, label: '1:1' },
  { id: '5-4', w: 5, h: 4, label: '5:4' },
  { id: '4-3', w: 4, h: 3, label: '4:3' },
  { id: '3-2', w: 3, h: 2, label: '3:2' },
  { id: '16-10', w: 16, h: 10, label: '16:10' },
  { id: '16-9', w: 16, h: 9, label: '16:9' },
  { id: '185-100', w: 37, h: 20, label: '1.85:1' },
  { id: '2-1', w: 2, h: 1, label: '2:1' },
  { id: '21-9', w: 64, h: 27, label: '21:9' },
  { id: '239-100', w: 239, h: 100, label: '2.39:1' },
  { id: '4-5', w: 4, h: 5, label: '4:5' },
  { id: '3-4', w: 3, h: 4, label: '3:4' },
  { id: '9-16', w: 9, h: 16, label: '9:16' },
].map(Object.freeze));

/** Le préréglage d'identifiant donné, ou `null` — jamais une recherche par clé. */
export const presetById = (id) => PRESETS.find((p) => p.id === id) || null;

/**
 * Lit une dimension saisie : décimale positive, séparateurs de milliers
 * tolérés, virgule décimale acceptée.
 * Rend `null` plutôt que `NaN` — un appelant qui oublie de tester tombe
 * alors sur une erreur franche et non sur un calcul silencieusement faux.
 */
export function parseDimension(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 && value <= MAX_DIMENSION ? value : null;
  }
  if (typeof value !== 'string') return null;
  if (value.length > 24) return null;                        // borne d'entrée
  const cleaned = value.trim().replace(/[\s  '_]/g, '').replace(',', '.');
  if (!/^\d{1,9}(\.\d{1,6})?$/.test(cleaned)) return null;   // ni signe, ni exposant, ni 0x
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0 || n > MAX_DIMENSION) return null;
  return n;
}

/** Plus grand diviseur commun, par restes successifs : au plus 64 tours. */
export function gcd(a, b) {
  let x = Math.abs(Math.round(Number(a)));
  let y = Math.abs(Math.round(Number(b)));
  if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
  for (let i = 0; i < 64 && y !== 0; i += 1) {
    const r = x % y;
    x = y;
    y = r;
  }
  return x;
}

/**
 * Rapport exact de deux dimensions, sous forme d'entiers premiers entre eux.
 * Les décimales sont d'abord ramenées à l'entier (quatre chiffres au plus),
 * ce qui rend 1920×1080 → 16:9 et 1,5×1 → 3:2, mais aussi 0,3333×1 →
 * 3333:10000 : c'est exact, et c'est pour cela que `simpleRatio` existe.
 */
export function exactRatio(w, h) {
  const a = Math.round(Number(w) * SCALE);
  const b = Math.round(Number(h) * SCALE);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return null;
  const d = gcd(a, b) || 1;
  return { w: a / d, h: b / d };
}

/**
 * La fraction la plus simple qui approche une valeur, par développement en
 * fraction continue : convergence logarithmique, donc 32 tours suffisent et
 * la boucle est bornée pour de bon.
 */
export function approximateRatio(value, maxDenominator = MAX_DENOMINATOR) {
  const v = Number(value);
  const cap = Math.min(Math.max(Math.round(Number(maxDenominator) || 0), 1), 1e6);
  if (!Number.isFinite(v) || v <= 0) return null;

  let numPrev = 0; let num = 1;
  let denPrev = 1; let den = 0;
  let x = v;
  for (let i = 0; i < 32; i += 1) {
    const a = Math.floor(x);
    const n = a * num + numPrev;
    const d = a * den + denPrev;
    if (d > cap || !Number.isFinite(n)) break;
    numPrev = num; num = n;
    denPrev = den; den = d;
    const frac = x - a;
    if (frac < 1e-12) break;
    x = 1 / frac;
  }
  if (den <= 0 || num <= 0) return null;
  const d = gcd(num, den) || 1;
  return { w: num / d, h: den / d };
}

/** Le rapport « lisible » : exact s'il est déjà court, approché sinon. */
export function simpleRatio(w, h) {
  const exact = exactRatio(w, h);
  if (!exact) return null;
  if (exact.h <= MAX_DENOMINATOR && exact.w <= MAX_DENOMINATOR) return { ...exact, approximate: false };
  const approx = approximateRatio(exact.w / exact.h);
  if (!approx) return { ...exact, approximate: false };
  return { ...approx, approximate: true };
}

/** Le préréglage qui correspond au rapport, à `PRESET_TOLERANCE` près. */
export function matchPreset(w, h, tolerance = PRESET_TOLERANCE) {
  const a = Number(w); const b = Number(h);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return null;
  const value = a / b;
  const tol = Number.isFinite(Number(tolerance)) ? Math.abs(Number(tolerance)) : PRESET_TOLERANCE;
  let best = null;
  for (const p of PRESETS) {
    const delta = Math.abs(value - p.w / p.h) / (p.w / p.h);
    if (delta <= tol && (best === null || delta < best.delta)) best = { preset: p, delta };
  }
  return best ? best.preset : null;
}

/**
 * Tout ce qu'on sait d'un couple de dimensions.
 *
 * `status` vaut `invalid` (au moins une dimension inexploitable) ou `ok`.
 * `simple` porte le rapport court, `exact` le rapport entier sans perte,
 * `decimal` la valeur `w/h`, `preset` le préréglage reconnu s'il y en a un,
 * et `orientation` `landscape`, `portrait` ou `square`.
 */
export function describeRatio(w, h) {
  const width = parseDimension(w);
  const height = parseDimension(h);
  if (width === null || height === null) return { status: 'invalid' };
  const exact = exactRatio(width, height);
  if (!exact) return { status: 'invalid' };
  const decimal = width / height;
  return {
    status: 'ok',
    width,
    height,
    decimal,
    exact,
    simple: simpleRatio(width, height),
    preset: matchPreset(width, height),
    orientation: Math.abs(decimal - 1) < 1e-9 ? 'square' : decimal > 1 ? 'landscape' : 'portrait',
    megapixels: (width * height) / 1e6,
  };
}

/**
 * La règle de trois : `w1/h1 = w2/h2`, une seule des quatre valeurs manquante.
 *
 * `status` vaut `ok` (`value` porte la valeur trouvée et `missing` son nom),
 * `complete` (rien ne manque), `underdetermined` (deux valeurs ou plus
 * manquent) ou `invalid` (une valeur présente n'en est pas une, ou le
 * résultat sortirait des bornes).
 *
 * Les quatre champs sont lus explicitement : rien n'est recopié depuis
 * l'objet reçu, donc un `__proto__` glissé dedans ne va nulle part.
 */
export function solveFourth({ w1, h1, w2, h2 } = {}) {
  const raw = { w1, h1, w2, h2 };
  const parsed = { w1: null, h1: null, w2: null, h2: null };
  const missing = [];
  for (const key of ['w1', 'h1', 'w2', 'h2']) {
    const value = raw[key];
    const empty = value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
    if (empty) { missing.push(key); continue; }
    const n = parseDimension(value);
    if (n === null) return { status: 'invalid', missing: key };
    parsed[key] = n;
  }

  if (missing.length === 0) return { status: 'complete', ...parsed };
  if (missing.length > 1) return { status: 'underdetermined', missing };

  const key = missing[0];
  const ratio = (key === 'w2' || key === 'h2')
    ? parsed.w1 / parsed.h1
    : parsed.w2 / parsed.h2;

  let value;
  if (key === 'w1') value = parsed.h1 * ratio;
  else if (key === 'h1') value = parsed.w1 / ratio;
  else if (key === 'w2') value = parsed.h2 * ratio;
  else value = parsed.w2 / ratio;

  if (!Number.isFinite(value) || value <= 0 || value > MAX_DIMENSION) return { status: 'invalid', missing: key };
  return { status: 'ok', missing: key, ...parsed, [key]: value, value };
}

/**
 * Passer d'un rapport à un autre, sans déformer l'image.
 *
 * `crop` est le plus grand rectangle du rapport visé contenu dans la source :
 * ce qu'il faut rogner. `pad` est le plus petit qui la contient : ce qu'il
 * faut ajouter en bandes. Les décalages sont ceux d'un cadrage centré.
 *
 * `status` vaut `invalid` ou `ok`.
 */
export function convertRatio(srcW, srcH, ratioW, ratioH) {
  const w = parseDimension(srcW);
  const h = parseDimension(srcH);
  const rw = Number(ratioW);
  const rh = Number(ratioH);
  if (w === null || h === null) return { status: 'invalid' };
  if (!Number.isFinite(rw) || !Number.isFinite(rh) || rw <= 0 || rh <= 0) return { status: 'invalid' };

  const target = rw / rh;
  const source = w / h;
  const same = Math.abs(source - target) < 1e-12;
  const wider = source > target;

  const crop = wider ? { w: h * target, h } : { w, h: w / target };
  const pad = wider ? { w, h: w / target } : { w: h * target, h };

  crop.x = (w - crop.w) / 2;
  crop.y = (h - crop.h) / 2;
  pad.x = (pad.w - w) / 2;
  pad.y = (pad.h - h) / 2;

  const area = w * h;
  return {
    status: 'ok',
    source: { w, h, decimal: source },
    target: { w: rw, h: rh, decimal: target },
    crop: { ...crop, lost: area > 0 ? 1 - (crop.w * crop.h) / area : 0 },
    pad: { ...pad, added: area > 0 ? (pad.w * pad.h) / area - 1 : 0 },
    // De quel côté tombent les bandes ajoutées — et « aucune » quand les
    // deux rapports coïncident déjà.
    bars: same ? 'none' : wider ? 'topBottom' : 'sides',
  };
}

/**
 * Redimensionner sous contrainte : une largeur, une hauteur, un facteur ou
 * le plus grand côté, le rapport étant conservé.
 *
 * `status` vaut `ok` ou `invalid`.
 */
export function resize(srcW, srcH, { mode, value } = {}) {
  const w = parseDimension(srcW);
  const h = parseDimension(srcH);
  if (w === null || h === null) return { status: 'invalid' };

  const n = typeof value === 'number'
    ? (Number.isFinite(value) && value > 0 && value <= MAX_DIMENSION ? value : null)
    : parseDimension(value);
  if (n === null) return { status: 'invalid' };

  let out;
  if (mode === 'width') out = { w: n, h: (n * h) / w };
  else if (mode === 'height') out = { w: (n * w) / h, h: n };
  else if (mode === 'scale') out = { w: w * n, h: h * n };
  else if (mode === 'longest') out = w >= h ? { w: n, h: (n * h) / w } : { w: (n * w) / h, h: n };
  else return { status: 'invalid' };

  if (!Number.isFinite(out.w) || !Number.isFinite(out.h)) return { status: 'invalid' };
  if (out.w <= 0 || out.h <= 0 || out.w > MAX_DIMENSION || out.h > MAX_DIMENSION) return { status: 'invalid' };
  return { status: 'ok', w: out.w, h: out.h, scale: out.w / w };
}

/** Écriture usuelle d'un rapport : « 16:9 ». */
export const formatRatio = (ratio) =>
  (ratio && Number.isFinite(ratio.w) && Number.isFinite(ratio.h) ? `${ratio.w}:${ratio.h}` : '');

/** Un nombre arrondi au pas voulu, sans notation exponentielle parasite. */
export function roundTo(value, decimals = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const d = Math.min(Math.max(Math.round(Number(decimals) || 0), 0), 10);
  const f = 10 ** d;
  return Math.round(n * f) / f;
}
