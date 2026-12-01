/* Ticket #121 — mesure de bruit ambiant.

   L'outil a besoin d'un navigateur : un `MediaStream`, un `AnalyserNode`, une
   autorisation. Ce qui est testable est la couche dessous, et c'est
   précisément celle où se logeraient les fautes — une moyenne de décibels
   faite arithmétiquement, un chiffre en dB SPL sorti sans calibration, un
   traitement du navigateur laissé actif, une préférence relue d'un
   `localStorage` trafiqué.

   Le fil conducteur est celui du ticket : l'honnêteté est la fonctionnalité
   principale, donc c'est elle qui est épinglée en premier. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  DB_FLOOR, DEFAULTS, DURATIONS, HIST_STEP, MAX_OFFSET, MAX_SPL, MIN_SPL,
  OCTAVE_CENTERS, PERCENTILES, TARGET_POINTS, WEIGHTINGS,
  aWeightDb, addSample, addToBucket, bandLevels, bandPowers, binFrequency,
  bucketMs, calibrationOffset, clampDb, closeBucket, createBucket, createStats,
  csvName, energyMean, formatClock, isOffset, isWeighting, normalizeSettings,
  octaveEdges, parseReference, peaks, percentileLevel, rms, rmsToDbfs, summarize, toCsv, toSpl,
  weightingDelta,
} from '../public/js/lib/noise.js';
import {
  PROCESSING, audioDevices, buildAudioConstraints, checkProcessing, errorKey,
  isDeviceId, measurementConstraints, sanitizeLabel,
} from '../public/js/lib/mic-capture.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS, CATEGORIES, byId } from '../public/js/registry.js';
import { ICON_NAMES } from '../public/js/icons.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/* ------------------------- Aucun SPL sans calibration --------------------- */

test('sans calibration, aucun chiffre SPL n’est produit — même pas approximatif', () => {
  for (const junk of [null, undefined, NaN, Infinity, '100', {}, [], true]) {
    assert.equal(toSpl(-40, junk), null, `un décalage ${String(junk)} a produit un SPL`);
  }
  assert.equal(toSpl(-40, DEFAULTS.offset), null, 'le réglage par défaut ne doit pas calibrer');
  assert.equal(DEFAULTS.offset, null);
});

test('calibrationOffset — la différence entre la référence et ce que la machine mesure', () => {
  assert.equal(calibrationOffset(62, -38), 100);
  assert.equal(toSpl(-38, calibrationOffset(62, -38)), 62);
  // Le décalage est constant : un niveau 10 dB plus bas donne un SPL 10 dB plus bas.
  assert.equal(toSpl(-48, calibrationOffset(62, -38)), 52);
});

test('calibrationOffset — une référence hors du monde physique est refusée', () => {
  for (const ref of [-1, MAX_SPL + 0.1, 1e9, NaN, Infinity, 'abc', '62', null, undefined, {}, []]) {
    assert.equal(calibrationOffset(ref, -38), null, `référence acceptée : ${String(ref)}`);
  }
  assert.equal(calibrationOffset(MIN_SPL, -38), 38);
  assert.equal(calibrationOffset(MAX_SPL, -38), 178);
  // Un niveau mesuré impossible ne peut pas non plus servir de point d'appui.
  for (const measured of [1, -121, NaN, 'abc', null, undefined, {}]) {
    assert.equal(calibrationOffset(60, measured), null, `mesure acceptée : ${String(measured)}`);
  }
});

test('parseReference — un champ vide ne calibre pas sur le seuil d’audition', () => {
  // `Number('')` vaut 0 : sans ce garde-fou, un clic sur un formulaire vierge
  // calibrerait la mesure sur 0 dB SPL sans rien dire.
  for (const junk of ['', '   ', 'abc', '6 2', '1e3', null, undefined, {}, [], NaN]) {
    assert.equal(parseReference(junk), null, `entrée acceptée : ${String(junk)}`);
  }
  assert.equal(parseReference('62'), 62);
  assert.equal(parseReference(' 62.5 '), 62.5);
  assert.equal(parseReference('62,5'), 62.5, 'la virgule décimale doit passer');
  assert.equal(parseReference(62), 62);
  assert.equal(calibrationOffset(parseReference(''), -38), null);
});

