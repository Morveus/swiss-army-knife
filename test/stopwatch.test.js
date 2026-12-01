/* Stopwatch logic: elapsed time read from the clock, laps, statistics,
   text export, and a session coming back from a hostile storage. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_MS, MAX_LAPS, resetState, elapsedOf, startState, pauseState, toggleState, lapState,
  lapRows, lapStats, formatDuration, lapsToText, sanitizeSession,
} from '../public/js/lib/stopwatch.js';

test('formatDuration — hundredths, minutes, then hours', () => {
  assert.equal(formatDuration(0), '00:00.00');
  assert.equal(formatDuration(9), '00:00.00');           // below a hundredth: still zero
  assert.equal(formatDuration(10), '00:00.01');
  assert.equal(formatDuration(1234), '00:01.23');
  assert.equal(formatDuration(59_999), '00:59.99');
  assert.equal(formatDuration(60_000), '01:00.00');
  assert.equal(formatDuration(3_599_990), '59:59.99');
  assert.equal(formatDuration(3_600_000), '1:00:00.00');
  assert.equal(formatDuration(45_296_780), '12:34:56.78');
});

test('formatDuration — never NaN, never negative, always bounded', () => {
  for (const bad of [undefined, null, NaN, -1, -50_000, 'douze', {}, Infinity, -Infinity]) {
    assert.match(formatDuration(bad), /^(\d+:)?\d\d:\d\d\.\d\d$/, `bad output for ${String(bad)}`);
  }
  assert.equal(formatDuration(-500), '00:00.00');
  assert.equal(formatDuration(MAX_MS + 10_000), formatDuration(MAX_MS));
});

test('elapsedOf — the clock decides, not the frame count', () => {
  const stopped = { running: false, startedAt: null, accumulated: 4_200, laps: [] };
  assert.equal(elapsedOf(stopped, 10_000_000), 4_200);   // a stopped stopwatch ignores the clock

  const running = { running: true, startedAt: 1_000, accumulated: 500, laps: [] };
  assert.equal(elapsedOf(running, 1_000), 500);
  assert.equal(elapsedOf(running, 61_000), 60_500);
  // Tab left in the background for an hour: the reading is right the moment it comes back.
  assert.equal(elapsedOf(running, 1_000 + 3_600_000), 3_600_500);
});

test('elapsedOf — a clock moved backwards does not rewind the stopwatch', () => {
  const running = { running: true, startedAt: 10_000, accumulated: 2_000, laps: [] };
  assert.equal(elapsedOf(running, 9_000), 2_000);        // NTP jump, sleep: floored, never negative
  assert.equal(elapsedOf({ running: true, startedAt: 'hier', accumulated: 7 }, 5), 7);
  assert.equal(elapsedOf(null, 5), 0);
});

test('start, pause, resume — the accumulated time survives the pauses', () => {
  let s = resetState();
  assert.deepEqual(s, { running: false, startedAt: null, accumulated: 0, laps: [] });

  s = startState(s, 1_000);
  assert.equal(s.running, true);
  assert.equal(s.startedAt, 1_000);

  s = startState(s, 5_000);                              // already running: no restart
  assert.equal(s.startedAt, 1_000);

  s = pauseState(s, 4_000);
  assert.equal(s.running, false);
  assert.equal(s.accumulated, 3_000);
  assert.equal(elapsedOf(s, 9_999_999), 3_000);          // paused: time no longer moves

  s = pauseState(s, 8_000);                              // already paused: unchanged
  assert.equal(s.accumulated, 3_000);

  s = startState(s, 10_000);
  assert.equal(elapsedOf(s, 12_000), 5_000);             // 3 s kept + 2 s of the new run

  s = toggleState(s, 12_000);
  assert.equal(s.running, false);
  assert.equal(s.accumulated, 5_000);
  assert.equal(toggleState(s, 20_000).running, true);
});

test('lapState — records the cumulative time, ignores a stopwatch that has not moved', () => {
  let s = startState(resetState(), 0);
  s = lapState(s, 1_500);
  s = lapState(s, 4_000);
  assert.deepEqual(s.laps, [1_500, 4_000]);

  const same = lapState(s, 4_000);                       // no progress: nothing recorded
  assert.equal(same, s);
  assert.equal(lapState(s, 3_000).laps.length, 2);       // clock backwards: nothing recorded

  const stopped = lapState(resetState(), 5_000);         // never started: nothing to record
  assert.deepEqual(stopped.laps, []);
});

test('lapState — the number of laps is bounded', () => {
  const s = { running: true, startedAt: 0, accumulated: 0, laps: Array.from({ length: MAX_LAPS }, (_, i) => i + 1) };
  const after = lapState(s, MAX_LAPS + 5_000);
  assert.equal(after.laps.length, MAX_LAPS);
});

test('lapRows — splits, cumulative times, and the lap under way', () => {
  const rows = lapRows([1_000, 3_500, 4_000], 4_000);
  assert.deepEqual(rows.map((r) => r.split), [1_000, 2_500, 500]);
  assert.deepEqual(rows.map((r) => r.at), [1_000, 3_500, 4_000]);
  assert.ok(rows.every((r) => !r.current));

  const live = lapRows([1_000, 3_500], 5_000, true);
  assert.equal(live.length, 3);
  assert.deepEqual(live[2], { n: 3, at: 5_000, split: 1_500, current: true });

  // No lap under way when the clock has not passed the last mark.
  assert.equal(lapRows([1_000], 1_000, true).length, 1);
  assert.deepEqual(lapRows(null, 0), []);
  assert.deepEqual(lapRows('nope', 0), []);
});

test('lapRows — non-monotonic marks never produce a negative split', () => {
  const rows = lapRows([5_000, 1_000, 6_000], 6_000);
  assert.ok(rows.every((r) => r.split >= 0), 'no negative split');
  assert.deepEqual(rows.map((r) => r.at), [5_000, 5_000, 6_000]);
});

test('lapStats — best, worst and average, over finished laps only', () => {
  const rows = lapRows([1_000, 3_500, 4_000], 4_000);
  const stats = lapStats(rows);
  assert.equal(stats.count, 3);
  assert.equal(stats.best, 3);                           // 500 ms
  assert.equal(stats.worst, 2);                          // 2500 ms
  assert.equal(stats.total, 4_000);
  assert.equal(stats.average, 4_000 / 3);

  // The lap under way is incomplete: it is neither the best nor the worst.
  const live = lapStats(lapRows([1_000, 3_500], 3_501, true));
  assert.equal(live.count, 2);
  assert.equal(live.best, 1);
  assert.equal(live.worst, 2);

  // A single lap has nothing to be compared with.
  const alone = lapStats(lapRows([2_000], 2_000));
  assert.equal(alone.count, 1);
  assert.equal(alone.best, null);
  assert.equal(alone.worst, null);
  assert.equal(alone.average, 2_000);

  const none = lapStats([]);
  assert.deepEqual(none, { count: 0, best: null, worst: null, average: 0, total: 0 });
  assert.equal(lapStats(null).count, 0);
});

test('lapsToText — aligned columns, and the labels come from the caller', () => {
  const text = lapsToText(lapRows([1_000, 3_500], 3_500), { lap: 'Tour', split: 'Temps', total: 'Cumulé' });
  const lines = text.split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /Tour.+Temps.+Cumulé/);
  assert.match(lines[1], /00:01\.00/);
  assert.match(lines[2], /00:02\.50\s+00:03\.50/);
  assert.equal(new Set(lines.map((l) => l.length)).size, 1, 'the columns must be aligned');

  assert.equal(lapsToText([], {}).split('\n').length, 1);   // the header alone
  assert.match(lapsToText(null).split('\n')[0], /Lap/);      // default labels
});

/* ------------------------- Hostile input ------------------------- */

