/* Pure logic of the input latency tool: everything that can be decided
   without a DOM, an AudioContext or a microphone.

   The three measures the tool offers have nothing in common on screen and
   everything in common here: each one turns a pile of timestamps into a
   number, and each one has to say out loud what that number contains. So the
   arithmetic lives in one place, and the honesty with it.

   What is *not* here, deliberately: the tool module keeps the permission
   prompt, the audio graph, the pointer events and the drawing. What a test can
   pin down is the rest — how a click becomes a reaction time or a false start,
   how a recorded buffer and a reference impulse become a round-trip delay, how
   a handful of pointer samples become a predicted position.

   Everything crossing this boundary is treated as hostile: a stored preference
   comes from a `localStorage` anyone can edit, a sample buffer from a driver,
   a `performance.now()` reading from a clock the browser is free to blur.
   Nothing is trusted, everything is bounded. */

/* ------------------------------- Settings ------------------------------- */

/** The three measures, in the order the tool shows them. */
export const MODES = ['reaction', 'audio', 'pointer'];

/** How many reaction trials a run is made of. The spec says twenty; the
    range exists so that a quick check does not cost twenty clicks. */
export const TRIALS = [5, 10, 20, 40];
export const DEFAULT_TRIALS = 20;

/** How many audio round trips are measured before the figures are shown. */
export const RUNS = [3, 5, 10, 20];
export const DEFAULT_RUNS = 5;

/** Below this, a "reaction" is an anticipation: the fastest documented human
    visual reaction is around 100 ms, and nothing under 80 ms is a reaction to
    something that has just appeared on screen. */
export const REACTION_MIN_MS = 80;
/** Above this, attention wandered. Kept and counted, never averaged in. */
export const REACTION_MAX_MS = 2000;

/** The random wait before the square changes colour. Long enough that the
    rhythm cannot be learned, short enough that nobody gives up. */
export const WAIT_MIN_MS = 1200;
export const WAIT_MAX_MS = 4500;

/** The prediction lead of the pointer measure, in milliseconds. */
export const LEAD_MAX_MS = 200;

export const DEFAULTS = {
  mode: 'reaction',
  trials: DEFAULT_TRIALS,
  runs: DEFAULT_RUNS,
  lead: 0,
  volume: 40,
  trail: true,
};

/**
 * A number, or `NaN` for anything that is not one.
 *
 * `Number()` alone is not enough: it reads `null`, `''`, `[]` and `false` as
 * zero, and a zero that came from nowhere is exactly how a missing latency
 * ends up printed as "0.0 ms".
 */
function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return NaN;
}

