/* Pure logic of the refresh rate and polling rate tool: everything that can
   be decided without a screen, a mouse or an animation frame.

   The tool module keeps what only a browser can do — asking for frames,
   listening to pointers, drawing the histogram. What lives here is what a
   test can pin down: how a list of timestamps becomes a median interval and a
   frequency, how the spread of those intervals becomes a jitter figure, how a
   second peak at twice the interval becomes a count of dropped frames, and —
   the one that decides whether the whole measurement means anything — when a
   reading has to be thrown away rather than shown.

   Three decisions run through the file.

   `null` means "not measurable", and it is never replaced by a plausible
   figure. A tab in the background gets no frames at all: reporting 0 Hz there
   would be a measurement, and it is the absence of one. Every statistic
   answers `null` below the minimum number of samples rather than averaging
   two intervals into a confident-looking frequency.

   The median carries the reading, not the mean. One frame lost to a garbage
   collection drags a mean of sixty samples by a whole hertz; it moves the
   median by nothing, which is exactly the behaviour wanted from a figure that
   is supposed to say what the screen normally does. The mean is still
   computed — it is what the jitter is measured against — but it is never the
   headline.

   And everything crossing this boundary is treated as hostile: a timestamp
   comes from a clock the page does not own, a stored preference from a
   `localStorage` anyone can edit. None of it is trusted, all of it is bounded
   in range and in count. A `NaN` let through here would silently poison every
   figure the tool exists to report.

   The few clamping helpers are deliberately repeated from the neighbouring
   input/output libraries: the family shares a subject, not a module, and one
   of these tools must be removable without the others losing their guards. */

/* --------------------------------- Numbers -------------------------------- */

/* `Number(null)` is 0 and `Number('16.7')` is 16.7: coercion turns "nothing"
   and "a string that looks like a figure" into perfectly plausible readings.
   An interval is a number or it is nothing. */
const numOf = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** A finite number inside `[lo, hi]`, or `null`. No coercion, no clamping of
    a value that was never a number to begin with. */
export function bounded(value, lo, hi) {
  const n = numOf(value);
  return n === null || n < lo || n > hi ? null : n;
}

/** An integer inside `[lo, hi]`, brought back into range. Used for stored
    preferences, where a value out of range is a corrupted setting rather than
    a measurement: there, falling back to the nearest legal value is right. */
export function clampInt(value, lo, hi, fallback) {
  const n = numOf(value);
  if (n === null) return fallback;
  return clamp(Math.round(n), lo, hi);
}

/** A bounded ring of samples: pushes `value`, keeps the last `max`. */
export function pushBounded(list, value, max) {
  const arr = Array.isArray(list) ? list : [];
  const cap = Math.max(1, Math.round(numOf(max) ?? 1));
  const next = arr.length >= cap ? arr.slice(arr.length - cap + 1) : arr.slice();
  next.push(value);
  return next;
}

/* ------------------------------- Statistics ------------------------------- */

/** The finite numbers of a list, in order. Everything else is dropped rather
    than turned into a zero. */
export const finite = (list) => (Array.isArray(list) ? list.filter((v) => numOf(v) !== null) : []);

