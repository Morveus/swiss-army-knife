/* The audio trimmer. What matters here is the arithmetic of the
   cut: a bound given to the millisecond must land on the right sample, and the
   WAV that comes out must be a WAV — the browser part (decoding, canvas,
   playback) is not testable under Node, so everything that can be pure lives
   in `js/lib/audio.js` and is checked below. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  MAX_MS, parseTimecode, formatTimecode, formatDuration, clampSelection,
  sampleRange, peaks, encodeWav, extractName,
} from '../public/js/lib/audio.js';
import { TOOLS, byId, toolName, toolDesc } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

const SOURCE = readFileSync(new URL('../public/js/tools/audio-trim.js', import.meta.url), 'utf8');

/* -------------------------------- Timecodes ------------------------------- */

test('parseTimecode — every accepted spelling reaches the millisecond', () => {
  assert.equal(parseTimecode('00:00:00.000'), 0);
  assert.equal(parseTimecode('01:02:03.456'), 3723456);
  assert.equal(parseTimecode('2:03.500'), 123500);          // MM:SS.mmm
  assert.equal(parseTimecode('12.345'), 12345);             // bare seconds
  assert.equal(parseTimecode('12,345'), 12345);             // French decimal comma
  assert.equal(parseTimecode('12.345s'), 12345);
  assert.equal(parseTimecode('1500ms'), 1500);
  assert.equal(parseTimecode('1500 MS'), 1500);
  assert.equal(parseTimecode('  7  '), 7000);
});

test('parseTimecode — refuses what it cannot read, rather than guessing', () => {
  for (const bad of ['', '   ', 'abc', '-1', '1:2:3:4', '00:60:00.000', '00:00:60.000', '1e3', null, undefined]) {
    assert.equal(parseTimecode(bad), null, `"${bad}" should be rejected`);
  }
  assert.equal(parseTimecode(`${MAX_MS + 1}ms`), null, 'beyond 24 h: rejected');
  assert.equal(parseTimecode(`${MAX_MS}ms`), MAX_MS);
});

test('parseTimecode — a sub-millisecond value is rounded, never truncated', () => {
  assert.equal(parseTimecode('0.0004'), 0);
  assert.equal(parseTimecode('0.0006'), 1);
  assert.equal(parseTimecode('1.9999'), 2000);
});

test('formatTimecode — three decimals, always, and a round trip', () => {
  assert.equal(formatTimecode(0), '00:00:00.000');
  assert.equal(formatTimecode(1), '00:00:00.001');
  assert.equal(formatTimecode(3723456), '01:02:03.456');
  assert.equal(formatTimecode(-5), '00:00:00.000');
  for (const ms of [0, 1, 999, 1000, 61001, 3723456]) {
    assert.equal(parseTimecode(formatTimecode(ms)), ms, `round trip broken at ${ms}`);
  }
});

test('formatDuration — seconds with their milliseconds', () => {
  assert.equal(formatDuration(1500), '1.500 s');
  assert.equal(formatDuration(0), '0.000 s');
});

/* -------------------------------- Selection ------------------------------- */

test('clampSelection — stays inside the file and keeps at least 1 ms', () => {
  assert.deepEqual(clampSelection({ start: 100, end: 900, duration: 1000 }), { start: 100, end: 900 });
  assert.deepEqual(clampSelection({ start: -50, end: 5000, duration: 1000 }), { start: 0, end: 1000 });

  // Moving the start onto the end pushes the end away…
  assert.deepEqual(clampSelection({ start: 900, end: 900, duration: 1000, moved: 'start' }), { start: 900, end: 901 });
  // …unless there is no room left after it: then the start gives way.
  assert.deepEqual(clampSelection({ start: 1000, end: 1000, duration: 1000, moved: 'start' }), { start: 999, end: 1000 });
  // Moving the end backwards pulls the start along.
  assert.deepEqual(clampSelection({ start: 500, end: 200, duration: 1000, moved: 'end' }), { start: 199, end: 200 });
  assert.deepEqual(clampSelection({ start: 500, end: 0, duration: 1000, moved: 'end' }), { start: 0, end: 1 });
});

