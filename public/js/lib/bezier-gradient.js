/* Cubic-bezier easings and CSS gradients, without a DOM.

   Everything this file produces is a CSS *value*, never a declaration and
   never a stylesheet: the tool assigns it to a typed style property
   (`el.style.backgroundImage`, `el.style.transitionTimingFunction`). The CSP
   forbids injecting a `<style>` built from a string, which is exactly the
   reason the value is kept a value.

   Two rules follow from that, and they shape the whole file:

   - A colour is only ever let through if it matches a closed grammar
     (`isSafeColor`). A CSS value assigned to a typed property cannot escape
     into another declaration, but `url(...)` inside a gradient would still be
     a network request, and the application makes none. Nested parentheses are
     refused outright, which also keeps the parser's work linear.
   - Parsing is bounded everywhere: source length, number of stops, number of
     tokens, iterations of the Newton solve. Nothing recurses. A malformed or
     hostile string is refused with a code, never with an exception the tool
     cannot name and never with a loop the tab cannot leave. */

export const LIMITS = {
  css: 8192,          // longest gradient source read back
  stops: 32,          // most colour stops in a gradient
  minStops: 2,
  color: 96,          // longest single colour token
  tokens: 128,        // most top-level comma-separated segments
  newton: 8,          // Newton-Raphson passes when solving x -> t
  bisect: 40,         // fallback bisection passes, the last-resort guard
  samples: 240,       // points drawn for the curve
};

