/* Le spectrogramme audio. Le décodage, le canvas et le worker vivent dans le
   navigateur ; tout le calcul est dans `js/lib/spectrogram.js` et se vérifie
   ici, sur des signaux synthétiques dont on connaît la réponse : une
   sinusoïde tombe dans son bin, une sinusoïde pleine échelle vaut 0 dB, un
   bruit coupé à 16 kHz montre sa coupure, une sinusoïde stéréo à 1 kHz et
   0 dBFS fait 0 LUFS. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  LIMITS, makeFft, hann, hopFor, pickChannels, stft, levels, basics, loudness, truePeak,
  bandEnergies, detectCutoffs, findPeaks, nearestNote, niceTicks, logTicks, freqToUnit, unitToFreq,
  MAGMA, renderImage, autoRange, parseMarkers, sniffSampleRate, analyse, SAVED_VERSION, savedAnalysis,
} from '../public/js/lib/spectrogram.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { APP_SCRIPTS } from '../public/js/trusted.js';

const sine = (hz, sr, seconds, amp = 1, phase = 0) => {
  const x = new Float32Array(Math.round(sr * seconds));
  for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin((2 * Math.PI * hz * i) / sr + phase);
  return x;
};

/* Générateur pseudo-aléatoire reproductible : un test ne dépend pas du hasard. */
const noise = (n, seed = 1) => {
  const x = new Float32Array(n);
  let s = seed >>> 0;
  for (let i = 0; i < n; i++) { s = (s * 1664525 + 1013904223) >>> 0; x[i] = (s / 2 ** 32) * 2 - 1; }
  return x;
};

/* ----------------------------------- FFT ---------------------------------- */

test('makeFft — identique à une DFT directe', () => {
  const n = 64;
  const fft = makeFft(n);
  const x = noise(n, 7);
  const re = Float64Array.from(x), im = new Float64Array(n);
  fft(re, im);
  for (let k = 0; k < n; k++) {
    let r = 0, i = 0;
    for (let j = 0; j < n; j++) { r += x[j] * Math.cos((2 * Math.PI * k * j) / n); i -= x[j] * Math.sin((2 * Math.PI * k * j) / n); }
    assert.ok(Math.abs(re[k] - r) < 1e-9 && Math.abs(im[k] - i) < 1e-9, `bin ${k}`);
  }
});

test('makeFft — refuse une taille qui n’est pas une puissance de 2', () => {
  for (const bad of [0, 1, 3, 1000, 2.5, -8]) assert.throws(() => makeFft(bad), RangeError);
});

test('hann — symétrique, nulle aux bords, comme numpy.hanning', () => {
  const w = hann(2048);
  assert.equal(w[0], 0); assert.ok(Math.abs(w[2047]) < 1e-15);
  assert.ok(Math.abs(w[100] - w[1947]) < 1e-15);
  let sum = 0; for (const v of w) sum += v;
  assert.ok(Math.abs(sum - 1023.5) < 1e-9);
});

/* ---------------------------------- STFT ---------------------------------- */

test('stft — une sinusoïde pleine échelle tombe dans son bin, à 0 dB', () => {
  const sr = 48000, n = 2048, bin = 100, hz = (bin * sr) / n;
  const spec = stft([sine(hz, sr, 1)], sr, { fftSize: n });
  assert.equal(spec.bins, 1025);
  const col = 10 * spec.bins;
  let best = 0; for (let k = 1; k < spec.bins; k++) if (spec.db[col + k] > spec.db[col + best]) best = k;
  assert.equal(best, bin);
  assert.ok(Math.abs(spec.db[col + bin]) < 0.05, `niveau ${spec.db[col + bin]}`);
  assert.ok(spec.db[col + 400] < -100, 'loin de la raie, le spectre est vide');
});

test('stft — pas de 10 ms, colonnes plafonnées, trames silencieuses hors du spectre moyen', () => {
  assert.equal(hopFor(48000 * 30, 48000, 2048), 480);
  assert.equal(hopFor(44100, 44100, 2048), 441);
  assert.ok(hopFor(48000 * 3600 * 3, 48000, 2048) > 480, 'un fichier de 3 h allonge le pas');
  const sr = 8000;
  const x = new Float32Array(sr * 4);
  x.set(sine(1000, sr, 2), 0);                    // 2 s de son, 2 s de silence
  const spec = stft([x], sr, { fftSize: 256, maxColumns: 50 });
  assert.equal(spec.columns, 50);
  assert.ok(spec.framesKept > 0 && spec.framesKept < spec.frames);
  assert.ok(Math.abs(spec.avgDb[32]) < 0.5, 'le silence ne dilue pas le spectre moyen');
});

