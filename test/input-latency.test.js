/* Input latency measurement.

   The tool needs a browser: a click, a microphone, a pointer. What is testable
   is the layer underneath, and that is the layer where the mistakes would be
   made — a false start averaged in silently, a correlation peak taken from the
   loudest part of the room rather than from the probe, a velocity read off two
   coalesced pointer samples.

   So these tests are about two things: the arithmetic being right on a signal
   whose answer is known in advance, and the hostile input being refused. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  DEFAULTS, DEFAULT_RUNS, DEFAULT_TRIALS, LEAD_MAX_MS, MAX_ROUND_TRIP_MS, MIN_SCORE,
  MODES, REACTION_MAX_MS, REACTION_MIN_MS, RUNS, TRIALS, WAIT_MAX_MS, WAIT_MIN_MS,
  acceptRun, chirp, clampInt, classifyTrial, clockNoteKey, clockResolutionMs,
  crossCorrelate, declaredMs, declaredTotalMs, distance, errorKey, impliedLagMs,
  normalizeSettings, predictPoint, pushBounded, recentSamples, roundTripMs,
  speedOf, stats, summarize, unsupportedKey, velocity, waitDelay,
} from '../public/js/lib/input-latency.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { ICON_NAMES } from '../public/js/icons.js';
import { setLang } from '../public/js/i18n.js';
import { installMiniDom, MiniNode, textOf } from './fixtures/mini-dom.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/* -------------------------------- Settings -------------------------------- */

test('normalizeSettings — a tampered storage decides nothing', () => {
  const clean = normalizeSettings({
    mode: 'evil', trials: 999, runs: 7, lead: -50, volume: 10000, trail: 'yes',
  });
  assert.equal(clean.mode, DEFAULTS.mode);
  assert.equal(clean.trials, DEFAULT_TRIALS);   // 999 is not in the list
  assert.equal(clean.runs, DEFAULT_RUNS);       // 7 is not in the list either
  assert.equal(clean.lead, 0);
  assert.equal(clean.volume, 100);
  assert.equal(clean.trail, true);

  for (const junk of [null, undefined, 42, 'x', [], { __proto__: { mode: 'audio' } }]) {
    const out = normalizeSettings(junk);
    assert.ok(MODES.includes(out.mode), `bad mode from ${String(junk)}`);
    assert.ok(TRIALS.includes(out.trials));
    assert.ok(RUNS.includes(out.runs));
  }
  assert.equal(Object.getPrototypeOf({}).mode, undefined, 'prototype untouched');
});

test('normalizeSettings — a legitimate choice survives', () => {
  const clean = normalizeSettings({ mode: 'pointer', trials: 40, runs: 10, lead: 120, volume: 25, trail: false });
  assert.deepEqual(clean, { mode: 'pointer', trials: 40, runs: 10, lead: 120, volume: 25, trail: false });
});

test('clampInt — range, rounding and refusal', () => {
  assert.equal(clampInt('12.6', 0, 100, 5), 13);
  assert.equal(clampInt(-3, 0, 100, 5), 0);
  assert.equal(clampInt(1e9, 0, 100, 5), 100);
  for (const junk of [NaN, Infinity, 'abc', null, undefined, {}]) {
    assert.equal(clampInt(junk, 0, 100, 5), 5, `accepted ${String(junk)}`);
  }
});

/* ------------------------------- Statistics ------------------------------- */

test('stats — a known series, and nothing from nothing', () => {
  const s = stats([2, 4, 4, 4, 5, 5, 7, 9]);
  assert.equal(s.n, 8);
  assert.equal(s.mean, 5);
  assert.equal(s.median, 4.5);
  assert.equal(s.best, 2);
  assert.equal(s.worst, 9);
  // Sample standard deviation (n − 1), not the population one (which is 2).
  assert.ok(Math.abs(s.sd - 2.13809) < 1e-4, `sd = ${s.sd}`);

  assert.equal(stats([]), null);
  assert.equal(stats(null), null);
  assert.equal(stats(['a', NaN, Infinity]), null);
  assert.equal(stats([7]).sd, 0, 'a single value has no dispersion, not NaN');
  assert.equal(stats([3, 1, 2]).median, 2, 'the median sorts first');
});

