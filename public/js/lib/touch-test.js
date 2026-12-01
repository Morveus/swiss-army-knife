/* Pure logic of the touch and stylus test: everything that can be decided
   without a DOM, a pointer or an animation frame.

   The tool module keeps what only a browser can do — capturing the pointer,
   drawing the traces, going full screen. What lives here is what a test can
   pin down: how a `PointerEvent` becomes a sanitised contact, how a contact
   width becomes a radius and a verdict of finger or palm, which edge cell a
   coordinate falls into, and — the delicate one — how to tell a stylus that
   really transmits its pressure from one whose driver answers 0.5 forever.

   Everything crossing this boundary is treated as hostile. A `PointerEvent`
   is written by a driver, a rectangle by a layout, a stored preference by a
   `localStorage` anyone can edit: none of it is trusted, all of it is bounded
   in range and count. The numbers are only ever read, never fed back to the
   platform, but a `NaN` let through here would silently poison a counter that
   the whole tool exists to report.

   This file deliberately repeats the few clamping helpers the camera and
   microphone libraries also have. The three tools share a family, not a
   module: one of them must be removable without the others losing their
   guardrails. */

/* --------------------------------- Numbers -------------------------------- */

/* `Number(null)` is 0 and `Number('2')` is 2: coercion turns "nothing" and "a
   string that looks like a figure" into perfectly plausible readings. A
   measurement is a number or it is nothing. */
const numOf = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** A finite number inside `[lo, hi]`, or `null`. No coercion, no clamping of
    a value that was never a number to begin with. */
export function bounded(value, lo, hi) {
  const n = numOf(value);
  return n === null || n < lo || n > hi ? null : n;
}

/* -------------------------------- Pointers -------------------------------- */

/** The three pointer types the specification names. Anything else — a driver
    inventing its own — is reported as it is, but only after being cut down to
    something that can safely be drawn as text. */
export const POINTER_TYPES = ['touch', 'pen', 'mouse'];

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

/** How many contacts the tool follows at once. Ten fingers, a stylus, and
    room to prove a panel claiming more than it tracks. */
export const MAX_CONTACTS = 24;

/* The `buttons` bitmask of the Pointer Events specification. `eraser` is the
   one that matters here: it is how a stylus says it was turned over. */
export const BUTTON_BITS = Object.freeze({
  contact: 1, barrel: 2, middle: 4, back: 8, forward: 16, eraser: 32,
});

/** The names of the buttons held down, in a stable order. */
export function buttonList(buttons) {
  const b = numOf(buttons);
  if (b === null || b < 0 || !Number.isInteger(b)) return [];
  return Object.keys(BUTTON_BITS).filter((name) => (b & BUTTON_BITS[name]) !== 0);
}

/**
 * A `PointerEvent` reduced to the facts, each one bounded.
 *
 * `null` means "not transmitted", and it is never replaced by a plausible
 * default: a tool whose whole job is to report what the hardware sends must
 * not invent the half it did not send.
 */
export function readPointer(ev) {
  const e = (ev && typeof ev === 'object') ? ev : {};
  const type = pointerType(e.pointerType);
  const buttons = bounded(e.buttons, 0, 63);
  const down = buttons !== null ? buttons > 0 : false;
  return {
    id: bounded(e.pointerId, -2147483648, 2147483647),
    type,
    isPrimary: e.isPrimary === true,
    x: numOf(e.clientX),
    y: numOf(e.clientY),
    pressure: bounded(e.pressure, 0, 1),
    tangential: bounded(e.tangentialPressure, -1, 1),
    tiltX: bounded(e.tiltX, -90, 90),
    tiltY: bounded(e.tiltY, -90, 90),
    twist: bounded(e.twist, 0, 359),
    width: bounded(e.width, 0, 4096),
    height: bounded(e.height, 0, 4096),
    buttons: buttons ?? 0,
    down,
    // Not in the specification, but some pen digitisers expose it while the
    // tip hovers. Read defensively, reported only when it is really there.
    distance: bounded(e.distance, 0, 1024),
  };
}