/** An integer read back from anywhere, forced into range. */
export function clampInt(value, lo, hi, fallback) {
  const n = Math.round(toNumber(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
}

/** The value nearest to `value` among `allowed` — an unknown one falls back. */
function pickAmong(value, allowed, fallback) {
  const n = Math.round(Number(value));
  return allowed.includes(n) ? n : fallback;
}

/** Persisted state made safe before it decides anything. */
export function normalizeSettings(s) {
  const raw = (s && typeof s === 'object') ? s : {};
  return {
    mode: MODES.includes(raw.mode) ? raw.mode : DEFAULTS.mode,
    trials: pickAmong(raw.trials, TRIALS, DEFAULT_TRIALS),
    runs: pickAmong(raw.runs, RUNS, DEFAULT_RUNS),
    lead: clampInt(raw.lead, 0, LEAD_MAX_MS, DEFAULTS.lead),
    volume: clampInt(raw.volume, 5, 100, DEFAULTS.volume),
    trail: raw.trail !== false,
  };
}

/* ------------------------------- Statistics ------------------------------ */

/**
 * Mean, median, sample standard deviation, best and worst of a series.
 *
 * Returns `null` for an empty series rather than a row of `NaN`: a summary of
 * nothing is not a summary. The standard deviation is the sample one (n − 1),
 * which is what these series are — a sample of a behaviour, not a population.
 */
export function stats(values) {
  const kept = (Array.isArray(values) ? values : []).filter((v) => Number.isFinite(v));
  if (kept.length === 0) return null;
  const n = kept.length;
  const sorted = [...kept].sort((a, b) => a - b);
  const mean = kept.reduce((a, b) => a + b, 0) / n;
  const mid = n >> 1;
  const median = n % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const sd = n > 1
    ? Math.sqrt(kept.reduce((a, v) => a + (v - mean) ** 2, 0) / (n - 1))
    : 0;
  return { n, mean, median, sd, best: sorted[0], worst: sorted[n - 1] };
}

/* ---------------------------- Reaction measure ---------------------------- */

/**
 * What one trial was: a reaction, a false start or a lapse.
 *
 * A press that lands before the signal, or too soon after it, is a false
 * start: the hand had already left. It is reported, never averaged in.
 */
export function classifyTrial(trial) {
  const signalAt = toNumber(trial?.signalAt);
  const pressedAt = toNumber(trial?.pressedAt);
  if (!Number.isFinite(signalAt) || !Number.isFinite(pressedAt)) {
    return { kind: 'invalid', ms: null };
  }
  const ms = pressedAt - signalAt;
  if (ms < REACTION_MIN_MS) return { kind: 'early', ms };
  if (ms > REACTION_MAX_MS) return { kind: 'late', ms };
  return { kind: 'ok', ms };
}

/** A press while the square is still waiting: a false start, with no delay. */
export const EARLY_TRIAL = { kind: 'early', ms: null };

/**
 * The run so far: the kept times and their statistics, plus how many trials
 * were thrown out and why.
 */
export function summarize(trials) {
  const list = Array.isArray(trials) ? trials : [];
  const ok = [];
  let early = 0;
  let late = 0;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    if (item.kind === 'ok' && Number.isFinite(item.ms)) ok.push(item.ms);
    else if (item.kind === 'early') early += 1;
    else if (item.kind === 'late') late += 1;
  }
  return { done: list.length, kept: ok.length, early, late, stats: stats(ok) };
}

/**
 * The wait before the square changes colour, drawn from `random`.
 * Injected rather than taken from `Math.random` so a test can pin it down.
 */
export function waitDelay(random = Math.random) {
  const r = toNumber(random());
  const safe = Number.isFinite(r) ? Math.min(1, Math.max(0, r)) : 0.5;
  return Math.round(WAIT_MIN_MS + safe * (WAIT_MAX_MS - WAIT_MIN_MS));
}

/* ------------------------------ Clock reading ----------------------------- */

/**
 * The resolution of the clock the measures are read from, in milliseconds:
 * the smallest gap between two different readings.
 *
 * Browsers deliberately blur `performance.now()` — 5 µs on an isolated
 * context, 100 µs or a full millisecond elsewhere — so this is not a detail:
 * it is the floor under everything the tool prints.
 */
export function clockResolutionMs(readings) {
  const list = (Array.isArray(readings) ? readings : []).filter((v) => Number.isFinite(v));
  let best = Infinity;
  for (let i = 1; i < list.length; i += 1) {
    const d = Math.abs(list[i] - list[i - 1]);
    if (d > 0 && d < best) best = d;
  }
  return Number.isFinite(best) ? best : null;
}

/** Which sentence goes with that resolution. */
export function clockNoteKey(resolution) {
  if (!Number.isFinite(resolution)) return 'ilat.clock.unknown';
  if (resolution <= 0.02) return 'ilat.clock.fine';
  if (resolution <= 0.2) return 'ilat.clock.coarse';
  return 'ilat.clock.blurred';
}

/* ------------------------------ Audio measure ----------------------------- */

/** Length of the probe impulse, in milliseconds. */
export const PULSE_MS = 6;
/** The sweep it covers. Low enough to survive a cheap speaker, high enough
    that the correlation peak is sharp. */
export const PULSE_F0 = 1200;
export const PULSE_F1 = 7000;
/** Below this normalised correlation, the peak is noise and the run is
    dropped rather than reported as a measurement. */
export const MIN_SCORE = 0.25;
/** A round trip beyond this is not a round trip: something else was heard. */
export const MAX_ROUND_TRIP_MS = 800;

/**
 * A short Hann-windowed linear sweep, the signal that is played and looked
 * for. A sweep rather than a click: it survives a resampler and a loudspeaker
 * far better, and its autocorrelation has a single sharp peak.
 */
export function chirp({ sampleRate, ms = PULSE_MS, f0 = PULSE_F0, f1 = PULSE_F1 } = {}) {
  const rate = toNumber(sampleRate);
  if (!Number.isFinite(rate) || rate < 8000 || rate > 384000) return new Float32Array(0);
  const dur = Math.min(50, Math.max(1, toNumber(ms) || PULSE_MS)) / 1000;
  const nyquist = rate / 2;
  const lo = Math.min(Math.max(toNumber(f0) || PULSE_F0, 50), nyquist * 0.9);
  const hi = Math.min(Math.max(toNumber(f1) || PULSE_F1, lo + 50), nyquist * 0.9);
  const n = Math.max(1, Math.round(dur * rate));
  const out = new Float32Array(n);
  const k = (hi - lo) / dur;
  for (let i = 0; i < n; i += 1) {
    const tt = i / rate;
    const phase = 2 * Math.PI * (lo * tt + (k * tt * tt) / 2);
    const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / Math.max(1, n - 1));
    out[i] = Math.sin(phase) * hann;
  }
  return out;
}