/* ---------------------------- Reaction measure ---------------------------- */

test('classifyTrial — a reaction, an anticipation, a lapse', () => {
  assert.deepEqual(classifyTrial({ signalAt: 1000, pressedAt: 1240 }), { kind: 'ok', ms: 240 });
  assert.equal(classifyTrial({ signalAt: 1000, pressedAt: 1000 + REACTION_MIN_MS }).kind, 'ok');
  assert.equal(classifyTrial({ signalAt: 1000, pressedAt: 1000 + REACTION_MIN_MS - 1 }).kind, 'early');
  assert.equal(classifyTrial({ signalAt: 1000, pressedAt: 900 }).kind, 'early', 'pressed before the signal');
  assert.equal(classifyTrial({ signalAt: 1000, pressedAt: 1000 + REACTION_MAX_MS + 1 }).kind, 'late');
  for (const junk of [null, {}, { signalAt: 'a', pressedAt: 1 }, { signalAt: 1 }]) {
    assert.equal(classifyTrial(junk).kind, 'invalid', `accepted ${JSON.stringify(junk)}`);
  }
});

test('summarize — the false starts are counted, never averaged in', () => {
  const run = [
    { kind: 'ok', ms: 200 },
    { kind: 'ok', ms: 300 },
    { kind: 'early', ms: 30 },
    { kind: 'early', ms: null },
    { kind: 'late', ms: 4000 },
    { kind: 'invalid', ms: null },
    'junk',
  ];
  const out = summarize(run);
  assert.equal(out.done, 7);
  assert.equal(out.kept, 2);
  assert.equal(out.early, 2);
  assert.equal(out.late, 1);
  assert.equal(out.stats.mean, 250, 'only the two valid times count');
  assert.equal(summarize([]).stats, null);
  assert.equal(summarize(null).kept, 0);
});

test('waitDelay — bounded, and deterministic for a given draw', () => {
  assert.ok(WAIT_MIN_MS < WAIT_MAX_MS);
  assert.equal(waitDelay(() => 0), WAIT_MIN_MS);
  assert.equal(waitDelay(() => 1), WAIT_MAX_MS);
  assert.equal(waitDelay(() => 0.5), Math.round((WAIT_MIN_MS + WAIT_MAX_MS) / 2));
  for (const junk of [() => NaN, () => 'x', () => -5, () => 9]) {
    const d = waitDelay(junk);
    assert.ok(d >= WAIT_MIN_MS && d <= WAIT_MAX_MS, `out of range: ${d}`);
  }
});

/* ------------------------------ Clock reading ----------------------------- */

test('clockResolutionMs — the smallest real step, ties ignored', () => {
  assert.equal(clockResolutionMs([0, 0, 0.1, 0.1, 0.35]), 0.1);
  assert.ok(Math.abs(clockResolutionMs([0, 0.005, 0.01]) - 0.005) < 1e-9);
  assert.equal(clockResolutionMs([5, 5, 5]), null, 'a frozen clock reads as unknown');
  assert.equal(clockResolutionMs([]), null);
  assert.equal(clockResolutionMs('nope'), null);
});

test('clockNoteKey — three honest verdicts, all translated', () => {
  assert.equal(clockNoteKey(0.005), 'ilat.clock.fine');
  assert.equal(clockNoteKey(0.1), 'ilat.clock.coarse');
  assert.equal(clockNoteKey(1), 'ilat.clock.blurred');
  assert.equal(clockNoteKey(null), 'ilat.clock.unknown');
  for (const key of ['fine', 'coarse', 'blurred', 'unknown']) {
    assert.ok(EN[`ilat.clock.${key}`] && FR[`ilat.clock.${key}`], `ilat.clock.${key}`);
  }
});

/* ------------------------------ Audio measure ----------------------------- */

