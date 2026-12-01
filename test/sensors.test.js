/* Capteurs et orientation.

   L'outil a besoin d'un téléphone : un accéléromètre, une permission, un
   magnétomètre calibré. Ce qui est testable est la couche dessous, et c'est
   exactement celle où se logeraient les fautes — un capteur absent affiché
   « 0 », une matrice de rotation composée dans le mauvais ordre, un cap tiré
   d'un alpha relatif, des rad/s pris pour des °/s, un `Infinity` de batterie
   affiché tel quel.

   Le fil conducteur est celui du cahier des charges : *un capteur absent et un capteur qui
   lit zéro sont deux états différents*. C'est ce qui est épinglé en premier. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  API_NOTES, CARDINALS, CSV_COLUMNS, DEFAULTS, G, REC_DURATIONS, SENSORS,
  SENSOR_APIS, STATES,
  absentSensors, addRecord, batterySeconds, cardinal, clearSeries, compassHeading,
  createRecording, createSeries, cssMatrix3d, csvName, detectSupport, errorKey,
  finite, headingAccuracy, isAbsent, isSecure, isVec, lastPoint, luxLevel,
  needsGesture, norm, normalizeSettings, presentSensors, pushPoint,
  quaternionToAngles, rateVector, readBattery, readOrientation, recordingProgress,
  rotationMatrix, round, seriesRange, timeParts, toCsv, toDegPerSec, vec, wrap360,
} from '../public/js/lib/sensors.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { ICON_NAMES } from '../public/js/icons.js';
import { setLang } from '../public/js/i18n.js';
import { installMiniDom, MiniNode, textOf } from './fixtures/mini-dom.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/* Un contexte global de laboratoire : on y met ce qu'on veut voir détecté. */
const scope = (names = [], { secure = true, navigator: nav = {} } = {}) => {
  const out = { isSecureContext: secure, navigator: nav };
  for (const name of names) out[name] = function Fake() {};
  return out;
};

/* ------------------- Absent, refusé et zéro sont distincts ---------------- */

test('un capteur absent n’est pas un capteur qui lit zéro', () => {
  const bare = detectSupport(scope([]));
  for (const key of SENSORS) {
    assert.equal(bare[key].state, 'missing', key);
    assert.equal(bare[key].api, null);
    assert.equal(bare[key].name, null);
    assert.ok(isAbsent(bare[key].state));
  }
  assert.deepEqual(presentSensors(bare), []);
  assert.deepEqual(absentSensors(bare), [...SENSORS]);
  // Aucun de ces états n'est un nombre : rien ici ne peut être confondu avec 0.
  for (const state of STATES) assert.equal(typeof state, 'string');
});

test('un contexte non sûr est un état à lui seul, pas une absence de capteur', () => {
  const insecure = detectSupport(scope(['Accelerometer', 'Gyroscope'], { secure: false }));
  assert.equal(insecure.accelerometer.state, 'insecure');
  assert.equal(insecure.accelerometer.name, 'Accelerometer');   // le capteur existe bel et bien
  assert.equal(insecure.gyroscope.state, 'insecure');
  assert.ok(isAbsent('insecure'), 'un contexte non sûr ne livre rien, donc rien à afficher');
  const secure = detectSupport(scope(['Accelerometer'], { secure: true }));
  assert.equal(secure.accelerometer.state, 'idle');
});

test('detectSupport nomme l’interface trouvée, et préfère la générique', () => {
  const both = detectSupport(scope(['Accelerometer', 'DeviceMotionEvent']));
  assert.equal(both.accelerometer.api, 'generic');
  assert.equal(both.accelerometer.name, 'Accelerometer');

  const legacy = detectSupport(scope(['DeviceMotionEvent', 'DeviceOrientationEvent']));
  assert.equal(legacy.accelerometer.api, 'events');
  assert.equal(legacy.accelerometer.name, 'DeviceMotionEvent');
  assert.equal(legacy.orientation.api, 'events');
  assert.equal(legacy.gyroscope.api, 'events');
  // Aucun repli n'existe pour ceux-là : le dire vaut mieux que le suggérer.
  assert.equal(legacy.magnetometer.state, 'missing');
  assert.equal(legacy.light.state, 'missing');
  assert.equal(legacy.battery.state, 'missing');

  const abs = detectSupport(scope(['AbsoluteOrientationSensor', 'RelativeOrientationSensor']));
  assert.equal(abs.orientation.name, 'AbsoluteOrientationSensor', 'l’absolu passe avant le relatif');
});