test('sanitizeSession — a tampered-with storage pollutes no prototype', () => {
  const hostile = JSON.parse(`{
    "running": true,
    "startedAt": 1000,
    "accumulated": 5000,
    "laps": [1000, 2000],
    "__proto__": { "polluted": "yes" },
    "constructor": { "prototype": { "polluted": "yes" } }
  }`);

  const clean = sanitizeSession(hostile, 6_000);
  assert.equal({}.polluted, undefined, 'Object.prototype must stay intact');
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(clean.polluted, undefined);
  assert.deepEqual(Object.keys(clean).sort(), ['accumulated', 'laps', 'running', 'startedAt']);
  assert.deepEqual(clean.laps, [1_000, 2_000]);
});

test('sanitizeSession — absurd values are refused, not propagated', () => {
  const now = 1_000_000;

  // Nothing usable at all.
  for (const bad of [null, undefined, 42, 'session', [], true]) {
    assert.deepEqual(sanitizeSession(bad, now), resetState(), `bad state for ${JSON.stringify(bad)}`);
  }

  // Non-numeric or infinite values collapse to zero rather than to NaN.
  const junk = sanitizeSession({ running: 'oui', startedAt: 'hier', accumulated: 'beaucoup', laps: 'plein' }, now);
  assert.deepEqual(junk, { running: false, startedAt: null, accumulated: 0, laps: [] });
  assert.equal(sanitizeSession({ accumulated: NaN }, now).accumulated, 0);
  assert.equal(sanitizeSession({ accumulated: Infinity }, now).accumulated, 0);   // not finite: refused, not clamped
  assert.equal(sanitizeSession({ accumulated: -1e9 }, now).accumulated, 0);

  // A start in the future would make the elapsed time run backwards.
  const future = sanitizeSession({ running: true, startedAt: now + 10_000_000, accumulated: 0, laps: [] }, now);
  assert.equal(future.startedAt, now);
  assert.equal(elapsedOf(future, now), 0);
  assert.ok(elapsedOf(future, now + 1_000) >= 0);

  // A lap beyond the elapsed time, or out of order, is dropped.
  const laps = sanitizeSession({ running: false, accumulated: 5_000, laps: [1_000, 500, 4_000, 9_999_999, 4_500] }, now);
  assert.deepEqual(laps.laps, [1_000, 4_000, 4_500]);
});