test('sampleRange — a millisecond bound falls on the nearest sample', () => {
  assert.deepEqual(sampleRange(0, 1000, 48000, 48000), { from: 0, to: 48000, frames: 48000 });
  assert.deepEqual(sampleRange(1, 2, 48000, 48000), { from: 48, to: 96, frames: 48 });
  // 44 100 Hz: one millisecond is 44.1 samples, so it is rounded.
  assert.deepEqual(sampleRange(1, 3, 44100, 44100), { from: 44, to: 132, frames: 88 });
  // Never past the end of the buffer, never inverted.
  assert.deepEqual(sampleRange(900, 5000, 1000, 1000), { from: 900, to: 1000, frames: 100 });
  assert.deepEqual(sampleRange(500, 100, 1000, 1000), { from: 500, to: 500, frames: 0 });
});

/* -------------------------------- Waveform -------------------------------- */

test('peaks — one min/max pair per column, bounded by the signal', () => {
  const data = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i / 10));
  const p = peaks(data, 100);
  assert.equal(p.length, 200);
  for (let i = 0; i < 100; i++) {
    assert.ok(p[i * 2] <= p[i * 2 + 1], `column ${i}: min above max`);
    assert.ok(p[i * 2] >= -1 && p[i * 2 + 1] <= 1);
  }
  const flat = peaks(new Float32Array(64), 8);
  assert.ok(flat.every((v) => v === 0), 'silence must draw flat');
  assert.equal(peaks(new Float32Array(0), 10).length, 20, 'an empty buffer still yields columns');
  // More columns than samples: no empty column, no crash.
  assert.equal(peaks(Float32Array.of(0.5, -0.5), 8).length, 16);
});

/* ------------------------------- WAV output ------------------------------- */

const view = (u8) => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
const ascii = (u8, at, len) => String.fromCharCode(...u8.subarray(at, at + len));

test('encodeWav — a readable 16-bit header, the announced size', () => {
  const left = Float32Array.of(0, 0.5, -0.5, 1, -1);
  const right = Float32Array.of(0, -0.5, 0.5, -1, 1);
  const wav = encodeWav([left, right], 44100);
  const dv = view(wav);

  assert.equal(ascii(wav, 0, 4), 'RIFF');
  assert.equal(ascii(wav, 8, 4), 'WAVE');
  assert.equal(ascii(wav, 12, 4), 'fmt ');
  assert.equal(ascii(wav, 36, 4), 'data');
  assert.equal(dv.getUint16(20, true), 1, 'integer PCM');
  assert.equal(dv.getUint16(22, true), 2, 'two channels');
  assert.equal(dv.getUint32(24, true), 44100);
  assert.equal(dv.getUint32(28, true), 44100 * 4, 'byte rate');
  assert.equal(dv.getUint16(32, true), 4, 'block align');
  assert.equal(dv.getUint16(34, true), 16, 'bits per sample');
  assert.equal(dv.getUint32(40, true), 5 * 4, 'data size');
  assert.equal(wav.length, 44 + 5 * 4);
  assert.equal(dv.getUint32(4, true), wav.length - 8);

  // Interleaving and full-scale clipping.
  assert.equal(dv.getInt16(44, true), 0);
  assert.equal(dv.getInt16(46, true), 0);
  assert.equal(dv.getInt16(44 + 6 * 2, true), 32767, 'left at +1 saturates at 32767');
  assert.equal(dv.getInt16(44 + 7 * 2, true), -32768, 'right at -1 saturates at -32768');
});

test('encodeWav — 32-bit float keeps the samples untouched', () => {
  const wav = encodeWav([Float32Array.of(0.25, -0.75)], 48000, { float: true });
  const dv = view(wav);
  assert.equal(dv.getUint16(20, true), 3, 'IEEE float format');
  assert.equal(dv.getUint16(34, true), 32);
  assert.equal(dv.getUint32(40, true), 8);
  assert.equal(dv.getFloat32(44, true), 0.25);
  assert.equal(dv.getFloat32(48, true), -0.75);
});

