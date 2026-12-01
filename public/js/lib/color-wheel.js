/* The colour wheel: harmony rules over a base colour, the way Adobe Color
   builds a theme.

   Everything here is pure and works on plain objects, so that Node can test
   it. A colour on the wheel is `{ h, s, b }`: `h` is an angle *on the wheel*
   (0 to 360, red at 0), `s` and `b` are saturation and brightness in [0, 1].
   On the RGB wheel that angle is the ordinary HSB hue. On the RYB wheel, the
   painter's wheel Adobe draws by default, it is mapped onto the HSB hue by a
   piecewise-linear table that puts red opposite green, yellow opposite
   violet and orange opposite blue, as a painter expects.

   A palette is a small state object:

     { wheel, rule, spread, baseIndex, base, items: [{ dh, ds, db, locked, fixed }] }

   - `base` is the base colour, the one whose handle drives all the others;
   - under a harmony rule, each slot is computed from the base by the rule's
     template, and `dh/ds/db` are the hand-made tweaks laid on top of it
     (dragging a secondary handle further out, moving its brightness slider);
   - under the custom rule, `dh/ds/db` are offsets from the base, so that
     dragging the base still moves the whole palette, shape unchanged;
   - a locked item keeps its absolute colour, `fixed`, whatever happens to
     the base.

   Every editing function returns a new state and never mutates its input,
   which is what makes undo and redo a plain stack of states. */

export const WHEELS = ['ryb', 'rgb'];
export const RULES = [
  'analogous', 'monochromatic', 'triad', 'complementary', 'split-complementary',
  'double-split-complementary', 'square', 'compound', 'shades', 'custom',
];
export const COLOR_MODES = ['rgb', 'hsb', 'cmyk', 'lab'];
export const EXPORT_FORMATS = ['hex', 'css', 'scss', 'json'];
export const CVD_TYPES = ['protanopia', 'deuteranopia', 'tritanopia', 'achromatopsia'];
export const LIMITS = { minColors: 1, maxColors: 10, ruleColors: 5, history: 100 };

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const finite = (x, fallback) => (typeof x === 'number' && Number.isFinite(x) ? x : fallback);

/** An angle brought back into [0, 360). */
export function wrap(deg) {
  const d = finite(deg, 0) % 360;
  const w = d < 0 ? d + 360 : d;
  return w === 360 || Object.is(w, -0) ? 0 : w;
}

/** The signed difference a - b, in (-180, 180]. */
export function angleDiff(a, b) {
  const d = wrap(a - b);
  return d > 180 ? d - 360 : d;
}

/* ------------------------------ the RYB wheel ----------------------------- */

/* Wheel angle on the left, HSB hue on the right. Both columns are strictly
   increasing, so the mapping is a bijection and its inverse is the same
   table read the other way. */
const RYB_TABLE = [
  [0, 0],       // red
  [60, 35],     // orange
  [120, 60],    // yellow
  [180, 120],   // green
  [240, 240],   // blue
  [300, 285],   // violet
  [360, 360],
];

function interpolate(x, from, to) {
  const v = wrap(x);
  for (let i = 1; i < RYB_TABLE.length; i++) {
    const [a0, a1] = [RYB_TABLE[i - 1][from], RYB_TABLE[i][from]];
    if (v <= a1) {
      const [b0, b1] = [RYB_TABLE[i - 1][to], RYB_TABLE[i][to]];
      return wrap(b0 + ((v - a0) / (a1 - a0)) * (b1 - b0));
    }
  }
  return 0;
}

/** HSB hue of a wheel angle. */
export const wheelToHue = (angle, wheel = 'ryb') => (wheel === 'rgb' ? wrap(angle) : interpolate(angle, 0, 1));
/** Wheel angle of an HSB hue. */
export const hueToWheel = (hue, wheel = 'ryb') => (wheel === 'rgb' ? wrap(hue) : interpolate(hue, 1, 0));

/* ------------------------------- conversions ------------------------------ */

