/* Pure logic of the mouse and pointer test: everything that can be decided
   without a DOM, a pointer or an animation frame.

   Three mouse faults are measurable and none of them is visible: the switch
   that bounces and sends two clicks for one press, the sensor that lets go
   and teleports the cursor, the wheel that counts backwards. What lives here
   is the arithmetic behind those three verdicts — how an interval between two
   presses becomes "chatter" or "a deliberate double click", how a list of
   intervals becomes a histogram that shows the fault at a glance, how a
   trajectory becomes a list of suspicious jumps, and how a wheel delta
   becomes a direction, a unit and a rate.

   The threshold that separates a parasitic click from a wanted one is the
   heart of the tool, so it is a constant with a name and a comment rather
   than a number buried in a condition — and the interface lets it be moved,
   because a hand is not a specification.

   Everything crossing this boundary is treated as hostile. A `PointerEvent`
   is written by a driver, a `WheelEvent` by a driver and a compositor, a
   stored preference by a `localStorage` anyone can edit. None of it is
   trusted: numbers are bounded, strings are cleaned before they are drawn as
   text, and "not transmitted" is reported as such rather than replaced by a
   plausible default. A tool whose whole job is to report what the hardware
   sends must not invent the half it did not send. */

/* --------------------------------- Numbers -------------------------------- */

/* `Number(null)` is 0 and `Number('2')` is 2: coercion turns "nothing" and "a
   string that looks like a figure" into perfectly plausible readings. A
   measurement is a number or it is nothing. */
const numOf = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A finite number inside `[lo, hi]`, or `null`. No coercion, and no clamping
    of a value that was never a number to begin with. */
export function bounded(value, lo, hi) {
  const n = numOf(value);
  return n === null || n < lo || n > hi ? null : n;
}

/** Appends to a bounded ring: the oldest samples fall off the front. */
export function pushBounded(list, value, max) {
  const arr = Array.isArray(list) ? list : [];
  const cap = Number.isInteger(max) && max > 0 ? max : 1;
  const next = arr.length >= cap ? arr.slice(arr.length - cap + 1) : arr.slice();
  next.push(value);
  return next;
}

/* -------------------------------- Buttons --------------------------------- */

/* The `button` indices of the UI Events specification, in the order the
   interface lights them up — which is the order they sit under the hand. */
export const BUTTONS = Object.freeze(['left', 'middle', 'right', 'back', 'forward']);

/* And the `buttons` bitmask, which is a different encoding of the same five:
   `button` says which one just changed, `buttons` which ones are held. */
export const BUTTON_BITS = Object.freeze({ left: 1, right: 2, middle: 4, back: 8, forward: 16 });

/** The name of the button a `button` index designates, or `null`. */
export function buttonName(index) {
  const n = bounded(index, 0, 31);
  if (n === null || !Number.isInteger(n)) return null;
  return BUTTONS[n] ?? null;
}

/** The names of the buttons held down, in the order of `BUTTONS`. */
export function heldButtons(buttons) {
  const b = bounded(buttons, 0, 31);
  if (b === null || !Number.isInteger(b)) return [];
  return BUTTONS.filter((name) => (b & BUTTON_BITS[name]) !== 0);
}

/* -------------------------------- Pointers -------------------------------- */

/** The three pointer types the specification names. */
export const POINTER_TYPES = ['mouse', 'pen', 'touch'];

const MAX_TYPE = 16;
/* Control characters and the bidirectional overrides: a pointer type is drawn
   as text, so it cannot inject markup, but U+202E alone is enough to make a
   label read backwards. */