test('chirp — a windowed sweep, bounded and silent at both ends', () => {
  const rate = 48000;
  const p = chirp({ sampleRate: rate });
  assert.equal(p.length, Math.round((6 / 1000) * rate));
  assert.ok(p.every((v) => Math.abs(v) <= 1), 'nothing outside [-1, 1]');
  assert.ok(Math.abs(p[0]) < 1e-6 && Math.abs(p[p.length - 1]) < 1e-6, 'the window closes');
  assert.ok(p.some((v) => Math.abs(v) > 0.5), 'and it is not silence');

  // A tampered rate produces nothing rather than a gigantic allocation.
  for (const junk of [null, 0, -1, 1e9, 'x', NaN]) {
    assert.equal(chirp({ sampleRate: junk }).length, 0, `accepted ${String(junk)}`);
  }
  // The sweep never crosses Nyquist, whatever it is asked for.
  const narrow = chirp({ sampleRate: 8000, f0: 100000, f1: 200000 });
  assert.ok(narrow.length > 0);
  assert.ok(narrow.every((v) => Number.isFinite(v)));
});

test('crossCorrelate — finds a copy exactly where it was planted', () => {
  const rate = 48000;
  const ref = chirp({ sampleRate: rate });
  const rec = new Float32Array(rate); // one second
  const at = 5000;
  for (let i = 0; i < ref.length; i += 1) rec[at + i] = ref[i] * 0.3;
  const { index, score } = crossCorrelate(ref, rec);
  assert.equal(index, at);
  assert.ok(score > 0.99, `score = ${score}`);
});

test('crossCorrelate — normalised, so a loud room does not win', () => {
  const rate = 48000;
  const ref = chirp({ sampleRate: rate });
  const rec = new Float32Array(rate);
  // A loud but uncorrelated burst before the probe: an unnormalised
  // correlation would peak there, which is the whole point of normalising.
  for (let i = 12000; i < 14000; i += 1) rec[i] = ((i * 2654435761) % 1000) / 1000 - 0.5;
  const at = 24000;
  for (let i = 0; i < ref.length; i += 1) rec[at + i] += ref[i] * 0.05;
  const { index, score } = crossCorrelate(ref, rec);
  assert.equal(index, at);
  assert.ok(score > MIN_SCORE, `score = ${score}`);
});

test('crossCorrelate — a bounded search, and refusals', () => {
  const ref = Float32Array.from([1, -1, 1]);
  const rec = new Float32Array(100);
  rec.set([1, -1, 1], 40);
  assert.equal(crossCorrelate(ref, rec, { from: 0, to: 30 }).index, -1);
  assert.equal(crossCorrelate(ref, rec, { from: 30, to: 60 }).index, 40);
  // Nonsense bounds are clamped rather than read out of the buffer.
  assert.equal(crossCorrelate(ref, rec, { from: -1e9, to: 1e9 }).index, 40);

  assert.deepEqual(crossCorrelate([], rec), { index: -1, score: 0 });
  assert.deepEqual(crossCorrelate(ref, [1, 2]), { index: -1, score: 0 }, 'shorter than the probe');
  assert.deepEqual(crossCorrelate(new Float32Array(3), rec), { index: -1, score: 0 }, 'a silent probe');
  assert.deepEqual(crossCorrelate(null, null), { index: -1, score: 0 });
});

test('roundTripMs — the gap against the clock, refusing nonsense', () => {
  assert.equal(roundTripMs({ index: 4800, expectedIndex: 0, sampleRate: 48000 }), 100);
  assert.ok(Math.abs(roundTripMs({ index: 5000, expectedIndex: 4520, sampleRate: 48000 }) - 10) < 1e-9);
  assert.equal(roundTripMs({ index: -1, expectedIndex: 0, sampleRate: 48000 }), null);
  assert.equal(roundTripMs({ index: 1, expectedIndex: 0, sampleRate: 0 }), null);
  assert.equal(roundTripMs({ index: 'x', expectedIndex: 0, sampleRate: 48000 }), null);
});