test('pickChannels — moyenne, gauche, droite, mono', () => {
  assert.deepEqual(pickChannels(2, 'mix'), [0, 1]);
  assert.deepEqual(pickChannels(2, 'left'), [0]);
  assert.deepEqual(pickChannels(2, 'right'), [1]);
  assert.deepEqual(pickChannels(1, 'right'), [0]);
  assert.deepEqual(pickChannels(6, 'nimporte'), [0, 1, 2, 3, 4, 5]);
});

/* ------------------------------- Niveaux ---------------------------------- */

test('levels et basics — crête, RMS, écrêtage, corrélation', () => {
  const sr = 48000;
  const l = sine(440, sr, 1, 0.5), r = Float32Array.from(l, (v) => -v);
  const lv = levels([l, l], sr, 100);
  assert.equal(lv.peak.length, 10);
  assert.ok(Math.abs(lv.peak[3] - 20 * Math.log10(0.5)) < 0.01);
  assert.ok(Math.abs(lv.rms[3] - (20 * Math.log10(0.5) - 3.0103)) < 0.05);
  const b = basics([l, r]);
  assert.ok(Math.abs(b.correlation + 1) < 1e-6, 'polarités opposées : −1');
  assert.equal(b.clipped, 0);
  assert.equal(basics([Float32Array.of(0, 1, -1.2, 0.3)]).clipped, 2);
  assert.equal(basics([sine(100, sr, 0.1)]).correlation, null, 'mono : pas de corrélation');
});

/* ------------------------------ Sonie et crête ----------------------------- */

test('loudness — sinusoïde stéréo à 1 kHz et 0 dBFS : 0 LUFS, LRA nulle', () => {
  const sr = 48000, x = sine(997, sr, 6);
  const { integrated, range } = loudness([x, x], sr);
  assert.ok(Math.abs(integrated) < 0.15, `intégrée ${integrated}`);
  assert.ok(Math.abs(range) < 0.1, `plage ${range}`);
  const mono = loudness([x], sr).integrated;
  assert.ok(Math.abs(mono + 3.01) < 0.15, `mono ${mono}`);
  const at441 = loudness([sine(997, 44100, 6), sine(997, 44100, 6)], 44100).integrated;
  assert.ok(Math.abs(at441) < 0.15, `44,1 kHz : ${at441}`);
});

test('loudness — le silence n’a pas de sonie, la porte relative écarte les passages calmes', () => {
  const sr = 48000;
  assert.deepEqual(loudness([new Float32Array(sr * 5)], sr), { integrated: null, range: null });
  const x = new Float32Array(sr * 10);
  x.set(sine(997, sr, 5, 1), 0);
  x.set(sine(997, sr, 5, 0.01), sr * 5);           // −40 dB : sous la porte relative
  const { integrated } = loudness([x, x], sr);
  assert.ok(Math.abs(integrated) < 0.3, `intégrée ${integrated}`);
});

test('truePeak — retrouve la crête entre deux échantillons', () => {
  const sr = 48000;
  // Sinusoïde à fs/4 déphasée de 45° : aucun échantillon n'atteint la crête.
  const x = sine(sr / 4, sr, 0.1, 1, Math.PI / 4);
  const b = basics([x]);
  assert.ok(b.samplePeakDb < -2.9 && b.samplePeakDb > -3.1);
  const tp = truePeak([x], b.samplePeak);
  assert.ok(tp > -0.3 && tp < 0.2, `crête vraie ${tp}`);
});

/* --------------------------- Lecture du spectre --------------------------- */

test('detectCutoffs — repère le passe-bas d’un encodeur, pas un mixage naturel', () => {
  const sr = 48000, n = 2048, hz = sr / n, bins = n / 2 + 1;
  const brick = new Float32Array(bins), slope = new Float32Array(bins);
  for (let k = 0; k < bins; k++) {
    const f = k * hz;
    brick[k] = f < 16000 ? -40 - f / 1000 : -110;
    slope[k] = -30 - f / 400;                       // 2,5 dB/kHz, sans marche
  }
  const found = detectCutoffs(brick, sr, n);
  assert.equal(found.length, 1);
  assert.ok(Math.abs(found[0].hz - 16000) < 100, `coupure à ${found[0].hz}`);
  assert.deepEqual(detectCutoffs(slope, sr, n), []);
});