/** HSB (hue in degrees, s and b in [0, 1]) to 8-bit RGB. */
export function hsbToRgb({ h, s, b }) {
  const S = clamp01(finite(s, 0)), V = clamp01(finite(b, 0));
  const H = wrap(h) / 60;
  const c = V * S, x = c * (1 - Math.abs((H % 2) - 1)), m = V - c;
  const [r, g, bl] = H < 1 ? [c, x, 0] : H < 2 ? [x, c, 0] : H < 3 ? [0, c, x]
    : H < 4 ? [0, x, c] : H < 5 ? [x, 0, c] : [c, 0, x];
  return { r: Math.round((r + m) * 255), g: Math.round((g + m) * 255), b: Math.round((bl + m) * 255) };
}

/** 8-bit RGB to HSB, unrounded. A grey keeps hue 0. */
export function rgbToHsb({ r, g, b }) {
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), min = Math.min(R, G, B), d = max - min;
  let h = 0;
  if (d) {
    if (max === R) h = ((G - B) / d) % 6;
    else if (max === G) h = (B - R) / d + 2;
    else h = (R - G) / d + 4;
    h = wrap(h * 60);
  }
  return { h, s: max ? d / max : 0, b: max };
}

export const rgbToHex = ({ r, g, b }) => '#' + [r, g, b].map((x) => clamp(Math.round(x), 0, 255).toString(16).padStart(2, '0')).join('').toUpperCase();

/** `#abc`, `abc`, `#aabbcc` or `aabbcc`; null for anything else. */
export function hexToRgb(text) {
  const m = /^\s*#?([0-9a-f]{3}|[0-9a-f]{6})\s*$/i.exec(String(text ?? ''));
  if (!m) return null;
  const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16) };
}

/** Naive CMYK, in percent, as colour pickers show it (no ICC profile). */
export function rgbToCmyk({ r, g, b }) {
  const R = r / 255, G = g / 255, B = b / 255;
  const k = 1 - Math.max(R, G, B);
  const d = 1 - k;
  const pct = (x) => Math.round(x * 100);
  return { c: pct(d ? (d - R) / d : 0), m: pct(d ? (d - G) / d : 0), y: pct(d ? (d - B) / d : 0), k: pct(k) };
}

export function cmykToRgb({ c, m, y, k }) {
  const f = (x) => clamp(finite(x, 0), 0, 100) / 100;
  const K = 1 - f(k);
  return { r: Math.round(255 * (1 - f(c)) * K), g: Math.round(255 * (1 - f(m)) * K), b: Math.round(255 * (1 - f(y)) * K) };
}

const toLinear = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const fromLinear = (c) => {
  const v = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  return clamp(Math.round(v * 255), 0, 255);
};
const WHITE = { x: 0.95047, y: 1, z: 1.08883 };   // D65
const labF = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
const labFInv = (t) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));

/** CIE L*a*b* (D65), rounded to one decimal. */
export function rgbToLab({ r, g, b }) {
  const R = toLinear(r), G = toLinear(g), B = toLinear(b);
  const x = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / WHITE.x;
  const y = (0.2126729 * R + 0.7151522 * G + 0.0721750 * B) / WHITE.y;
  const z = (0.0193339 * R + 0.1191920 * G + 0.9503041 * B) / WHITE.z;
  const fx = labF(x), fy = labF(y), fz = labF(z);
  const one = (v) => Math.round(v * 10) / 10 || 0;
  return { l: one(116 * fy - 16), a: one(500 * (fx - fy)), b: one(200 * (fy - fz)) };
}

/** L*a*b* to sRGB, clipped into the gamut. */
export function labToRgb({ l, a, b }) {
  const fy = (clamp(finite(l, 0), 0, 100) + 16) / 116;
  const fx = fy + finite(a, 0) / 500, fz = fy - finite(b, 0) / 200;
  const x = labFInv(fx) * WHITE.x, y = labFInv(fy) * WHITE.y, z = labFInv(fz) * WHITE.z;
  return {
    r: fromLinear(clamp(3.2404542 * x - 1.5371385 * y - 0.4985314 * z, 0, 1)),
    g: fromLinear(clamp(-0.9692660 * x + 1.8760108 * y + 0.0415560 * z, 0, 1)),
    b: fromLinear(clamp(0.0556434 * x - 0.2040259 * y + 1.0572252 * z, 0, 1)),
  };
}