test('la batterie se détecte sur navigator, et son retrait est un état normal', () => {
  const withBattery = detectSupport(scope([], { navigator: { getBattery() {} } }));
  assert.equal(withBattery.battery.api, 'navigator');
  assert.equal(withBattery.battery.name, 'navigator.getBattery');
  assert.equal(detectSupport(scope([], { navigator: {} })).battery.state, 'missing');
});

test('isSecure — sans la propriété, le protocole décide', () => {
  assert.equal(isSecure({ isSecureContext: true }), true);
  assert.equal(isSecure({ isSecureContext: false, location: { protocol: 'https:' } }), false);
  assert.equal(isSecure({ location: { protocol: 'https:', hostname: 'exemple.fr' } }), true);
  assert.equal(isSecure({ location: { protocol: 'http:', hostname: 'localhost' } }), true);
  assert.equal(isSecure({ location: { protocol: 'http:', hostname: 'exemple.fr' } }), false);
  assert.equal(isSecure({ location: { protocol: 'file:', hostname: '' } }), false);
  for (const junk of [null, undefined, 'https:', 42]) assert.equal(isSecure(junk), false);
});

test('needsGesture — la permission explicite se reconnaît au constructeur', () => {
  assert.equal(needsGesture({}), false);
  assert.equal(needsGesture({ DeviceOrientationEvent: {} }), false);
  assert.equal(needsGesture({ DeviceOrientationEvent: { requestPermission: () => {} } }), true);
  assert.equal(needsGesture({ DeviceMotionEvent: { requestPermission: () => {} } }), true);
  assert.equal(needsGesture(null), false);
});

test('errorKey — un rejet devient une phrase, jamais un vide', () => {
  assert.equal(errorKey({ error: { name: 'NotAllowedError' } }), 'sens.errDenied');
  assert.equal(errorKey({ name: 'SecurityError' }), 'sens.errDenied');
  assert.equal(errorKey({ name: 'NotReadableError' }), 'sens.errUnreadable');
  assert.equal(errorKey({ name: 'NotSupportedError' }), 'sens.errUnsupported');
  assert.equal(errorKey(new TypeError('nope')), 'sens.errUnsupported');
  assert.equal(errorKey(undefined), 'sens.errUnknown');
});

/* ------------------------------ Les nombres ------------------------------- */

test('finite — un trou reste un trou, il ne devient pas zéro', () => {
  for (const junk of [null, undefined, NaN, Infinity, -Infinity, '9.81', {}, [], true]) {
    assert.equal(finite(junk), null, String(junk));
  }
  assert.equal(finite(0), 0);
  assert.equal(finite(-9.81), -9.81);
});

test('norm — la norme n’est calculée que si les trois axes sont connus', () => {
  assert.equal(norm(vec(0, 0, 9.81)), 9.81);
  assert.equal(round(norm(vec(3, 4, 12)), 6), 13);
  assert.equal(norm(vec(0, 0, null)), null, 'un axe manquant ne vaut pas zéro');
  assert.equal(norm(vec('1', 2, 3)), null);
  assert.equal(isVec(vec(1, 2, 3)), true);
  assert.equal(isVec(vec(1, 2, null)), false);
  assert.ok(Math.abs(G - 9.80665) < 1e-9);
});

test('round — l’arrondi d’affichage conserve l’absence', () => {
  assert.equal(round(1.23456, 2), 1.23);
  assert.equal(round(-0.004, 2), 0, 'un -0 d’arrondi ne doit pas s’afficher avec un signe');
  assert.ok(!Object.is(round(-0.004, 2), -0));
  assert.equal(round(null), null);
  assert.equal(round(NaN, 3), null);
});

/* -------------------------- Unités des deux familles ---------------------- */