test('detectCutoffs — bruit blanc privé de tout ce qui dépasse 16 kHz', () => {
  const sr = 48000, n = 2048;
  // Bruit filtré dans le domaine fréquentiel : on garde les bins sous 16 kHz.
  const len = 1 << 16, re = Float64Array.from(noise(len, 3)), im = new Float64Array(len);
  const fft = makeFft(len); fft(re, im);
  for (let k = 0; k < len; k++) { const f = (Math.min(k, len - k) * sr) / len; if (f > 16000) { re[k] = 0; im[k] = 0; } }
  for (let k = 0; k < len; k++) im[k] = -im[k];
  fft(re, im);
  const x = Float32Array.from(re, (v) => (v / len) * 0.5);
  const spec = stft([x], sr, { fftSize: n });
  const cuts = detectCutoffs(spec.avgDb, sr, n);
  assert.equal(cuts.length, 1);
  assert.ok(Math.abs(cuts[0].hz - 16000) < 300, `coupure à ${cuts[0].hz}`);
});

test('findPeaks et nearestNote — un La 440 ressort et se nomme', () => {
  const sr = 48000, n = 8192;
  const x = sine(440, sr, 2, 0.5);
  const y = noise(x.length, 9);
  for (let i = 0; i < x.length; i++) x[i] += y[i] * 0.01;
  const spec = stft([x], sr, { fftSize: n });
  const peaks = findPeaks(spec.avgDb, sr, n);
  assert.equal(peaks.length, 1);
  assert.ok(Math.abs(peaks[0].hz - 440) < 1, `pic à ${peaks[0].hz}`);
  assert.deepEqual(nearestNote(440), { midi: 69, cents: 0, pitch: 9, octave: 4 });
  assert.equal(nearestNote(261.63).pitch, 0);
  assert.equal(nearestNote(0), null);
});

test('bandEnergies — la part de chaque bande, bornée à Nyquist', () => {
  const sr = 32000, n = 1024, bins = n / 2 + 1, p = new Float64Array(bins);
  p[Math.round(500 / (sr / n))] = 1; p[Math.round(6000 / (sr / n))] = 1;
  const bands = bandEnergies(p, sr, n);
  assert.deepEqual(bands.map((b) => b.hi), [1, 4, 8, 12, 16]);
  assert.ok(Math.abs(bands[0].db + 3.0103) < 1e-3);
  assert.ok(Math.abs(bands[2].db + 3.0103) < 1e-3);
  assert.ok(bands[1].db < -200);
});

/* ------------------------------ Axes et image ------------------------------ */

test('niceTicks et logTicks — des graduations rondes', () => {
  assert.deepEqual(niceTicks(0, 30, 6), [0, 5, 10, 15, 20, 25, 30]);
  assert.deepEqual(niceTicks(0, 24, 5), [0, 5, 10, 15, 20]);
  assert.deepEqual(niceTicks(-100, -10, 9), [-100, -90, -80, -70, -60, -50, -40, -30, -20, -10]);
  assert.deepEqual(logTicks(20, 24000), [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]);
  for (const scale of ['linear', 'log']) {
    for (const f of [20, 440, 15600, 24000]) assert.ok(Math.abs(unitToFreq(freqToUnit(f, 20, 24000, scale), 20, 24000, scale) - f) < 1e-6);
  }
});

test('MAGMA et renderImage — la palette de matplotlib, du noir au jaune pâle', () => {
  assert.equal(MAGMA.length, 768);
  assert.deepEqual([...MAGMA.slice(0, 3)], [0, 0, 4]);
  assert.deepEqual([...MAGMA.slice(765)], [252, 253, 191]);
  const spec = { db: new Float32Array(2 * 5).fill(-100), columns: 2, bins: 5, sampleRate: 8, fftSize: 8 };
  spec.db[5 + 4] = -10;                           // colonne 2, bin le plus haut
  const px = renderImage(spec, { rows: 5, dbMin: -100, dbMax: -10 });
  assert.equal(px.length, 2 * 5 * 4);
  assert.deepEqual([...px.slice(4, 8)], [252, 253, 191, 255], 'en haut à droite : le maximum');
  assert.deepEqual([...px.slice(0, 4)], [0, 0, 4, 255], 'en haut à gauche : le minimum');
});

test('autoRange et parseMarkers', () => {
  const db = Float32Array.from({ length: 1000 }, (_, i) => -120 + (i / 999) * 100);
  const r = autoRange(db);
  assert.equal(r.max, -20);
  assert.ok(r.min <= -110 && r.min >= -120);
  assert.deepEqual(parseMarkers('16, 20', 24000), [16000, 20000]);
  assert.deepEqual(parseMarkers('15,6 ; 20 30 abc -2', 24000), [15600, 20000]);
  assert.deepEqual(parseMarkers('', 24000), []);
  assert.equal(parseMarkers(Array(40).fill('1').map((v, i) => i + 1).join(' '), 48000).length, 12);
});