/**
 * Where `ref` best matches inside `rec`, searched between `from` and `to`.
 *
 * The score is the normalised cross-correlation at the peak: 1 is a perfect
 * copy, 0 is nothing in common. Normalising matters — an unnormalised
 * correlation peaks wherever the recording is loudest, which is the wrong
 * answer whenever the room is noisier than the probe.
 */
export function crossCorrelate(ref, rec, { from = 0, to = Infinity } = {}) {
  const a = ref instanceof Float32Array ? ref : Float32Array.from(ref ?? []);
  const b = rec instanceof Float32Array ? rec : Float32Array.from(rec ?? []);
  const m = a.length;
  if (m === 0 || b.length < m) return { index: -1, score: 0 };

  let energyRef = 0;
  for (let i = 0; i < m; i += 1) energyRef += a[i] * a[i];
  if (energyRef <= 0) return { index: -1, score: 0 };

  const start = Math.max(0, Math.min(b.length - m, Math.floor(Number(from) || 0)));
  const end = Math.max(start, Math.min(b.length - m, Math.floor(Number(to) ?? Infinity)));

  // Running window energy: recomputing it at every offset would make the
  // search quadratic in the window length for no reason.
  let energyWin = 0;
  for (let i = start; i < start + m; i += 1) energyWin += b[i] * b[i];

  let bestIndex = -1;
  let bestScore = 0;
  for (let off = start; off <= end; off += 1) {
    if (off > start) {
      energyWin += b[off + m - 1] * b[off + m - 1] - b[off - 1] * b[off - 1];
    }
    if (energyWin > 0) {
      let dot = 0;
      for (let i = 0; i < m; i += 1) dot += a[i] * b[off + i];
      const score = Math.abs(dot) / Math.sqrt(energyRef * energyWin);
      if (score > bestScore) { bestScore = score; bestIndex = off; }
    }
  }
  return { index: bestIndex, score: bestScore };
}

/**
 * One round trip, in milliseconds: the distance between where the impulse was
 * expected in the recording and where it actually landed.
 *
 * `expectedIndex` is the sample the impulse would sit at if the chain added
 * nothing at all — it comes from the AudioContext clock, which knows when the
 * playback was scheduled and when the recording started.
 */
export function roundTripMs({ index, expectedIndex, sampleRate }) {
  const i = toNumber(index);
  const e = toNumber(expectedIndex);
  const rate = toNumber(sampleRate);
  if (!Number.isFinite(i) || !Number.isFinite(e) || !Number.isFinite(rate) || rate <= 0) return null;
  if (i < 0) return null;
  return ((i - e) / rate) * 1000;
}

/** Whether a run is a measurement or a miss, and why it was dropped. */
export function acceptRun({ ms, score }) {
  if (!Number.isFinite(score) || score < MIN_SCORE) return { ok: false, reason: 'weak' };
  if (!Number.isFinite(ms)) return { ok: false, reason: 'weak' };
  if (ms < 0) return { ok: false, reason: 'negative' };
  if (ms > MAX_ROUND_TRIP_MS) return { ok: false, reason: 'far' };
  return { ok: true, reason: '' };
}

/**
 * What the browser *says* the latency is, in milliseconds.
 * `baseLatency` and `outputLatency` are in seconds, and either may be absent —
 * showing them next to the measurement is the whole point of this measure.
 */
export function declaredMs(ctx) {
  const ms = (v) => (Number.isFinite(v) && v >= 0 && v < 10 ? v * 1000 : null);
  return {
    base: ms(toNumber(ctx?.baseLatency)),
    output: ms(toNumber(ctx?.outputLatency)),
    sampleRate: Number.isFinite(ctx?.sampleRate) ? ctx.sampleRate : null,
  };
}