/** A wheel colour to RGB, through the wheel's own hue mapping. */
export const wheelToRgb = (c, wheel = 'ryb') => hsbToRgb({ h: wheelToHue(c.h, wheel), s: c.s, b: c.b });
/** RGB to a wheel colour. */
export function rgbToWheel(rgb, wheel = 'ryb') {
  const { h, s, b } = rgbToHsb(rgb);
  return { h: hueToWheel(h, wheel), s, b };
}

/** The values a colour shows in a given mode, as the numbers the inputs carry. */
export function colorValues(rgb, mode) {
  if (mode === 'hsb') {
    const { h, s, b } = rgbToHsb(rgb);
    return { h: Math.round(h) % 360, s: Math.round(s * 100), b: Math.round(b * 100) };
  }
  if (mode === 'cmyk') return rgbToCmyk(rgb);
  if (mode === 'lab') return rgbToLab(rgb);
  return { r: rgb.r, g: rgb.g, b: rgb.b };
}

/** The channel list of a mode, with each channel's range. */
export const MODE_CHANNELS = {
  rgb: [['r', 0, 255], ['g', 0, 255], ['b', 0, 255]],
  hsb: [['h', 0, 359], ['s', 0, 100], ['b', 0, 100]],
  cmyk: [['c', 0, 100], ['m', 0, 100], ['y', 0, 100], ['k', 0, 100]],
  lab: [['l', 0, 100], ['a', -128, 127], ['b', -128, 127]],
};

/** The inverse of `colorValues`: RGB from a mode's channel values. */
export function valuesToRgb(values, mode) {
  const v = (k) => finite(Number(values?.[k]), 0);
  if (mode === 'hsb') return hsbToRgb({ h: v('h'), s: clamp(v('s'), 0, 100) / 100, b: clamp(v('b'), 0, 100) / 100 });
  if (mode === 'cmyk') return cmykToRgb({ c: v('c'), m: v('m'), y: v('y'), k: v('k') });
  if (mode === 'lab') return labToRgb({ l: v('l'), a: v('a'), b: v('b') });
  return { r: clamp(Math.round(v('r')), 0, 255), g: clamp(Math.round(v('g')), 0, 255), b: clamp(Math.round(v('b')), 0, 255) };
}

/** The text a "copy" button puts on the clipboard. */
export function formatColor(rgb, mode) {
  const v = colorValues(rgb, mode);
  if (mode === 'hsb') return `hsb(${v.h}, ${v.s}%, ${v.b}%)`;
  if (mode === 'cmyk') return `cmyk(${v.c}%, ${v.m}%, ${v.y}%, ${v.k}%)`;
  if (mode === 'lab') return `lab(${v.l}% ${v.a} ${v.b})`;
  return `rgb(${v.r}, ${v.g}, ${v.b})`;
}

/* ----------------------------- harmony rules ------------------------------ */

/** A variant a step away, folded back inside the range rather than clipped,
    so that two slots of a rule never collapse onto the same colour. */
const away = (x, d) => (x - d >= 0.08 ? x - d : clamp01(x + d));

/* Each slot of a template: the hue is `dh0 + k * spread` away from the
   base, saturation and brightness come from functions of the base's own.
   The base always sits in the middle slot, as in Adobe Color. */
