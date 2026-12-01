/* Détecteur SynthID heuristique : l'analyse spectrale, sans DOM.

   Google ne publie pas le détecteur de son filigrane d'image SynthID (seul
   SynthID Text l'est). Ce module n'en est donc pas un : il cherche, dans le
   spectre de Fourier d'une image, les traces que des travaux publics de
   rétro-ingénierie ont relevées sur des images Gemini, et en tire un indice.

   Ce qui est mesuré, sur l'image ramenée à 512 × 512 :

   1. La concordance de phase. Sur une image filigranée, la phase de dix
      fréquences (et de leurs conjuguées) reste proche de valeurs fixes,
      publiées avec le premier « codebook » de ces travaux. Une image
      quelconque y tombe au hasard : 0,5 en moyenne, contre 0,65 à 0,70 sur
      des images Gemini et Nano Banana Pro.
   2. La saillance des porteuses. Le filigrane ajoute de l'énergie à des
      fréquences précises du résidu de bruit (l'image moins sa version
      floutée). Chaque fréquence est comparée à la médiane de son anneau
      (même distance au centre), en écarts absolus médians : un pic isolé
      ressort, un contenu riche partout ne ressort pas.
   3. La même saillance sur l'axe horizontal, où se trouve une deuxième
      famille de porteuses, plus nette sur les images claires.

   Les trois mesures passent par une régression logistique, ajustée sur
   les mesures que Chromium rend lui-même (son redimensionnement n'est pas
   celui de PIL) pour 73 images SynthID (Gemini 3.1 Flash Image, Nano Banana
   Pro, Gemini) et 57 images sans SynthID (DALL·E 3, photos d'appareil). En
   validation croisée, l'aire sous la courbe ROC est de 0,96 (0,94 au plus
   bas). Au seuil de 50 %, 92 % des images SynthID sont reconnues et 14 à 16 %
   des images sans filigrane sont prises à tort ; au seuil de 70 %, 85 % et 5 %.
   C'est un indice, pas une preuve : un recadrage, une rotation, un fort
   redimensionnement ou une recompression sévère le dégradent, et d'autres
   générateurs n'ont pas été mesurés.

   Tout est calculé ici, en nombres flottants, sans réseau : le worker
   `workers/synthid-worker.js` appelle `analyse()`, l'interface dessine les
   cartes qu'il rend. */

/** Côté du carré d'analyse. Les positions des porteuses sont données sur cette grille. */
export const SIZE = 512;

/** Les dix porteuses publiées avec leur phase de référence, en (fy, fx) centrés. */
export const V1_CARRIERS = Object.freeze([
  [14, 14, -1.44092], [126, 14, -2.37356], [128, 128, -2.29178], [98, -14, 0.61090],
  [210, -14, 1.13148], [126, 0, -1.54556], [14, 0, -0.67948], [238, 14, -1.60993],
  [98, 0, 0.20793], [210, 0, 0.42522],
].map((c) => Object.freeze(c)));

/** La grille de porteuses (48, 88) relevée sur 288 images de référence. */
export const GRID_CARRIERS = Object.freeze([
  [48, 0], [-48, 0], [96, 0], [-96, 0], [192, 0], [-192, 0], [210, 0], [-210, 0], [238, 0], [-238, 0],
  [0, 88], [0, -88], [0, 176], [0, -176], [0, 192], [0, -192],
  [48, 88], [-48, -88], [48, -88], [-48, 88], [96, 88], [-96, -88], [96, -88], [-96, 88],
  [96, 176], [-96, -176], [96, -176], [-96, 176],
].map((c) => Object.freeze(c)));

/** Les porteuses de l'axe horizontal, plus marquées sur les images claires. */
export const AXIS_CARRIERS = Object.freeze([7, 8, 9, 10, 11, 12, 20, 21, 22, 23]
  .flatMap((k) => [Object.freeze([0, -k]), Object.freeze([0, k])]));

/** Le modèle : moyennes et écarts-types des mesures, poids et biais de la régression. */
export const MODEL = Object.freeze({
  mean: Object.freeze([0.5997, 1.6344, 1.0637]),
  std: Object.freeze([0.1359, 0.8497, 1.2898]),
  weights: Object.freeze([2.155, 1.493, 0.504]),
  bias: 0.308,
});

/** Les seuils de lecture de l'indice. */
export const BANDS = Object.freeze({ low: 0.35, high: 0.7 });

/** En dessous de ce petit côté, l'image n'a plus assez de détail pour être lue. */
export const MIN_SIDE = 256;

/** Écart du filtre gaussien qui sépare le contenu du résidu de bruit, en pixels. */
export const RESIDUAL_SIGMA = 1;

