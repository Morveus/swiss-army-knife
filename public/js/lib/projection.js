/* Vidéoprojection : dimensionner une installation sans rien mesurer deux fois.

   Trois questions, une seule géométrie. Quelle image donne le recul dont je
   dispose ; quel recul demande l'image que je vise ; quel rapport de
   projection dois-je aller chercher chez un constructeur pour tenir les deux.
   S'y ajoutent ce qui décide vraiment d'une installation : la hauteur du bord
   haut et du bord bas de l'image, la finesse de la trame à l'écran, et la
   luminance qu'on obtiendra une fois la toile éclairée.

   Le module ne connaît ni le DOM ni les catalogues de traduction : il rend des
   nombres et des codes d'état, et c'est l'outil qui les met en mots. Il ne
   connaît pas non plus de vidéoprojecteur : aucune base de matériel ici, tout
   se saisit à la main.

   Hypothèse assumée, et rappelée par l'outil : projection frontale, axe de
   l'objectif perpendiculaire à la toile. Aucune correction trapézoïdale,
   aucune géométrie hors axe.

   Tout ce qui entre ici vient d'un champ de saisie ou du `localStorage`, donc
   d'une source réputée hostile : chaque valeur est relue et bornée, aucun
   objet n'est recopié depuis l'entrée, et aucune boucle n'est laissée sans
   compteur de tours. */

/** Au-delà, ce n'est plus une longueur mais une faute de frappe (1 km). */
export const MAX_LENGTH_CM = 1e5;

/** Rapport de projection : en deçà d'un ultra-courte focale, au-delà d'un long tube. */
export const MIN_THROW = 0.1;
export const MAX_THROW = 20;

/** Bornes des autres saisies. */
export const MAX_LUMENS = 1e6;
export const MAX_GAIN = 10;
export const MAX_SHIFT = 300;      // en % de la hauteur d'image, signé

export const CM_PER_INCH = 2.54;

/** Longueur d'une chaîne de saisie acceptée : au-delà, on ne lit même pas. */
const MAX_INPUT_CHARS = 24;

/* Les formats d'image qu'on rencontre dans un salon. `w`/`h` sont entiers :
   le 2,35:1 s'écrit 47:20, le 2,40:1 s'écrit 12:5. */
export const ASPECTS = Object.freeze([
  { id: '16-9', w: 16, h: 9 },
  { id: '16-10', w: 16, h: 10 },
  { id: '4-3', w: 4, h: 3 },
  { id: '235-100', w: 47, h: 20 },
  { id: '240-100', w: 12, h: 5 },
].map(Object.freeze));

/** Résolutions natives retenues : celles qui se vendent, pas celles qui existent. */
export const RESOLUTIONS = Object.freeze([
  { id: '1080p', w: 1920, h: 1080 },
  { id: '4k', w: 3840, h: 2160 },
].map(Object.freeze));

/* Diagonales de toiles du commerce, en pouces. Ce n'est pas un résultat de
   calcul : c'est ce qu'on trouve en rayon, pour convertir un chiffre exact en
   référence commandable. */
export const STANDARD_DIAGONALS = Object.freeze([
  50, 55, 60, 65, 70, 75, 80, 84, 90, 92, 95, 100, 106, 110,
  120, 133, 150, 165, 180, 200, 220, 240, 300,
]);

/* Une valeur moyenne par défaut pour chaque champ : l'outil ne présente jamais
   un champ vide. Un salon ordinaire, un projecteur de salon ordinaire. */
export const DEFAULTS = Object.freeze({
  mode: 'distance',
  distanceM: '3,2',
  diagonalIn: '100',
  throwMin: '1,2',
  throwMax: '1,6',
  aspect: '16-9',
  customW: '16',
  customH: '9',
  shiftPct: '8',
  lensHeightCm: '100',
  resolution: '4k',
  lumens: '2500',
  gain: '1,0',
});

/** Écart relatif en deçà duquel un rapport est tenu pour atteignable. */
export const REACH_TOLERANCE = 1e-3;