const same = (x) => x;
const slot = (dh0, k = 0, s = same, b = same) => ({ dh0, k, s, b });
const TEMPLATES = {
  analogous: { spread: 20, max: 60, slots: [slot(0, 2), slot(0, 1), slot(0), slot(0, -1), slot(0, -2)] },
  monochromatic: {
    spread: 0, max: 0, slots: [
      slot(0, 0, same, (b) => away(b, 0.3)), slot(0, 0, (s) => away(s, 0.3)), slot(0),
      slot(0, 0, (s) => away(s, 0.3), (b) => away(b, 0.3)), slot(0, 0, same, (b) => away(b, 0.55))],
  },
  triad: {
    spread: 0, max: 0, slots: [
      slot(120, 0, same, (b) => away(b, 0.3)), slot(120), slot(0),
      slot(0, 0, (s) => away(s, 0.3)), slot(240)],
  },
  complementary: {
    spread: 0, max: 0, slots: [
      slot(0, 0, (s) => away(s, 0.3), (b) => away(b, 0.3)), slot(0, 0, (s) => away(s, 0.3)), slot(0),
      slot(180), slot(180, 0, same, (b) => away(b, 0.3))],
  },
  'split-complementary': {
    spread: 30, max: 90, slots: [
      slot(180, -1, same, (b) => away(b, 0.3)), slot(180, -1), slot(0), slot(180, 1),
      slot(180, 1, same, (b) => away(b, 0.3))],
  },
  'double-split-complementary': { spread: 30, max: 90, slots: [slot(0, 1), slot(180, -1), slot(0), slot(180, 1), slot(0, -1)] },
  square: { spread: 0, max: 0, slots: [slot(90), slot(180), slot(0), slot(270), slot(0, 0, same, (b) => away(b, 0.3))] },
  compound: {
    spread: 30, max: 90, slots: [
      slot(0, 1), slot(0, 1, (s) => away(s, 0.2), (b) => away(b, 0.3)), slot(0),
      slot(180, -0.5), slot(180, -0.5, (s) => away(s, 0.2), (b) => away(b, 0.3))],
  },
  shades: {
    spread: 0, max: 0, slots: [
      slot(0, 0, same, (b) => away(b, 0.6)), slot(0, 0, same, (b) => away(b, 0.4)), slot(0),
      slot(0, 0, same, (b) => away(b, 0.2)), slot(0, 0, same, (b) => away(b, 0.8))],
  },
};
const BASE_SLOT = 2;

export const defaultSpread = (rule) => TEMPLATES[rule]?.spread ?? 0;
export const hasSpread = (rule) => (TEMPLATES[rule]?.max ?? 0) > 0;

/** The five colours a rule draws from a base, before any hand-made tweak. */
export function ruleColors(rule, base, spread = defaultSpread(rule)) {
  const tpl = TEMPLATES[rule];
  if (!tpl) return [];
  const sp = clamp(finite(spread, tpl.spread), 0, tpl.max);
  return tpl.slots.map((sl) => ({
    h: wrap(base.h + sl.dh0 + sl.k * sp), s: clamp01(sl.s(base.s)), b: clamp01(sl.b(base.b)),
  }));
}

/* ---------------------------- the palette state --------------------------- */

const blankItem = () => ({ dh: 0, ds: 0, db: 0, locked: false, fixed: null });
const cleanColor = (c, fallback) => (c && typeof c === 'object'
  ? { h: wrap(finite(c.h, fallback.h)), s: clamp01(finite(c.s, fallback.s)), b: clamp01(finite(c.b, fallback.b)) }
  : { ...fallback });

export const DEFAULT_BASE = { h: 220, s: 0.43, b: 0.99 };

/** A fresh palette: the base and the five slots of a rule. */
export function createPalette(rule = 'analogous', base = DEFAULT_BASE, wheel = 'ryb') {
  const r = RULES.includes(rule) ? rule : 'analogous';
  const state = {
    wheel: WHEELS.includes(wheel) ? wheel : 'ryb', rule: r, spread: defaultSpread(r),
    baseIndex: BASE_SLOT, base: cleanColor(base, DEFAULT_BASE),
    items: Array.from({ length: LIMITS.ruleColors }, blankItem),
  };
  return r === 'custom' ? toCustom({ ...state, rule: 'analogous', spread: defaultSpread('analogous') }) : state;
}