export class CurveError extends Error {
  constructor(code) { super(code); this.name = 'CurveError'; this.code = code; }
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/* ============================== cubic-bezier ============================== */

/* CSS clamps the two x coordinates to [0, 1] (an easing must stay a function
   of time); y is free, and overshoot below 0 or above 1 is what makes a
   "back" or "elastic" feel. The editor needs a drawable box all the same, so
   y is held inside [-2, 2]. */
export const Y_RANGE = 2;

/** Rounds to three decimals, without a negative zero. */
const round3 = (n) => {
  const r = Math.round(n * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
};

/** Brings any input into a usable [x1, y1, x2, y2]; never throws. */
export function clampCurve(p) {
  const a = Array.isArray(p) ? p : [];
  const at = (i, lo, hi, dflt) => (isNum(a[i]) ? clamp(a[i], lo, hi) : dflt);
  return [
    round3(at(0, 0, 1, 0.25)), round3(at(1, -Y_RANGE, Y_RANGE, 0.1)),
    round3(at(2, 0, 1, 0.25)), round3(at(3, -Y_RANGE, Y_RANGE, 1)),
  ];
}

/* One axis of a cubic Bezier whose end points are 0 and 1, in Horner form.
   The polynomial coefficients are the usual a t^3 + b t^2 + c t. */
const coefA = (p1, p2) => 1 - 3 * p2 + 3 * p1;
const coefB = (p1, p2) => 3 * p2 - 6 * p1;
const coefC = (p1) => 3 * p1;

const axis = (t, p1, p2) => ((coefA(p1, p2) * t + coefB(p1, p2)) * t + coefC(p1)) * t;
const axisSlope = (t, p1, p2) => (3 * coefA(p1, p2) * t + 2 * coefB(p1, p2)) * t + coefC(p1);

/** Point of the curve at the parameter t (not at the time x). */
export function curvePoint(p, t) {
  const [x1, y1, x2, y2] = clampCurve(p);
  const u = clamp(isNum(t) ? t : 0, 0, 1);
  return { x: axis(u, x1, x2), y: axis(u, y1, y2) };
}

/** Builds the easing function y = f(x), x being the progress in [0, 1].

    Newton-Raphson converges in a handful of passes on every curve CSS
    accepts; when the slope collapses (a flat segment) it falls back to
    bisection. Both are capped, so the call is bounded whatever the input. */
export function makeEasing(p) {
  const [x1, y1, x2, y2] = clampCurve(p);
  const linear = x1 === y1 && x2 === y2;
  return (input) => {
    const x = clamp(isNum(input) ? input : 0, 0, 1);
    if (linear || x === 0 || x === 1) return x;
    let t = x;
    for (let i = 0; i < LIMITS.newton; i++) {
      const slope = axisSlope(t, x1, x2);
      if (Math.abs(slope) < 1e-6) break;
      const err = axis(t, x1, x2) - x;
      if (Math.abs(err) < 1e-7) return axis(t, y1, y2);
      t -= err / slope;
    }
    let lo = 0, hi = 1;
    t = x;
    for (let i = 0; i < LIMITS.bisect; i++) {
      const err = axis(t, x1, x2) - x;
      if (Math.abs(err) < 1e-7) break;
      if (err > 0) hi = t; else lo = t;
      t = (lo + hi) / 2;
    }
    return axis(t, y1, y2);
  };
}

/** The polyline drawn by the editor, sampled on the parameter. */
export function curveSamples(p, count = 64) {
  const n = clamp(Math.round(isNum(count) ? count : 64), 2, LIMITS.samples);
  const out = [];
  for (let i = 0; i <= n; i++) out.push(curvePoint(p, i / n));
  return out;
}

export function formatCurve(p) {
  const [x1, y1, x2, y2] = clampCurve(p);
  return `cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`;
}

/* The keyword easings CSS already has, then the classics of the easing
   cheat sheets. `keyword` is filled in only where a keyword says exactly the
   same thing as the four numbers. */
export const CURVE_PRESETS = [
  { id: 'linear', p: [0, 0, 1, 1], keyword: 'linear' },
  { id: 'ease', p: [0.25, 0.1, 0.25, 1], keyword: 'ease' },
  { id: 'easeIn', p: [0.42, 0, 1, 1], keyword: 'ease-in' },
  { id: 'easeOut', p: [0, 0, 0.58, 1], keyword: 'ease-out' },
  { id: 'easeInOut', p: [0.42, 0, 0.58, 1], keyword: 'ease-in-out' },
  { id: 'inSine', p: [0.12, 0, 0.39, 0] },
  { id: 'outSine', p: [0.61, 1, 0.88, 1] },
  { id: 'inOutSine', p: [0.37, 0, 0.63, 1] },
  { id: 'inQuad', p: [0.11, 0, 0.5, 0] },
  { id: 'outQuad', p: [0.5, 1, 0.89, 1] },
  { id: 'inOutQuad', p: [0.45, 0, 0.55, 1] },
  { id: 'inCubic', p: [0.32, 0, 0.67, 0] },
  { id: 'outCubic', p: [0.33, 1, 0.68, 1] },
  { id: 'inOutCubic', p: [0.65, 0, 0.35, 1] },
  { id: 'inQuart', p: [0.5, 0, 0.75, 0] },
  { id: 'outQuart', p: [0.25, 1, 0.5, 1] },
  { id: 'inOutQuart', p: [0.76, 0, 0.24, 1] },
  { id: 'inExpo', p: [0.7, 0, 0.84, 0] },
  { id: 'outExpo', p: [0.16, 1, 0.3, 1] },
  { id: 'inOutExpo', p: [0.87, 0, 0.13, 1] },
  { id: 'inCirc', p: [0.55, 0, 1, 0.45] },
  { id: 'outCirc', p: [0, 0.55, 0.45, 1] },
  { id: 'inOutCirc', p: [0.85, 0, 0.15, 1] },
  { id: 'inBack', p: [0.36, 0, 0.66, -0.56] },
  { id: 'outBack', p: [0.34, 1.56, 0.64, 1] },
  { id: 'inOutBack', p: [0.68, -0.6, 0.32, 1.6] },
];

/** The preset holding exactly these four numbers, or null. */
export function matchPreset(p) {
  const c = clampCurve(p);
  return CURVE_PRESETS.find((preset) => clampCurve(preset.p).every((v, i) => v === c[i])) || null;
}

/* `cubic-bezier(...)` or a keyword, and nothing else: the four numbers are
   read with a single anchored expression, so no amount of padding, nesting or
   repetition inside the parentheses can be mistaken for a match. */
const NUM = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?`;
const CURVE_RE = new RegExp(
  String.raw`^cubic-bezier\(\s*(${NUM})\s*,\s*(${NUM})\s*,\s*(${NUM})\s*,\s*(${NUM})\s*\)$`, 'i');

/** Reads a pasted timing function. Returns the four numbers, or throws. */
export function parseCurve(text) {
  const raw = String(text ?? '').trim()
    .replace(/^(?:transition-)?timing-function\s*:\s*/i, '').trim()
    .replace(/;+$/, '').trim();
  if (!raw) throw new CurveError('empty');
  if (raw.length > LIMITS.color * 4) throw new CurveError('tooLong');
  const keyword = CURVE_PRESETS.find((preset) => preset.keyword === raw.toLowerCase());
  if (keyword) return clampCurve(keyword.p);
  const m = CURVE_RE.exec(raw);
  if (!m) throw new CurveError('badCurve');
  const nums = m.slice(1, 5).map(Number);
  if (!nums.every(isNum)) throw new CurveError('badCurve');
  // CSS itself refuses an x outside [0, 1]: say so rather than silently
  // clamping a value the browser would have rejected.
  if (nums[0] < 0 || nums[0] > 1 || nums[2] < 0 || nums[2] > 1) throw new CurveError('xRange');
  return clampCurve(nums);
}

/** The `transition` shorthand shown next to the curve. */
export function transitionCss(p, { duration = 600, property = 'all' } = {}) {
  const ms = clamp(Math.round(isNum(duration) ? duration : 600), 1, 60000);
  const prop = /^[a-z][a-z-]{0,40}$/i.test(String(property)) ? String(property) : 'all';
  const preset = matchPreset(p);
  return `transition: ${prop} ${ms}ms ${preset?.keyword || formatCurve(p)};`;
}

/* =============================== gradients =============================== */

export const GRADIENT_TYPES = ['linear', 'radial', 'conic'];
export const RADIAL_SHAPES = ['circle', 'ellipse'];
export const RADIAL_EXTENTS = ['farthest-corner', 'farthest-side', 'closest-corner', 'closest-side'];
export const POSITIONS = ['center', 'top left', 'top', 'top right', 'left', 'right', 'bottom left', 'bottom', 'bottom right'];
/* The empty entry means "say nothing", which is the interoperable default:
   a browser that does not know `<color-interpolation-method>` drops the whole
   gradient rather than falling back on it. */
export const COLOR_SPACES = ['', 'srgb', 'srgb-linear', 'display-p3', 'lab', 'oklab', 'lch', 'oklch', 'hsl', 'hwb'];
/* Hue interpolation only means something in a polar space. */
export const POLAR_SPACES = ['lch', 'oklch', 'hsl', 'hwb'];
export const HUE_MODES = ['', 'shorter', 'longer', 'increasing', 'decreasing'];

/* A colour token, spelled out rather than trusted:
   - `#` followed by 3, 4, 6 or 8 hexadecimal digits;
   - one of the colour functions, with no nested parenthesis and only the
     characters those functions actually use;
   - a bare identifier, which covers the named colours plus `transparent` and
     `currentcolor`.
   Anything else (`url(...)`, `var(...)`, `image-set(...)`, a semicolon, a
   quote, a brace) is refused, so a gradient can carry no reference and start
   no request. */
const COLOR_FN = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]{0,80}\)$/i;
const COLOR_HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const COLOR_NAME = /^[a-z]{3,24}$/i;