/** The median of a list, or `null` when there is nothing to take it of. */
export function median(list) {
  const v = finite(list).slice().sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** The mean, or `null`. */
export function mean(list) {
  const v = finite(list);
  if (v.length === 0) return null;
  return v.reduce((a, b) => a + b, 0) / v.length;
}

/**
 * The sample standard deviation — the jitter.
 *
 * Divided by `n - 1`, not by `n`: these intervals are a sample of what the
 * display does, not the whole population of its frames. With a single sample
 * there is no spread to speak of, and the answer is `null` rather than 0.
 */
export function stdev(list) {
  const v = finite(list);
  if (v.length < 2) return null;
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  const sum = v.reduce((a, b) => a + (b - m) * (b - m), 0);
  return Math.sqrt(sum / (v.length - 1));
}

/** The `p`-th percentile (0…1), linear interpolation, or `null`. */
export function percentile(list, p) {
  const v = finite(list).slice().sort((a, b) => a - b);
  if (v.length === 0) return null;
  const q = clamp(numOf(p) ?? 0, 0, 1);
  const idx = (v.length - 1) * q;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return lo === hi ? v[lo] : v[lo] + (v[hi] - v[lo]) * (idx - lo);
}

/** Consecutive differences of a list of timestamps, in milliseconds.
    A non-monotonic or non-finite stamp produces no interval at all: a clock
    that jumped backwards has not measured a negative frame. */
export function intervals(stamps) {
  const out = [];
  const v = Array.isArray(stamps) ? stamps : [];
  for (let i = 1; i < v.length; i += 1) {
    const a = numOf(v[i - 1]);
    const b = numOf(v[i]);
    if (a === null || b === null) continue;
    const d = b - a;
    if (d > 0 && Number.isFinite(d)) out.push(d);
  }
  return out;
}

/* -------------------------------- Frequency ------------------------------- */

/** Hertz from an interval in milliseconds, or `null`. */
export const hzOf = (ms) => {
  const n = numOf(ms);
  return n === null || n <= 0 ? null : 1000 / n;
};

/** Milliseconds from a frequency in hertz, or `null`. */
export const msOf = (hz) => {
  const n = numOf(hz);
  return n === null || n <= 0 ? null : 1000 / n;
};

/** The frequencies a display is actually sold at. */
export const COMMON_RATES = Object.freeze([
  24, 25, 30, 48, 50, 60, 75, 90, 100, 120, 144, 165, 240, 360, 480, 540,
]);

/** The polling rates a pointing device is actually sold at. */
export const COMMON_POLL_RATES = Object.freeze([
  60, 125, 250, 500, 1000, 2000, 4000, 8000,
]);

/**
 * The advertised figure a measurement is close enough to, or `null`.
 *
 * Tolerance is relative, because 2 Hz off 60 and 2 Hz off 540 are not the
 * same claim. `null` is a real answer here: a screen measured at 87 Hz is not
 * a 90 Hz screen that rounds badly, it is a screen doing something else, and
 * naming a nearby round number would hide precisely that.
 */
export function snapRate(hz, table = COMMON_RATES, tolerance = 0.02) {
  const n = numOf(hz);
  if (n === null || n <= 0) return null;
  const tol = clamp(numOf(tolerance) ?? 0.02, 0, 0.5);
  let best = null;
  for (const rate of table) {
    const off = Math.abs(rate - n) / rate;
    if (off <= tol && (best === null || off < best.off)) best = { rate, off };
  }
  return best ? best.rate : null;
}

/* ------------------------------- Histograms ------------------------------- */

/* Bin widths that read as widths: a histogram whose bars are 0.734 ms wide is
   unreadable even when it is correct. */
export const BIN_STEPS = Object.freeze([
  0.01, 0.02, 0.025, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100,
]);

/** The nicest bin width that keeps a span under `maxBins` bars. */
export function autoBin(span, maxBins = 48) {
  const s = numOf(span);
  if (s === null || s <= 0) return BIN_STEPS[0];
  const bins = Math.max(4, Math.round(numOf(maxBins) ?? 48));
  const ideal = s / bins;
  for (const step of BIN_STEPS) if (step >= ideal) return step;
  return BIN_STEPS[BIN_STEPS.length - 1];
}

/**
 * The range a histogram of intervals is drawn over.
 *
 * It starts at zero — the distance from zero is what makes a 1 ms mouse look
 * like a 1 ms mouse — and stops just past the double interval, because that
 * second peak is the whole point of drawing this at all. A single four-second
 * outlier from a tab switch is not allowed to stretch the axis until every
 * real bar collapses into the first pixel; it is reported as an outlier count
 * instead, which is honest and readable at the same time.
 */
export function histogramRange(values, centre = null) {
  const v = finite(values);
  if (v.length === 0) return { from: 0, to: 1 };
  const mid = numOf(centre) ?? median(v) ?? 1;
  const high = percentile(v, 0.99) ?? mid;
  const max = Math.max(...v);
  const to = Math.max(mid * 2.4, Math.min(high * 1.15, max), mid + 0.001);
  return { from: 0, to };
}

/**
 * A histogram of intervals.
 *
 * Values past `to` are counted as outliers rather than folded into the last
 * bar: a bar that silently swallowed a four-second stall would read as a
 * cluster of ordinary frames.
 */
export function histogram(values, options = {}) {
  const v = finite(values);
  const range = histogramRange(v, options.centre ?? null);
  const from = numOf(options.from) ?? range.from;
  const to = Math.max(from + 0.001, numOf(options.to) ?? range.to);
  const binMs = Math.max(0.001, numOf(options.binMs) ?? autoBin(to - from, options.maxBins ?? 48));
  const count = Math.max(1, Math.min(400, Math.ceil((to - from) / binMs)));

  const bins = [];
  for (let i = 0; i < count; i += 1) {
    bins.push({ from: from + i * binMs, to: from + (i + 1) * binMs, count: 0 });
  }
  let outliers = 0;
  for (const value of v) {
    const idx = Math.floor((value - from) / binMs);
    if (idx < 0 || idx >= count) { outliers += 1; continue; }
    bins[idx].count += 1;
  }
  let peak = -1;
  let peakCount = 0;
  for (let i = 0; i < bins.length; i += 1) {
    if (bins[i].count > peakCount) { peakCount = bins[i].count; peak = i; }
  }
  return { bins, binMs, from, to, total: v.length, outliers, peak, peakCount };
}

/**
 * The modes of a histogram: the local maxima worth naming.
 *
 * A dropped frame shows up as a second bump at twice the interval, and that
 * bump is the readable form of the whole measurement. A mode is kept when it
 * is a local maximum, holds at least `minShare` of the samples, and stands
 * clear of the ones already kept — otherwise a peak two bars wide would be
 * reported as two peaks.
 */
export function modes(hist, { minShare = 0.04, minGapBins = 2 } = {}) {
  const bins = hist && Array.isArray(hist.bins) ? hist.bins : [];
  const total = hist && numOf(hist.total) ? hist.total : 0;
  if (total === 0) return [];
  const floor = Math.max(1, total * clamp(numOf(minShare) ?? 0.04, 0, 1));
  const gap = Math.max(1, Math.round(numOf(minGapBins) ?? 2));
  const found = [];
  const ordered = bins.map((b, i) => ({ bin: b, i })).sort((a, b) => b.bin.count - a.bin.count);
  for (const { bin, i } of ordered) {
    if (bin.count < floor) continue;
    const before = i > 0 ? bins[i - 1].count : -1;
    const after = i < bins.length - 1 ? bins[i + 1].count : -1;
    if (bin.count < before || bin.count < after) continue;
    if (found.some((f) => Math.abs(f.index - i) < gap)) continue;
    found.push({ index: i, count: bin.count, centre: (bin.from + bin.to) / 2, share: bin.count / total });
  }
  return found;
}

/* ------------------------------- Frame stats ------------------------------ */

/** Below this many intervals nothing is reported: a frequency taken from
    three frames is a guess wearing a decimal point. */
export const MIN_SAMPLES = 12;

/** How many intervals are kept. Twenty seconds at 540 Hz still fits, and the
    array is walked once per repaint. */
export const MAX_SAMPLES = 12000;

/** An interval this many times the median counts as a stall rather than a
    frame: 1.5 sits between a frame served late and one never served at all. */
export const DROP_FACTOR = 1.5;

/**
 * Everything a list of intervals says, in one object.
 *
 * `null` throughout when there is not enough to say it. `dropped` counts
 * frames that never arrived, not frames that arrived late: an interval of
 * three times the median means two missing frames, and two is what is
 * counted.
 */
export function rateStats(list, {
  minSamples = MIN_SAMPLES, dropFactor = DROP_FACTOR,
  rates = COMMON_RATES, tolerance = 0.02,
} = {}) {
  const v = finite(list).filter((x) => x > 0);
  const need = Math.max(2, Math.round(numOf(minSamples) ?? MIN_SAMPLES));
  if (v.length < need) {
    return {
      count: v.length, enough: false,
      medianMs: null, meanMs: null, minMs: null, maxMs: null,
      p95Ms: null, jitterMs: null, jitterPct: null,
      hz: null, hzRounded: null, dropped: 0, droppedPct: null, expected: 0, elapsedMs: 0,
    };
  }

  const med = median(v);
  const factor = Math.max(1.05, numOf(dropFactor) ?? DROP_FACTOR);
  let dropped = 0;
  for (const iv of v) {
    if (iv < med * factor) continue;
    dropped += Math.max(0, Math.round(iv / med) - 1);
  }
  const elapsedMs = v.reduce((a, b) => a + b, 0);
  const expected = dropped + v.length;
  const jitterMs = stdev(v);
  return {
    count: v.length,
    enough: true,
    medianMs: med,
    meanMs: mean(v),
    minMs: Math.min(...v),
    maxMs: Math.max(...v),
    p95Ms: percentile(v, 0.95),
    jitterMs,
    jitterPct: jitterMs === null || med === 0 ? null : (jitterMs / med) * 100,
    hz: hzOf(med),
    // Which table of advertised figures applies is the caller's business: a
    // screen is sold at 144 Hz, a mouse at 1000, and reading one against the
    // other's list would invent a claim nobody made.
    hzRounded: snapRate(hzOf(med), rates, tolerance),
    dropped,
    droppedPct: expected === 0 ? null : (dropped / expected) * 100,
    expected,
    elapsedMs,
  };
}

/* How regular is regular. A 60 Hz panel on an idle machine holds well under
   2 % of relative spread; a variable-refresh display swinging between 48 and
   120 Hz is nowhere near it, and neither is a throttled tab. */
export const STEADY_PCT = 3;
export const JITTERY_PCT = 12;

/**
 * A word for the spread: steady, jittery, or erratic.
 *
 * Deliberately not a verdict of "good" or "bad": on a variable-refresh screen
 * a wide spread is the hardware doing its job, and the tool says which
 * reading it is looking at rather than grading the display.
 */
export function steadiness(stats) {
  if (!stats || !stats.enough || stats.jitterPct === null) return 'unknown';
  if (stats.jitterPct <= STEADY_PCT) return 'steady';
  if (stats.jitterPct <= JITTERY_PCT) return 'jittery';
  return 'erratic';
}

/* -------------------------------- Validity -------------------------------- */

/** How long a measurement has to run before it is shown, in milliseconds. */
export const MIN_DURATION_MS = 700;

/**
 * Is this measurement worth showing, and if not, why not?
 *
 * The background tab is the case that matters. `requestAnimationFrame` is
 * suspended there, so the samples stop arriving; a tool that averaged what it
 * had would report a plummeting frequency, and one that divided by the wall
 * clock would report 0 Hz. Both are wrong in the same way — they answer a
 * question that was never measured. The reading is invalidated instead, and
 * the reason is named.
 */
export function validity({
  hidden = false, hiddenSeen = false, samples = 0,
  elapsedMs = 0, running = true, supported = true,
  minSamples = MIN_SAMPLES, minDurationMs = MIN_DURATION_MS,
} = {}) {
  if (!supported) return { ok: false, reason: 'unsupported' };
  if (hidden === true) return { ok: false, reason: 'hidden' };
  if (hiddenSeen === true) return { ok: false, reason: 'wasHidden' };
  const n = numOf(samples) ?? 0;
  const ms = numOf(elapsedMs) ?? 0;
  if (n < (numOf(minSamples) ?? MIN_SAMPLES)) return { ok: false, reason: running ? 'warming' : 'tooFew' };
  if (ms < (numOf(minDurationMs) ?? MIN_DURATION_MS)) return { ok: false, reason: 'warming' };
  return { ok: true, reason: null };
}

/* ------------------------------ Clock accuracy ---------------------------- */

/**
 * The finest step the clock actually produced.
 *
 * Outside a cross-origin isolated context browsers round `performance.now()`
 * — commonly to 100 µs, sometimes to a full millisecond. At 1000 Hz that
 * rounding is the same size as the thing being measured, so the tool has to
 * say so instead of reporting a jitter figure that is really the clock's.
 */
export function clockGranularity(values) {
  const v = finite(values);
  let best = null;
  for (const x of v) {
    const frac = Math.abs(x - Math.trunc(x));
    const step = frac === 0 ? 1 : frac;
    if (step > 0 && (best === null || step < best)) best = step;
  }
  return best;
}

/**
 * What the clock is worth for this measurement.
 *
 * `coarse` is the interesting one: it says the timer's own step is a
 * meaningful fraction of the interval being measured, and therefore that part
 * of the jitter on screen belongs to the clock and not to the device.
 */
export function clockNote({ isolated = false, granularityMs = null, medianMs = null } = {}) {
  const g = numOf(granularityMs);
  const m = numOf(medianMs);
  if (g === null || m === null || m <= 0) return { level: isolated === true ? 'fine' : 'unknown', ratio: null };
  const ratio = g / m;
  if (ratio >= 0.2) return { level: 'coarse', ratio };
  if (ratio >= 0.05) return { level: 'limited', ratio };
  return { level: 'fine', ratio };
}

/* ------------------------------ Coalescing -------------------------------- */

/**
 * The pointer trap, in numbers.
 *
 * The browser groups pointer reports per frame: without `getCoalescedEvents()`
 * one listener call is one frame, so counting listener calls measures the
 * screen and calls the result a mouse. Both figures are returned side by
 * side, and `hidden` is how many reports the grouping was holding back — the
 * number that turns "my 1000 Hz mouse only polls at 60 Hz" into "the browser
 * handed them to me sixteen at a time".
 */
export function coalescing({ delivered = 0, coalesced = 0 } = {}) {
  const d = Math.max(0, Math.round(numOf(delivered) ?? 0));
  const c = Math.max(0, Math.round(numOf(coalesced) ?? 0));
  if (d === 0) return { delivered: d, coalesced: c, perDelivery: null, hidden: c, grouped: false };
  return {
    delivered: d,
    coalesced: c,
    perDelivery: c / d,
    hidden: Math.max(0, c - d),
    grouped: c > d,
  };
}

/* --------------------------- Keyboard auto-repeat ------------------------- */

/** A held key repeats a handful of times a second at most; anything faster is
    not auto-repeat, and anything past two seconds between repeats is a stall
    rather than a rate. */
export const KEY_MIN_MS = 8;
export const KEY_MAX_MS = 2000;

/**
 * The two figures a held key gives: the wait before the first repeat, and the
 * rate of the repeats after it.
 *
 * They are separate settings on every system, which is why they are reported
 * separately rather than averaged into one "keyboard rate". The first
 * interval is never counted as a repeat interval: it is the delay, and
 * folding it in would drag the median by a factor of ten.
 */
export function keyRepeatStats(stamps) {
  const iv = intervals(stamps).filter((x) => x >= KEY_MIN_MS && x <= KEY_MAX_MS);
  if (iv.length === 0) return { delayMs: null, repeats: 0, stats: rateStats([]), hz: null };
  const [delayMs, ...rest] = iv;
  const stats = rateStats(rest, { minSamples: 3 });
  return { delayMs, repeats: rest.length, stats, hz: stats.hz };
}

/* -------------------------------- Settings -------------------------------- */

/** The graphic load the screen test can put on the compositor, in steps.
    Zero is an idle page; the last step is heavy enough to pull a
    variable-refresh display down where it can be watched adapting. */
export const LOAD_LEVELS = Object.freeze([0, 1, 2, 3, 4]);

/** How many sprites each load level draws. */
export const LOAD_SPRITES = Object.freeze([0, 240, 1200, 4000, 12000]);

/** The sliding window, in seconds. */
export const WINDOWS = Object.freeze([2, 5, 10, 30]);

export const DEFAULTS = Object.freeze({
  window: 5,
  load: 0,
  coalesced: true,
  histogram: true,
});

/** A stored preference is an input like any other: bounded before it decides
    anything, and written back clean. */
export function normalizeSettings(raw) {
  const s = (raw && typeof raw === 'object') ? raw : {};
  const win = numOf(s.window);
  return {
    window: WINDOWS.includes(win) ? win : DEFAULTS.window,
    load: clampInt(s.load, 0, LOAD_LEVELS.length - 1, DEFAULTS.load),
    coalesced: s.coalesced !== false,
    histogram: s.histogram !== false,
  };
}

/** How many sprites a load level draws, whatever was stored. */
export const spriteCount = (level) => LOAD_SPRITES[clampInt(level, 0, LOAD_SPRITES.length - 1, 0)];

/** How many samples a window of `seconds` holds at `hz`, capped. Used to trim
    the ring: a 30-second window at 8000 Hz would otherwise keep a quarter of
    a million numbers alive for a figure taken from their median. */
export function windowSamples(seconds, hz, max = MAX_SAMPLES) {
  const s = numOf(seconds);
  const f = numOf(hz);
  const cap = Math.max(1, Math.round(numOf(max) ?? MAX_SAMPLES));
  if (s === null || f === null || s <= 0 || f <= 0) return cap;
  return Math.max(MIN_SAMPLES, Math.min(cap, Math.ceil(s * f)));
}

/* ------------------------------- Formatting ------------------------------- */

/** A frequency with the decimals it deserves, or a dash. Below 100 Hz the
    second decimal still says something; past 1000 Hz it says nothing. */
export function formatHz(hz) {
  const n = numOf(hz);
  if (n === null || n <= 0) return '-';
  if (n >= 1000) return String(Math.round(n));
  if (n >= 100) return n.toFixed(1);
  return n.toFixed(2);
}

/** A duration in milliseconds, with the decimals it deserves. */
export function formatMs(ms) {
  const n = numOf(ms);
  if (n === null) return '-';
  const abs = Math.abs(n);
  if (abs >= 100) return n.toFixed(1);
  if (abs >= 10) return n.toFixed(2);
  if (abs >= 1) return n.toFixed(3);
  return n.toFixed(4);
}

/** A percentage, one decimal, or a dash. */
export function formatPct(pct) {
  const n = numOf(pct);
  return n === null ? '-' : n.toFixed(1);
}