/** Any stored value, made safe to render: what does not fit is replaced. */
export function normalizePalette(raw) {
  if (!raw || typeof raw !== 'object') return createPalette();
  const wheel = WHEELS.includes(raw.wheel) ? raw.wheel : 'ryb';
  const rule = RULES.includes(raw.rule) ? raw.rule : 'analogous';
  const list = Array.isArray(raw.items) ? raw.items.slice(0, LIMITS.maxColors) : [];
  const count = rule === 'custom' ? list.length : LIMITS.ruleColors;
  if (count < LIMITS.minColors) return createPalette(rule === 'custom' ? 'analogous' : rule, raw.base, wheel);
  const items = Array.from({ length: count }, (_, i) => {
    const it = list[i] && typeof list[i] === 'object' ? list[i] : {};
    const locked = it.locked === true && it.fixed && typeof it.fixed === 'object';
    return {
      dh: clamp(finite(it.dh, 0), -360, 360), ds: clamp(finite(it.ds, 0), -1, 1), db: clamp(finite(it.db, 0), -1, 1),
      locked: !!locked, fixed: locked ? cleanColor(it.fixed, DEFAULT_BASE) : null,
    };
  });
  const baseIndex = rule === 'custom' ? clamp(Math.trunc(finite(raw.baseIndex, 0)), 0, count - 1) : BASE_SLOT;
  const tpl = TEMPLATES[rule];
  const spread = tpl ? clamp(finite(raw.spread, tpl.spread), 0, tpl.max) : 0;
  return { wheel, rule, spread, baseIndex, base: cleanColor(raw.base, DEFAULT_BASE), items };
}

/** Where each colour of the palette sits on the wheel. */
export function paletteColors(state) {
  const { base, items, rule, spread } = state;
  const tpl = rule === 'custom' ? null : ruleColors(rule, base, spread);
  return items.map((it, i) => {
    if (it.locked && it.fixed) return { ...it.fixed };
    const t = tpl ? tpl[i] : base;
    if (!t) return { ...base };
    return { h: wrap(t.h + it.dh), s: clamp01(t.s + it.ds), b: clamp01(t.b + it.db) };
  });
}

/** The palette as RGB, one entry per colour. */
export const paletteRgb = (state) => paletteColors(state).map((c) => wheelToRgb(c, state.wheel));

const withItems = (state, items) => ({ ...state, items });

/** Freezes the current colours as offsets from the base: the custom rule. */
export function toCustom(state) {
  if (state.rule === 'custom') return state;
  const colors = paletteColors(state);
  const base = colors[state.baseIndex] ?? state.base;
  const items = state.items.map((it, i) => (it.locked ? { ...it } : {
    ...blankItem(),
    dh: angleDiff(colors[i].h, base.h), ds: colors[i].s - base.s, db: colors[i].b - base.b,
  }));
  return { ...state, rule: 'custom', spread: 0, base: { ...base }, items };
}

/** Applies a harmony rule around the current base. Locked colours stay put. */
export function applyRule(state, rule, base = paletteColors(state)[state.baseIndex] ?? state.base) {
  if (!RULES.includes(rule)) return state;
  if (rule === 'custom') return toCustom(state);
  const items = Array.from({ length: LIMITS.ruleColors }, (_, i) => {
    const old = state.items[i];
    return old?.locked && i !== BASE_SLOT ? { ...old } : blankItem();
  });
  return { ...state, rule, spread: defaultSpread(rule), baseIndex: BASE_SLOT, base: { ...base }, items };
}

/** Unlocked items keep where they are when the base or the rule moves under
    them: what is computed is re-expressed as a tweak on the new template. */
function retweak(state, colors) {
  const tpl = state.rule === 'custom' ? null : ruleColors(state.rule, state.base, state.spread);
  return withItems(state, state.items.map((it, i) => {
    if (it.locked) return it;
    const ref = tpl ? tpl[i] : state.base;
    const c = colors[i];
    return { ...it, dh: angleDiff(c.h, ref.h), ds: c.s - ref.s, db: c.b - ref.b };
  }));
}

/** Moves one colour, the way a handle drag or an edited value does.

    - The base carries every unlocked colour with it.
    - Under a rule, a secondary colour widens or narrows the rule's angle when
      the rule has one (analogous, split complementary, compound...), and
      otherwise turns the whole palette around the wheel (triad, square...).
      Its distance from the centre and its brightness are its own.
    - Under the custom rule, a secondary colour moves alone. */