export function isSafeColor(text) {
  const v = String(text ?? '').trim();
  if (!v || v.length > LIMITS.color) return false;
  if (COLOR_HEX.test(v)) return true;
  if (COLOR_NAME.test(v)) return true;
  if (!COLOR_FN.test(v)) return false;
  // Inside the parentheses, only what those functions are made of.
  return /^[a-z0-9\s.,%/+-]*$/i.test(v.slice(v.indexOf('(') + 1, -1));
}

const DEFAULT_STOPS = [
  { color: '#6366f1', pos: 0 },
  { color: '#ec4899', pos: 100 },
];

export const defaultGradient = () => ({
  type: 'linear',
  angle: 90,
  shape: 'circle',
  extent: 'farthest-corner',
  position: 'center',
  space: '',
  hue: '',
  repeating: false,
  stops: DEFAULT_STOPS.map((s) => ({ ...s })),
});

const pick = (list, value, dflt) => (list.includes(value) ? value : dflt);

/** Brings anything (storage, a parse, a pasted object) to a valid model.

    Only own properties are read, and the result is a fresh literal with
    exactly the fields listed here: a `__proto__`, `constructor` or
    `prototype` key in the input carries nothing over. */
export function normalizeGradient(input) {
  const raw = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
  const own = (key) => (Object.prototype.hasOwnProperty.call(raw, key) ? raw[key] : undefined);
  const d = defaultGradient();

  const angle = Number(own('angle'));
  const stopsIn = Array.isArray(own('stops')) ? own('stops').slice(0, LIMITS.stops) : [];
  const stops = [];
  for (const item of stopsIn) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const color = String(Object.prototype.hasOwnProperty.call(item, 'color') ? item.color : '').trim();
    if (!isSafeColor(color)) continue;
    const pos = Number(Object.prototype.hasOwnProperty.call(item, 'pos') ? item.pos : NaN);
    stops.push({ color, pos: isNum(pos) ? clamp(Math.round(pos * 10) / 10, -100, 200) : 0 });
  }
  const space = pick(COLOR_SPACES, String(own('space') ?? ''), '');
  return {
    type: pick(GRADIENT_TYPES, own('type'), d.type),
    angle: isNum(angle) ? ((Math.round(angle) % 360) + 360) % 360 : d.angle,
    shape: pick(RADIAL_SHAPES, own('shape'), d.shape),
    extent: pick(RADIAL_EXTENTS, own('extent'), d.extent),
    position: pick(POSITIONS, own('position'), d.position),
    space,
    hue: space && POLAR_SPACES.includes(space) ? pick(HUE_MODES, String(own('hue') ?? ''), '') : '',
    repeating: own('repeating') === true,
    stops: stops.length >= LIMITS.minStops ? stops : d.stops,
  };
}