/**
 * Is this contact an eraser?
 *
 * Two spellings, because the browsers disagree: the eraser bit of `buttons`
 * while the tip is down, and `button === 5` on the transition. Either one is
 * the stylus saying it was turned over.
 */
export function isEraser(snap, button) {
  if (!snap || snap.type !== 'pen') return false;
  const b = numOf(button);
  return (Number(snap.buttons) & BUTTON_BITS.eraser) !== 0 || b === 5;
}

/* -------------------------------- Contact --------------------------------- */

/** Past this radius, in CSS pixels, a contact is broad enough to be a palm
    rather than a fingertip. Deliberately generous: a false "palm" on a thumb
    would discredit the reading. */
export const PALM_RADIUS = 26;

/**
 * The contact ellipse: radii, rotation, area, and what it looks like.
 *
 * A browser that knows nothing about the contact patch reports a width and a
 * height of exactly 1 CSS pixel — the value the specification tells it to
 * default to. That is "not transmitted", not "a one-pixel finger", so it is
 * reported as such rather than drawn as a dot the size of a pixel.
 */
export function contactEllipse(snap) {
  const w = snap ? numOf(snap.width) : null;
  const h = snap ? numOf(snap.height) : null;
  const twist = snap ? numOf(snap.twist) : null;
  if (w === null || h === null || w < 0 || h < 0) {
    return { known: false, radiusX: null, radiusY: null, rotation: null, area: null, kind: 'unknown' };
  }
  const known = !(w === 1 && h === 1) && (w > 0 || h > 0);
  const radiusX = w / 2;
  const radiusY = h / 2;
  const area = Math.PI * radiusX * radiusY;
  const kind = !known ? 'unknown' : (Math.max(radiusX, radiusY) >= PALM_RADIUS ? 'palm' : 'finger');
  return {
    known,
    radiusX,
    radiusY,
    rotation: twist === null ? null : twist,
    area,
    kind,
  };
}

/* -------------------------------- Pressure -------------------------------- */

/** What a pointer with no pressure sensor reports while it is down. */
export const PRESSURE_DEFAULT = 0.5;
/** Below this spread, over enough samples, a pressure reading is flat. */
export const PRESSURE_EPSILON = 0.002;
/** Fewer samples than this and nothing is claimed either way. */
export const PRESSURE_MIN_SAMPLES = 8;

/**
 * What a run of pressure samples says about the digitiser.
 *
 * The point of the verdict is the spec's own trap: a stylus that answers a
 * constant 0.5 has no pressure sensor at all, and drawing its perfectly flat
 * curve as though it were a measurement would be the tool lying about the one
 * thing it was opened to check.
 *
 * `varying` — a real reading. `default` — the specified stand-in for "no
 * sensor". `constant` — flat, but not at the stand-in value, which is a
 * driver quirk worth naming rather than a sensor. `unknown` — not enough
 * samples yet.
 */
export function pressureVerdict(samples) {
  const kept = Array.isArray(samples)
    ? samples.map(numOf).filter((v) => v !== null && v >= 0 && v <= 1)
    : [];
  if (kept.length < PRESSURE_MIN_SAMPLES) {
    return { verdict: 'unknown', samples: kept.length, min: null, max: null, span: null };
  }
  const min = Math.min(...kept);
  const max = Math.max(...kept);
  const span = max - min;
  let verdict = 'varying';
  if (span <= PRESSURE_EPSILON) {
    verdict = Math.abs(min - PRESSURE_DEFAULT) <= PRESSURE_EPSILON ? 'default' : 'constant';
  }
  return { verdict, samples: kept.length, min, max, span };
}

/** The stroke width a pressure should draw, in CSS pixels. A flat reading
    gets the middle width rather than a fake taper. */
export function strokeWidth(pressure, { min = 1.5, max = 14, live = true } = {}) {
  const lo = numOf(min) ?? 1.5;
  const hi = numOf(max) ?? 14;
  const p = bounded(pressure, 0, 1);
  if (!live || p === null) return (lo + hi) / 2;
  return lo + (hi - lo) * p;
}