test('toDegPerSec — les rad/s de l’API générique deviennent des °/s', () => {
  assert.equal(round(toDegPerSec(Math.PI, 'generic'), 4), 180);
  assert.equal(toDegPerSec(90, 'events'), 90, 'devicemotion parle déjà en °/s');
  assert.equal(toDegPerSec(null, 'generic'), null);
  const v = rateVector(vec(Math.PI, 0, -Math.PI / 2), 'generic');
  assert.equal(round(v.x, 4), 180);
  assert.equal(v.y, 0);
  assert.equal(round(v.z, 4), -90);
});

/* ------------------------------- Orientation ------------------------------ */

const mul = (a, b) => {
  const out = new Array(9).fill(0);
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      for (let k = 0; k < 3; k += 1) out[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
    }
  }
  return out;
};
const transpose = (m) => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
const det = (m) => m[0] * (m[4] * m[8] - m[5] * m[7])
  - m[1] * (m[3] * m[8] - m[5] * m[6])
  + m[2] * (m[3] * m[7] - m[4] * m[6]);

test('rotationMatrix — orthonormale, de déterminant +1', () => {
  for (const [a, b, g] of [[0, 0, 0], [37, -18, 92], [359, 89, -179], [180, 45, 45]]) {
    const m = rotationMatrix(a, b, g);
    const product = mul(m, transpose(m));
    const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    product.forEach((v, i) => assert.ok(Math.abs(v - identity[i]) < 1e-9, `R·Rᵀ ≠ I pour ${a},${b},${g}`));
    assert.ok(Math.abs(det(m) - 1) < 1e-9, 'une rotation ne change pas les volumes');
  }
});

test('rotationMatrix — l’ordre est bien Z-X’-Y’’, pas un autre', () => {
  // Rotations élémentaires, dans la convention du W3C.
  const rz = (d) => rotationMatrix(d, 0, 0);
  const rx = (d) => rotationMatrix(0, d, 0);
  const ry = (d) => rotationMatrix(0, 0, d);
  const composed = mul(mul(rz(31), rx(17)), ry(-44));
  const direct = rotationMatrix(31, 17, -44);
  composed.forEach((v, i) => assert.ok(Math.abs(v - direct[i]) < 1e-9, 'la composition ne suit pas Z·X·Y'));
  // Et l'ordre inverse, lui, ne colle pas : la faute serait invisible sans ça.
  const wrong = mul(mul(ry(-44), rx(17)), rz(31));
  assert.ok(wrong.some((v, i) => Math.abs(v - direct[i]) > 1e-6), 'Y·X·Z donnerait la même matrice ?');
});

test('rotationMatrix — un angle manquant laisse l’axe au repos, il ne casse rien', () => {
  const m = rotationMatrix(null, undefined, NaN);
  [1, 0, 0, 0, 1, 0, 0, 0, 1].forEach((expected, i) => assert.ok(Math.abs(m[i] - expected) < 1e-12, `m${i}`));
});

test('cssMatrix3d — CSS lit en colonnes, et une matrice absurde rend l’identité', () => {
  assert.equal(cssMatrix3d(rotationMatrix(0, 0, 0)), 'matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1)');
  const m = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  assert.equal(cssMatrix3d(m), 'matrix3d(1,4,7,0,2,5,8,0,3,6,9,0,0,0,0,1)');
  assert.equal(cssMatrix3d(null), 'matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1)');
  assert.equal(cssMatrix3d([1, 2, NaN, 4, 5, 6, 7, 8, 9]), 'matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1)');
});