test('isOffset — seul un nombre borné passe pour un décalage', () => {
  assert.ok(isOffset(100));
  assert.ok(!isOffset(MAX_OFFSET + 1));
  for (const junk of ['100', null, undefined, NaN, Infinity, {}, []]) assert.ok(!isOffset(junk));
});

/* ------------------------------ Les niveaux ------------------------------- */

test('rms et rmsToDbfs — le silence rend le plancher, pas −∞', () => {
  assert.equal(rms([0, 0, 0, 0]), 0);
  assert.equal(rmsToDbfs(0), DB_FLOOR);
  assert.equal(rmsToDbfs(-1), DB_FLOOR);
  assert.equal(rmsToDbfs(1), 0);
  assert.ok(Math.abs(rmsToDbfs(0.5) + 6.02) < 0.01);
  // La pleine échelle est un plafond : aucun signal numérique ne la dépasse.
  assert.equal(rmsToDbfs(4), 0);
  assert.equal(clampDb(NaN), DB_FLOOR);
});

test('rms — une trame vide, absurde ou trouée ne rend jamais NaN', () => {
  for (const junk of [null, undefined, [], {}, 42]) assert.equal(rms(junk), 0);
  assert.equal(rms([NaN, NaN]), 0);
  // Une valeur illisible est ignorée, elle ne contamine pas la trame.
  assert.equal(rms([1, NaN, 1]), 1);
});

test('energyMean — la moyenne est énergétique, jamais arithmétique', () => {
  assert.equal(energyMean([60, 60]), 60);
  // 60 dB et 70 dB font 67,4 dB en énergie, pas 65 : c'est tout l'intérêt.
  const mixed = energyMean([60, 70]);
  assert.ok(Math.abs(mixed - 67.4) < 0.1, `moyenne énergétique inattendue : ${mixed}`);
  assert.ok(mixed > 65, 'une moyenne arithmétique se serait glissée là');
  assert.equal(energyMean([]), null);
  assert.equal(energyMean('60'), null);
});

/* ----------------------------- Pondération A ------------------------------ */

test('aWeightDb — la courbe normalisée, à 1 kHz et sur les octaves', () => {
  assert.ok(Math.abs(aWeightDb(1000)) < 0.05, 'la pondération A vaut 0 dB à 1 kHz');
  // Valeurs tabulées de la CEI 61672-1, à 0,2 dB près.
  const table = [[31.5, -39.4], [63, -26.2], [125, -16.1], [250, -8.6], [500, -3.2],
    [2000, 1.2], [4000, 1.0], [8000, -1.1], [16000, -6.6]];
  for (const [freq, expected] of table) {
    assert.ok(Math.abs(aWeightDb(freq) - expected) < 0.2,
      `A(${freq}) = ${aWeightDb(freq).toFixed(2)}, attendu ${expected}`);
  }
  // Elle atténue les graves bien plus que les aigus : c'est le reproche qu'on
  // lui fait, et la raison pour laquelle la courbe brute reste offerte.
  assert.ok(aWeightDb(31.5) < aWeightDb(125));
  assert.equal(aWeightDb(0), DB_FLOOR);
  assert.equal(aWeightDb('abc'), DB_FLOOR);
});

test('weightingDelta — un grave pur est écrasé, un 1 kHz ne bouge pas', () => {
  const rate = 48000;
  const bins = 1024;
  const spectrumAt = (freq) => {
    const mags = new Float32Array(bins);
    let best = 1;
    for (let i = 1; i < bins; i += 1) {
      if (Math.abs(binFrequency(i, bins, rate) - freq) < Math.abs(binFrequency(best, bins, rate) - freq)) best = i;
    }
    mags[best] = 1;
    return mags;
  };

  assert.ok(Math.abs(weightingDelta(spectrumAt(1000), rate, 'A')) < 0.5);
  assert.ok(weightingDelta(spectrumAt(50), rate, 'A') < -25, 'un 50 Hz doit être fortement atténué');
  // Sans pondération, il n'y a par définition aucun écart.
  assert.equal(weightingDelta(spectrumAt(50), rate, 'Z'), 0);
  // Un spectre vide ne fait pas dériver le niveau.
  assert.equal(weightingDelta(new Float32Array(bins), rate, 'A'), 0);
  assert.equal(weightingDelta(null, rate, 'A'), 0);
});