/** Stops in drawing order, positions kept as authored. */
export const sortedStops = (model) => [...model.stops].sort((a, b) => a.pos - b.pos);

const interpolation = (model) => (model.space ? `in ${model.space}${model.hue ? ` ${model.hue} hue` : ''}` : '');

/** The CSS value. Assigned to `style.backgroundImage`, and shown as text. */
export function formatGradient(input) {
  const model = normalizeGradient(input);
  const stops = sortedStops(model).map((s) => `${s.color} ${round3(s.pos)}%`).join(', ');
  const head = [];
  if (model.type === 'linear') head.push(`${model.angle}deg`);
  else if (model.type === 'conic') {
    if (model.angle) head.push(`from ${model.angle}deg`);
    if (model.position !== 'center') head.push(`at ${model.position}`);
  } else {
    head.push(model.shape, model.extent);
    if (model.position !== 'center') head.push(`at ${model.position}`);
  }
  const interp = interpolation(model);
  if (interp) head.push(interp);
  const fn = `${model.repeating ? 'repeating-' : ''}${model.type}-gradient`;
  // A conic gradient starting at 0deg from the centre has nothing to say
  // before its stops: emitting the comma anyway would make the value invalid.
  return `${fn}(${head.length ? `${head.join(' ')}, ` : ''}${stops})`;
}