test('sanitizeSession — a huge lap list is truncated, in bounded time', () => {
  const raw = { running: false, accumulated: MAX_MS, laps: Array.from({ length: 200_000 }, (_, i) => i) };
  const started = Date.now();
  const clean = sanitizeSession(raw, started);
  assert.equal(clean.laps.length, MAX_LAPS);
  assert.ok(Date.now() - started < 2_000, 'the sanitizing must not freeze the tab');

  // Rebuilt rows stay coherent and bounded too.
  const rows = lapRows(clean.laps, MAX_MS);
  assert.equal(rows.length, MAX_LAPS);
  assert.ok(rows.every((r) => Number.isFinite(r.split) && r.split >= 0));
});

test('a full session — reload keeps counting from the clock', () => {
  let s = startState(resetState(), 1_000);
  s = lapState(s, 3_000);
  s = lapState(s, 6_000);
  s = pauseState(s, 8_000);
  assert.equal(s.accumulated, 7_000);

  // What lands in storage, then comes back through JSON.
  const stored = JSON.parse(JSON.stringify(s));
  const back = sanitizeSession(stored, 500_000);
  assert.deepEqual(back, s);
  assert.equal(elapsedOf(back, 500_000), 7_000);

  const resumed = startState(back, 500_000);
  assert.equal(elapsedOf(resumed, 502_000), 9_000);
  const rows = lapRows(resumed.laps, elapsedOf(resumed, 502_000), true);
  assert.deepEqual(rows.map((r) => r.split), [2_000, 3_000, 4_000]);
  assert.equal(lapStats(rows).best, 1);
});