/* --------------------------- Bandes d'octave ------------------------------ */

test('les bandes couvrent le spectre audible, chacune une octave', () => {
  assert.deepEqual([...OCTAVE_CENTERS], [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]);
  for (const center of OCTAVE_CENTERS) {
    const { low, high } = octaveEdges(center);
    assert.ok(Math.abs(high / low - 2) < 1e-9, `la bande ${center} ne fait pas une octave`);
    assert.ok(low < center && center < high);
  }
});

test('bandLevels — la bande qui porte le son est la plus forte, les autres sont vides', () => {
  const rate = 48000;
  const bins = 2048;
  const mags = new Float32Array(bins);
  for (let i = 1; i < bins; i += 1) {
    const freq = binFrequency(i, bins, rate);
    if (freq > 900 && freq < 1100) mags[i] = 1;
  }
  const bands = bandLevels(mags, rate, { weighting: 'Z', overallDb: -30 });
  assert.equal(bands.length, OCTAVE_CENTERS.length);
  const loudest = bands.reduce((a, b) => (b.db > a.db ? b : a));
  assert.equal(loudest.center, 1000);
  // Toute l'énergie est dans une seule bande : elle vaut donc le niveau global.
  assert.ok(Math.abs(loudest.db - (-30)) < 0.2, `bande à ${loudest.db}`);
  // Une bande couverte par le spectre mais sans énergie tombe au plancher.
  const silent = bands.find((b) => b.center === 31.5);
  assert.equal(silent.db, DB_FLOOR);
  assert.equal(silent.empty, false, 'la bande existe : elle est silencieuse, pas absente');
  assert.ok(!bands.some((b) => b.empty), 'à 48 kHz, toutes les bandes sont couvertes');
});

test('bandLevels — une bande au-delà de Nyquist est dite absente, pas silencieuse', () => {
  // À 8 kHz d'échantillonnage, rien au-dessus de 4 kHz n'est mesurable : les
  // bandes 8 k et 16 k n'existent pas, et le dire n'est pas la même chose que
  // de les afficher à zéro.
  const mags = new Float32Array(512).fill(0.01);
  const bands = bandLevels(mags, 8000, { weighting: 'Z', overallDb: -30 });
  const absent = bands.filter((b) => b.empty).map((b) => b.center);
  assert.deepEqual(absent, [8000, 16000]);
  for (const band of bands) assert.ok(Number.isFinite(band.db));
});

test('bandLevels — un spectre absent ou absurde rend des bandes vides, pas NaN', () => {
  for (const junk of [null, undefined, new Float32Array(0)]) {
    const bands = bandLevels(junk, 48000, { weighting: 'A', overallDb: -20 });
    assert.equal(bands.length, OCTAVE_CENTERS.length);
    for (const band of bands) {
      assert.ok(Number.isFinite(band.db), 'un niveau de bande n’est pas fini');
      assert.equal(band.empty, true);
    }
  }
  assert.equal(bandPowers(new Float32Array(16), 0, 'Z').total, 0);
});

/* ------------------------------ Statistiques ------------------------------ */

test('summarize — Leq, extrêmes et percentiles d’une mesure connue', () => {
  const stats = createStats();
  // Neuf trames à −60 dB, une à −20 : la pointe est rare mais elle domine
  // l'énergie, ce qu'un Leq honnête doit montrer.
  for (let i = 0; i < 9; i += 1) addSample(stats, -60);
  addSample(stats, -20);
  const out = summarize(stats);
  assert.equal(out.count, 10);
  assert.equal(out.min, -60);
  assert.equal(out.max, -20);
  assert.ok(out.leq > -31 && out.leq < -29, `Leq inattendu : ${out.leq}`);
  // Le bruit de fond est bien −60, la pointe est bien dans L10.
  assert.ok(Math.abs(out.percentiles[90] - (-60)) <= HIST_STEP);
  assert.ok(Math.abs(out.percentiles[50] - (-60)) <= HIST_STEP);
  assert.ok(out.percentiles[10] >= -21);
  assert.deepEqual(Object.keys(out.percentiles).map(Number), [...PERCENTILES]);
});