/** The declaration shown as text and offered for copying. */
export const gradientCss = (model) => `background-image: ${formatGradient(model)};`;

/* ------------------------------- reading back ---------------------------- */

/** Splits on the commas of the outermost level. Bounded by the string's own
    length, and refuses an unbalanced or over-nested source rather than
    guessing where the author meant to close. */
function splitTop(text) {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(') { depth++; if (depth > 4) throw new CurveError('tooDeep'); }
    else if (c === ')') { depth--; if (depth < 0) throw new CurveError('unbalanced'); }
    else if (c === ',' && depth === 0) {
      out.push(text.slice(start, i).trim());
      start = i + 1;
      if (out.length > LIMITS.tokens) throw new CurveError('tooManyStops');
    }
  }
  if (depth !== 0) throw new CurveError('unbalanced');
  out.push(text.slice(start).trim());
  return out;
}

const SIDE_ANGLES = {
  top: 0, right: 90, bottom: 180, left: 270,
  'top right': 45, 'right top': 45, 'bottom right': 135, 'right bottom': 135,
  'bottom left': 225, 'left bottom': 225, 'top left': 315, 'left top': 315,
};

/** An angle with its unit, brought back to degrees in [0, 360). */
function toDegrees(value, unit) {
  const n = Number(value);
  if (!isNum(n)) return null;
  const deg = unit === 'turn' ? n * 360 : unit === 'rad' ? (n * 180) / Math.PI : unit === 'grad' ? n * 0.9 : n;
  return ((Math.round(deg) % 360) + 360) % 360;
}

const ANGLE_RE = new RegExp(String.raw`^(${NUM})(deg|turn|rad|grad)$`, 'i');
const HEAD_RE = /^(repeating-)?(linear|radial|conic)-gradient\s*\(([\s\S]*)\)$/i;

/** Reads the head of a gradient: everything before the first colour stop.
    Unknown words are collected rather than dropped silently, so the caller
    can say what was not understood. */
function readHead(model, text) {
  const unknown = [];
  let rest = text.trim();
  if (!rest) return unknown;

  // `in <space> [<hue> hue]` may sit anywhere in the head: pull it out first.
  const interp = /(?:^|\s)in\s+([a-z0-9-]{2,16})(?:\s+(shorter|longer|increasing|decreasing)\s+hue)?(?=\s|$)/i.exec(rest);
  if (interp) {
    const space = interp[1].toLowerCase();
    if (!space || !COLOR_SPACES.includes(space)) throw new CurveError('badSpace');
    model.space = space;
    model.hue = POLAR_SPACES.includes(space) ? (interp[2] || '').toLowerCase() : '';
    rest = `${rest.slice(0, interp.index)} ${rest.slice(interp.index + interp[0].length)}`.trim();
  }

  const at = /(?:^|\s)at\s+([a-z0-9%\s.-]{1,40})$/i.exec(rest);
  if (at) {
    const pos = at[1].trim().toLowerCase().replace(/\s+/g, ' ');
    if (POSITIONS.includes(pos)) model.position = pos;
    else { unknown.push(at[1].trim()); model.position = 'center'; }
    rest = rest.slice(0, at.index).trim();
  }

  const from = /^from\s+/i.exec(rest);
  if (from) rest = rest.slice(from[0].length).trim();

  const to = /^to\s+([a-z\s]{1,20})$/i.exec(rest);
  if (to) {
    const side = to[1].trim().toLowerCase().replace(/\s+/g, ' ');
    if (!Object.prototype.hasOwnProperty.call(SIDE_ANGLES, side)) throw new CurveError('badAngle');
    model.angle = SIDE_ANGLES[side];
    return unknown;
  }

  for (const word of rest.split(/\s+/).filter(Boolean).slice(0, 8)) {
    const low = word.toLowerCase();
    const angle = ANGLE_RE.exec(low);
    if (angle) {
      const deg = toDegrees(angle[1], angle[2].toLowerCase());
      if (deg === null) throw new CurveError('badAngle');
      model.angle = deg;
    } else if (RADIAL_SHAPES.includes(low)) model.shape = low;
    else if (RADIAL_EXTENTS.includes(low)) model.extent = low;
    else unknown.push(word);
  }
  return unknown;
}