export function moveColor(state, index, color) {
  const item = state.items[index];
  if (!item || item.locked) return state;
  const target = cleanColor(color, state.base);
  if (index === state.baseIndex) return { ...state, base: target };
  if (state.rule === 'custom') {
    return withItems(state, state.items.map((it, i) => (i !== index ? it : {
      ...it, dh: angleDiff(target.h, state.base.h), ds: target.s - state.base.s, db: target.b - state.base.b,
    })));
  }
  const tpl = TEMPLATES[state.rule];
  const sl = tpl.slots[index];
  let next = { ...state };
  const d = angleDiff(target.h, state.base.h);
  if (sl.k !== 0 && tpl.max > 0) {
    next.spread = clamp(Math.round(angleDiff(d, sl.dh0) / sl.k), 0, tpl.max);
  } else {
    // The tweaks are relative to the template: turning the base turns them too.
    next.base = { ...state.base, h: wrap(target.h - sl.dh0) };
  }
  const ref = ruleColors(next.rule, next.base, next.spread)[index];
  return withItems(next, next.items.map((it, i) => (i !== index ? it : {
    ...it, dh: 0, ds: target.s - ref.s, db: target.b - ref.b,
  })));
}

/** Sets only the brightness of a colour. */
export function setBrightness(state, index, b) {
  const c = paletteColors(state)[index];
  if (!c) return state;
  return moveColor(state, index, { ...c, b: clamp01(finite(b, c.b)) });
}

/** Makes a colour the base. Under a rule, the rule is rebuilt around it,
    as Adobe Color does; under the custom rule, nothing moves. */
export function setBase(state, index) {
  const colors = paletteColors(state);
  if (!colors[index] || index === state.baseIndex) return state;
  if (state.rule !== 'custom') {
    const items = state.items.map((it, i) => (i === index ? { ...it, locked: false, fixed: null } : it));
    return applyRule({ ...state, items }, state.rule, colors[index]);
  }
  const next = { ...state, baseIndex: index, base: { ...colors[index] } };
  return retweak({ ...next, items: next.items.map((it, i) => (i === index ? { ...it, locked: false, fixed: null } : it)) }, colors);
}

/** Locks or unlocks a colour. The base cannot be locked: it is what moves. */
export function toggleLock(state, index) {
  const it = state.items[index];
  if (!it || index === state.baseIndex) return state;
  const colors = paletteColors(state);
  const items = state.items.map((x, i) => (i !== index ? x
    : x.locked ? { ...x, locked: false, fixed: null } : { ...x, locked: true, fixed: { ...colors[i] } }));
  return retweak(withItems(state, items), colors);
}

/** Widens or narrows the angle of a rule that has one. */
export function setSpread(state, spread) {
  const tpl = TEMPLATES[state.rule];
  if (!tpl || !tpl.max) return state;
  return { ...state, spread: clamp(Math.round(finite(spread, tpl.spread)), 0, tpl.max) };
}

/** Switches between the RYB and RGB wheels. The colours themselves do not
    change: only where they sit on the wheel does, so the palette turns into
    a custom one (a rule's angles mean something else on the other wheel). */
export function setWheel(state, wheel) {
  if (!WHEELS.includes(wheel) || wheel === state.wheel) return state;
  const rgb = paletteRgb(state);
  const custom = toCustom(state);
  const colors = rgb.map((c, i) => {
    const w = rgbToWheel(c, wheel);
    // A grey has no hue: keep the angle it had rather than jumping to red.
    return w.s === 0 ? { ...w, h: paletteColors(custom)[i].h } : w;
  });
  const base = colors[custom.baseIndex];
  const items = custom.items.map((it, i) => (it.locked ? { ...it, fixed: colors[i] } : it));
  return retweak({ ...custom, wheel, base, items }, colors);
}

/* Adding, duplicating, removing and reordering break the shape of a rule:
   the palette becomes a custom one first, then the list is edited. */

export function addColor(state, color) {
  if (state.items.length >= LIMITS.maxColors) return state;
  const s = toCustom(state);
  const c = cleanColor(color ?? paletteColors(s).at(-1), s.base);
  return { ...s, items: [...s.items, { ...blankItem(), dh: angleDiff(c.h, s.base.h), ds: c.s - s.base.s, db: c.b - s.base.b }] };
}