/* ------------------- Fréquence d'échantillonnage native -------------------- */

const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const le32 = (v) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];

test('sniffSampleRate — WAV, FLAC, Ogg Opus et Vorbis, MP3, MP4, AIFF', () => {
  const wav = Uint8Array.from([...ascii('RIFF'), ...le32(100), ...ascii('WAVE'), ...ascii('LIST'), ...le32(2), 0, 0,
    ...ascii('fmt '), ...le32(16), 1, 0, 2, 0, ...le32(96000), ...le32(0), 4, 0, 16, 0]);
  assert.deepEqual(sniffSampleRate(wav), { format: 'wav', sampleRate: 96000 });

  const flac = new Uint8Array(42); flac.set(ascii('fLaC'));
  const sr = 88200; flac[18] = sr >> 12; flac[19] = (sr >> 4) & 255; flac[20] = (sr & 15) << 4;
  assert.deepEqual(sniffSampleRate(flac), { format: 'flac', sampleRate: 88200 });

  const ogg = new Uint8Array(60); ogg.set(ascii('OggS')); ogg[26] = 1; ogg.set(ascii('OpusHead'), 28);
  assert.deepEqual(sniffSampleRate(ogg), { format: 'opus', sampleRate: 48000 });
  const vorbis = new Uint8Array(60); vorbis.set(ascii('OggS')); vorbis[26] = 1;
  vorbis[28] = 1; vorbis.set(ascii('vorbis'), 29); vorbis.set(le32(44100), 40);
  assert.deepEqual(sniffSampleRate(vorbis), { format: 'vorbis', sampleRate: 44100 });

  const mp3 = Uint8Array.from([...ascii('ID3'), 4, 0, 0, 0, 0, 0, 2, 0, 0, 0xff, 0xfb, 0x90, 0x64, 0, 0]);
  assert.deepEqual(sniffSampleRate(mp3), { format: 'mp3', sampleRate: 44100 });

  const mp4 = new Uint8Array(80); mp4.set(ascii('ftypM4A '), 4); mp4.set(ascii('mp4a'), 40); mp4[68] = 0xac; mp4[69] = 0x44;
  assert.deepEqual(sniffSampleRate(mp4), { format: 'aac', sampleRate: 44100 });

  const aiff = new Uint8Array(60); aiff.set(ascii('FORM')); aiff.set(ascii('AIFF'), 8); aiff.set(ascii('COMM'), 12);
  aiff[19] = 18; aiff.set([0x40, 0x0e, 0xac, 0x44, 0, 0, 0, 0, 0, 0], 28);
  assert.deepEqual(sniffSampleRate(aiff), { format: 'aiff', sampleRate: 44100 });

  assert.equal(sniffSampleRate(new Uint8Array(4)), null);
  assert.equal(sniffSampleRate(Uint8Array.from(ascii('rien de reconnaissable ici'))), null);
});