const STOP_POS_RE = new RegExp(String.raw`\s+(${NUM})%$`);

/** Reads a CSS gradient back into a model. Hostile input is refused with a
    code; nothing here recurses and every loop is bounded. */
export function parseGradient(text) {
  const raw = String(text ?? '').trim()
    .replace(/^background(?:-image)?\s*:\s*/i, '').trim()
    .replace(/;+$/, '').trim();
  if (!raw) throw new CurveError('empty');
  if (raw.length > LIMITS.css) throw new CurveError('tooLong');

  const m = HEAD_RE.exec(raw);
  if (!m) throw new CurveError('notGradient');
  const model = defaultGradient();
  model.repeating = Boolean(m[1]);
  model.type = m[2].toLowerCase();
  model.stops = [];
  // The angle CSS assumes when the head says nothing: a linear gradient runs
  // to the bottom, a conic one starts at the top. The editor's own default
  // (90deg, to the right) has no business overriding what was written.
  model.angle = model.type === 'linear' ? 180 : 0;

  const segments = splitTop(m[3]);
  if (segments.length > LIMITS.tokens) throw new CurveError('tooManyStops');

  const unknown = [];
  let index = 0;
  // A first segment that is not a colour stop is the head. `red` is a colour
  // and `circle` is not, so the test is simply "does it start with a colour".
  const first = segments[0] ?? '';
  if (segments.length > 1 && !isSafeColor(first.replace(STOP_POS_RE, '').trim())) {
    unknown.push(...readHead(model, first));
    index = 1;
  }

  for (; index < segments.length; index++) {
    const seg = segments[index];
    if (!seg) continue;
    if (model.stops.length >= LIMITS.stops) throw new CurveError('tooManyStops');
    // `red 10% 30%` is the double-position shorthand: keep both ends.
    const parts = seg.split(/\s+/);
    const positions = [];
    while (parts.length > 1 && /%$/.test(parts[parts.length - 1])) {
      const p = Number(parts.pop().slice(0, -1));
      if (!isNum(p)) throw new CurveError('badStop');
      positions.unshift(clamp(Math.round(p * 10) / 10, -100, 200));
      if (positions.length > 2) throw new CurveError('badStop');
    }
    const color = parts.join(' ').trim();
    if (!isSafeColor(color)) throw new CurveError('badColor');
    if (!positions.length) positions.push(null);
    for (const pos of positions) model.stops.push({ color, pos });
  }

  if (model.stops.length < LIMITS.minStops) throw new CurveError('tooFewStops');

  // Stops with no position are spread evenly between their neighbours, which
  // is what the browser does; the editor needs a number for every handle.
  const n = model.stops.length;
  if (model.stops[0].pos === null) model.stops[0].pos = 0;
  if (model.stops[n - 1].pos === null) model.stops[n - 1].pos = 100;
  for (let i = 1; i < n - 1; i++) {
    if (model.stops[i].pos !== null) continue;
    let j = i;
    while (j < n - 1 && model.stops[j].pos === null) j++;
    const from = model.stops[i - 1].pos, to = model.stops[j].pos;
    const span = j - i + 1;
    for (let k = i; k < j; k++) model.stops[k].pos = round3(from + ((to - from) * (k - i + 1)) / span);
    i = j - 1;
  }

  return { model: normalizeGradient(model), unknown: unknown.slice(0, 8) };
}