test('quaternionToAngles — le quaternion et les angles disent la même orientation', () => {
  // Quaternion construit depuis les mêmes angles, dans le même ordre Z-X'-Y''.
  const fromEuler = (a, b, g) => {
    const [ha, hb, hg] = [a, b, g].map((d) => (d * Math.PI) / 360);
    const [cz, sz] = [Math.cos(ha), Math.sin(ha)];
    const [cx, sx] = [Math.cos(hb), Math.sin(hb)];
    const [cy, sy] = [Math.cos(hg), Math.sin(hg)];
    return [
      sx * cy * cz - cx * sy * sz,
      cx * sy * cz + sx * cy * sz,
      cx * cy * sz + sx * sy * cz,
      cx * cy * cz - sx * sy * sz,
    ];
  };
  for (const [a, b, g] of [[0, 0, 0], [42, 30, -20], [300, -60, 75]]) {
    const back = quaternionToAngles(fromEuler(a, b, g));
    assert.ok(Math.abs(wrap360(back.alpha) - wrap360(a)) < 1e-6, `alpha ${a}`);
    assert.ok(Math.abs(back.beta - b) < 1e-6, `bêta ${b}`);
    assert.ok(Math.abs(back.gamma - g) < 1e-6, `gamma ${g}`);
  }
  assert.equal(quaternionToAngles([0, 0, 0, 0]), null, 'un quaternion nul n’oriente rien');
  assert.equal(quaternionToAngles(null), null);
  assert.equal(quaternionToAngles([1, 2, 3]), null);
  assert.equal(quaternionToAngles([NaN, 0, 0, 1]), null);
});

test('readOrientation — un événement hostile ne fait pas passer de valeur', () => {
  assert.deepEqual(readOrientation({ alpha: '90', beta: 12, gamma: null }),
    { alpha: null, beta: 12, gamma: null, absolute: false });
  assert.deepEqual(readOrientation({ alpha: -30, beta: 0, gamma: 0, absolute: true }),
    { alpha: 330, beta: 0, gamma: 0, absolute: true });
  assert.deepEqual(readOrientation(undefined),
    { alpha: null, beta: null, gamma: null, absolute: false });
  assert.equal(readOrientation({ absolute: 'oui' }).absolute, false);
});

test('wrap360 — les angles reviennent dans [0, 360[', () => {
  assert.equal(wrap360(0), 0);
  assert.equal(wrap360(360), 0);
  assert.equal(wrap360(-1), 359);
  assert.equal(wrap360(721), 1);
  assert.equal(wrap360(null), null);
});

/* --------------------------------- Boussole ------------------------------- */

test('compassHeading — un alpha relatif ne fabrique pas un nord', () => {
  assert.deepEqual(compassHeading({ alpha: 90, absolute: false }), { heading: null, source: null });
  assert.deepEqual(compassHeading({ alpha: 90, absolute: true }), { heading: 270, source: 'alpha' });
  assert.deepEqual(compassHeading({ webkitCompassHeading: 12.5, alpha: 90 }), { heading: 12.5, source: 'webkit' });
  // iOS rend une valeur négative quand le cap n'est pas disponible : ce n'est
  // pas un cap, et ça ne doit pas en devenir un.
  assert.deepEqual(compassHeading({ webkitCompassHeading: -1, alpha: 90, absolute: true }), { heading: 270, source: 'alpha' });
  assert.deepEqual(compassHeading({}), { heading: null, source: null });
  assert.deepEqual(compassHeading(null), { heading: null, source: null });
});

test('cardinal — seize aires de vent, et le tour complet revient au nord', () => {
  assert.equal(CARDINALS.length, 16);
  assert.equal(cardinal(0), 'n');
  assert.equal(cardinal(11.24), 'n');
  assert.equal(cardinal(11.26), 'nne');
  assert.equal(cardinal(90), 'e');
  assert.equal(cardinal(180), 's');
  assert.equal(cardinal(270), 'w');
  assert.equal(cardinal(359.9), 'n');
  assert.equal(cardinal(null), null);
  assert.equal(cardinal('90'), null);
});

test('headingAccuracy — une précision négative demande une calibration', () => {
  assert.deepEqual(headingAccuracy(-1), { level: 'calibrate', degrees: -1 });
  assert.equal(headingAccuracy(8).level, 'good');
  assert.equal(headingAccuracy(20).level, 'fair');
  assert.equal(headingAccuracy(45).level, 'poor');
  assert.deepEqual(headingAccuracy(null), { level: 'unknown', degrees: null });
  // L'événement Android ne donne pas de degrés : il donne un ordre.
  assert.equal(headingAccuracy(5, { needsCalibration: true }).level, 'calibrate');
});

/* ---------------------------------- Séries -------------------------------- */