test('encodeWav — values outside [-1, 1] are clipped, not wrapped around', () => {
  const dv = view(encodeWav([Float32Array.of(4, -4)], 8000));
  assert.equal(dv.getInt16(44, true), 32767);
  assert.equal(dv.getInt16(46, true), -32768);
});

test('encodeWav — refuses an impossible input rather than writing a broken file', () => {
  assert.throws(() => encodeWav([], 44100), /no channel/);
  assert.throws(() => encodeWav([Float32Array.of(1), Float32Array.of(1, 2)], 44100), /different lengths/);
});

test('extractName — a downloadable name that carries the bounds', () => {
  assert.equal(extractName('Ma bande-son.mp3', 1200, 4500), 'ma-bande-son-1.200-4.500.wav');
  assert.equal(extractName('podcast.wav', 0, 1), 'podcast-0.000-0.001.wav');
  assert.equal(extractName('', 0, 1000), 'audio-0.000-1.000.wav');
  // A traversal attempt survives neither the extension strip nor the filter:
  // what is left of `../../etc/passwd` is empty, so the default name applies.
  assert.equal(extractName('../../etc/passwd', 0, 1000), 'audio-0.000-1.000.wav');
  assert.ok(!/[/\\]/.test(extractName('a/b\\c.mp3', 0, 1)));
});

/* ----------------------- Placing the tool in the app ---------------------- */

test('registry — the tool is catalogued in the media family', () => {
  const entry = byId('audio-trim');
  assert.ok(entry, 'audio-trim missing from the catalogue');
  assert.equal(entry.category, 'media');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length, 'duplicate ids in the catalogue');
});

test('the tool announces the millisecond, in both languages', () => {
  for (const [id, cat] of [['en', EN], ['fr', FR]]) {
    setLang(id);
    const entry = byId('audio-trim');
    assert.match(toolName(entry), /audio/i, `name without "audio" in ${id}`);
    assert.match(toolDesc(entry), /millisecond|milliseconde/i, `description without the millisecond in ${id}`);
    const shown = [cat['at.intro'], cat['at.dropTitle'], cat['at.dropHint'], cat['at.timecodeHint']].join('\n');
    assert.match(shown, /millisecond|milliseconde/i, `the screen must name the millisecond (${id})`);
    assert.match(shown, /HH:MM:SS\.mmm/, `the accepted timecode format must be shown (${id})`);
  }
  setLang('en');
  assert.match(FR['at.dropHint'], /rien ne quitte ton appareil/);
  assert.match(EN['at.dropHint'], /nothing leaves your device/);
});

test('the module carries no hard-coded metadata and no hard-coded colour', () => {
  assert.ok(!/\bname:\s*'/.test(SOURCE), 'the module must not carry a `name`');
  assert.ok(!/\bkeywords:\s*\[/.test(SOURCE), 'the module must not carry `keywords`');
  assert.match(SOURCE, /from '\.\.\/i18n\.js'/, 'the module must take its labels from i18n');
  // The canvas is drawn from theme variables; the literals are only the last
  // resort of `cssVar`, when the variable is missing.
  const fallbacks = [...SOURCE.matchAll(/#[0-9a-f]{3,8}\b/gi)].length;
  const guarded = [...SOURCE.matchAll(/cssVar\('--[a-z0-9-]+', '#[0-9a-f]{3,8}'\)/gi)].length;
  assert.equal(fallbacks, guarded, 'every colour literal must be a cssVar() fallback');
});

test('the tool needs no engine to download: it goes through the shared helper', () => {
  assert.ok(!/vendor\/(ffmpeg|core|util)/.test(SOURCE), 'the audio trimmer must not load the ffmpeg engine');
  assert.ok(!/new FFmpeg\b/.test(SOURCE), 'the audio trimmer must not instantiate ffmpeg.wasm');
  assert.match(SOURCE, /download\(filename, blob, 'audio\/wav'\)/, 'the extract must be downloadable');
  assert.match(SOURCE, /decodeAudioData/, 'decoding must go through the Web Audio API');
  assert.match(SOURCE, /revokeObjectURL/, 'the object URL of the extract must be released');
});