const UNPRINTABLE = /[\0-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g;

/** A pointer type made safe. An unknown one is kept, cleaned and short. */
export function pointerType(raw) {
  if (typeof raw !== 'string') return 'unknown';
  const clean = raw.replace(UNPRINTABLE, '').trim().toLowerCase().slice(0, MAX_TYPE);
  if (!clean) return 'unknown';
  if (POINTER_TYPES.includes(clean)) return clean;
  return clean.replace(/[^a-z0-9-]/g, '') || 'unknown';
}

/** Is this a pointer type the interface has a translated label for? */
export const isKnownType = (type) => POINTER_TYPES.includes(type);

/* Coordinates run to a few tens of thousands of pixels on a wall of screens;
   past that the figure is a driver's, not a desk's. */
const COORD = 1e6;

/**
 * A `PointerEvent` reduced to the facts a mouse test needs, each one bounded.
 *
 * `movementX/Y` is deliberately kept raw. It is the one reading that is not
 * normalised across platforms — the same physical centimetre gives different
 * figures depending on the operating system's acceleration curve — and that
 * is exactly what the capture mode exists to show.
 */
export function readPointer(ev) {
  const e = (ev && typeof ev === 'object') ? ev : {};
  const buttons = bounded(e.buttons, 0, 31);
  return {
    id: bounded(e.pointerId, -2147483648, 2147483647),
    type: pointerType(e.pointerType),
    isPrimary: e.isPrimary === true,
    button: bounded(e.button, -1, 31),
    buttons: buttons === null ? 0 : buttons,
    clientX: bounded(e.clientX, -COORD, COORD),
    clientY: bounded(e.clientY, -COORD, COORD),
    pageX: bounded(e.pageX, -COORD, COORD),
    pageY: bounded(e.pageY, -COORD, COORD),
    screenX: bounded(e.screenX, -COORD, COORD),
    screenY: bounded(e.screenY, -COORD, COORD),
    movementX: bounded(e.movementX, -COORD, COORD),
    movementY: bounded(e.movementY, -COORD, COORD),
    time: bounded(e.timeStamp, 0, Number.MAX_SAFE_INTEGER),
  };
}

/* -------------------------- The parasitic double click -------------------- */

/**
 * The physiological floor, in milliseconds.
 *
 * Nobody presses the same button twice in under thirty milliseconds: the
 * finger cannot lift and fall again that fast. Two `pointerdown` closer than
 * this on the same button are therefore one press that the switch's contact
 * bounced — a fault of the hardware, not of the hand.
 *
 * It is a floor, not a law, which is why the interface lets it be moved: a
 * gaming mouse debounced in firmware can legitimately report ten
 * milliseconds, and someone hunting an early fault may want to widen the net.
 */
export const CHATTER_MS = 30;

/** The thresholds the interface offers, in milliseconds. */
export const CHATTER_THRESHOLDS = Object.freeze([10, 20, 30, 50, 80]);

/** Under this, a second press is the same press: no human is that fast. */
export const HUMAN_FLOOR_MS = 80;

/** How many intervals the session keeps. Enough for a long hunt, bounded so
    that an hour of clicking cannot grow without end. */
export const MAX_INTERVALS = 2000;

/**
 * Is this interval, in milliseconds, a parasitic click?
 *
 * `chatter` — under the threshold: the switch bounced.
 * `suspect` — under the physiological floor but over the threshold: too fast
 *   for a hand, not fast enough to be certain, and worth showing rather than
 *   hiding on one side or the other of a single number.
 * `human`   — a deliberate press, double click included.
 */
export function classifyInterval(ms, threshold = CHATTER_MS) {
  const gap = bounded(ms, 0, 1e9);
  if (gap === null) return null;
  const limit = bounded(threshold, 1, 1000) ?? CHATTER_MS;
  if (gap < limit) return 'chatter';
  if (gap < HUMAN_FLOOR_MS) return 'suspect';
  return 'human';
}

/**
 * The verdict of a session: how many presses, how many parasitic, and the
 * share of them.
 *
 * The percentage is of the intervals, not of the presses: the first press of
 * a session has no interval before it, and counting it would make a single
 * clean click read as "0 % of 1" rather than "nothing measured yet".
 */
export function chatterStats(intervals, threshold = CHATTER_MS) {
  const list = Array.isArray(intervals) ? intervals : [];
  let chatter = 0;
  let suspect = 0;
  let total = 0;
  let fastest = null;
  for (const raw of list) {
    const kind = classifyInterval(raw, threshold);
    if (kind === null) continue;
    total += 1;
    if (kind === 'chatter') chatter += 1;
    if (kind === 'suspect') suspect += 1;
    if (fastest === null || raw < fastest) fastest = raw;
  }
  const percent = total === 0 ? null : Math.round((chatter / total) * 1000) / 10;
  const verdict = total === 0 ? 'unknown' : (chatter > 0 ? 'faulty' : (suspect > 0 ? 'suspect' : 'clean'));
  return { total, chatter, suspect, percent, fastest, verdict };
}

/**
 * The bins of the histogram, in milliseconds.
 *
 * They are not regular, and deliberately so: what has to be readable is the
 * bottom of the scale, where a worn switch piles up around five milliseconds,
 * while everything above two hundred is one indistinct heap of ordinary
 * clicks. A linear axis would put the whole fault in the first pixel column.
 */
export const HISTOGRAM_EDGES = Object.freeze([0, 5, 10, 20, 30, 50, 80, 120, 200, 400, Infinity]);

/** The intervals sorted into `HISTOGRAM_EDGES`, with their label bounds. */
export function histogram(intervals, threshold = CHATTER_MS) {
  const limit = bounded(threshold, 1, 1000) ?? CHATTER_MS;
  const bins = [];
  for (let i = 0; i < HISTOGRAM_EDGES.length - 1; i += 1) {
    const from = HISTOGRAM_EDGES[i];
    const to = HISTOGRAM_EDGES[i + 1];
    bins.push({ from, to, count: 0, chatter: to <= limit });
  }
  const list = Array.isArray(intervals) ? intervals : [];
  let max = 0;
  for (const raw of list) {
    const gap = bounded(raw, 0, 1e9);
    if (gap === null) continue;
    for (let i = 0; i < bins.length; i += 1) {
      if (gap >= bins[i].from && gap < bins[i].to) { bins[i].count += 1; break; }
    }
  }
  for (const b of bins) max = Math.max(max, b.count);
  return { bins, max };
}

/* ---------------------------------- Wheel --------------------------------- */

/** The three units a `WheelEvent` can count in. */
export const DELTA_MODES = Object.freeze(['pixel', 'line', 'page']);

/** The name of a `deltaMode`, or `null` when the browser invents one. */
export function deltaModeName(mode) {
  const n = bounded(mode, 0, 255);
  if (n === null || !Number.isInteger(n)) return null;
  return DELTA_MODES[n] ?? null;
}

/** A `WheelEvent` reduced to the facts, each one bounded. */
export function readWheel(ev) {
  const e = (ev && typeof ev === 'object') ? ev : {};
  return {
    x: bounded(e.deltaX, -1e6, 1e6),
    y: bounded(e.deltaY, -1e6, 1e6),
    z: bounded(e.deltaZ, -1e6, 1e6),
    mode: bounded(e.deltaMode, 0, 255),
    time: bounded(e.timeStamp, 0, Number.MAX_SAFE_INTEGER),
  };
}

/**
 * Which way a delta points.
 *
 * Vertical deltas are positive downwards — a wheel turned away from the hand
 * gives a negative `deltaY` — and a mouse whose wheel counts the other way
 * round is precisely the third fault this tool exists to show.
 */
export function wheelDirection(delta) {
  const d = bounded(delta, -1e6, 1e6);
  if (d === null || d === 0) return 'none';
  return d > 0 ? 'positive' : 'negative';
}

/** How many notches per second, from the timestamps of the last ones. */
export function notchRate(times, now, windowMs = 1000) {
  const list = Array.isArray(times) ? times : [];
  const at = bounded(now, 0, Number.MAX_SAFE_INTEGER);
  const win = bounded(windowMs, 1, 60000) ?? 1000;
  if (at === null) return 0;
  let n = 0;
  for (const raw of list) {
    const t = bounded(raw, 0, Number.MAX_SAFE_INTEGER);
    if (t !== null && at - t <= win && at - t >= 0) n += 1;
  }
  return Math.round((n * 1000) / win * 10) / 10;
}

/** How many samples the wheel keeps, to decide notched or continuous. */
export const WHEEL_SAMPLES = 40;
/** Below this many, the continuous/notched verdict stays undecided. */
export const WHEEL_MIN_SAMPLES = 6;

/**
 * Notched wheel or trackpad?
 *
 * A wheel with detents sends the same delta again and again — one notch, one
 * figure. A trackpad, and a free-spinning wheel, send a continuous ramp: many
 * distinct values, often fractional. The distinction matters because on a
 * trackpad none of the "notches per second" reading means anything, and the
 * interface has to say so rather than let someone read a fault into it.
 */
export function wheelKind(deltas) {
  const list = (Array.isArray(deltas) ? deltas : [])
    .map((d) => bounded(d, -1e6, 1e6))
    .filter((d) => d !== null && d !== 0);
  if (list.length < WHEEL_MIN_SAMPLES) return { kind: 'unknown', distinct: list.length, fractional: false };
  const magnitudes = list.map((d) => Math.abs(d));
  const distinct = new Set(magnitudes.map((m) => Math.round(m * 100) / 100)).size;
  const fractional = magnitudes.some((m) => !Number.isInteger(m));
  // Half the samples carrying their own magnitude is a ramp, not a detent.
  const kind = (distinct > Math.max(3, magnitudes.length / 2) || fractional) ? 'continuous' : 'notched';
  return { kind, distinct, fractional };
}

/* -------------------------------- Trajectory ------------------------------ */

/** How many trace points are kept. Long enough to draw a sweep of the desk. */
export const TRACE_POINTS = 1200;

/**
 * The suspicious jumps of a trajectory.
 *
 * A sensor that lets go leaves an unnaturally straight, unnaturally long
 * segment: the hand kept moving, the events stopped, and the line joins the
 * two ends. Comparing each segment with the median of the others is what
 * separates that from a fast but continuous sweep, where every segment is
 * long.
 */
export function traceJumps(points, factor = 8, minPx = 40) {
  const list = (Array.isArray(points) ? points : []).filter(
    (p) => p && bounded(p.x, -COORD, COORD) !== null && bounded(p.y, -COORD, COORD) !== null,
  );
  if (list.length < 6) return { jumps: [], median: null, longest: null };
  const lengths = [];
  for (let i = 1; i < list.length; i += 1) {
    lengths.push(Math.hypot(list[i].x - list[i - 1].x, list[i].y - list[i - 1].y));
  }
  const sorted = lengths.slice().sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const f = bounded(factor, 1, 1000) ?? 8;
  const floor = bounded(minPx, 0, 1e5) ?? 40;
  const limit = Math.max(floor, median * f);
  const jumps = [];
  for (let i = 0; i < lengths.length; i += 1) {
    if (lengths[i] > limit) jumps.push({ index: i + 1, length: Math.round(lengths[i]) });
  }
  return { jumps, median: Math.round(median * 10) / 10, longest: Math.round(sorted[sorted.length - 1]) };
}

/* -------------------------------- Settings -------------------------------- */

export const DEFAULTS = Object.freeze({
  threshold: CHATTER_MS,
  trace: true,
  raw: true,
  coords: true,
});

/** A stored preference is an input like any other: bounded, then written back
    clean rather than trusted because it came from this tool last time. */
export function normalizeSettings(raw) {
  const s = (raw && typeof raw === 'object') ? raw : {};
  const threshold = CHATTER_THRESHOLDS.includes(s.threshold) ? s.threshold : DEFAULTS.threshold;
  return {
    threshold,
    trace: s.trace !== false,
    raw: s.raw !== false,
    coords: s.coords !== false,
  };
}

/* ------------------------------- Capabilities ----------------------------- */

/**
 * What the browser cannot do, as an i18n key, or `null` when it can.
 *
 * Only the absence of pointer events is fatal: without them there is nothing
 * to measure. The rest degrades, and says so.
 */
export function unsupportedKey({ hasPointerEvent } = {}) {
  return hasPointerEvent ? null : 'ptr.errNoApi';
}

/** Does this browser send the raw, uncoalesced moves? */
export const hasRawUpdate = (win) => Boolean(win && 'onpointerrawupdate' in win);

/** Can the test surface take the pointer captive, as a game does? */
export const hasPointerLock = (el) => Boolean(el && typeof el.requestPointerLock === 'function');