test('summarize — une mesure vide ne rend rien plutôt que zéro', () => {
  const out = summarize(createStats());
  assert.equal(out.count, 0);
  assert.equal(out.leq, null);
  assert.equal(out.min, null);
  assert.equal(out.max, null);
  assert.deepEqual(out.percentiles, {});
  assert.equal(percentileLevel(createStats(), 50), null);
});

test('percentileLevel — L90 est bien le niveau dépassé 90 % du temps', () => {
  const stats = createStats();
  for (let i = 0; i < 100; i += 1) addSample(stats, -80 + i * 0.5);
  // Distribution uniforme de −80 à −30,5 : L90 est proche du dixième du bas.
  const l90 = percentileLevel(stats, 90);
  const l10 = percentileLevel(stats, 10);
  assert.ok(l90 < l10, 'L90 doit être sous L10 : c’est le bruit de fond');
  assert.ok(Math.abs(l90 - (-75.5)) <= 1, `L90 = ${l90}`);
  assert.ok(Math.abs(l10 - (-35.5)) <= 1, `L10 = ${l10}`);
  // `Number(null)` vaut 0, qui est un percentile valable : le module exige donc
  // un vrai nombre, sans quoi un trou passerait pour « le niveau maximal ».
  for (const junk of [-1, 101, NaN, 'abc', null, undefined, '50']) {
    assert.equal(percentileLevel(stats, junk), null, `percentile accepté : ${String(junk)}`);
  }
  assert.equal(percentileLevel(stats, 0), summarize(stats).max);
});

test('addSample — une trame illisible n’entre pas dans les statistiques', () => {
  const stats = createStats();
  addSample(stats, -50);
  for (const junk of [NaN, Infinity, 'abc', null, undefined, {}]) addSample(stats, junk);
  assert.equal(stats.count, 1);
  // Un niveau hors bornes est ramené dans le monde physique, pas rejeté.
  addSample(stats, 900);
  assert.equal(summarize(stats).max, 0);
});

/* ------------------------------- La courbe -------------------------------- */

test('bucketMs — le nombre de points reste tenable, de la minute à la nuit', () => {
  for (const duration of DURATIONS) {
    const size = bucketMs(duration);
    assert.ok(size >= 200 && size <= 120000, `intervalle absurde pour ${duration} s`);
    const points = (duration * 1000) / size;
    assert.ok(points <= TARGET_POINTS + 1, `${points} points pour ${duration} s`);
    assert.ok(points >= 100, `trop peu de points pour ${duration} s : ${points}`);
  }
  assert.equal(bucketMs(0), 1000);
  assert.equal(bucketMs('abc'), 1000);
});

test('closeBucket — un point porte son Leq, son minimum et son maximum', () => {
  const bucket = createBucket(1000);
  assert.equal(closeBucket(bucket), null, 'un point sans mesure n’est pas un point');
  addToBucket(bucket, -60);
  addToBucket(bucket, -40);
  addToBucket(bucket, 'abc');
  const out = closeBucket(bucket);
  assert.equal(out.start, 1000);
  assert.equal(out.count, 2);
  assert.equal(out.min, -60);
  assert.equal(out.max, -40);
  assert.ok(out.leq > -43.1 && out.leq < -42.9, `Leq du point : ${out.leq}`);
});

test('peaks — les pointes sont horodatées, et une seule ne compte pas trois fois', () => {
  const points = [];
  for (let i = 0; i < 20; i += 1) points.push({ start: i * 1000, leq: -60, min: -62, max: -60 });
  points[5].max = -20;
  points[6].max = -21;      // la même porte qui claque, une seconde plus tard
  points[15].max = -30;
  const found = peaks(points, 3, 4000);
  assert.equal(found.length, 3);
  assert.deepEqual(found.map((p) => p.start), [5000, 15000, 0].sort((a, b) => a - b).slice(0, 3));
  assert.ok(!found.some((p) => p.start === 6000), 'la pointe voisine a été comptée deux fois');
  assert.deepEqual(peaks([], 3), []);
  assert.deepEqual(peaks(null, 3), []);
});

test('formatClock — la durée écoulée reste lisible passé l’heure', () => {
  assert.equal(formatClock(0), '0:00');
  assert.equal(formatClock(65), '1:05');
  assert.equal(formatClock(3661), '1:01:01');
  assert.equal(formatClock(-5), '0:00');
  assert.equal(formatClock('abc'), '0:00');
});