/** Saillance (écarts absolus médians) au-delà de laquelle une fréquence est suspecte. */
export const PEAK_Z = 6;

/* -------------------------------------------------------------------------- */
/*                                     FFT                                    */
/* -------------------------------------------------------------------------- */

const isPow2 = (n) => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;

/**
 * FFT complexe en place, radix 2, sur `re` et `im` de longueur `n` (puissance de 2),
 * lus et écrits avec un pas `stride` à partir de `offset`. Sens direct par défaut
 * (e^-i), inverse avec normalisation par 1/n.
 */
export function fft(re, im, { n = re.length, offset = 0, stride = 1, inverse = false } = {}) {
  if (!isPow2(n)) throw new RangeError('fft: n must be a power of two');
  const at = (k) => offset + k * stride;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const a = at(i); const b = at(j);
      let tmp = re[a]; re[a] = re[b]; re[b] = tmp;
      tmp = im[a]; im[a] = im[b]; im[b] = tmp;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (sign * 2 * Math.PI) / len;
    const wr = Math.cos(ang); const wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1; let ci = 0;
      for (let k = 0; k < half; k++) {
        const a = at(i + k); const b = at(i + k + half);
        const xr = re[b] * cr - im[b] * ci;
        const xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
  if (inverse) for (let k = 0; k < n; k++) { re[at(k)] /= n; im[at(k)] /= n; }
}

/** FFT 2D en place d'un carré `n` × `n` rangé ligne par ligne. Même convention que numpy.fft.fft2. */
export function fft2d(re, im, n, inverse = false) {
  for (let y = 0; y < n; y++) fft(re, im, { n, offset: y * n, inverse });
  for (let x = 0; x < n; x++) fft(re, im, { n, offset: x, stride: n, inverse });
}

/* -------------------------------------------------------------------------- */
/*                                   canaux                                   */
/* -------------------------------------------------------------------------- */

/** Luminance Rec. 601 (celle d'OpenCV et de PIL) d'une image RVBA. */
export function luminance(rgba, count = rgba.length / 4) {
  const out = new Float64Array(count);
  for (let i = 0; i < count; i++) out[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  return out;
}

/** Le canal vert, celui qui porte le plus le filigrane selon les travaux publics. */
export function green(rgba, count = rgba.length / 4) {
  const out = new Float64Array(count);
  for (let i = 0; i < count; i++) out[i] = rgba[i * 4 + 1];
  return out;
}

/** Fréquence signée du bin `k` sur `n` points : 0, 1, …, n/2 - 1, -n/2, …, -1. */
export const signedFreq = (k, n) => (k < n / 2 ? k : k - n);

/** Index du bin (fy, fx) centrés dans un spectre non décalé `n` × `n`. */
export const binIndex = (fy, fx, n) => (((fy % n) + n) % n) * n + (((fx % n) + n) % n);

/* -------------------------------------------------------------------------- */
/*                                 statistiques                               */
/* -------------------------------------------------------------------------- */

function median(values) {
  if (!values.length) return 0;
  const v = Float64Array.from(values).sort();
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** Rayon entier (arrondi) de chaque bin d'un spectre `n` × `n` non décalé. */
export function ringIndex(n) {
  const out = new Int32Array(n * n);
  for (let y = 0; y < n; y++) {
    const fy = signedFreq(y, n);
    for (let x = 0; x < n; x++) out[y * n + x] = Math.round(Math.hypot(fy, signedFreq(x, n)));
  }
  return out;
}

/**
 * Saillance robuste de chaque bin : (valeur - médiane de l'anneau) / écart
 * absolu médian de l'anneau. Le spectre d'une image décroît avec la
 * fréquence ; comparer un bin à son anneau retire cette pente.
 */
export function ringZ(values, rings) {
  let maxR = 0;
  for (let i = 0; i < rings.length; i++) if (rings[i] > maxR) maxR = rings[i];
  const groups = Array.from({ length: maxR + 1 }, () => []);
  for (let i = 0; i < values.length; i++) groups[rings[i]].push(values[i]);
  const med = new Float64Array(maxR + 1);
  const mad = new Float64Array(maxR + 1);
  for (let r = 0; r <= maxR; r++) {
    const g = groups[r];
    med[r] = median(g);
    mad[r] = median(g.map((v) => Math.abs(v - med[r]))) + 1e-9;
  }
  const z = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) z[i] = (values[i] - med[rings[i]]) / mad[rings[i]];
  return z;
}

/** Moyenne de `z` sur une liste de porteuses (fy, fx). */
export function prominence(z, n, carriers) {
  let sum = 0;
  for (const [fy, fx] of carriers) sum += z[binIndex(fy, fx, n)];
  return carriers.length ? sum / carriers.length : 0;
}

/** Écart d'angle ramené dans [-π, π]. */
export const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Concordance de phase avec les porteuses de référence : 1 quand la phase est
 * exactement celle attendue, 0 à l'opposé, 0,5 en moyenne pour une phase au
 * hasard. Chaque porteuse compte avec sa conjuguée, dont la phase est opposée.
 */
export function phaseMatch(re, im, n, carriers = V1_CARRIERS) {
  let sum = 0;
  let count = 0;
  for (const [fy, fx, ref] of carriers) {
    for (const s of [1, -1]) {
      const i = binIndex(s * fy, s * fx, n);
      const d = wrapAngle(Math.atan2(im[i], re[i]) - s * ref);
      sum += 1 - Math.abs(d) / Math.PI;
      count++;
    }
  }
  return count ? sum / count : 0.5;
}

/* -------------------------------------------------------------------------- */
/*                                    score                                   */
/* -------------------------------------------------------------------------- */

const sigmoid = (x) => 1 / (1 + Math.exp(-x));

/** L'indice heuristique, de 0 à 1, à partir des trois mesures. */
export function scoreFeatures({ phase, grid, axis }) {
  const x = [phase, grid, axis].map((v) => (Number.isFinite(v) ? v : 0));
  let logit = MODEL.bias;
  for (let k = 0; k < 3; k++) logit += MODEL.weights[k] * ((x[k] - MODEL.mean[k]) / MODEL.std[k]);
  return { logit, probability: sigmoid(logit) };
}

/** La lecture de l'indice : faible, incertain ou élevé. */
export function band(probability) {
  if (!(probability >= BANDS.low)) return 'low';
  return probability >= BANDS.high ? 'high' : 'uncertain';
}

/* -------------------------------------------------------------------------- */
/*                                   analyse                                  */
/* -------------------------------------------------------------------------- */

/** Échelle 0-255 d'un tableau entre deux quantiles, pour l'afficher. */
function toBytes(values, lowQ = 0.01, highQ = 0.999) {
  const step = Math.max(1, Math.floor(values.length / 20000));
  const sample = [];
  for (let i = 0; i < values.length; i += step) sample.push(values[i]);
  sample.sort((a, b) => a - b);
  const lo = sample[Math.floor(lowQ * (sample.length - 1))];
  const hi = sample[Math.floor(highQ * (sample.length - 1))];
  const span = hi - lo || 1;
  const out = new Uint8Array(values.length);
  for (let i = 0; i < values.length; i++) out[i] = Math.max(0, Math.min(255, Math.round(((values[i] - lo) / span) * 255)));
  return out;
}

/** Décale un spectre `n` × `n` pour mettre la fréquence nulle au centre (fftshift). */
export function shift(values, n) {
  const out = new values.constructor(values.length);
  const half = n >> 1;
  for (let y = 0; y < n; y++) {
    const sy = (y + half) % n;
    for (let x = 0; x < n; x++) out[sy * n + ((x + half) % n)] = values[y * n + x];
  }
  return out;
}

/**
 * Analyse une image RVBA déjà ramenée à `n` × `n` (n puissance de 2, 512 pour
 * que les porteuses tombent où elles ont été relevées).
 *
 * Rend les trois mesures, l'indice, sa lecture, les porteuses avec leur
 * saillance, les fréquences suspectes, et trois cartes en octets (0-255),
 * centrées sur la fréquence nulle pour les spectres :
 *   - `spectrum` : log-magnitude du spectre de la luminance, fenêtré (Hann) ;
 *   - `residual` : le résidu de bruit du canal vert, contraste étiré ;
 *   - `suspect`  : saillance de chaque fréquence du résidu (0 sous la médiane).
 */
export function analyse(rgba, n = SIZE, progress = () => {}) {
  if (!isPow2(n) || rgba.length < n * n * 4) throw new RangeError('analyse: bad input');
  const count = n * n;

  // 1. Phase des porteuses publiées, sur la luminance brute.
  progress('phase', 0.1);
  const lre = luminance(rgba, count);
  const lim = new Float64Array(count);
  fft2d(lre, lim, n);
  const phase = phaseMatch(lre, lim, n);

  // 2. Résidu du vert : son spectre est celui du vert multiplié par (1 - gaussienne).
  progress('residual', 0.35);
  const gre = green(rgba, count);
  const gim = new Float64Array(count);
  fft2d(gre, gim, n);
  const s2 = 2 * Math.PI * Math.PI * RESIDUAL_SIGMA * RESIDUAL_SIGMA;
  const logMag = new Float64Array(count);
  for (let y = 0; y < n; y++) {
    const fy = signedFreq(y, n) / n;
    for (let x = 0; x < n; x++) {
      const fx = signedFreq(x, n) / n;
      const i = y * n + x;
      const keep = 1 - Math.exp(-s2 * (fy * fy + fx * fx));
      gre[i] *= keep; gim[i] *= keep;
      logMag[i] = Math.log1p(Math.hypot(gre[i], gim[i]));
    }
  }
  progress('rings', 0.55);
  const rings = ringIndex(n);
  const z = ringZ(logMag, rings);
  const grid = prominence(z, n, GRID_CARRIERS);
  const axis = prominence(z, n, AXIS_CARRIERS);
  const { logit, probability } = scoreFeatures({ phase, grid, axis });

  // Les fréquences suspectes : saillantes, hors du centre et des deux axes, où
  // se concentrent les bords et les motifs réguliers de l'image elle-même.
  const peaks = [];
  for (let y = 0; y < n; y++) {
    const fy = signedFreq(y, n);
    if (fy < 0) continue;                       // une moitié suffit, l'autre est conjuguée
    for (let x = 0; x < n; x++) {
      const fx = signedFreq(x, n);
      const i = y * n + x;
      if (rings[i] <= 8 || Math.abs(fy) <= 1 || Math.abs(fx) <= 1) continue;
      if (z[i] >= PEAK_Z) peaks.push({ fy, fx, z: z[i] });
    }
  }
  peaks.sort((a, b) => b.z - a.z);

  const carriers = [
    ...V1_CARRIERS.map(([fy, fx]) => ({ fy, fx, kind: 'phase' })),
    ...GRID_CARRIERS.map(([fy, fx]) => ({ fy, fx, kind: 'grid' })),
    ...AXIS_CARRIERS.map(([fy, fx]) => ({ fy, fx, kind: 'axis' })),
  ].map((c) => ({ ...c, z: z[binIndex(c.fy, c.fx, n)] }));

  // 3. Les cartes. Le spectre affiché est fenêtré : sans fenêtre, les bords de
  // l'image tracent une croix qui écrase tout le reste.
  progress('maps', 0.75);
  const wre = new Float64Array(count);
  const wim = new Float64Array(count);
  const hann = new Float64Array(n);
  for (let k = 0; k < n; k++) hann[k] = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (n - 1));
  const lum = luminance(rgba, count);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) wre[y * n + x] = lum[y * n + x] * hann[y] * hann[x];
  fft2d(wre, wim, n);
  const spec = new Float64Array(count);
  for (let i = 0; i < count; i++) spec[i] = Math.log1p(Math.hypot(wre[i], wim[i]));
  spec[0] = spec[1];                            // la composante continue écraserait l'échelle

  fft2d(gre, gim, n, true);                     // retour au domaine spatial : le résidu
  const suspect = new Float64Array(count);
  for (let i = 0; i < count; i++) suspect[i] = Math.max(0, Math.min(12, z[i]));

  progress('maps', 1);
  return {
    size: n,
    features: { phase, grid, axis },
    logit,
    probability,
    band: band(probability),
    carriers,
    peaks: peaks.slice(0, 64),
    peakCount: peaks.length,
    maps: {
      spectrum: shift(toBytes(spec, 0.02, 0.9995), n),
      residual: toBytes(gre, 0.005, 0.995),
      suspect: shift(Uint8Array.from(suspect, (v) => Math.round((v / 12) * 255)), n),
    },
  };
}