/** Les trois modes de calcul, sur les mêmes entrées. */
export const MODES = Object.freeze(['distance', 'diagonal', 'ratio']);

/**
 * Lit un nombre saisi : décimale, séparateurs de milliers tolérés, virgule
 * décimale acceptée, signe optionnel quand `signed` est vrai.
 * Rend `null` plutôt que `NaN` — un appelant qui oublie de tester tombe alors
 * sur une erreur franche et non sur un calcul silencieusement faux.
 */
export function parseNumber(value, { min = 0, max = MAX_LENGTH_CM, signed = false } = {}) {
  let n;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string') {
    if (value.length > MAX_INPUT_CHARS) return null;
    const cleaned = value.trim().replace(/[\s  '_]/g, '').replace(',', '.');
    // Ni exposant, ni 0x, ni « Infinity » : une saisie humaine, rien d'autre.
    const pattern = signed ? /^[+-]?\d{1,9}(\.\d{1,6})?$/ : /^\+?\d{1,9}(\.\d{1,6})?$/;
    if (!pattern.test(cleaned)) return null;
    n = Number(cleaned);
  } else return null;

  if (!Number.isFinite(n)) return null;
  if (!signed && n < 0) return null;
  if (n < min || n > max) return null;
  return n;
}

/** Une plage rendue dans l'ordre : une plage de zoom inversée se réordonne. */
export function normalizeRange(a, b) {
  const x = Number(a);
  const y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const swapped = x > y;
  return { min: swapped ? y : x, max: swapped ? x : y, swapped, single: x === y };
}

/** Le format d'identifiant donné, ou `null` — jamais une recherche par clé. */
export const aspectById = (id) => ASPECTS.find((a) => a.id === id) || null;
export const resolutionById = (id) => RESOLUTIONS.find((r) => r.id === id) || null;

/**
 * Le format d'image retenu : un préréglage connu, ou le format libre saisi.
 * Un format libre absurde (zéro, négatif, 500:1) est refusé, pas corrigé en
 * douce : mieux vaut un message qu'un schéma faux.
 */
export function resolveAspect(id, customW, customH) {
  if (id !== 'custom') {
    const preset = aspectById(id);
    if (!preset) return null;
    return { id: preset.id, w: preset.w, h: preset.h, decimal: preset.w / preset.h };
  }
  const w = parseNumber(customW, { min: 0, max: 1e4 });
  const h = parseNumber(customH, { min: 0, max: 1e4 });
  if (w === null || h === null || w <= 0 || h <= 0) return null;
  const decimal = w / h;
  if (!Number.isFinite(decimal) || decimal < 0.1 || decimal > 20) return null;
  return { id: 'custom', w, h, decimal };
}

/** Les trois dimensions d'une image, à partir de sa largeur (en cm). */
export function imageFromWidth(widthCm, aspect) {
  const w = Number(widthCm);
  if (!Number.isFinite(w) || w <= 0 || !aspect || !(aspect.decimal > 0)) return null;
  const h = w / aspect.decimal;
  const diag = Math.hypot(w, h);
  if (!Number.isFinite(h) || !Number.isFinite(diag)) return null;
  return { w, h, diag };
}

/** Les trois dimensions d'une image, à partir de sa diagonale (en cm). */
export function imageFromDiagonal(diagCm, aspect) {
  const d = Number(diagCm);
  if (!Number.isFinite(d) || d <= 0 || !aspect || !(aspect.decimal > 0)) return null;
  // w = d × r / √(r² + 1), avec r le rapport largeur/hauteur.
  const r = aspect.decimal;
  const w = (d * r) / Math.hypot(r, 1);
  return imageFromWidth(w, aspect);
}

/** La même longueur dans les trois unités que l'outil affiche toujours. */
export function lengths(cm) {
  const n = Number(cm);
  if (!Number.isFinite(n)) return null;
  return { cm: n, m: n / 100, inch: n / CM_PER_INCH };
}

/** Rapport de projection : distance ÷ largeur d'image, dans la même unité. */
export function throwRatioOf(distanceCm, widthCm) {
  const d = Number(distanceCm);
  const w = Number(widthCm);
  if (!Number.isFinite(d) || !Number.isFinite(w) || d <= 0 || w <= 0) return null;
  const r = d / w;
  return Number.isFinite(r) ? r : null;
}

/**
 * Où tombe l'image sur le mur.
 *
 * Convention, celle que l'outil affiche : le décalage vertical est compté en
 * pourcentage de la hauteur d'image, du centre de l'objectif vers le centre de
 * l'image. 0 % centre l'image sur l'axe, 50 % pose le bord bas à la hauteur de
 * l'objectif, et une valeur négative fait descendre l'image (montage plafond).
 *
 *   centre = hauteur objectif + décalage × hauteur d'image
 *   bord bas = centre − hauteur / 2      bord haut = centre + hauteur / 2
 */
export function verticalGeometry({ imageHeightCm, lensHeightCm, shiftPercent } = {}) {
  const height = Number(imageHeightCm);
  const lens = Number(lensHeightCm);
  const shift = Number(shiftPercent);
  if (!Number.isFinite(height) || height <= 0) return null;
  if (!Number.isFinite(lens) || !Number.isFinite(shift)) return null;
  const offset = (shift / 100) * height;
  const center = lens + offset;
  const bottom = center - height / 2;
  const top = center + height / 2;
  return { center, bottom, top, offset, belowFloor: bottom < 0 };
}

/**
 * Finesse de la trame à l'écran.
 *
 * `ppi` est le nombre de pixels par pouce d'image, `pitchMm` le pas entre deux
 * pixels. `minDistanceCm` est le recul en deçà duquel un œil de 10/10 sépare
 * deux pixels : un pixel qui sous-tend une minute d'arc, soit un pas multiplié
 * par 3438 (l'inverse de la tangente d'une minute d'arc).
 */
export const ARCMIN_FACTOR = 3438;

export function pixelDensity(image, resolution) {
  if (!image || !resolution) return null;
  const w = Number(image.w);
  const px = Number(resolution.w);
  if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(px) || px <= 0) return null;
  const pitchCm = w / px;
  const ppi = CM_PER_INCH / pitchCm;
  return {
    ppi,
    pitchMm: pitchCm * 10,
    minDistanceCm: pitchCm * ARCMIN_FACTOR,
    pixels: { w: px, h: Number(resolution.h) || 0 },
  };
}