test('sniffSampleRate — de vrais fichiers produits par ffmpeg, quand il est là', (t) => {
  let ok = true;
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { ok = false; }
  if (!ok) { t.skip('ffmpeg absent'); return; }
  const dir = mkdtempSync(join(tmpdir(), 'sak-spectro-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cases = [['wav', 96000, 'wav'], ['flac', 88200, 'flac'], ['mp3', 44100, 'mp3'], ['opus', 48000, 'opus'], ['m4a', 44100, 'aac']];
  for (const [ext, rate, format] of cases) {
    const path = join(dir, `essai.${ext}`);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=${rate}:duration=0.5`,
      ...(ext === 'opus' ? ['-c:a', 'libopus'] : []), path]);
    assert.deepEqual(sniffSampleRate(new Uint8Array(readFileSync(path))), { format, sampleRate: rate }, ext);
  }
});

/* ------------------------------ Analyse entière ---------------------------- */

test('analyse — tout le résultat, avec la progression', () => {
  const sr = 48000, x = sine(997, sr, 4, 0.5);
  const phases = new Set();
  const r = analyse([x, x], sr, { fftSize: 4096, channel: 'mix' }, (p) => phases.add(p));
  assert.deepEqual([...phases].sort(), ['loudness', 'spectrum', 'truepeak']);
  assert.equal(r.spec.fftSize, 4096);
  assert.ok(Math.abs(r.measures.integratedLufs + 6.02) < 0.2);
  assert.ok(Math.abs(r.measures.correlation - 1) < 1e-9);
  assert.ok(r.measures.truePeakDb <= -6.0 + 0.05);
  assert.equal(analyse([x], sr, { fftSize: 999 }).spec.fftSize, 2048, 'taille inconnue : 2 048');
  assert.ok(LIMITS.fftSizes.includes(2048));
});

/* ------------------------------ Analyse gardée ----------------------------- */

test('analyse gardée — relue intacte, refusée si sa forme a changé', () => {
  const sr = 48000;
  const result = analyse([sine(440, sr, 1, 0.5)], sr, { fftSize: 1024 });
  const file = { name: 'la.wav', size: 96044, format: 'wav', resampled: false, sampleRate: sr, channels: 1, duration: 1, bitrate: 768000 };
  const audio = new Blob([new Uint8Array(8)]);
  // IndexedDB rend une copie structurée : on lit ce que lirait l'outil.
  const kept = structuredClone({ v: SAVED_VERSION, file, result, channel: 'left', audio });
  const back = savedAnalysis(kept);
  assert.ok(back);
  assert.equal(back.file.name, 'la.wav');
  assert.equal(back.channel, 'left');
  assert.ok(back.audio instanceof Blob);
  assert.ok(back.result.spec.db instanceof Float32Array);
  assert.equal(back.result.spec.db.length, back.result.spec.columns * back.result.spec.bins);

  // Sans le fichier (quota refusé) : l'analyse revient, l'écoute non.
  assert.equal(savedAnalysis({ ...kept, audio: null }).audio, null);
  assert.equal(savedAnalysis({ ...kept, channel: 'centre' }).channel, 'mix');

  for (const bad of [
    undefined, null, 'x', {},
    { ...kept, v: SAVED_VERSION + 1 },
    { ...kept, file: { ...file, sampleRate: 0 } },
    { ...kept, file: { ...file, name: 42 } },
    { ...kept, result: { ...result, spec: { ...result.spec, db: new Float32Array(3) } } },
    { ...kept, result: { ...result, spec: { ...result.spec, db: Array.from(result.spec.db) } } },
    { ...kept, result: { ...result, spec: { ...result.spec, fftSize: 1000 } } },
    { ...kept, result: { ...result, levels: { ...result.levels, rms: [] } } },
    { ...kept, result: { ...result, measures: { ...result.measures, cutoffs: null } } },
  ]) assert.equal(savedAnalysis(bad), null);
});

test('analyse gardée — câblée sur IndexedDB, remplacée par un nouveau fichier, oubliable', () => {
  const src = readFileSync(new URL('../public/js/tools/spectrogram.js', import.meta.url), 'utf8');
  assert.match(src, /from '\.\.\/blob-store\.js'/);
  assert.match(src, /blobGet\(SAVED\)/);
  assert.match(src, /blobSet\(SAVED, /);
  assert.match(src, /clear\(\); blobDelete\(SAVED\);\n\s+const mine = generation;/, 'un nouveau fichier efface d’abord l’analyse gardée');
  assert.match(src, /function forget\(\) \{\n\s+clear\(\); blobDelete\(SAVED\);/);
  assert.ok(!/localStorage/.test(src), 'les résultats ne vont pas dans le localStorage');
});

/* ------------------------------ Inscription -------------------------------- */

test('outil — inscrit au catalogue, traduit, worker autorisé, module valide', () => {
  const tool = byId('spectrogram');
  assert.equal(tool.category, 'media');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
  for (const cat of [EN, FR]) for (const k of ['name', 'desc', 'keywords']) assert.ok(cat[`tool.spectrogram.${k}`]);
  assert.ok(APP_SCRIPTS.includes('/js/workers/spectrogram-worker.js'));
  for (const file of ['tools/spectrogram.js', 'workers/spectrogram-worker.js', 'lib/spectrogram.js']) {
    const src = readFileSync(new URL(`../public/js/${file}`, import.meta.url), 'utf8');
    execFileSync(process.execPath, ['--input-type=module', '--check'], { input: src });
  }
  const tool2 = readFileSync(new URL('../public/js/tools/spectrogram.js', import.meta.url), 'utf8');
  assert.ok(!/fetch\(|XMLHttpRequest|WebSocket|sendBeacon/.test(tool2), 'aucun appel réseau');
  for (const key of new Set(tool2.match(/'sg\.[\w.]+'/g).map((k) => k.slice(1, -1)))) {
    assert.ok(EN[key] !== undefined && FR[key] !== undefined, `clé manquante ${key}`);
  }
});