/* -------------------------------------------------------------------------- */
/*                                  affichage                                 */
/* -------------------------------------------------------------------------- */

/** Une carte en octets vers RVBA, par une table de 256 couleurs (r, v, b à la suite) ou en gris. */
export function colorize(bytes, lut = null) {
  const out = new Uint8ClampedArray(bytes.length * 4);
  for (let i = 0; i < bytes.length; i++) {
    const v = bytes[i];
    if (lut) { out[i * 4] = lut[v * 3]; out[i * 4 + 1] = lut[v * 3 + 1]; out[i * 4 + 2] = lut[v * 3 + 2]; }
    else { out[i * 4] = v; out[i * 4 + 1] = v; out[i * 4 + 2] = v; }
    out[i * 4 + 3] = 255;
  }
  return out;
}

/** Position d'affichage (x, y) d'une fréquence (fy, fx) sur une carte décalée de côté `n`. */
export const mapPoint = (fy, fx, n = SIZE) => ({ x: (n >> 1) + fx, y: (n >> 1) + fy });

/** Ce que l'image permet de lire, avant toute mesure : trop petite, ou déformée. */
export function inputWarnings({ width, height }) {
  const out = [];
  const w = Number(width) || 0;
  const hh = Number(height) || 0;
  if (Math.min(w, hh) < MIN_SIDE) out.push('small');
  if (w && hh && Math.max(w, hh) / Math.min(w, hh) > 2.5) out.push('ratio');
  return out;
}