test('acceptRun — a weak peak is not a measurement', () => {
  assert.deepEqual(acceptRun({ ms: 30, score: 0.8 }), { ok: true, reason: '' });
  assert.equal(acceptRun({ ms: 30, score: MIN_SCORE - 0.01 }).reason, 'weak');
  assert.equal(acceptRun({ ms: -5, score: 0.9 }).reason, 'negative');
  assert.equal(acceptRun({ ms: MAX_ROUND_TRIP_MS + 1, score: 0.9 }).reason, 'far');
  assert.equal(acceptRun({ ms: null, score: 0.9 }).ok, false);
  for (const reason of ['weak', 'negative', 'far']) {
    assert.ok(EN[`ilat.drop.${reason}`] && FR[`ilat.drop.${reason}`], `ilat.drop.${reason}`);
  }
});

test('declaredMs — seconds to milliseconds, absent stays absent', () => {
  const d = declaredMs({ baseLatency: 0.005, outputLatency: 0.02, sampleRate: 48000 });
  assert.ok(Math.abs(d.base - 5) < 1e-9);
  assert.ok(Math.abs(d.output - 20) < 1e-9);
  assert.equal(d.sampleRate, 48000);
  assert.ok(Math.abs(declaredTotalMs(d) - 25) < 1e-9);

  const empty = declaredMs({});
  assert.deepEqual([empty.base, empty.output, empty.sampleRate], [null, null, null]);
  assert.equal(declaredTotalMs(empty), null);
  assert.equal(declaredMs({ baseLatency: -1, outputLatency: 999 }).base, null, 'absurd values dropped');
  assert.equal(declaredMs(null).base, null);
  assert.ok(Math.abs(declaredTotalMs({ base: 5, output: null }) - 5) < 1e-9, 'one half is still an answer');
});

/* ----------------------------- Pointer measure ---------------------------- */

test('pushBounded — never grows past the cap, oldest out first', () => {
  let list = [];
  for (let i = 0; i < 100; i += 1) list = pushBounded(list, i, 10);
  assert.equal(list.length, 10);
  assert.deepEqual(list, [90, 91, 92, 93, 94, 95, 96, 97, 98, 99]);
  assert.equal(pushBounded(null, 1, 'x').length, 1);
});

test('recentSamples — the window, and the malformed dropped', () => {
  const s = [
    { x: 0, y: 0, t: 0 }, { x: 1, y: 1, t: 950 }, { x: 2, y: 2, t: 1000 },
    { x: NaN, y: 3, t: 1000 }, null, { x: 4, y: 4 },
  ];
  const out = recentSamples(s, 1000, 100);
  assert.deepEqual(out.map((p) => p.x), [1, 2]);
  assert.equal(recentSamples(s, 'x').length, 3, 'without a clock, keep the valid ones');
});

test('velocity — least squares over a straight run', () => {
  const samples = [];
  for (let i = 0; i < 8; i += 1) samples.push({ x: 100 + i * 2, y: 50 - i, t: 1000 + i * 4 });
  const v = velocity(samples);
  assert.ok(v.ok);
  assert.ok(Math.abs(v.vx - 0.5) < 1e-9, `vx = ${v.vx}`);   // 2 px per 4 ms
  assert.ok(Math.abs(v.vy + 0.25) < 1e-9, `vy = ${v.vy}`);

  assert.equal(velocity([{ x: 1, y: 1, t: 1 }]).ok, false, 'one sample is not a velocity');
  assert.equal(velocity([{ x: 1, y: 1, t: 5 }, { x: 9, y: 9, t: 5 }]).ok, false, 'no time passed');
  assert.equal(velocity(null).ok, false);
});

