/* Pure logic of the screen panel test: the catalogue of patterns, the
   navigation between them, the arithmetic of the gradients, and everything
   else that can be decided without a screen in front of it.

   The tool module keeps what only a browser can do — going full screen,
   sizing a canvas to the physical pixel grid, hiding the cursor, holding a
   wake lock. What lives here is what a test can pin down, and there is more
   of it than one would expect from a set of coloured rectangles:

   - a one-pixel-on-two grid is a lie as soon as it is drawn in CSS pixels on
     a scaled panel, so the physical size is computed here, not guessed;
   - a six-bit gradient is only worth showing if the dithering is the ordered
     kind a real panel uses, and an off-by-one in the Bayer threshold turns it
     back into plain eight-bit banding;
   - the burn-in test is the one thing in this application that can damage the
     hardware it runs on, so its duration is bounded here, in a pure function,
     rather than in a timer somebody may later edit.

   Nothing measures. The panel shows what the profile, the backlight and the
   compositor make of these values; the tool puts a known value on the glass
   and leaves the verdict to the eye. That is stated in the interface too, but
   it is the reason this file has no notion of colour space. */

/* --------------------------------- Numbers -------------------------------- */

const numOf = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** A finite number brought inside `[lo, hi]`, or `fallback` when the value
    was never a number to begin with. No coercion: `'2'` is not a number, and
    a stored preference is a string until proven otherwise. */
export function bounded(value, lo, hi, fallback) {
  const n = numOf(value);
  return n === null ? fallback : clamp(n, lo, hi);
}

/* --------------------------------- Colours -------------------------------- */

const hex2 = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');

/** `#rrggbb` from three 0–255 channels. */
export function rgbHex(r, g, b) {
  return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
}

/** A neutral grey from a percentage of full white, in sRGB code values —
    which is what a panel test wants: the point is to send a known code to the
    display, not a known luminance. */
export function greyHex(percent) {
  const v = (bounded(percent, 0, 100, 0) / 100) * 255;
  return rgbHex(v, v, v);
}

const HEX_RE = /^#([0-9a-f]{6})$/i;