/** The declared total, when both halves are known. */
export function declaredTotalMs(declared) {
  const base = toNumber(declared?.base);
  const output = toNumber(declared?.output);
  if (!Number.isFinite(base) && !Number.isFinite(output)) return null;
  return (Number.isFinite(base) ? base : 0) + (Number.isFinite(output) ? output : 0);
}

/* ----------------------------- Pointer measure ---------------------------- */

/** A bounded push: the list never grows past `max`, oldest out first. */
export function pushBounded(list, item, max) {
  const arr = Array.isArray(list) ? list : [];
  arr.push(item);
  const cap = clampInt(max, 1, 10000, 60);
  while (arr.length > cap) arr.shift();
  return arr;
}

/** Only the samples of the last `windowMs`, the newest last. */
export function recentSamples(samples, nowMs, windowMs = 100) {
  const list = (Array.isArray(samples) ? samples : []).filter(
    (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.t),
  );
  const now = toNumber(nowMs);
  if (!Number.isFinite(now)) return list;
  return list.filter((p) => now - p.t <= windowMs);
}

/**
 * The pointer's velocity in pixels per millisecond, by least squares over the
 * samples given.
 *
 * Least squares rather than the last two points: pointer timestamps are noisy
 * and coalesced events arrive in bursts, so two consecutive samples routinely
 * give a velocity that is twice or half the real one.
 */
export function velocity(samples) {
  const list = (Array.isArray(samples) ? samples : []).filter(
    (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.t),
  );
  if (list.length < 2) return { vx: 0, vy: 0, ok: false };
  const n = list.length;
  const meanT = list.reduce((a, p) => a + p.t, 0) / n;
  let varT = 0;
  let covX = 0;
  let covY = 0;
  for (const p of list) {
    const dt = p.t - meanT;
    varT += dt * dt;
    covX += dt * p.x;
    covY += dt * p.y;
  }
  if (varT <= 0) return { vx: 0, vy: 0, ok: false };
  return { vx: covX / varT, vy: covY / varT, ok: true };
}

/** Where the pointer will be in `leadMs`, at the velocity it has now. */
export function predictPoint(samples, leadMs) {
  const list = Array.isArray(samples) ? samples : [];
  const last = list[list.length - 1];
  if (!last || !Number.isFinite(last.x) || !Number.isFinite(last.y)) return null;
  const lead = clampInt(leadMs, 0, LEAD_MAX_MS, 0);
  const { vx, vy, ok } = velocity(list);
  if (!ok || lead === 0) return { x: last.x, y: last.y };
  return { x: last.x + vx * lead, y: last.y + vy * lead };
}

/** Distance between two points, in pixels. */
export function distance(a, b) {
  if (!a || !b) return null;
  const dx = toNumber(a.x) - toNumber(b.x);
  const dy = toNumber(a.y) - toNumber(b.y);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  return Math.hypot(dx, dy);
}

/** Speed in pixels per millisecond, from a velocity. */
export const speedOf = (v) => Math.hypot(toNumber(v?.vx) || 0, toNumber(v?.vy) || 0);

/**
 * The lag a visible gap implies, in milliseconds: gap divided by speed.
 *
 * This is the measure the spec describes done arithmetically rather than by
 * eye — the slider stays because the eye is better at "they overlap" than at
 * reading a number off a moving square, and the two should agree.
 */
export function impliedLagMs(gapPx, speedPxPerMs) {
  const gap = toNumber(gapPx);
  const speed = toNumber(speedPxPerMs);
  if (!Number.isFinite(gap) || !Number.isFinite(speed)) return null;
  if (speed < 0.05) return null;               // too slow: the gap says nothing
  const ms = gap / speed;
  return ms > 500 ? null : ms;
}

/* -------------------------------- Support -------------------------------- */

/** Why the audio measure cannot run here, or an empty string if it can. */
export function unsupportedKey(env) {
  if (env?.secureContext === false) return 'ilat.errInsecure';
  if (!env?.hasMediaDevices || !env?.hasGetUserMedia) return 'ilat.errNoApi';
  if (!env?.hasAudioContext) return 'ilat.errNoAudio';
  return '';
}

/** A `getUserMedia` rejection turned into a sentence the tool can show. */
export function errorKey(err) {
  const name = typeof err?.name === 'string' ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'ilat.errDenied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'ilat.errNoDevice';
  if (name === 'NotReadableError' || name === 'AbortError') return 'ilat.errBusy';
  return 'ilat.errGeneric';
}