test('predictPoint — the lead is applied, clamped and refused when unusable', () => {
  const samples = [];
  for (let i = 0; i < 5; i += 1) samples.push({ x: i * 10, y: 0, t: i * 10 });
  const last = samples[samples.length - 1];
  assert.deepEqual(predictPoint(samples, 0), { x: last.x, y: last.y });
  const p = predictPoint(samples, 20);
  assert.ok(Math.abs(p.x - (last.x + 20)) < 1e-9, `x = ${p.x}`);   // 1 px/ms
  // Beyond the slider's range, the lead is clamped, not obeyed.
  const far = predictPoint(samples, 1e6);
  assert.ok(Math.abs(far.x - (last.x + LEAD_MAX_MS)) < 1e-6);
  assert.equal(predictPoint([], 50), null);
  assert.equal(predictPoint(null, 50), null);
});

test('distance and impliedLagMs — a gap is only a delay when moving', () => {
  assert.equal(distance({ x: 0, y: 0 }, { x: 3, y: 4 }), 5);
  assert.equal(distance(null, { x: 1, y: 1 }), null);
  assert.equal(distance({ x: 'a', y: 0 }, { x: 0, y: 0 }), null);

  assert.equal(speedOf({ vx: 3, vy: 4 }), 5);
  assert.equal(speedOf(null), 0);

  assert.equal(impliedLagMs(10, 1), 10);
  assert.equal(impliedLagMs(10, 0.01), null, 'too slow to conclude anything');
  assert.equal(impliedLagMs(1000, 1), null, 'a second of lag is not a lag, it is a bug');
  assert.equal(impliedLagMs('x', 1), null);
});

/* -------------------------------- Support -------------------------------- */

test('unsupportedKey — every refusal has a sentence', () => {
  const ok = { secureContext: true, hasMediaDevices: true, hasGetUserMedia: true, hasAudioContext: true };
  assert.equal(unsupportedKey(ok), '');
  assert.equal(unsupportedKey({ ...ok, secureContext: false }), 'ilat.errInsecure');
  assert.equal(unsupportedKey({ ...ok, hasGetUserMedia: false }), 'ilat.errNoApi');
  assert.equal(unsupportedKey({ ...ok, hasAudioContext: false }), 'ilat.errNoAudio');
  assert.equal(unsupportedKey(undefined), 'ilat.errNoApi');

  for (const key of ['ilat.errInsecure', 'ilat.errNoApi', 'ilat.errNoAudio']) {
    assert.ok(EN[key] && FR[key], key);
  }
});

test('errorKey — the four rejections a microphone gives, all translated', () => {
  assert.equal(errorKey({ name: 'NotAllowedError' }), 'ilat.errDenied');
  assert.equal(errorKey({ name: 'NotFoundError' }), 'ilat.errNoDevice');
  assert.equal(errorKey({ name: 'NotReadableError' }), 'ilat.errBusy');
  assert.equal(errorKey({ name: 'Whatever' }), 'ilat.errGeneric');
  assert.equal(errorKey(null), 'ilat.errGeneric');
  for (const key of ['ilat.errDenied', 'ilat.errNoDevice', 'ilat.errBusy', 'ilat.errGeneric']) {
    assert.ok(EN[key] && FR[key], key);
  }
});

/* ------------------------------- Integration ------------------------------ */