/* Repères de luminance, en cd/m². 48 cd/m² est la référence des salles de
   cinéma (14 fL) ; en dessous de 34 l'image est sombre, au-delà de 240 elle
   fatigue en salle noire mais tient une pièce éclairée. */
export const LUMINANCE_STEPS = Object.freeze([34, 103, 240]);
export const FL_PER_NIT = 1 / 3.426;

/**
 * Luminance approximative de la toile.
 *
 *   éclairement = lumens ÷ surface (lux)
 *   luminance = éclairement × gain ÷ π (cd/m²)
 *
 * Approximation assumée : toile lambertienne, éclairement uniforme, aucune
 * lumière parasite. C'est un ordre de grandeur, pas une mesure.
 */
export function screenLuminance({ lumens, gain, image } = {}) {
  const lm = Number(lumens);
  const g = Number(gain);
  if (!image || !Number.isFinite(lm) || lm <= 0 || !Number.isFinite(g) || g <= 0) return null;
  const areaM2 = (Number(image.w) / 100) * (Number(image.h) / 100);
  if (!Number.isFinite(areaM2) || areaM2 <= 0) return null;
  const lux = lm / areaM2;
  const nits = (lux * g) / Math.PI;
  if (!Number.isFinite(nits)) return null;
  const [dim, dark, lit] = LUMINANCE_STEPS;
  const level = nits < dim ? 'dim' : nits < dark ? 'darkRoom' : nits < lit ? 'litRoom' : 'bright';
  return { areaM2, lux, nits, footLamberts: nits * FL_PER_NIT, level };
}

/**
 * La diagonale de toile du commerce la plus proche. Repère d'achat, jamais un
 * résultat de calcul : `delta` dit de combien on s'en écarte.
 */