/** The three channels of an `#rrggbb`, or `null`. */
export function parseHex(hex) {
  const m = typeof hex === 'string' ? HEX_RE.exec(hex.trim()) : null;
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function luminance(hex) {
  const c = parseHex(hex);
  if (!c) return 0;
  const lin = (v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/** Black or white text over a background, whichever is readable. The name of
    the pattern is drawn over the pattern itself for two seconds: on white it
    has to be black, on blue it has to be white, and yellow is the case that
    catches a naive threshold on the green channel. */
export function readableInk(hex) {
  return luminance(hex) > 0.4 ? '#000000' : '#ffffff';
}

/* -------------------------------- Patterns -------------------------------- */

/* The grey steps of the solid series. Ten percent is where a panel's black
   crush shows, ninety is where its white clipping does; fifty is the one to
   look at in the dark, and it gets its own uniformity pattern as well. */
export const GREY_STEPS = [5, 10, 25, 50, 75, 90];

/* Every pattern the tool can show. The order is the order of the sequence:
   space and the arrows walk this list, so it is arranged the way one actually
   inspects a panel — the pure colours first, which is where a dead pixel
   shows, then black, where a stuck one does, then the greys, then everything
   that needs a drawing.

   `kind` says how the pattern is painted, `group` how it is filed in the
   list, and `hex` — for solids — what code value goes on the glass. */
export const PATTERNS = [
  { id: 'red', group: 'solid', kind: 'solid', hex: '#ff0000' },
  { id: 'green', group: 'solid', kind: 'solid', hex: '#00ff00' },
  { id: 'blue', group: 'solid', kind: 'solid', hex: '#0000ff' },
  { id: 'cyan', group: 'solid', kind: 'solid', hex: '#00ffff' },
  { id: 'magenta', group: 'solid', kind: 'solid', hex: '#ff00ff' },
  { id: 'yellow', group: 'solid', kind: 'solid', hex: '#ffff00' },
  { id: 'white', group: 'solid', kind: 'solid', hex: '#ffffff' },
  { id: 'black', group: 'solid', kind: 'solid', hex: '#000000' },
  ...GREY_STEPS.map((percent) => ({
    id: `grey${percent}`, group: 'grey', kind: 'solid', hex: greyHex(percent), percent,
  })),
  { id: 'uniformity', group: 'uniformity', kind: 'solid', hex: greyHex(50), uniformity: true },
  { id: 'gradient-h8', group: 'gradient', kind: 'gradient', axis: 'h', bits: 8 },
  { id: 'gradient-v8', group: 'gradient', kind: 'gradient', axis: 'v', bits: 8 },
  { id: 'gradient-h6', group: 'gradient', kind: 'gradient', axis: 'h', bits: 6 },
  { id: 'gradient-v6', group: 'gradient', kind: 'gradient', axis: 'v', bits: 6 },
  { id: 'grid', group: 'sharpness', kind: 'grid' },
  { id: 'checker', group: 'sharpness', kind: 'checker' },
  { id: 'convergence', group: 'sharpness', kind: 'convergence' },
  { id: 'text', group: 'sharpness', kind: 'text' },
  { id: 'subpixel', group: 'sharpness', kind: 'subpixel' },
  { id: 'motion', group: 'motion', kind: 'motion' },
  /* Out of the sequence on purpose: it is the only pattern that can mark a
     panel, so it is never reached by pressing space. */
  { id: 'burn-in', group: 'burn', kind: 'burn', optIn: true },
];

/** The ids, in sequence order. */
export const PATTERN_IDS = PATTERNS.map((p) => p.id);

/** The ids space and the arrows walk: everything but the opt-in ones. */
export const SEQUENCE = PATTERNS.filter((p) => !p.optIn).map((p) => p.id);

/** The groups, in the order they appear, for the list on the tool page. */
export const GROUPS = [...new Set(PATTERNS.map((p) => p.group))];

const BY_ID = new Map(PATTERNS.map((p) => [p.id, p]));

/** A pattern by id, or `null`. A stored id is an input like any other. */
export function patternById(id) {
  return BY_ID.get(id) ?? null;
}

/** The patterns of one group, in order. */
export function patternsOf(group) {
  return PATTERNS.filter((p) => p.group === group);
}

/** The i18n key of a pattern's name. Keeping the mapping here rather than in
    the tool means the test can check that every pattern has both catalogues. */
export const patternKey = (id) => `disp.pat.${id}`;

/** Where `delta` steps from `id` lands in the sequence, wrapping around. An
    id outside the sequence — the burn-in pattern, or a trafficked stored
    value — steps from the start rather than nowhere. */
export function step(id, delta) {
  const at = SEQUENCE.indexOf(id);
  const d = numOf(delta) === null ? 0 : Math.trunc(delta);
  const len = SEQUENCE.length;
  if (at < 0) return SEQUENCE[((d % len) + len) % len];
  return SEQUENCE[(((at + d) % len) + len) % len];
}

/* ------------------------------- Keyboard --------------------------------- */

/* One place decides what a key does, and the tool only obeys. Full screen
   swallows the usual ways out of a page, so a key that does nothing is worse
   here than anywhere else: `Escape` leaves, and so does `q`, and the help is
   one key away from anything. */
const KEYS = new Map([
  [' ', 'next'], ['spacebar', 'next'], ['enter', 'next'], ['arrowright', 'next'],
  ['arrowdown', 'next'], ['pagedown', 'next'], ['n', 'next'], ['j', 'next'],
  ['arrowleft', 'prev'], ['arrowup', 'prev'], ['pageup', 'prev'], ['p', 'prev'], ['k', 'prev'],
  ['home', 'first'], ['end', 'last'],
  ['escape', 'exit'], ['esc', 'exit'], ['q', 'exit'],
  ['h', 'help'], ['?', 'help'], ['f1', 'help'],
  ['i', 'info'],
  ['+', 'faster'], ['=', 'faster'], ['-', 'slower'], ['_', 'slower'],
]);

/** What a key press means inside the stage, or `null` for a key that is not
    ours. A modifier held down is never ours: `Ctrl+W` closes the tab, `Cmd+H`
    hides the window, and neither should be read as "next pattern". */
export function keyAction(key, mods = {}) {
  if (typeof key !== 'string' || key === '') return null;
  if (mods.ctrlKey || mods.altKey || mods.metaKey) return null;
  return KEYS.get(key.toLowerCase()) ?? null;
}

/* ------------------------------- Geometry --------------------------------- */

/* A ratio below one is legitimate (a zoomed-out page), above eight is not
   anything a display reports; either way an absurd value would size a canvas
   that the browser then refuses to allocate. */
const DPR_MIN = 0.25;
const DPR_MAX = 8;

/** What the page can honestly say about the panel it is drawn on: the ratio,
    the size in CSS pixels, and the size in the device pixels the canvas is
    actually painted in. `scaled` says the two differ at all, `fractional`
    that the ratio is not a whole number — the case where a one-pixel line
    cannot land on one pixel however carefully it is drawn. */
export function displayFacts({ dpr, cssWidth, cssHeight } = {}) {
  const ratio = bounded(dpr, DPR_MIN, DPR_MAX, 1);
  const w = Math.max(0, Math.round(bounded(cssWidth, 0, 1e6, 0)));
  const h = Math.max(0, Math.round(bounded(cssHeight, 0, 1e6, 0)));
  return {
    dpr: ratio,
    cssWidth: w,
    cssHeight: h,
    deviceWidth: Math.round(w * ratio),
    deviceHeight: Math.round(h * ratio),
    scaled: ratio !== 1,
    fractional: !Number.isInteger(ratio),
  };
}

/* ------------------------------- Gradients -------------------------------- */

/** The eight-bit code value at position `i` of `size`, from 0 to 255. */
export function rampLevel(i, size) {
  const n = Math.max(1, Math.round(bounded(size, 1, 1e6, 1)));
  if (n === 1) return 0;
  const at = clamp(Math.round(bounded(i, 0, 1e6, 0)), 0, n - 1);
  return Math.round((at / (n - 1)) * 255);
}

/* The 4×4 ordered dither matrix (Bayer). Ordered dithering is what a real
   six-bit panel's frame-rate control approximates in space rather than time,
   and it is the only kind whose result is deterministic — which is what makes
   the simulation testable, and what makes two screenshots comparable. */
export const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

/** The dither threshold in `[0, 1)` for a pixel. */
export function bayerThreshold(x, y) {
  const col = ((Math.trunc(bounded(x, -1e9, 1e9, 0)) % 4) + 4) % 4;
  const row = ((Math.trunc(bounded(y, -1e9, 1e9, 0)) % 4) + 4) % 4;
  return (BAYER4[row][col] + 0.5) / 16;
}

/** An eight-bit code value quantised to `bits`, with ordered dithering when
    the position is given. At eight bits it is the identity — the point of
    showing both is that the difference, and only the difference, is banding.

    The dithering is what makes a six-bit panel pass for eight: without it the
    quantisation is a staircase of 64 steps, with it the eye averages two
    neighbouring steps and the staircase becomes a texture. Both are worth
    seeing, which is why the tool shows the dithered version and names it. */
export function quantise(value, bits, x = null, y = null) {
  const v = clamp(bounded(value, 0, 255, 0), 0, 255);
  const b = Math.round(bounded(bits, 1, 8, 8));
  const max = 2 ** b - 1;
  const scaled = (v / 255) * max;
  let q;
  if (x === null || y === null) {
    q = Math.round(scaled);
  } else {
    const base = Math.floor(scaled);
    q = base + (scaled - base > bayerThreshold(x, y) ? 1 : 0);
  }
  return Math.round((clamp(q, 0, max) / max) * 255);
}

/* ------------------------------- Sub-pixels ------------------------------- */

/** The order of the three sub-pixel stripes. `bgr` is the same panel wired
    the other way round, and telling the two apart is exactly what the system
    needs to know before it turns sub-pixel antialiasing on. */
export function stripeColors(order) {
  const rgb = ['#ff0000', '#00ff00', '#0000ff'];
  return order === 'bgr' ? [...rgb].reverse() : rgb;
}

export const SUBPIXEL_ORDERS = ['rgb', 'bgr'];

/* --------------------------------- Motion --------------------------------- */

/** The speeds of the moving square, in CSS pixels per second. The slowest is
    where a slow panel smears, the fastest is where overdrive overshoots and
    leaves a bright trail behind the object rather than a dark one. */
export const SPEEDS = [120, 240, 480, 960, 1920];

/** Where the moving square is at `elapsed` milliseconds: a back-and-forth
    sweep, so the object never jumps and both directions get looked at.

    Position is a function of time and nothing else — no accumulated delta.
    A dropped frame then costs one frame of smoothness instead of shifting the
    square permanently, and the same elapsed time always gives the same
    picture, on screen and in a test. */
export function sweepX({ elapsed, speed, width, size }) {
  const w = Math.max(1, bounded(width, 1, 1e6, 1));
  const box = clamp(bounded(size, 1, 1e6, 1), 1, w);
  const span = Math.max(1, w - box);
  const v = bounded(speed, 1, 1e5, SPEEDS[1]);
  const t = Math.max(0, bounded(elapsed, 0, Number.MAX_SAFE_INTEGER, 0));
  const travelled = (t / 1000) * v;
  const cycle = travelled % (2 * span);
  return cycle <= span ? cycle : 2 * span - cycle;
}

/** The next speed up or down the list, saturating at the ends rather than
    wrapping: a key held down should end at the fastest, not fall back to the
    slowest. */
export function stepSpeed(speed, delta) {
  const at = SPEEDS.indexOf(speed);
  const from = at < 0 ? 1 : at;
  const d = numOf(delta) === null ? 0 : Math.trunc(delta);
  return SPEEDS[clamp(from + d, 0, SPEEDS.length - 1)];
}

/* -------------------------------- Burn-in --------------------------------- */

/* The durations offered, in seconds. Bounded on purpose and bounded here: a
   high-contrast pattern left on an OLED is the one thing this application can
   do that leaves a mark, so "a few minutes" is a list of four values and not
   a free field. Five minutes is the top of the list because it is enough to
   reveal an existing retention on an LCD and short enough not to create one. */
export const BURN_DURATIONS = [30, 60, 120, 300];

/** A stored or typed duration brought back to one of the offered values. */
export function normalizeBurn(seconds) {
  const n = numOf(seconds);
  if (n === null) return BURN_DURATIONS[1];
  let best = BURN_DURATIONS[0];
  for (const d of BURN_DURATIONS) if (Math.abs(d - n) < Math.abs(best - n)) best = d;
  return best;
}

/** Where a running burn-in test is: showing the high-contrast pattern, or
    showing the flat grey against which what remains is read.

    The rest phase has no end. What is being looked for is a ghost that fades
    over seconds or minutes, so the tool holds the grey until a key is pressed
    rather than deciding for the eye. */
export function burnPhase(elapsed, durationSeconds) {
  const total = normalizeBurn(durationSeconds) * 1000;
  const at = Math.max(0, bounded(elapsed, 0, Number.MAX_SAFE_INTEGER, 0));
  return at < total
    ? { phase: 'pattern', remaining: total - at, elapsed: at }
    : { phase: 'rest', remaining: 0, elapsed: at };
}

/** `m:ss` from a duration in milliseconds, rounded up: a countdown that shows
    0:00 for a whole second before it ends reads as stuck. */
export function formatClock(ms) {
  const total = Math.ceil(Math.max(0, bounded(ms, 0, Number.MAX_SAFE_INTEGER, 0)) / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/* ------------------------------- Timings ---------------------------------- */

/** How long the name of a pattern stays on the glass. Two seconds: long
    enough to read, short enough not to be what one ends up judging the flat
    colour by. */
export const NAME_MS = 2000;

/** How long the mouse has to stay still before the cursor is hidden. */
export const CURSOR_IDLE_MS = 1500;

/* ------------------------------- Settings --------------------------------- */

export const DEFAULTS = {
  pattern: 'red',
  speed: SPEEDS[1],
  order: 'rgb',
  burnSeconds: BURN_DURATIONS[1],
  burnAck: false,
  wakeLock: true,
};

/** The stored settings, validated field by field. `localStorage` is editable
    by anyone who can open the console, and every one of these values ends up
    deciding what is painted or how long a burn-in test runs. */
export function normalizeSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    pattern: patternById(s.pattern) ? s.pattern : DEFAULTS.pattern,
    speed: SPEEDS.includes(s.speed) ? s.speed : DEFAULTS.speed,
    order: SUBPIXEL_ORDERS.includes(s.order) ? s.order : DEFAULTS.order,
    burnSeconds: normalizeBurn(s.burnSeconds),
    burnAck: s.burnAck === true,
    wakeLock: typeof s.wakeLock === 'boolean' ? s.wakeLock : true,
  };
}