/* -------------------------------- Export ---------------------------------- */

test('toCsv — colonnes en dBFS seules tant qu’il n’y a pas de calibration', () => {
  const points = [
    { start: 1000, leq: -50.25, min: -55, max: -45 },
    { start: 2000, leq: -48, min: -52, max: -40 },
  ];
  const csv = toCsv(points, { weighting: 'A', offset: null, startedAt: 1000 });
  const lines = csv.trim().split('\n');
  assert.equal(lines[0], 'timestamp_iso,elapsed_s,leq_dbfs_a,min_dbfs_a,max_dbfs_a');
  assert.ok(!csv.includes('spl'), 'un CSV non calibré ne doit porter aucune colonne SPL');
  assert.equal(lines.length, 3);
  assert.ok(lines[1].startsWith('1970-01-01T00:00:01.000Z,0.0,-50.3,-55.0,-45.0'));
  assert.ok(lines[2].startsWith('1970-01-01T00:00:02.000Z,1.0,'));
});

test('toCsv — les colonnes SPL n’apparaissent qu’avec un décalage valable', () => {
  const points = [{ start: 0, leq: -50, min: -55, max: -45 }];
  const csv = toCsv(points, { weighting: 'Z', offset: 100, startedAt: 0 });
  assert.equal(csv.trim().split('\n')[0],
    'timestamp_iso,elapsed_s,leq_dbfs_z,min_dbfs_z,max_dbfs_z,leq_db_spl_est_z,min_db_spl_est_z,max_db_spl_est_z');
  assert.ok(csv.includes('50.0,45.0,55.0'), 'les niveaux SPL estimés manquent');
  // Un décalage illisible retire les colonnes plutôt que d'écrire n'importe quoi.
  assert.ok(!toCsv(points, { weighting: 'Z', offset: '100' }).includes('spl'));
});

test('toCsv — aucune cellule ne peut passer pour une formule de tableur', () => {
  const csv = toCsv([{ start: 0, leq: -50, min: -55, max: -45 }], { weighting: 'A', offset: 100 });
  for (const line of csv.trim().split('\n')) {
    for (const cell of line.split(',')) {
      assert.ok(!/^[=+@\t\r]/.test(cell), `cellule suspecte : ${cell}`);
    }
  }
  // Une liste absurde ne produit qu'un en-tête, jamais une ligne bancale.
  assert.equal(toCsv(null, {}).trim().split('\n').length, 1);
  assert.equal(toCsv([{ start: 0, leq: 'abc' }], {}).trim().split('\n').length, 1);
});

test('csvName — un horodatage, et rien qui nomme l’appareil', () => {
  const name = csvName(new Date(2026, 7, 31, 14, 25, 30));
  assert.equal(name, 'bruit-2026-08-31-142530.csv');
  assert.match(csvName('pas une date'), /^bruit-\d{4}-\d{2}-\d{2}-\d{6}\.csv$/);
});

/* ----------------------------- Les préférences ---------------------------- */

test('normalizeSettings — un localStorage trafiqué ne décide de rien', () => {
  assert.deepEqual(normalizeSettings(undefined), { ...DEFAULTS });
  assert.deepEqual(normalizeSettings({ duration: 999999, weighting: 'X', offset: 1e9, wakeLock: 'oui' }),
    { ...DEFAULTS });
  assert.deepEqual(normalizeSettings({ duration: 3600, weighting: 'Z', offset: 100, wakeLock: true }),
    { duration: 3600, weighting: 'Z', offset: 100, wakeLock: true });
  // Les clés qui polluent un prototype n'entrent pas non plus.
  const hostile = JSON.parse('{"__proto__": {"duration": 1}, "duration": 60}');
  assert.equal(normalizeSettings(hostile).duration, 60);
  assert.equal({}.duration, undefined);
  for (const junk of [null, 'x', 42, []]) assert.deepEqual(normalizeSettings(junk), { ...DEFAULTS });
});

