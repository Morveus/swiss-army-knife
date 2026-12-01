/* Stopwatch logic: counting forward, with laps.

   Everything here is pure and clock-based. The state carries the instant of
   the last resume (`startedAt`) and what was already counted before it
   (`accumulated`): the elapsed time is therefore recomputed from the clock at
   every read, never accumulated frame by frame. A tab sent to the background —
   where `requestAnimationFrame` stops firing — comes back with the right time.

   The state is persisted, so `sanitizeSession` treats what comes out of
   storage as hostile: bounded loops, numbers only, no key copied from the
   input, hence nothing to pollute a prototype with. */

/** 100 hours: past that a stopwatch is a bug, not a measurement. */
export const MAX_MS = 100 * 3600 * 1000;

/** Laps are cheap, but a tampered-with storage must not build a huge table. */
export const MAX_LAPS = 5000;

const clampMs = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(Math.max(0, n), MAX_MS);
};

/** A fresh, stopped stopwatch. */
export const resetState = () => ({ running: false, startedAt: null, accumulated: 0, laps: [] });

/** Elapsed milliseconds, read from the clock rather than from a frame count. */
export function elapsedOf(state, now) {
  const acc = clampMs(state?.accumulated);
  if (!state?.running) return acc;
  const started = Number(state?.startedAt);
  if (!Number.isFinite(started)) return acc;
  // A clock moved backwards (NTP, sleep) must never produce a negative elapsed.
  return Math.min(acc + Math.max(0, now - started), MAX_MS);
}

export function startState(state, now) {
  if (state?.running) return state;
  return { ...resetState(), ...state, running: true, startedAt: now };
}

export function pauseState(state, now) {
  if (!state?.running) return state;
  return { ...state, running: false, startedAt: null, accumulated: elapsedOf(state, now) };
}

/** Start when stopped, pause when running. */
export const toggleState = (state, now) => (state?.running ? pauseState(state, now) : startState(state, now));

/**
 * Records a lap at the current elapsed time.
 * A stopwatch that has not moved since the previous lap records nothing: two
 * laps at the same instant would only add an empty row.
 */
export function lapState(state, now) {
  const total = elapsedOf(state, now);
  const laps = Array.isArray(state?.laps) ? state.laps : [];
  const previous = laps.length ? laps[laps.length - 1] : 0;
  if (total <= previous || laps.length >= MAX_LAPS) return state;
  return { ...state, laps: [...laps, total] };
}

/**
 * Turns the cumulative marks into displayable rows.
 * `includeCurrent` adds the lap under way, which is incomplete and therefore
 * never counts towards the best or the worst.
 */
export function lapRows(laps, totalMs, includeCurrent = false) {
  const list = Array.isArray(laps) ? laps : [];
  const rows = [];
  let previous = 0;
  for (let i = 0; i < list.length && i < MAX_LAPS; i++) {
    const at = Math.max(previous, clampMs(list[i]));
    rows.push({ n: i + 1, at, split: at - previous, current: false });
    previous = at;
  }
  const total = clampMs(totalMs);
  if (includeCurrent && total > previous) {
    rows.push({ n: rows.length + 1, at: total, split: total - previous, current: true });
  }
  return rows;
}

/**
 * Best and worst lap, over finished laps only.
 * Below two finished laps there is nothing to compare: no highlight.
 */
export function lapStats(rows) {
  const done = (Array.isArray(rows) ? rows : []).filter((r) => r && !r.current);
  const out = { count: done.length, best: null, worst: null, average: 0, total: 0 };
  if (!done.length) return out;
  let best = done[0], worst = done[0], sum = 0;
  for (const row of done) {
    if (row.split < best.split) best = row;
    if (row.split > worst.split) worst = row;
    sum += row.split;
  }
  out.total = done[done.length - 1].at;
  out.average = sum / done.length;
  if (done.length >= 2) { out.best = best.n; out.worst = worst.n; }
  return out;
}

/** `mm:ss.cc`, or `h:mm:ss.cc` past the hour. Always readable, never NaN. */
export function formatDuration(ms) {
  const v = clampMs(ms);
  const two = (n) => String(n).padStart(2, '0');
  const cs = Math.floor(v / 10) % 100;
  const s = Math.floor(v / 1000) % 60;
  const m = Math.floor(v / 60000) % 60;
  const hours = Math.floor(v / 3600000);
  return `${hours > 0 ? `${hours}:${two(m)}` : two(m)}:${two(s)}.${two(cs)}`;
}

/**
 * The lap table as plain text, columns aligned.
 * The labels are passed in: this module stays free of any catalogue.
 */
export function lapsToText(rows, labels = {}) {
  const list = (Array.isArray(rows) ? rows : []).filter(Boolean);
  const head = [labels.lap || 'Lap', labels.split || 'Split', labels.total || 'Total'];
  const body = list.map((r) => [String(r.n), formatDuration(r.split), formatDuration(r.at)]);
  const widths = head.map((_, c) => Math.max(head[c].length, ...body.map((line) => line[c].length), 0));
  const line = (cells) => cells.map((cell, c) => cell.padStart(widths[c])).join('  ');
  return [line(head), ...body.map(line)].join('\n');
}

/**
 * Rebuilds a session out of whatever storage handed back.
 * Nothing is copied from the input: every field is read explicitly and coerced,
 * so `__proto__` & co. carried by a tampered-with entry go nowhere.
 */
export function sanitizeSession(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return resetState();

  const accumulated = clampMs(raw.accumulated);
  const running = raw.running === true;

  let startedAt = Number(raw.startedAt);
  // A start in the future would make the elapsed time go backwards.
  if (!Number.isFinite(startedAt) || startedAt <= 0 || startedAt > now) startedAt = now;

  const source = Array.isArray(raw.laps) ? raw.laps : [];
  const ceiling = running ? Math.min(accumulated + Math.max(0, now - startedAt), MAX_MS) : accumulated;
  const laps = [];
  let previous = 0;
  for (let i = 0; i < source.length && laps.length < MAX_LAPS; i++) {
    const at = clampMs(source[i]);
    if (at < previous || at > ceiling) continue;   // out of order or beyond the clock: dropped
    laps.push(at);
    previous = at;
  }

  return { running, startedAt: running ? startedAt : null, accumulated, laps };
}