/** A bounded ring of samples: pressure history, or the points of a trace. */
export function pushBounded(list, item, max = 512) {
  const cap = numOf(max);
  const limit = cap !== null && cap >= 1 ? Math.floor(cap) : 512;
  const out = Array.isArray(list) ? list.slice(-(limit - 1)) : [];
  out.push(item);
  return out;
}

/* ------------------------------- Edge zones ------------------------------- */

/** How many cells each edge is cut into, corners excluded. A dead strip is
    usually local: one cell per edge would hide it. */
export const EDGE_SEGMENTS = 3;
/** The width of the sensitive band, in CSS pixels. */
export const EDGE_BAND = 40;
export const EDGE_BANDS = [24, 40, 64];
/** Four corners plus three cells on each of the four edges. */
export const ZONE_COUNT = 4 + 4 * EDGE_SEGMENTS;

/**
 * The cells of the edge target, as plain rectangles in the surface's own
 * coordinates. The corners come first: a corner belongs to two edges, and
 * giving it to both would make the target impossible to complete honestly.
 *
 * The band is clamped to a quarter of the smaller side, so a narrow surface
 * still has a middle rather than four overlapping corners.
 */
export function edgeZones(rect, band = EDGE_BAND, segments = EDGE_SEGMENTS) {
  const w = numOf(rect && rect.width);
  const h = numOf(rect && rect.height);
  const n = numOf(segments);
  if (w === null || h === null || w <= 0 || h <= 0) return [];
  if (n === null || !Number.isInteger(n) || n < 1 || n > 12) return [];
  const wanted = numOf(band) ?? EDGE_BAND;
  const b = clamp(wanted, 8, Math.min(w, h) / 4);
  const out = [
    { id: 'corner-tl', x: 0, y: 0, w: b, h: b },
    { id: 'corner-tr', x: w - b, y: 0, w: b, h: b },
    { id: 'corner-br', x: w - b, y: h - b, w: b, h: b },
    { id: 'corner-bl', x: 0, y: h - b, w: b, h: b },
  ];
  const spanX = (w - 2 * b) / n;
  const spanY = (h - 2 * b) / n;
  for (let i = 0; i < n; i += 1) {
    out.push({ id: `top-${i}`, x: b + i * spanX, y: 0, w: spanX, h: b });
    out.push({ id: `bottom-${i}`, x: b + i * spanX, y: h - b, w: spanX, h: b });
    out.push({ id: `left-${i}`, x: 0, y: b + i * spanY, w: b, h: spanY });
    out.push({ id: `right-${i}`, x: w - b, y: b + i * spanY, w: b, h: spanY });
  }
  return out;
}

/** The id of the cell a point falls into, or `null` for the middle. The
    corners win, because they are first in the list. */
export function zoneAt(x, y, rect, band = EDGE_BAND, segments = EDGE_SEGMENTS) {
  const px = numOf(x);
  const py = numOf(y);
  if (px === null || py === null) return null;
  for (const z of edgeZones(rect, band, segments)) {
    if (z.w <= 0 || z.h <= 0) continue;
    if (px >= z.x && px <= z.x + z.w && py >= z.y && py <= z.y + z.h) return z.id;
  }
  return null;
}

/** How much of the target has answered: the count, and what is still missing
    so the interface can name it rather than show a blank. */
export function zoneProgress(covered, rect, band = EDGE_BAND, segments = EDGE_SEGMENTS) {
  const zones = edgeZones(rect, band, segments);
  const hit = covered instanceof Set ? covered : new Set(Array.isArray(covered) ? covered : []);
  const missing = zones.filter((z) => !hit.has(z.id)).map((z) => z.id);
  const total = zones.length;
  const done = total - missing.length;
  return { done, total, missing, complete: total > 0 && missing.length === 0 };
}

/* ------------------------------- Session tally ---------------------------- */