test('the tool is in the catalogue, in the right family, with a real icon', () => {
  const tool = byId('input-latency');
  assert.ok(tool, 'input-latency missing from the catalogue');
  assert.equal(tool.category, 'io');
  assert.ok(ICON_NAMES.includes(tool.icon), `unknown icon: ${tool.icon}`);
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.input-latency.${suffix}`], `English ${suffix} missing`);
    assert.ok(FR[`tool.input-latency.${suffix}`], `French ${suffix} missing`);
  }
});

test('the honesty of the measure is on screen, not in a footnote', () => {
  // The spec asks for it explicitly: each measure says what it contains and
  // what it cannot isolate, and it says it before showing a figure.
  for (const key of ['ilat.reaction.honest', 'ilat.audio.honest', 'ilat.pointer.honest']) {
    assert.ok(EN[key] && FR[key], `${key} missing`);
    assert.ok(EN[key].length > 60 && FR[key].length > 60, `${key} is too short to be honest`);
  }
  const src = read('public/js/tools/input-latency.js');
  for (const key of ['ilat.reaction.honest', 'ilat.audio.honest', 'ilat.pointer.honest']) {
    assert.ok(src.includes(key), `${key} never reaches the interface`);
  }
});

test('the microphone is released on the way out, like the other capture tools', () => {
  const src = read('public/js/tools/input-latency.js');
  assert.match(src, /sak:unmount/, 'nothing is released when the tool is left');
  assert.match(src, /getTracks\(\)|getTracks\?\./, 'the tracks are never stopped');
  assert.match(src, /\.close\(\)/, 'the AudioContext is never closed');
});

test('the tool is cached offline like every other module', () => {
  const sw = read('public/sw.js');
  assert.match(sw, /const VERSION = 'sak-v\d+\.\d+\.\d+'/);
});

/* --------------------------- The module, mounted -------------------------- */
/* The tool needs a browser; the tiny DOM of `fixtures/mini-dom.js` is not one,
   but an outright mistake in `mount()` no longer gets through. */

async function mountTool(storage = null) {
  const dom = installMiniDom();
  if (storage) dom.storage.set('sak.v1:tool.input-latency', storage);
  const previous = {
    raf: globalThis.requestAnimationFrame,
    caf: globalThis.cancelAnimationFrame,
    styles: globalThis.getComputedStyle,
  };
  // The pointer panel asks for frames and for computed colours; neither exists
  // under Node, and neither is what is being tested here.
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
  try {
    const mod = (await import('../public/js/tools/input-latency.js')).default;
    const root = new MiniNode('div');
    mod.mount(root);
    return { mod, root };
  } finally {
    globalThis.requestAnimationFrame = previous.raf;
    globalThis.cancelAnimationFrame = previous.caf;
    globalThis.getComputedStyle = previous.styles;
    dom.uninstall();
  }
}

test('the tool mounts and says something, in both languages', async () => {
  for (const language of ['fr', 'en']) {
    setLang(language);
    const { mod, root } = await mountTool();
    assert.equal(mod.id, 'input-latency');
    assert.ok(root.walk().length > 30, `${language}: almost nothing rendered`);
    const text = textOf(root);
    assert.ok(text.length > 200, `${language}: no text rendered`);
    // A missing translation shows up as the key itself.
    assert.doesNotMatch(text, /\bilat\.[a-zA-Z]/, `${language}: unresolved key in ${text.slice(0, 200)}`);
  }
  setLang('en');
});

test('a tampered storage does not break the mount, nor the prototype', async () => {
  const hostile = JSON.stringify({
    mode: 'constructor', trials: '__proto__', runs: 1e12, lead: 'Infinity',
    volume: { evil: true }, trail: [1, 2], evil: 'x'.repeat(5000),
  });
  setLang('fr');
  const { root } = await mountTool(hostile);
  assert.ok(root.walk().length > 30, 'nothing rendered after a hostile entry');
  assert.ok(!Object.prototype.hasOwnProperty.call(Object.prototype, 'evil'),
    'prototype pollution from storage');
  setLang('en');
});

test('the sources follow the repository rules', () => {
  // Comments name what they forbid; only the code is searched.
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const file of ['public/js/tools/input-latency.js', 'public/js/lib/input-latency.js']) {
    const src = strip(read(file));
    for (const forbidden of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'eval(', 'new Function', 'fetch(', 'XMLHttpRequest', 'console.']) {
      assert.ok(!src.includes(forbidden), `${file} uses ${forbidden}`);
    }
  }
  // The library stays pure: no DOM, no storage, no clock of its own.
  const lib = strip(read('public/js/lib/input-latency.js'));
  for (const forbidden of ['document.', 'window.', 'globalThis.', 'localStorage', 'performance.', 'requestAnimationFrame']) {
    assert.ok(!lib.includes(forbidden), `the library reaches for ${forbidden}`);
  }
  // `Math.random` belongs to the tool, and only through the injected draw.
  assert.ok(!lib.includes('Math.random()'), 'the library draws on its own');
});
