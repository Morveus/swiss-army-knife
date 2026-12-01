/* Capteurs et orientation : toute la logique, sans capteur ni DOM.

   Un outil de diagnostic de capteurs se juge sur un point : est-ce qu'il sait
   dire *pourquoi* il n'affiche rien ? Un accéléromètre absent, un capteur
   présent dont la permission a été refusée, une page servie en clair et une
   valeur qui vaut réellement zéro sont quatre états distincts, et un outil qui
   les affiche tous « 0 » est un outil cassé. C'est donc ici que vit
   `detectSupport()`, qui rend un état nommé par capteur plutôt qu'un booléen.

   Trois autres choses valent d'être écrites hors du navigateur :

   - **La matrice de rotation.** Les trois angles `alpha`, `bêta`, `gamma` de
     `deviceorientation` sont des angles d'Euler intrinsèques Z-X'-Y'' (W3C).
     L'ordre compte : le composer dans le mauvais sens donne un objet qui bouge
     « à peu près », donc faux d'une manière qu'on ne voit pas à l'œil. La
     matrice se vérifie, elle : orthonormale, déterminant +1.
   - **Les unités et les signes ne concordent pas entre les deux familles
     d'API.** `Gyroscope` (Generic Sensor) rend des rad/s, `devicemotion` des
     °/s ; l'orientation d'un `AbsoluteOrientationSensor` est un quaternion,
     celle de `deviceorientation` trois angles. Convertir en silence serait
     mentir sur ce que la machine a répondu : on convertit, et on l'écrit.
   - **Le cap magnétique.** iOS donne `webkitCompassHeading`, déjà un cap
     horaire depuis le nord ; ailleurs il faut `360 − alpha`, et seulement si
     l'événement est absolu. Les deux voies ne se valent pas et sont nommées.

   Aucune valeur n'est crue sur parole : ce qui vient d'un capteur, du
   `localStorage` ou d'un système d'exploitation traverse un assainisseur. */

/* ------------------------------ Les capteurs ------------------------------ */

/** Les capteurs interrogés, dans l'ordre où l'interface les présente. */
export const SENSORS = Object.freeze([
  'orientation', 'accelerometer', 'linearAcceleration', 'gravity',
  'gyroscope', 'magnetometer', 'light', 'proximity', 'battery',
]);

/**
 * Ce qui, dans un contexte global, trahit la présence d'un capteur.
 *
 * `generic` est le constructeur de l'API `Sensor` générique, `event` le nom du
 * constructeur d'événement de l'ancienne famille, `nav` une méthode de
 * `navigator`. L'ordre de préférence est celui du cahier des charges : la première,
 * repli sur la seconde.
 */
export const SENSOR_APIS = Object.freeze({
  orientation: { generic: ['AbsoluteOrientationSensor', 'RelativeOrientationSensor'], event: 'DeviceOrientationEvent' },
  accelerometer: { generic: ['Accelerometer'], event: 'DeviceMotionEvent' },
  linearAcceleration: { generic: ['LinearAccelerationSensor'], event: 'DeviceMotionEvent' },
  gravity: { generic: ['GravitySensor'], event: 'DeviceMotionEvent' },
  gyroscope: { generic: ['Gyroscope'], event: 'DeviceMotionEvent' },
  magnetometer: { generic: ['Magnetometer'], event: null },
  light: { generic: ['AmbientLightSensor'], event: null },
  proximity: { generic: ['ProximitySensor'], event: null },
  battery: { generic: [], event: null, nav: 'getBattery' },
});

/** Les états qu'un capteur peut prendre. Aucun d'eux n'est « zéro ». */
export const STATES = Object.freeze(['reading', 'idle', 'denied', 'error', 'missing', 'insecure']);

/** Vrai si l'état est un état de non-existence, par opposition à un refus. */
export const isAbsent = (state) => state === 'missing' || state === 'insecure';

const has = (scope, name) => Boolean(scope) && typeof name === 'string' && name in scope
  && scope[name] !== undefined && scope[name] !== null;