test('les durées offertes vont de la minute à plusieurs heures', () => {
  assert.equal(DURATIONS[0], 60);
  assert.ok(DURATIONS[DURATIONS.length - 1] >= 4 * 3600, 'aucune mesure de plusieurs heures');
  assert.deepEqual([...DURATIONS].sort((a, b) => a - b), [...DURATIONS]);
  assert.deepEqual([...WEIGHTINGS], ['A', 'Z']);
  assert.ok(isWeighting('A') && isWeighting('Z') && !isWeighting('C') && !isWeighting(''));
});

/* --------------------- La capture, et son refus de mentir ----------------- */

test('checkProcessing — un seul traitement actif suffit à refuser la mesure', () => {
  assert.deepEqual([...PROCESSING], ['autoGainControl', 'noiseSuppression', 'echoCancellation']);
  const allOff = { autoGainControl: false, noiseSuppression: false, echoCancellation: false };
  assert.equal(checkProcessing(allOff).ok, true);
  assert.deepEqual(checkProcessing(allOff).off, [...PROCESSING]);

  const gain = checkProcessing({ ...allOff, autoGainControl: true });
  assert.equal(gain.ok, false);
  assert.deepEqual(gain.forced, ['autoGainControl']);

  const all = checkProcessing({ autoGainControl: true, noiseSuppression: true, echoCancellation: true });
  assert.equal(all.ok, false);
  assert.equal(all.forced.length, 3);
});

test('checkProcessing — le silence du navigateur n’est pas une preuve d’extinction', () => {
  const none = checkProcessing({});
  assert.equal(none.ok, true, 'un navigateur muet ne doit pas bloquer la mesure');
  assert.deepEqual(none.unknown, [...PROCESSING]);
  assert.deepEqual(none.forced, []);
  // Une valeur qui n'est pas un booléen n'est pas une réponse.
  const fuzzy = checkProcessing({ autoGainControl: 'false', noiseSuppression: 1, echoCancellation: null });
  assert.deepEqual(fuzzy.unknown, [...PROCESSING]);
  for (const junk of [null, undefined, 'x', 42, []]) {
    assert.deepEqual(checkProcessing(junk).unknown, [...PROCESSING]);
  }
});

test('buildAudioConstraints — les trois traitements coupés, une voie, aucune vidéo', () => {
  const c = buildAudioConstraints();
  assert.equal(c.video, false, 'un sonomètre n’a rien à filmer');
  for (const flag of PROCESSING) assert.deepEqual(c.audio[flag], { ideal: false });
  assert.deepEqual(c.audio.channelCount, { ideal: 1 });
  assert.ok(!('deviceId' in c.audio));
  assert.deepEqual(measurementConstraints(), c.audio);
});

test('buildAudioConstraints — un deviceId douteux n’entre pas dans la contrainte', () => {
  assert.deepEqual(buildAudioConstraints({ deviceId: 'abc-123_XY=' }).audio.deviceId, { exact: 'abc-123_XY=' });
  for (const junk of ['', '  ', 'a b', '<script>', 'x'.repeat(600), null, 42, {}, ['a']]) {
    assert.ok(!('deviceId' in buildAudioConstraints({ deviceId: junk }).audio),
      `deviceId accepté : ${String(junk)}`);
    assert.ok(!isDeviceId(junk));
  }
});

test('audioDevices — seules les entrées audio, nettoyées et bornées', () => {
  const list = [
    { kind: 'videoinput', deviceId: 'cam', label: 'Caméra' },
    { kind: 'audioinput', deviceId: 'mic1', label: 'Micro interne' },
    { kind: 'audioinput', deviceId: 'mic2', label: '' },
    { kind: 'audiooutput', deviceId: 'spk', label: 'Haut-parleurs' },
    { kind: 'audioinput', deviceId: 'a b', label: 'refusé' },
    null,
  ];
  const out = audioDevices(list, (n) => `Micro ${n}`);
  assert.deepEqual(out.map((d) => d.deviceId), ['mic1', 'mic2']);
  assert.equal(out[1].label, 'Micro 2', 'un périphérique anonyme garde un nom de repli');
  assert.deepEqual(audioDevices(null), []);
  assert.equal(audioDevices(Array.from({ length: 40 }, (_, i) => ({
    kind: 'audioinput', deviceId: `d${i}`, label: `m${i}`,
  }))).length, 16);
});