test('pushPoint — la courbe ne descend pas à zéro parce que le capteur s’est tu', () => {
  const serie = createSeries(4);
  pushPoint(serie, 1, vec(null, null, null));
  assert.equal(serie.points.length, 0, 'un point vide n’entre pas');
  pushPoint(serie, 2, vec(1, null, 3));
  assert.deepEqual(serie.points[0], { t: 2, x: 1, y: null, z: 3 });
  for (const i of [3, 4, 5, 6]) pushPoint(serie, i, vec(i, i, i));
  assert.equal(serie.points.length, 4, 'la capacité borne la mémoire');
  assert.equal(serie.points[0].t, 3);
  assert.deepEqual(lastPoint(serie), { t: 6, x: 6, y: 6, z: 6 });
  clearSeries(serie);
  assert.equal(serie.points.length, 0);
  assert.deepEqual(lastPoint(serie), { t: 0, x: null, y: null, z: null });
});

test('seriesRange — une courbe plate garde une échelle lisible', () => {
  const serie = createSeries();
  assert.deepEqual(seriesRange(serie, 2), { min: -2, max: 2 });
  pushPoint(serie, 1, vec(0.01, 0, -0.02));
  assert.deepEqual(seriesRange(serie, 2), { min: -2, max: 2 }, 'un frémissement ne doit pas remplir l’écran');
  pushPoint(serie, 2, vec(0, 0, -20));
  const wide = seriesRange(serie, 2);
  assert.ok(wide.max >= 20 && wide.min <= -20, 'la crête doit tenir dans le cadre');
  assert.equal(wide.max, -wide.min, 'l’échelle reste symétrique autour de zéro');
});

test('createSeries — une capacité absurde retombe sur la valeur par défaut', () => {
  for (const junk of [0, -3, NaN, 'beaucoup', null]) {
    assert.equal(createSeries(junk).capacity, createSeries().capacity, String(junk));
  }
  assert.equal(createSeries(1e9).capacity, 5000, 'la mémoire d’une courbe reste bornée');
});

/* ------------------------------- Luminosité ------------------------------- */

test('luxLevel — un ordre de grandeur nommé, et rien pour une absence', () => {
  assert.equal(luxLevel(0), 'dark');
  assert.equal(luxLevel(20), 'dim');
  assert.equal(luxLevel(300), 'indoor');
  assert.equal(luxLevel(2000), 'bright');
  assert.equal(luxLevel(50000), 'sunlight');
  assert.equal(luxLevel(null), null);
  assert.equal(luxLevel(-1), null);
});

/* -------------------------------- Batterie -------------------------------- */

test('readBattery — l’absence de BatteryManager est nulle, pas vide', () => {
  assert.equal(readBattery(null), null);
  assert.equal(readBattery(undefined), null);
  assert.deepEqual(readBattery({ level: 0.42, charging: true, chargingTime: 1800, dischargingTime: Infinity }),
    { level: 0.42, charging: true, chargingTime: 1800, dischargingTime: null });
  // Un niveau trafiqué est ramené dans [0, 1] ; un état inconnu reste inconnu.
  assert.deepEqual(readBattery({ level: 7, charging: 'oui' }),
    { level: 1, charging: null, chargingTime: null, dischargingTime: null });
  assert.equal(readBattery({ level: '0.5' }).level, null);
});

test('batterySeconds et timeParts — « ∞ minutes » ne s’affiche pas', () => {
  assert.equal(batterySeconds(Infinity), null);
  assert.equal(batterySeconds(0), null);
  assert.equal(batterySeconds(-10), null);
  assert.equal(batterySeconds(90), 90);
  assert.deepEqual(timeParts(3600 + 1500), { hours: 1, minutes: 25 });
  assert.deepEqual(timeParts(59), { hours: 0, minutes: 1 });
  assert.equal(timeParts(Infinity), null);
  assert.equal(timeParts(null), null);
});

/* ----------------------------- Enregistrement ----------------------------- */

test('normalizeSettings — une préférence trafiquée ne décide de rien', () => {
  assert.deepEqual(normalizeSettings({ duration: 30 }), { duration: 30 });
  for (const junk of [7, '10', -1, null, undefined, {}, Infinity]) {
    assert.deepEqual(normalizeSettings({ duration: junk }), { duration: DEFAULTS.duration }, String(junk));
  }
  assert.ok(REC_DURATIONS.includes(DEFAULTS.duration));
});