/**
 * The running tally: how many contacts are down now, and the most ever down
 * at once. The maximum is the figure the whole tool is for — a panel sold as
 * ten-point that never gets past five is either faulty or throttled by its
 * driver — so it only ever grows, and only a reset clears it.
 */
export function tally(previous, liveCount) {
  const prev = numOf(previous && previous.max) ?? 0;
  const live = numOf(liveCount);
  const now = live !== null && live >= 0 ? Math.min(Math.floor(live), MAX_CONTACTS) : 0;
  return { live: now, max: Math.max(prev, now) };
}

/* -------------------------------- Support --------------------------------- */

/**
 * Why the tool cannot run, before it even tries. `null` means it can.
 *
 * Pointer events are the single source here on purpose: mixing `touch` and
 * `mouse` events means counting the historical double dispatch twice, and a
 * multi-touch counter that reads three for two fingers is worse than none.
 */
export function unsupportedKey({ hasPointerEvent } = {}) {
  return hasPointerEvent ? null : 'touch.errNoApi';
}

/**
 * What the device says about itself, before anything is touched.
 *
 * A machine with no touchscreen is told so in words rather than shown an
 * empty canvas it will never fill: the mouse and the stylus still work, and
 * the tool says which parts of it remain meaningful.
 */
export function deviceTouch({ maxTouchPoints, coarsePointer } = {}) {
  const points = bounded(maxTouchPoints, 0, 256);
  if (points === null) return { points: null, kind: 'unknown', coarse: coarsePointer === true };
  return {
    points: Math.floor(points),
    kind: points > 0 ? 'touch' : 'none',
    coarse: coarsePointer === true,
  };
}

/* ------------------------------- Preferences ------------------------------ */

export const DEFAULTS = Object.freeze({
  trails: true,
  labels: true,
  edges: false,
  band: EDGE_BAND,
  pressureWidth: true,
});

/**
 * The stored preferences, validated. `localStorage` is editable by hand, by a
 * restored export, or by anything else running on the origin: a setting read
 * back from it is an input like any other, and none of it is allowed through
 * unchecked — including the keys that pollute a prototype.
 */
export function normalizeSettings(raw) {
  const s = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const has = (key) => Object.prototype.hasOwnProperty.call(s, key);
  const bool = (key) => (has(key) && typeof s[key] === 'boolean' ? s[key] : DEFAULTS[key]);
  const band = has('band') && EDGE_BANDS.includes(s.band) ? s.band : DEFAULTS.band;
  return {
    trails: bool('trails'),
    labels: bool('labels'),
    edges: bool('edges'),
    band,
    pressureWidth: bool('pressureWidth'),
  };
}

/* -------------------------------- Formatting ------------------------------ */

/** `12°`, `-4°`: a tilt, rounded, or an empty string when not transmitted. */
export function formatDeg(value) {
  const n = numOf(value);
  return n === null ? '' : `${Math.round(n)}°`;
}

/** A pressure as a percentage, or `null` when not transmitted. */
export function pressurePercent(pressure) {
  const p = bounded(pressure, 0, 1);
  return p === null ? null : Math.round(p * 100);
}

/**
 * Where a stylus leans, said in words: the tilt pair turned into a bearing.
 * `null` when either axis is missing, or when the pen stands upright.
 */
export function tiltBearing(tiltX, tiltY) {
  const x = bounded(tiltX, -90, 90);
  const y = bounded(tiltY, -90, 90);
  if (x === null || y === null) return null;
  if (x === 0 && y === 0) return { degrees: 0, angle: null, upright: true };
  // The two tilts are angles from the vertical along each axis; their
  // tangents give the plane vector the pen leans along.
  const vx = Math.tan((x * Math.PI) / 180);
  const vy = Math.tan((y * Math.PI) / 180);
  const angle = ((Math.atan2(vy, vx) * 180) / Math.PI + 360) % 360;
  const lean = (Math.atan(Math.sqrt(vx * vx + vy * vy)) * 180) / Math.PI;
  return { degrees: Math.round(lean), angle: Math.round(angle), upright: false };
}