export function nearestStandardDiagonal(inches) {
  const v = Number(inches);
  if (!Number.isFinite(v) || v <= 0) return null;
  let best = null;
  for (const d of STANDARD_DIAGONALS) {
    const delta = Math.abs(d - v);
    if (best === null || delta < best.delta) best = { inches: d, delta };
  }
  if (!best) return null;
  return { inches: best.inches, delta: best.inches - v, relative: (best.inches - v) / v };
}

/* ------------------------------ Les trois modes ----------------------------- */

/**
 * Distance → image. Le recul et la plage de rapports donnent une plage de
 * tailles : le rapport le plus court fait la plus grande image.
 *
 * `status` vaut `ok` ou `invalid` (avec `reason`).
 */
export function imageFromDistance(distanceCm, range, aspect) {
  const d = Number(distanceCm);
  if (!Number.isFinite(d) || d <= 0) return { status: 'invalid', reason: 'distance' };
  if (!range || !(range.min > 0)) return { status: 'invalid', reason: 'throw' };
  if (!aspect) return { status: 'invalid', reason: 'aspect' };
  const large = imageFromWidth(d / range.min, aspect);
  const small = imageFromWidth(d / range.max, aspect);
  if (!large || !small) return { status: 'invalid', reason: 'aspect' };
  return { status: 'ok', small, large, single: range.single };
}

/**
 * Image → distance. La diagonale visée et la plage de rapports donnent un
 * recul minimal et un recul maximal : l'amplitude du zoom, pas un point.
 */
export function distanceFromImage(diagonalCm, range, aspect) {
  const d = Number(diagonalCm);
  if (!Number.isFinite(d) || d <= 0) return { status: 'invalid', reason: 'diagonal' };
  if (!range || !(range.min > 0)) return { status: 'invalid', reason: 'throw' };
  const image = imageFromDiagonal(d, aspect);
  if (!image) return { status: 'invalid', reason: 'aspect' };
  return {
    status: 'ok',
    image,
    min: image.w * range.min,
    max: image.w * range.max,
    single: range.single,
  };
}

/** Distance + image → le rapport de projection qu'il faut aller chercher. */
export function throwFromDistanceAndImage(distanceCm, diagonalCm, aspect) {
  const d = Number(distanceCm);
  if (!Number.isFinite(d) || d <= 0) return { status: 'invalid', reason: 'distance' };
  const image = imageFromDiagonal(diagonalCm, aspect);
  if (!image) return { status: 'invalid', reason: 'diagonal' };
  const ratio = throwRatioOf(d, image.w);
  if (ratio === null) return { status: 'invalid', reason: 'distance' };
  return { status: 'ok', image, ratio };
}

/**
 * Tout ce qu'on sait d'une installation, à partir des champs de saisie bruts.
 *
 * Les champs sont lus explicitement : rien n'est recopié depuis l'objet reçu,
 * donc un `__proto__` glissé dedans ne va nulle part.
 *
 * `status` vaut `ok` ou `invalid`, et `reason` nomme alors le champ fautif.
 * `image` est l'image de référence sur laquelle portent la géométrie, la
 * densité et la luminance ; en mode « distance → image » c'est la plus grande
 * des deux, et `bounded` le signale.
 */