test('addRecord — un capteur absent laisse une cellule vide, jamais un zéro', () => {
  const rec = createRecording(1000);
  addRecord(rec, {
    t: 1500,
    orientation: { alpha: 10, beta: null, gamma: 0 },
    heading: null,
    acceleration: vec(0, 0, 0),
    accelerationG: vec(0, 0, 9.81),
    rotationRate: vec(null, null, null),
    magneticField: vec(null, null, null),
    lux: null,
    proximity: null,
    batteryLevel: 0.5,
  });
  const csv = toCsv(rec);
  const [head, row] = csv.split('\n');
  assert.equal(head, CSV_COLUMNS.join(','));
  const cells = row.split(',');
  assert.equal(cells.length, CSV_COLUMNS.length);
  assert.equal(cells[CSV_COLUMNS.indexOf('t_ms')], '500', 'le temps est relatif au début');
  assert.equal(cells[CSV_COLUMNS.indexOf('alpha_deg')], '10');
  assert.equal(cells[CSV_COLUMNS.indexOf('beta_deg')], '', 'un angle absent est une cellule vide');
  assert.equal(cells[CSV_COLUMNS.indexOf('gamma_deg')], '0', 'un zéro mesuré reste un zéro');
  assert.equal(cells[CSV_COLUMNS.indexOf('acc_x_ms2')], '0');
  assert.equal(cells[CSV_COLUMNS.indexOf('rot_x_dps')], '', 'un gyroscope absent n’est pas immobile');
  assert.equal(cells[CSV_COLUMNS.indexOf('mag_x_ut')], '');
  assert.equal(cells[CSV_COLUMNS.indexOf('lux')], '');
  assert.equal(cells[CSV_COLUMNS.indexOf('accg_norm_ms2')], '9.81');
  assert.equal(cells[CSV_COLUMNS.indexOf('battery_level')], '0.5');
});