test('sanitizeLabel — un libellé du système ne renverse pas le menu', () => {
  assert.equal(sanitizeLabel('  Micro   interne  '), 'Micro interne');
  assert.equal(sanitizeLabel('Micro‮interne'), 'Micro interne');
  assert.equal(sanitizeLabel('a b'), 'a b');
  assert.equal(sanitizeLabel('x'.repeat(500)).length, 72);
  assert.equal(sanitizeLabel('', 'repli'), 'repli');
  assert.equal(sanitizeLabel(null, 'repli'), 'repli');
});

test('errorKey — un rejet devient une phrase, jamais un DOMException', () => {
  assert.equal(errorKey({ name: 'NotAllowedError' }), 'mic.errDenied');
  assert.equal(errorKey({ name: 'NotFoundError' }), 'mic.errNoDevice');
  assert.equal(errorKey({ name: 'NotReadableError' }), 'mic.errBusy');
  assert.equal(errorKey({ name: 'OverconstrainedError' }), 'mic.errConstraint');
  for (const junk of [null, undefined, {}, 'boom', new Error('x')]) {
    assert.equal(errorKey(junk), 'mic.errUnknown');
  }
  for (const key of ['mic.errDenied', 'mic.errNoDevice', 'mic.errBusy', 'mic.errConstraint',
    'mic.errUnknown', 'mic.errNoApi']) {
    assert.ok(EN[key] && FR[key], `${key} n’est pas traduit`);
  }
  for (const flag of PROCESSING) assert.ok(EN[`mic.proc.${flag}`] && FR[`mic.proc.${flag}`], flag);
});

/* ------------------------- L'outil dans l'application --------------------- */

test('l’outil rejoint la famille « Entrées et sorties »', () => {
  const tool = byId('noise-meter');
  assert.ok(tool, 'l’outil manque au catalogue');
  assert.equal(tool.category, 'io');
  assert.equal(tool.icon, 'activity');
  assert.ok(ICON_NAMES.includes(tool.icon));
  assert.ok(CATEGORIES.includes('io'), 'la famille io manque au registre');
  assert.ok(EN['cat.io'] && FR['cat.io']);
  assert.equal(TOOLS.filter((x) => x.id === 'noise-meter').length, 1);
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.noise-meter.${suffix}`] && FR[`tool.noise-meter.${suffix}`], suffix);
  }
});

test('toutes les clés « nm. » du module sont traduites, des deux côtés', () => {
  const source = read('public/js/tools/noise-meter.js');
  const keys = new Set([...source.matchAll(/t\('(nm\.[A-Za-z0-9.]+)'/g)].map((m) => m[1]));
  assert.ok(keys.size > 40, `trop peu de clés relevées : ${keys.size}`);
  for (const key of keys) {
    assert.ok(FR[key], `${key} manque en français`);
    assert.ok(EN[key], `${key} manque en anglais`);
  }
});

test('le module relâche le micro en partant, et ne rejoue rien', () => {
  const source = read('public/js/tools/noise-meter.js');
  assert.match(source, /sak:unmount/, 'le micro doit être relâché à la sortie');
  assert.match(source, /releaseStream/);
  // Rien n'est branché sur la sortie audio : un sonomètre qui se rejoue
  // lui-même dans les haut-parleurs mesurerait sa propre boucle.
  assert.ok(!/connect\(\s*audio\.destination/.test(source), 'le micro est rejoué dans la sortie');
  // Les traitements coupés viennent de la brique partagée, pas d'une copie.
  assert.match(source, /from '\.\.\/lib\/mic-capture\.js'/);
  assert.match(source, /from '\.\.\/lib\/noise\.js'/);
});

test('l’honnêteté est écrite dans l’interface, pas seulement dans le code', () => {
  // Chaque endroit qui affiche un SPL doit dire que c'est une estimation de
  // l'utilisateur : c'est la promesse centrale du ticket.
  for (const catalogue of [FR, EN]) {
    assert.match(catalogue['nm.splEstimate'], /SPL/);
    assert.match(catalogue['nm.honesty1'], /dBFS/);
    assert.ok(catalogue['nm.calibWarn'].length > 80, 'l’avertissement de calibration est trop court');
  }
  assert.match(FR['nm.splEstimate'], /estimation/i);
  assert.match(EN['nm.splEstimate'], /estimate/i);
});