export function compute(input = {}) {
  const mode = MODES.includes(input.mode) ? input.mode : 'distance';

  const throwA = parseNumber(input.throwMin, { min: MIN_THROW, max: MAX_THROW });
  const throwB = parseNumber(input.throwMax, { min: MIN_THROW, max: MAX_THROW });
  const aspect = resolveAspect(input.aspect, input.customW, input.customH);
  const shift = parseNumber(input.shiftPct, { min: -MAX_SHIFT, max: MAX_SHIFT, signed: true });
  const lensHeight = parseNumber(input.lensHeightCm, { min: 0, max: MAX_LENGTH_CM });
  const resolution = resolutionById(input.resolution);
  const lumens = parseNumber(input.lumens, { min: 1, max: MAX_LUMENS });
  const gain = parseNumber(input.gain, { min: 0.05, max: MAX_GAIN });

  if (!aspect) return { status: 'invalid', mode, reason: 'aspect' };

  const distanceM = parseNumber(input.distanceM, { min: 0, max: MAX_LENGTH_CM / 100 });
  const diagonalIn = parseNumber(input.diagonalIn, { min: 0, max: MAX_LENGTH_CM / CM_PER_INCH });
  const distanceCm = distanceM === null ? null : distanceM * 100;
  const diagonalCm = diagonalIn === null ? null : diagonalIn * CM_PER_INCH;

  const out = { status: 'ok', mode, aspect, shift, lensHeight, resolution, lumens, gain };

  if (mode === 'ratio') {
    if (distanceCm === null || distanceCm <= 0) return { status: 'invalid', mode, reason: 'distance' };
    if (diagonalCm === null || diagonalCm <= 0) return { status: 'invalid', mode, reason: 'diagonal' };
    const r = throwFromDistanceAndImage(distanceCm, diagonalCm, aspect);
    if (r.status !== 'ok') return { status: 'invalid', mode, reason: r.reason };
    out.distance = { min: distanceCm, max: distanceCm, single: true };
    out.image = r.image;
    out.bounded = false;
    out.ratio = { min: r.ratio, max: r.ratio, single: true };
    // La plage saisie n'entre pas dans le calcul, mais elle dit si le
    // projecteur qu'on a sous la main sait déjà le faire.
    if (throwA !== null && throwB !== null) {
      const range = normalizeRange(throwA, throwB);
      out.range = range;
      // Tolérance d'un millième : un rapport calculé qui tombe à 1,5000002
      // d'une borne à 1,5 est atteignable, et un constructeur n'annonce de
      // toute façon pas mieux que deux décimales.
      const tol = REACH_TOLERANCE;
      out.reachable = r.ratio >= range.min * (1 - tol) && r.ratio <= range.max * (1 + tol);
    }
    return finish(out);
  }

  if (throwA === null || throwB === null) return { status: 'invalid', mode, reason: 'throw' };
  const range = normalizeRange(throwA, throwB);
  if (!range || range.min <= 0) return { status: 'invalid', mode, reason: 'throw' };
  out.range = range;
  out.ratio = { min: range.min, max: range.max, single: range.single };

  if (mode === 'distance') {
    if (distanceCm === null || distanceCm <= 0) return { status: 'invalid', mode, reason: 'distance' };
    const r = imageFromDistance(distanceCm, range, aspect);
    if (r.status !== 'ok') return { status: 'invalid', mode, reason: r.reason };
    out.distance = { min: distanceCm, max: distanceCm, single: true };
    out.imageSmall = r.small;
    out.imageLarge = r.large;
    out.image = r.large;
    out.bounded = !range.single;
    return finish(out);
  }

  // mode === 'diagonal'
  if (diagonalCm === null || diagonalCm <= 0) return { status: 'invalid', mode, reason: 'diagonal' };
  const r = distanceFromImage(diagonalCm, range, aspect);
  if (r.status !== 'ok') return { status: 'invalid', mode, reason: r.reason };
  out.image = r.image;
  out.bounded = false;
  out.distance = { min: r.min, max: r.max, single: range.single };
  return finish(out);
}

/** Les mesures qui découlent de l'image de référence, communes aux trois modes. */
function finish(out) {
  out.geometry = verticalGeometry({
    imageHeightCm: out.image.h,
    lensHeightCm: out.lensHeight,
    shiftPercent: out.shift,
  });
  out.density = pixelDensity(out.image, out.resolution);
  out.light = screenLuminance({ lumens: out.lumens, gain: out.gain, image: out.image });
  out.nearest = nearestStandardDiagonal(out.image.diag / CM_PER_INCH);
  return out;
}

/** Un nombre arrondi au pas voulu, sans notation exponentielle parasite. */
export function roundTo(value, decimals = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const d = Math.min(Math.max(Math.round(Number(decimals) || 0), 0), 10);
  const f = 10 ** d;
  return Math.round(n * f) / f;
}