export function duplicateColor(state, index) {
  if (state.items.length >= LIMITS.maxColors || !state.items[index]) return state;
  const s = toCustom(state);
  const colors = paletteColors(s);
  const c = colors[index];
  const copy = { ...blankItem(), dh: angleDiff(c.h, s.base.h), ds: c.s - s.base.s, db: c.b - s.base.b };
  const items = [...s.items.slice(0, index + 1), copy, ...s.items.slice(index + 1)];
  return { ...s, items, baseIndex: s.baseIndex > index ? s.baseIndex + 1 : s.baseIndex };
}

export function removeColor(state, index) {
  if (state.items.length <= LIMITS.minColors || !state.items[index]) return state;
  let s = toCustom(state);
  if (index === s.baseIndex) {
    // The base goes: its neighbour takes over, and nothing else moves.
    const heir = index > 0 ? index - 1 : index + 1;
    s = setBase(s, heir);
  }
  const items = s.items.filter((_, i) => i !== index);
  return { ...s, items, baseIndex: s.baseIndex > index ? s.baseIndex - 1 : s.baseIndex };
}

export function moveItem(state, from, to) {
  const n = state.items.length;
  if (from === to || from < 0 || to < 0 || from >= n || to >= n) return state;
  const s = toCustom(state);
  const order = s.items.map((_, i) => i);
  order.splice(to, 0, order.splice(from, 1)[0]);
  return { ...s, items: order.map((i) => s.items[i]), baseIndex: order.indexOf(s.baseIndex) };
}

/** A random palette under the current rule. Locked colours stay; under the
    custom rule every unlocked colour is drawn on its own. `rand` returns a
    number in [0, 1), so that a test can pass a seeded generator. */
export function shuffle(state, rand = Math.random) {
  const draw = () => ({ h: rand() * 360, s: 0.3 + rand() * 0.7, b: 0.45 + rand() * 0.55 });
  const base = draw();
  if (state.rule === 'custom') {
    return withItems({ ...state, base }, state.items.map((it, i) => (it.locked || i === state.baseIndex ? it : (() => {
      const c = draw();
      return { ...it, dh: angleDiff(c.h, base.h), ds: c.s - base.s, db: c.b - base.b };
    })())));
  }
  const tpl = TEMPLATES[state.rule];
  const spread = tpl.max ? Math.round(10 + rand() * (tpl.max - 10)) : 0;
  return { ...state, base, spread, items: state.items.map((it) => (it.locked ? it : blankItem())) };
}

/* --------------------------- colour vision deficiency --------------------- */

/* Machado, Oliveira and Fernandes (2009), severity 1.0, applied to linear
   RGB. Achromatopsia keeps only the luminance. */
const CVD = {
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
  tritanopia: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]],
};

/** What a colour looks like to someone with the given deficiency. */
export function simulateCvd(rgb, type) {
  const lin = [toLinear(rgb.r), toLinear(rgb.g), toLinear(rgb.b)];
  if (type === 'achromatopsia') {
    const y = fromLinear(0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]);
    return { r: y, g: y, b: y };
  }
  const m = CVD[type];
  if (!m) return { ...rgb };
  const [r, g, b] = m.map((row) => fromLinear(clamp(row[0] * lin[0] + row[1] * lin[1] + row[2] * lin[2], 0, 1)));
  return { r, g, b };
}

/* ---------------------------------- export -------------------------------- */

/** The palette as text to paste somewhere else. */
export function exportPalette(rgbList, format = 'hex') {
  const hexes = rgbList.map(rgbToHex);
  if (format === 'css') return `:root {\n${hexes.map((x, i) => `  --color-${i + 1}: ${x};`).join('\n')}\n}\n`;
  if (format === 'scss') return hexes.map((x, i) => `$color-${i + 1}: ${x};`).join('\n') + '\n';
  if (format === 'json') return JSON.stringify(hexes, null, 2) + '\n';
  return hexes.join('\n') + '\n';
}