/** Le contexte est-il sûr ? La quasi-totalité de ces API l'exigent. */
export function isSecure(scope) {
  if (!scope || typeof scope !== 'object') return false;
  if (typeof scope.isSecureContext === 'boolean') return scope.isSecureContext;
  // Sans la propriété, on se rabat sur le protocole : `file:` et `http:` hors
  // localhost ne sont pas des contextes sûrs.
  const proto = String(scope.location?.protocol || '');
  const host = String(scope.location?.hostname || '');
  if (proto === 'https:' || proto === 'wss:') return true;
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/**
 * Dit, capteur par capteur, ce que ce navigateur expose.
 *
 * Rend `{ [capteur]: { state, api, name } }` où `api` vaut `'generic'`,
 * `'events'`, `'navigator'` ou `null`, et `name` le nom exact de l'interface
 * trouvée — c'est ce nom que l'écran affiche, pour que « absent » soit une
 * information vérifiable et non une opinion.
 */
export function detectSupport(scope) {
  const secure = isSecure(scope);
  const out = {};
  for (const key of SENSORS) {
    const spec = SENSOR_APIS[key];
    const generic = (spec.generic || []).find((n) => has(scope, n)) || null;
    const event = spec.event && has(scope, spec.event) ? spec.event : null;
    const nav = spec.nav && typeof scope?.navigator?.[spec.nav] === 'function' ? `navigator.${spec.nav}` : null;
    let api = null;
    let name = null;
    if (generic) { api = 'generic'; name = generic; }
    else if (nav) { api = 'navigator'; name = nav; }
    else if (event) { api = 'events'; name = event; }
    // Un contexte non sûr ne fait pas disparaître le constructeur : il fait
    // échouer l'accès. Le distinguer est tout l'intérêt de l'écran.
    if (!api) out[key] = { state: 'missing', api: null, name: null };
    else if (!secure) out[key] = { state: 'insecure', api, name };
    else out[key] = { state: 'idle', api, name };
  }
  return out;
}

/** Les capteurs dont l'API existe, et ceux dont elle n'existe pas. */
export const presentSensors = (support) => SENSORS.filter((k) => support?.[k] && !isAbsent(support[k].state));
export const absentSensors = (support) => SENSORS.filter((k) => !support?.[k] || isAbsent(support[k].state));

/**
 * Vrai si cette plateforme exige un geste utilisateur explicite avant de
 * livrer l'orientation (iOS ≥ 13). Sans ce geste, l'écran reste vide et
 * ressemble à une panne : c'est le bouton qu'il faut afficher, pas un vide.
 */
export function needsGesture(scope) {
  const ori = scope?.DeviceOrientationEvent;
  const motion = scope?.DeviceMotionEvent;
  return typeof ori?.requestPermission === 'function' || typeof motion?.requestPermission === 'function';
}

/** Traduit un rejet de capteur en une clé de message, jamais en un vide. */
export function errorKey(err) {
  const name = String(err?.error?.name || err?.name || '');
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'sens.errDenied';
  if (name === 'NotReadableError') return 'sens.errUnreadable';
  if (name === 'NotSupportedError' || name === 'TypeError' || name === 'ReferenceError') return 'sens.errUnsupported';
  return 'sens.errUnknown';
}

/* -------------------------------- Nombres -------------------------------- */

/** Un nombre fini, ou `null`. `Number(null)` vaut 0 : un trou deviendrait une
    mesure, et l'outil affirmerait un repos qu'il n'a pas mesuré. */
export function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Un vecteur à trois composantes, chacune finie ou `null`. */
export function vec(x, y, z) {
  return { x: finite(x), y: finite(y), z: finite(z) };
}

/** Vrai si les trois composantes sont connues. */
export const isVec = (v) => Boolean(v) && finite(v.x) !== null && finite(v.y) !== null && finite(v.z) !== null;

/** Norme du vecteur, ou `null` si une composante manque. Sur un appareil au
    repos, la norme de l'accélération avec gravité doit valoir ≈ 9,81 m/s². */
export function norm(v) {
  if (!isVec(v)) return null;
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

/** L'accélération de la pesanteur, pour la comparaison affichée. */
export const G = 9.80665;

/** Arrondi d'affichage, `null` conservé. */
export const round = (value, digits = 2) => {
  const n = finite(value);
  if (n === null) return null;
  const f = 10 ** Math.max(0, Math.min(6, Math.trunc(digits)));
  const r = Math.round(n * f) / f;
  // `-0` s'affiche « -0 », ce qui laisse croire à un signe mesuré.
  return r === 0 ? 0 : r;
};

/* ---------------------------- Unités et signes ---------------------------- */

const DEG = 180 / Math.PI;

/** Une vitesse angulaire ramenée en °/s, quelle que soit l'API d'origine.
    `Gyroscope` rend des rad/s, `devicemotion.rotationRate` des °/s. */
export function toDegPerSec(value, api) {
  const n = finite(value);
  if (n === null) return null;
  return api === 'generic' ? n * DEG : n;
}

/** Le même service pour un vecteur entier. */
export function rateVector(v, api) {
  return vec(toDegPerSec(v?.x, api), toDegPerSec(v?.y, api), toDegPerSec(v?.z, api));
}

/**
 * Les écarts entre les deux familles d'API, à afficher dans l'écran.
 *
 * Ce ne sont pas des détails d'implémentation : quelqu'un qui compare une
 * mesure prise ici à une mesure prise ailleurs a besoin de savoir laquelle des
 * deux familles a parlé, dans quelle unité et dans quel sens.
 */
export const API_NOTES = Object.freeze(['rate', 'accelSign', 'orientationFrame', 'light', 'frequency']);

/* ------------------------------- Orientation ------------------------------ */

/** Ramène un angle dans [0, 360[. */
export function wrap360(deg) {
  const n = finite(deg);
  if (n === null) return null;
  const m = n % 360;
  return m < 0 ? m + 360 : m;
}

/** Les trois angles d'un événement `deviceorientation`, assainis. */
export function readOrientation(event) {
  return {
    alpha: wrap360(event?.alpha),
    beta: finite(event?.beta),
    gamma: finite(event?.gamma),
    absolute: event?.absolute === true,
  };
}

/**
 * Matrice de rotation d'angles d'Euler intrinsèques Z-X'-Y'' (W3C
 * DeviceOrientation Event), en degrés. Rendue en ligne d'abord :
 * `[m11, m12, m13, m21, m22, m23, m31, m32, m33]`.
 *
 * Un angle manquant est traité comme nul plutôt que comme `NaN` : l'objet
 * dessiné reste au repos sur l'axe inconnu au lieu de disparaître.
 */
export function rotationMatrix(alpha, beta, gamma) {
  const a = (finite(alpha) ?? 0) / DEG;
  const b = (finite(beta) ?? 0) / DEG;
  const g = (finite(gamma) ?? 0) / DEG;
  const cA = Math.cos(a); const sA = Math.sin(a);
  const cB = Math.cos(b); const sB = Math.sin(b);
  const cG = Math.cos(g); const sG = Math.sin(g);
  return [
    cA * cG - sA * sB * sG, -cB * sA, cA * sG + cG * sA * sB,
    cG * sA + cA * sB * sG, cA * cB, sA * sG - cA * cG * sB,
    -cB * sG, sB, cB * cG,
  ];
}

/**
 * La même rotation, écrite pour `transform: matrix3d(...)`.
 * CSS lit ses matrices en colonnes ; les transposer est le genre de faute qui
 * donne un objet qui tourne dans le mauvais sens sans qu'on sache pourquoi.
 */
export function cssMatrix3d(m) {
  if (!Array.isArray(m) || m.length !== 9 || m.some((n) => !Number.isFinite(n))) {
    return 'matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1)';
  }
  const f = (n) => (Math.round(n * 1e6) / 1e6).toString();
  const cols = [
    m[0], m[3], m[6], 0,
    m[1], m[4], m[7], 0,
    m[2], m[5], m[8], 0,
    0, 0, 0, 1,
  ];
  return `matrix3d(${cols.map(f).join(',')})`;
}

/** Angles d'Euler Z-X'-Y'' extraits d'un quaternion `[x, y, z, w]`, ce que
    rend un `OrientationSensor`. Rend `null` si le quaternion est absurde. */
export function quaternionToAngles(q) {
  if (!q || typeof q.length !== 'number' || q.length < 4) return null;
  const [x, y, z, w] = [finite(q[0]), finite(q[1]), finite(q[2]), finite(q[3])];
  if (x === null || y === null || z === null || w === null) return null;
  const len = Math.sqrt(x * x + y * y + z * z + w * w);
  if (!(len > 0)) return null;
  const [nx, ny, nz, nw] = [x / len, y / len, z / len, w / len];

  // Matrice de rotation du quaternion, puis lecture des angles dans l'ordre
  // Z-X'-Y'' — le même que celui de `rotationMatrix`, sans quoi les deux
  // sources d'orientation ne diraient pas la même chose.
  const m11 = 1 - 2 * (ny * ny + nz * nz);
  const m12 = 2 * (nx * ny - nz * nw);
  const m21 = 2 * (nx * ny + nz * nw);
  const m22 = 1 - 2 * (nx * nx + nz * nz);
  const m31 = 2 * (nx * nz - ny * nw);
  const m32 = 2 * (ny * nz + nx * nw);
  const m33 = 1 - 2 * (nx * nx + ny * ny);

  const sB = Math.min(1, Math.max(-1, m32));
  const beta = Math.asin(sB) * DEG;
  let alpha;
  let gamma;
  if (Math.abs(m32) > 0.999999) {
    // Blocage de cardan : bêta à ±90°, alpha et gamma ne sont plus séparables.
    alpha = Math.atan2(m21, m11) * DEG;
    gamma = 0;
  } else {
    alpha = Math.atan2(-m12, m22) * DEG;
    gamma = Math.atan2(-m31, m33) * DEG;
  }
  return { alpha: wrap360(alpha), beta: round(beta, 4), gamma: round(gamma, 4) };
}

/* --------------------------------- Boussole ------------------------------- */

/**
 * Le cap magnétique, et par quelle voie il a été obtenu.
 *
 * - `webkit` : `webkitCompassHeading`, déjà un cap horaire depuis le nord ;
 * - `alpha` : `360 − alpha`, et seulement si l'événement est absolu — un
 *   `alpha` relatif compte les degrés depuis une origine arbitraire, en tirer
 *   un cap serait inventer un nord.
 */
export function compassHeading(event) {
  const webkit = finite(event?.webkitCompassHeading);
  if (webkit !== null && webkit >= 0) return { heading: wrap360(webkit), source: 'webkit' };
  const alpha = finite(event?.alpha);
  if (alpha !== null && event?.absolute === true) return { heading: wrap360(360 - alpha), source: 'alpha' };
  return { heading: null, source: null };
}

/** Les seize aires de vent, dans le sens horaire depuis le nord. */
export const CARDINALS = Object.freeze([
  'n', 'nne', 'ne', 'ene', 'e', 'ese', 'se', 'sse',
  's', 'ssw', 'sw', 'wsw', 'w', 'wnw', 'nw', 'nnw',
]);

/** L'aire de vent d'un cap, ou `null` si le cap est inconnu. */
export function cardinal(heading) {
  const h = wrap360(heading);
  if (h === null) return null;
  return CARDINALS[Math.round(h / 22.5) % 16];
}

/**
 * Ce que le système annonce de la précision du cap.
 *
 * iOS rend `webkitCompassAccuracy` en degrés, et une valeur négative signifie
 * *cap indisponible ou non calibré* — pas « très précis ». Android n'annonce
 * rien mais émet `compassneedscalibration`, que l'appelant passe ici.
 */
export function headingAccuracy(degrees, { needsCalibration = false } = {}) {
  if (needsCalibration) return { level: 'calibrate', degrees: finite(degrees) };
  const d = finite(degrees);
  if (d === null) return { level: 'unknown', degrees: null };
  if (d < 0) return { level: 'calibrate', degrees: d };
  if (d <= 15) return { level: 'good', degrees: d };
  if (d <= 30) return { level: 'fair', degrees: d };
  return { level: 'poor', degrees: d };
}

/* ---------------------------------- Séries -------------------------------- */

/** Nombre de points gardés par courbe : au rythme de lecture, une dizaine de
    secondes. Une série qui grandit sans fin finit par vider la batterie
    qu'elle prétend mesurer. */
export const SERIES_CAPACITY = 300;

/** Une courbe défilante à trois axes. */
export function createSeries(capacity = SERIES_CAPACITY) {
  const n = Number.isFinite(capacity) && capacity > 0 ? Math.min(5000, Math.trunc(capacity)) : SERIES_CAPACITY;
  return { capacity: n, points: [] };
}

/** Ajoute un point. Un point sans aucune composante connue n'entre pas : la
    courbe ne doit pas descendre à zéro parce que le capteur s'est tu. */
export function pushPoint(series, t, v) {
  if (!series || !Array.isArray(series.points)) return series;
  const point = { t: finite(t) ?? 0, x: finite(v?.x), y: finite(v?.y), z: finite(v?.z) };
  if (point.x === null && point.y === null && point.z === null) return series;
  series.points.push(point);
  while (series.points.length > series.capacity) series.points.shift();
  return series;
}

/** Vide la série sans la remplacer, pour que les références tiennent. */
export function clearSeries(series) {
  if (series && Array.isArray(series.points)) series.points.length = 0;
  return series;
}

/**
 * L'étendue verticale à tracer : symétrique autour de zéro, jamais plus serrée
 * que `floor`. Une courbe plate cadrée au plus juste devient un bruit
 * spectaculaire qui ne dit rien.
 */
export function seriesRange(series, floor = 1) {
  const base = Math.abs(finite(floor) ?? 1) || 1;
  let peak = 0;
  for (const p of series?.points || []) {
    for (const axis of ['x', 'y', 'z']) {
      const value = finite(p[axis]);
      if (value !== null) peak = Math.max(peak, Math.abs(value));
    }
  }
  const span = Math.max(base, peak * 1.15);
  return { min: -span, max: span };
}

/** La dernière valeur connue d'une série, ou un vecteur vide. */
export function lastPoint(series) {
  const points = series?.points || [];
  return points.length ? points[points.length - 1] : { t: 0, x: null, y: null, z: null };
}

/* ------------------------------- Luminosité ------------------------------- */

/** Un ordre de grandeur nommé pour une luminosité en lux. */
export function luxLevel(lux) {
  const v = finite(lux);
  if (v === null || v < 0) return null;
  if (v < 1) return 'dark';
  if (v < 50) return 'dim';
  if (v < 400) return 'indoor';
  if (v < 5000) return 'bright';
  return 'sunlight';
}

/* -------------------------------- Batterie -------------------------------- */

/** Lecture assainie d'un `BatteryManager`, dont l'absence est un état nommé. */
export function readBattery(manager) {
  if (!manager || typeof manager !== 'object') return null;
  const level = finite(manager.level);
  return {
    level: level === null ? null : Math.min(1, Math.max(0, level)),
    charging: typeof manager.charging === 'boolean' ? manager.charging : null,
    chargingTime: batterySeconds(manager.chargingTime),
    dischargingTime: batterySeconds(manager.dischargingTime),
  };
}

/** `Infinity` veut dire « le navigateur ne sait pas » : il devient `null`,
    parce qu'afficher « ∞ minutes » revient à ne rien dire, en plus long. */
export function batterySeconds(value) {
  const n = finite(value);
  if (n === null || n <= 0) return null;
  return n;
}

/** Heures et minutes d'une durée en secondes, ou `null`. */
export function timeParts(seconds) {
  const n = batterySeconds(seconds);
  if (n === null) return null;
  const total = Math.round(n / 60);
  return { hours: Math.floor(total / 60), minutes: total % 60 };
}

/* ----------------------------- Enregistrement ----------------------------- */

/** Les durées d'enregistrement offertes, en secondes. */
export const REC_DURATIONS = Object.freeze([5, 10, 30, 60]);

/** Rythme d'échantillonnage de l'enregistrement, en millisecondes. */
export const REC_INTERVAL_MS = 50;

/** Réglages relus du stockage : rien n'est cru, tout est ramené au connu. */
export const DEFAULTS = Object.freeze({ duration: 10 });

export function normalizeSettings(s) {
  const duration = Number(s?.duration);
  return {
    duration: REC_DURATIONS.includes(duration) ? duration : DEFAULTS.duration,
  };
}

/** Les colonnes du CSV, dans l'ordre. Une colonne par grandeur, jamais une
    colonne « valeur » polymorphe : le fichier doit s'ouvrir tel quel. */
export const CSV_COLUMNS = Object.freeze([
  't_ms',
  'alpha_deg', 'beta_deg', 'gamma_deg', 'heading_deg',
  'acc_x_ms2', 'acc_y_ms2', 'acc_z_ms2',
  'accg_x_ms2', 'accg_y_ms2', 'accg_z_ms2', 'accg_norm_ms2',
  'rot_x_dps', 'rot_y_dps', 'rot_z_dps',
  'mag_x_ut', 'mag_y_ut', 'mag_z_ut',
  'lux', 'proximity_cm', 'battery_level',
]);

export function createRecording(startedAt = 0) {
  return { startedAt: finite(startedAt) ?? 0, rows: [] };
}

/**
 * Enregistre un instantané. Les champs absents restent absents : une cellule
 * vide dans le CSV dit « pas de capteur », un `0` dirait « au repos ». Les
 * confondre est exactement ce que le cahier des charges interdit.
 */
export function addRecord(rec, sample) {
  if (!rec || !Array.isArray(rec.rows)) return rec;
  const t = finite(sample?.t);
  const row = { t: t === null ? 0 : Math.max(0, t - rec.startedAt) };
  const put = (key, value) => { const n = finite(value); if (n !== null) row[key] = n; };
  put('alpha', sample?.orientation?.alpha);
  put('beta', sample?.orientation?.beta);
  put('gamma', sample?.orientation?.gamma);
  put('heading', sample?.heading);
  for (const axis of ['x', 'y', 'z']) {
    put(`acc${axis}`, sample?.acceleration?.[axis]);
    put(`accg${axis}`, sample?.accelerationG?.[axis]);
    put(`rot${axis}`, sample?.rotationRate?.[axis]);
    put(`mag${axis}`, sample?.magneticField?.[axis]);
  }
  put('accgNorm', norm(sample?.accelerationG));
  put('lux', sample?.lux);
  put('proximity', sample?.proximity);
  put('battery', sample?.batteryLevel);
  rec.rows.push(row);
  return rec;
}

const CSV_KEYS = Object.freeze([
  't', 'alpha', 'beta', 'gamma', 'heading',
  'accx', 'accy', 'accz',
  'accgx', 'accgy', 'accgz', 'accgNorm',
  'rotx', 'roty', 'rotz',
  'magx', 'magy', 'magz',
  'lux', 'proximity', 'battery',
]);

/**
 * Le CSV de l'enregistrement. Toutes les cellules sont des nombres produits
 * ici : rien de ce qui vient du système n'est recopié dans le fichier, donc
 * aucun texte ne peut y être injecté.
 */
export function toCsv(rec, { api = 'events' } = {}) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const row of rec?.rows || []) {
    if (!row || typeof row !== 'object') continue;
    lines.push(CSV_KEYS.map((key) => {
      const value = finite(row[key]);
      if (value === null) return '';
      return String(Math.round(value * 1e4) / 1e4);
    }).join(','));
  }
  // La provenance des chiffres est dans le fichier : sans elle, un °/s et un
  // rad/s se ressemblent beaucoup trop une semaine plus tard.
  lines.push(`# api=${api === 'generic' ? 'generic-sensor' : 'device-events'}`);
  return `${lines.join('\n')}\n`;
}

const pad = (n) => String(n).padStart(2, '0');

/** Nom du fichier exporté, horodaté en heure locale. */
export function csvName(date) {
  const d = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date();
  return `capteurs-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    + `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.csv`;
}

/** Avancement d'un enregistrement, borné à 1. */
export function recordingProgress(rec, now, duration) {
  const start = finite(rec?.startedAt);
  const secs = finite(duration);
  if (start === null || secs === null || secs <= 0) return 0;
  const elapsed = ((finite(now) ?? 0) - start) / 1000;
  return Math.min(1, Math.max(0, elapsed / secs));
}