test('toCsv — la provenance des chiffres est écrite dans le fichier', () => {
  const rec = createRecording(0);
  addRecord(rec, { t: 0, rotationRate: vec(1, 2, 3) });
  assert.match(toCsv(rec, { api: 'generic' }), /# api=generic-sensor\n$/);
  assert.match(toCsv(rec, { api: 'events' }), /# api=device-events\n$/);
  assert.match(toCsv(rec), /# api=device-events\n$/);
  // Le CSV ne contient que des nombres produits ici : rien du système n'y est
  // recopié, donc rien ne peut y être injecté.
  const body = toCsv(rec).split('\n').slice(1, -2).join('\n');
  assert.ok(/^[0-9.,\-]*$/.test(body), `cellule non numérique : ${body}`);
});

test('toCsv — un enregistrement vide reste un fichier lisible', () => {
  const csv = toCsv(createRecording(0));
  const lines = csv.trim().split('\n');
  assert.equal(lines[0], CSV_COLUMNS.join(','));
  assert.equal(lines.length, 2);
  assert.equal(toCsv(null).split('\n')[0], CSV_COLUMNS.join(','));
});

test('recordingProgress — borné, et nul quand rien n’est commencé', () => {
  const rec = createRecording(1000);
  assert.equal(recordingProgress(rec, 1000, 10), 0);
  assert.equal(recordingProgress(rec, 6000, 10), 0.5);
  assert.equal(recordingProgress(rec, 99000, 10), 1);
  assert.equal(recordingProgress(rec, 500, 10), 0);
  assert.equal(recordingProgress(null, 1000, 10), 0);
  assert.equal(recordingProgress(rec, 1000, 0), 0);
});

test('csvName — un nom horodaté, et une date absurde ne casse rien', () => {
  assert.equal(csvName(new Date(2026, 7, 31, 9, 5, 3)), 'capteurs-2026-08-31-090503.csv');
  assert.match(csvName(new Date('nope')), /^capteurs-\d{4}-\d{2}-\d{2}-\d{6}\.csv$/);
  assert.match(csvName('hier'), /^capteurs-\d{4}-\d{2}-\d{2}-\d{6}\.csv$/);
});

/* ------------------------------ Le catalogue ------------------------------ */

test('l’outil est au catalogue, dans la famille Entrées et sorties', () => {
  const tool = byId('sensors');
  assert.ok(tool, 'l’outil manque au catalogue');
  assert.equal(tool.category, 'io');
  assert.equal(tool.icon, 'compass');
  assert.ok(ICON_NAMES.includes('compass'), 'l’icône compass manque à icons.js');
  assert.equal(TOOLS.filter((x) => x.id === 'sensors').length, 1);
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.sensors.${suffix}`] && FR[`tool.sensors.${suffix}`], suffix);
  }
});

test('toutes les clés « sens. » sont traduites, des deux côtés', () => {
  const sources = [read('public/js/tools/sensors.js'), read('public/js/lib/sensors.js')].join('\n');
  const keys = new Set([...sources.matchAll(/'(sens\.[A-Za-z0-9.]+)'/g)].map((m) => m[1]));
  // Les clés composées à la volée : chaque famille est déclarée dans le module.
  for (const key of SENSORS) keys.add(`sens.name.${key}`);
  for (const state of STATES) keys.add(`sens.state.${state}`);
  for (const point of CARDINALS) keys.add(`sens.cardinal.${point}`);
  for (const id of API_NOTES) keys.add(`sens.note.${id}`);
  for (const api of ['generic', 'events', 'navigator']) keys.add(`sens.api.${api}`);
  for (const level of ['good', 'fair', 'poor', 'calibrate', 'unknown']) keys.add(`sens.accuracy.${level}`);
  for (const level of ['dark', 'dim', 'indoor', 'bright', 'sunlight']) keys.add(`sens.lux.${level}`);
  for (const face of ['front', 'back', 'right', 'left', 'top', 'bottom']) keys.add(`sens.face.${face}`);
  for (const rose of ['n', 'e', 's', 'w']) keys.add(`sens.rose.${rose}`);
  assert.ok(keys.size > 90, `trop peu de clés relevées : ${keys.size}`);
  for (const key of keys) {
    assert.ok(FR[key], `${key} manque en français`);
    assert.ok(EN[key], `${key} manque en anglais`);
  }
});

test('l’écran documente ce que le code seul saurait — unités, signes, permission', () => {
  for (const catalogue of [FR, EN]) {
    assert.match(catalogue['sens.note.rate'], /devicemotion/);
    assert.ok(catalogue['sens.note.accelSign'].length > 80, 'la note sur les signes est trop courte');
    assert.ok(catalogue['sens.insecureBody'].length > 80, 'la note HTTPS est trop courte');
    assert.ok(catalogue['sens.gestureNote'].length > 60);
    assert.ok(catalogue['sens.batteryNote'].length > 80);
  }
  assert.match(FR['sens.note.rate'], /radians/);
  assert.match(EN['sens.note.rate'], /radians/);
  assert.match(FR['sens.supportHint'], /zéro/);
  assert.match(EN['sens.supportHint'], /zero/);
});

test('le module éteint tout en partant, et n’ouvre rien tout seul', () => {
  const source = read('public/js/tools/sensors.js');
  assert.match(source, /sak:unmount/, 'les capteurs doivent être arrêtés à la sortie');
  assert.match(source, /sensor\.stop\(\)/);
  assert.match(source, /removeEventListener\('devicemotion'/);
  assert.match(source, /clearInterval/);
  // La permission ne se demande que dans le gestionnaire du bouton : rien ne
  // doit s'ouvrir au montage.
  assert.match(source, /requestPermission\(\)/);
  assert.ok(!/^\s*start\(\);/m.test(source.split('/* -------------------------------- layout')[1] || ''),
    'l’outil ne doit pas démarrer les capteurs de lui-même');
  // Toute l'arithmétique vient de la bibliothèque, pas d'une copie locale.
  assert.match(source, /from '\.\.\/lib\/sensors\.js'/);
});

test('SENSOR_APIS ne décrit que des interfaces connues', () => {
  assert.deepEqual(Object.keys(SENSOR_APIS).sort(), [...SENSORS].sort());
  for (const key of SENSORS) {
    const spec = SENSOR_APIS[key];
    assert.ok(Array.isArray(spec.generic), key);
    assert.ok(spec.event === null || typeof spec.event === 'string', key);
  }
});

/* ------------------------------- Le montage ------------------------------- */

test('l’outil se monte dans les deux langues et ne laisse aucune clé brute', async () => {
  for (const language of ['fr', 'en']) {
    const dom = installMiniDom();
    setLang(language);
    try {
      const mod = (await import('../public/js/tools/sensors.js')).default;
      assert.equal(mod.id, 'sensors');
      const root = new MiniNode('div');
      mod.mount(root);
      assert.ok(root.walk().length > 60, `montage trop maigre en ${language}`);
      const text = textOf(root);
      assert.ok(text.length > 400, `l’écran ne rend presque rien en ${language}`);
      // Une clé de traduction manquante se voit : `t()` rend la clé elle-même.
      assert.doesNotMatch(text, /\bsens\.[a-zA-Z]/, `clé de traduction non résolue en ${language}`);
      root.fire('sak:unmount');
    } finally {
      dom.uninstall();
      setLang('fr');
    }
  }
});

test('sur une machine sans capteur, l’écran nomme les absents plutôt que d’afficher des zéros', async () => {
  const dom = installMiniDom();
  setLang('fr');
  try {
    const mod = (await import('../public/js/tools/sensors.js')).default;
    const root = new MiniNode('div');
    mod.mount(root);
    const text = textOf(root);
    // Node n'expose aucun de ces capteurs : les neuf lignes doivent le dire.
    const absent = text.split(FR['sens.state.missing']).length - 1;
    assert.ok(absent >= SENSORS.length, `seulement ${absent} capteurs annoncés absents`);
    for (const key of SENSORS) assert.ok(text.includes(FR[`sens.name.${key}`]), key);
    assert.ok(text.includes(FR['sens.noApi']), 'l’absence d’interface doit être écrite');
    root.fire('sak:unmount');
  } finally {
    dom.uninstall();
  }
});

test('un stockage trafiqué ne décide pas de la durée d’enregistrement', async () => {
  const dom = installMiniDom();
  setLang('fr');
  try {
    dom.storage.set('sak.v1.tool.sensors', JSON.stringify({ duration: 99999, __proto__: { polluted: true } }));
    const mod = (await import('../public/js/tools/sensors.js')).default;
    const root = new MiniNode('div');
    mod.mount(root);
    assert.equal({}.polluted, undefined, 'pollution de prototype');
    const text = textOf(root);
    assert.ok(!text.includes('99999'), 'une durée trafiquée est arrivée jusqu’à l’écran');
    // L'écriture du stockage est différée : c'est l'état en mémoire qui compte,
    // et il ne propose que des durées connues.
    const options = root.walk().filter((n) => n.tagName === 'OPTION');
    assert.equal(options.length, REC_DURATIONS.length);
    for (const option of options) {
      assert.ok(REC_DURATIONS.includes(Number(option.value)), String(option.value));
    }
    assert.equal(options.filter((o) => o.selected).length, 1, 'une seule durée retenue');
    root.fire('sak:unmount');
  } finally {
    dom.uninstall();
  }
});

test('le module ne parle à personne, et n’écrit pas de HTML', () => {
  for (const path of ['public/js/tools/sensors.js', 'public/js/lib/sensors.js']) {
    const code = read(path).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const forbidden of ['fetch(', 'XMLHttpRequest', 'WebSocket', 'innerHTML', 'eval(', 'console.']) {
      assert.ok(!code.includes(forbidden), `${path} contient ${forbidden}`);
    }
  }
  // La bibliothèque doit rester utilisable hors navigateur : aucun DOM dedans.
  const lib = read('public/js/lib/sensors.js');
  // `scope.navigator` est un paramètre reçu, pas le global : c'est justement
  // ce qui rend la détection testable sous Node.
  for (const dom of ['document', 'window.', 'globalThis.']) {
    assert.ok(!lib.includes(dom), `js/lib/sensors.js touche au DOM : ${dom}`);
  }
});
