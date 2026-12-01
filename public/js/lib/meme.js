/* Meme maker: the arithmetic of text boxes laid over a picture.

   A meme is a picture and a handful of text boxes. Each box is a rectangle
   expressed in the pixels of the *source* image — never in the pixels the
   screen happens to show — plus the text it carries and how that text is
   drawn (size, colours, alignment). The view converts a pointer position
   into image coordinates once, and everything below speaks integers of the
   original: an export therefore comes out at the picture's real size, with
   the text exactly where it was placed on screen.

   Three families live here:

   - the box. Creating one, moving it, resizing it from one of eight
     handles, keeping it inside the picture and at least a few pixels wide,
     finding which box or handle a pointer touches;

   - the text. Breaking a caption into lines that fit a width, given a
     measuring function the view supplies (`canvas.measureText` in the
     browser, a stub under Node), and choosing the font size that makes the
     whole block fit its box when the user asks for it;

   - the state. What is remembered between visits — the boxes, never the
     picture — is checked field by field on the way back in: a value read
     from `localStorage` can be anything.

   No DOM, no canvas: the tool draws what these functions describe, and the
   tests check the arithmetic without a browser. */

import { EXTENSION } from './image-meta.js';

/* --------------------------------- limits -------------------------------- */

export const LIMITS = {
  /** A box narrower or shorter than this is a mis-click, not a caption. */
  minSide: 16,
  /** How many boxes a meme may carry: enough for any format, bounded anyway. */
  maxBoxes: 24,
  /** Caption length, in characters. */
  maxText: 500,
  /** Font size, in source pixels. */
  minFont: 8,
  maxFont: 400,
  /** Distance, in displayed pixels, at which a handle answers to the pointer. */
  grabRadius: 12,
  /** Outline thickness, in percent of the font size: 0 draws none. */
  maxStroke: 30,
  defaultStroke: 8,
};

/** The eight handles, corners first. */
export const HANDLES = ['nw', 'ne', 'se', 'sw', 'n', 'e', 's', 'w'];
export const isHandle = (value) => HANDLES.includes(String(value));

export const FONTS = ['impact', 'sans', 'serif', 'mono', 'comic'];
export const isFont = (value) => FONTS.includes(String(value));

/** The CSS font family each id stands for. */
export function fontFamily(id) {
  switch (String(id)) {
    case 'sans': return 'Arial, Helvetica, sans-serif';
    case 'serif': return 'Georgia, "Times New Roman", serif';
    case 'mono': return '"Courier New", Courier, monospace';
    case 'comic': return '"Comic Sans MS", "Comic Neue", cursive, sans-serif';
    default: return 'Impact, "Anton", "Arial Narrow Bold", "Arial Black", sans-serif';
  }
}

export const ALIGNS = ['left', 'center', 'right'];
export const isAlign = (value) => ALIGNS.includes(String(value));

export const VALIGNS = ['top', 'middle', 'bottom'];
export const isValign = (value) => VALIGNS.includes(String(value));

/* -------------------------------- helpers -------------------------------- */

const finite = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

const HEX = /^#[0-9a-f]{6}$/i;

/** A colour is a six-digit hex or it is the fallback: nothing else reaches a canvas. */
export function safeColor(value, fallback) {
  const s = String(value ?? '').trim().toLowerCase();
  return HEX.test(s) ? s : fallback;
}

/** A bounds object made safe: at least 1×1, integers. */
export function normalizeBounds(bounds) {
  const w = Math.max(1, Math.round(finite(bounds?.width ?? bounds?.w, 1)));
  const h = Math.max(1, Math.round(finite(bounds?.height ?? bounds?.h, 1)));
  return { width: w, height: h };
}

/* ---------------------------------- boxes -------------------------------- */

let seq = 0;
const nextId = () => `b${Date.now().toString(36)}${(seq++).toString(36)}`;

/** A fresh box with every field at its default, placed and sized as given. */
export function makeBox(rect, text = '', extra = {}) {
  return normalizeBox({
    id: nextId(),
    x: rect?.x, y: rect?.y, w: rect?.w, h: rect?.h,
    text,
    size: extra.size ?? 48,
    color: extra.color ?? '#ffffff',
    stroke: extra.stroke ?? '#000000',
    strokeOn: extra.strokeOn ?? true,
    strokeWidth: extra.strokeWidth ?? LIMITS.defaultStroke,
    font: extra.font ?? 'impact',
    align: extra.align ?? 'center',
    valign: extra.valign ?? 'middle',
    upper: extra.upper ?? true,
    shadow: extra.shadow ?? false,
    autoSize: extra.autoSize ?? true,
  });
}

/** Every field checked: whatever comes in, what goes out is drawable. */
export function normalizeBox(box, bounds = null) {
  const b = box && typeof box === 'object' ? box : {};
  const out = {
    id: String(b.id || nextId()).slice(0, 32),
    x: Math.round(finite(b.x, 0)),
    y: Math.round(finite(b.y, 0)),
    w: Math.max(LIMITS.minSide, Math.round(finite(b.w, LIMITS.minSide))),
    h: Math.max(LIMITS.minSide, Math.round(finite(b.h, LIMITS.minSide))),
    text: String(b.text ?? '').slice(0, LIMITS.maxText),
    size: clamp(Math.round(finite(b.size, 48)), LIMITS.minFont, LIMITS.maxFont),
    color: safeColor(b.color, '#ffffff'),
    stroke: safeColor(b.stroke, '#000000'),
    strokeOn: b.strokeOn !== false,
    strokeWidth: clamp(Math.round(finite(b.strokeWidth, LIMITS.defaultStroke)), 0, LIMITS.maxStroke),
    font: isFont(b.font) ? b.font : 'impact',
    align: isAlign(b.align) ? b.align : 'center',
    valign: isValign(b.valign) ? b.valign : 'middle',
    upper: b.upper !== false,
    shadow: b.shadow === true,
    autoSize: b.autoSize !== false,
  };
  return bounds ? { ...out, ...clampRect(out, bounds) } : out;
}

/** A rectangle forced inside the bounds, at least `minSide` on each side. */
export function clampRect(rect, bounds) {
  const { width, height } = normalizeBounds(bounds);
  const min = Math.min(LIMITS.minSide, width, height);
  const w = clamp(Math.round(finite(rect?.w, min)), min, width);
  const h = clamp(Math.round(finite(rect?.h, min)), min, height);
  const x = clamp(Math.round(finite(rect?.x, 0)), 0, width - w);
  const y = clamp(Math.round(finite(rect?.y, 0)), 0, height - h);
  return { x, y, w, h };
}

/** Where the two classic captions go: top and bottom bands, full width. */
export function defaultBoxes(bounds) {
  const { width, height } = normalizeBounds(bounds);
  const margin = Math.round(Math.min(width, height) * 0.04);
  const bandH = Math.max(LIMITS.minSide, Math.round(height * 0.22));
  const size = clamp(Math.round(Math.min(width, height) * 0.1), LIMITS.minFont, LIMITS.maxFont);
  const w = Math.max(LIMITS.minSide, width - margin * 2);
  return [
    makeBox(clampRect({ x: margin, y: margin, w, h: bandH }, bounds), '', { size }),
    makeBox(clampRect({ x: margin, y: height - margin - bandH, w, h: bandH }, bounds), '', { size }),
  ];
}

/** A new box dropped in the middle, shifted a little each time so they stack visibly. */
export function newBoxRect(bounds, count = 0) {
  const { width, height } = normalizeBounds(bounds);
  const w = Math.round(width * 0.6);
  const h = Math.max(LIMITS.minSide, Math.round(height * 0.18));
  const shift = Math.round(Math.min(width, height) * 0.03) * (Math.max(0, finite(count)) % 6);
  return clampRect({ x: Math.round((width - w) / 2) + shift, y: Math.round((height - h) / 2) + shift, w, h }, bounds);
}

/** The scale that fits an image inside a frame, never enlarging it. */
export function fitScale(imageWidth, imageHeight, frameWidth, frameHeight) {
  const iw = Math.max(1, finite(imageWidth, 1));
  const ih = Math.max(1, finite(imageHeight, 1));
  const fw = Math.max(1, finite(frameWidth, 1));
  const fh = Math.max(1, finite(frameHeight, 1));
  return Math.min(1, fw / iw, fh / ih);
}

/** A displayed-pixel position turned into an image-pixel position. */
export function toImagePoint(point, scale, bounds) {
  const { width, height } = normalizeBounds(bounds);
  const k = Math.max(1e-6, finite(scale, 1));
  return {
    x: clamp(Math.round(finite(point?.x, 0) / k), 0, width),
    y: clamp(Math.round(finite(point?.y, 0) / k), 0, height),
  };
}

/** The rectangle moved by a delta, kept inside the bounds. */
export function moveRect(rect, dx, dy, bounds) {
  const r = clampRect(rect, bounds);
  return clampRect({ ...r, x: r.x + Math.round(finite(dx)), y: r.y + Math.round(finite(dy)) }, bounds);
}

/** The rectangle resized from a handle towards a point; the opposite edge stays put. */
export function resizeRect(rect, handle, point, bounds) {
  const r = clampRect(rect, bounds);
  if (!isHandle(handle)) return r;
  const { width, height } = normalizeBounds(bounds);
  const px = clamp(Math.round(finite(point?.x, 0)), 0, width);
  const py = clamp(Math.round(finite(point?.y, 0)), 0, height);
  const min = Math.min(LIMITS.minSide, width, height);
  let left = r.x, right = r.x + r.w, top = r.y, bottom = r.y + r.h;
  if (handle.includes('w')) left = Math.min(px, right - min);
  if (handle.includes('e')) right = Math.max(px, left + min);
  if (handle.includes('n')) top = Math.min(py, bottom - min);
  if (handle.includes('s')) bottom = Math.max(py, top + min);
  return clampRect({ x: left, y: top, w: right - left, h: bottom - top }, bounds);
}

/** Where a handle sits, in image pixels. */
export function handlePoint(rect, handle) {
  const x = finite(rect?.x), y = finite(rect?.y), w = finite(rect?.w), h = finite(rect?.h);
  const cx = x + w / 2, cy = y + h / 2;
  switch (String(handle)) {
    case 'nw': return { x, y };
    case 'n': return { x: cx, y };
    case 'ne': return { x: x + w, y };
    case 'e': return { x: x + w, y: cy };
    case 'se': return { x: x + w, y: y + h };
    case 's': return { x: cx, y: y + h };
    case 'sw': return { x, y: y + h };
    case 'w': return { x, y: cy };
    default: return { x: cx, y: cy };
  }
}

/** A handle name, `inside`, or null, for a point near a rectangle. */
export function hitTest(rect, point, radius) {
  if (!rect) return null;
  const rad = Math.max(0, finite(radius, 0));
  const px = finite(point?.x), py = finite(point?.y);
  for (const key of HANDLES) {
    const p = handlePoint(rect, key);
    if (Math.abs(p.x - px) <= rad && Math.abs(p.y - py) <= rad) return key;
  }
  if (px >= rect.x && px <= rect.x + rect.w && py >= rect.y && py <= rect.y + rect.h) return 'inside';
  return null;
}

/** Which box a point touches: the selected one's handles first, then bodies, topmost first. */
export function pickBox(boxes, point, radius, selectedId = null) {
  const list = Array.isArray(boxes) ? boxes : [];
  const selected = list.find((b) => b.id === selectedId);
  if (selected) {
    const hit = hitTest(selected, point, radius);
    if (hit && hit !== 'inside') return { box: selected, hit };
  }
  for (let i = list.length - 1; i >= 0; i--) {
    const hit = hitTest(list[i], point, radius);
    if (hit) return { box: list[i], hit: 'inside' };
  }
  return null;
}

/** The CSS cursor for a hit result. */
export function cursorFor(hit) {
  switch (hit) {
    case 'nw': case 'se': return 'nwse-resize';
    case 'ne': case 'sw': return 'nesw-resize';
    case 'n': case 's': return 'ns-resize';
    case 'e': case 'w': return 'ew-resize';
    case 'inside': return 'move';
    default: return 'crosshair';
  }
}

/** The rectangle nudged by the keyboard; with a handle, only that edge moves. */
export function nudgeRect(rect, handle, dx, dy, bounds) {
  if (!isHandle(handle)) return moveRect(rect, dx, dy, bounds);
  const p = handlePoint(rect, handle);
  return resizeRect(rect, handle, { x: p.x + finite(dx), y: p.y + finite(dy) }, bounds);
}

/* ---------------------------------- text --------------------------------- */

/** The caption as the box wants it drawn. */
export const displayText = (box) => (box?.upper ? String(box?.text ?? '').toUpperCase() : String(box?.text ?? ''));

/**
 * Breaks text into lines no wider than `maxWidth`, using `measure(str)`
 * (a number). Explicit newlines are kept; a word wider than the box is cut
 * at the character. Bounded: at most 200 lines.
 */
export function wrapText(text, maxWidth, measure) {
  const width = Math.max(1, finite(maxWidth, 1));
  const m = typeof measure === 'function' ? measure : (s) => s.length;
  const lines = [];
  for (const para of String(text ?? '').split(/\r?\n/)) {
    const words = para.split(/[ \t]+/).filter(Boolean);
    if (!words.length) { lines.push(''); continue; }
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (m(candidate) <= width) { line = candidate; continue; }
      if (line) lines.push(line);
      let piece = '';
      for (const ch of word) {
        if (!piece || m(piece + ch) <= width) piece += ch;
        else { lines.push(piece); piece = ch; }
      }
      line = piece;
      if (lines.length >= 200) return lines.slice(0, 200);
    }
    lines.push(line);
    if (lines.length >= 200) return lines.slice(0, 200);
  }
  return lines;
}

/** Line height, in pixels, for a font size. */
export const lineHeight = (size) => Math.round(finite(size, 12) * 1.15);

/**
 * The largest font size, down from `box.size`, whose wrapped text fits the
 * box. `measureAt(size)` returns a measure function for that size. Never
 * goes under `LIMITS.minFont`; steps of two to stay cheap.
 */
export function fitFontSize(box, measureAt, padding = 0) {
  const innerW = Math.max(1, finite(box?.w) - padding * 2);
  const innerH = Math.max(1, finite(box?.h) - padding * 2);
  const text = displayText(box);
  let size = clamp(Math.round(finite(box?.size, 48)), LIMITS.minFont, LIMITS.maxFont);
  for (let guard = 0; guard < 200 && size > LIMITS.minFont; guard++) {
    const measure = measureAt(size);
    const lines = wrapText(text, innerW, measure);
    const height = lines.length * lineHeight(size);
    const widest = lines.reduce((acc, l) => Math.max(acc, measure(l)), 0);
    if (height <= innerH && widest <= innerW) return size;
    size = Math.max(LIMITS.minFont, size - 2);
  }
  return size;
}

/**
 * Where each line goes: `{ size, padding, lineHeight, lines: [{ text, x, y }] }`,
 * x being the anchor for the box's alignment and y the top of the line
 * (the drawer uses textBaseline = 'top').
 */
export function layoutText(box, measureAt) {
  const padding = Math.round(finite(box?.size, 48) * 0.15);
  const size = box?.autoSize
    ? fitFontSize(box, measureAt, padding)
    : clamp(Math.round(finite(box?.size, 48)), LIMITS.minFont, LIMITS.maxFont);
  const innerW = Math.max(1, finite(box?.w) - padding * 2);
  const innerH = Math.max(1, finite(box?.h) - padding * 2);
  const lines = wrapText(displayText(box), innerW, measureAt(size));
  const lh = lineHeight(size);
  const blockH = lines.length * lh;
  let top = finite(box?.y) + padding;
  if (box?.valign === 'middle') top += Math.round((innerH - blockH) / 2);
  else if (box?.valign === 'bottom') top += innerH - blockH;
  let x = finite(box?.x) + padding;
  if (box?.align === 'center') x = finite(box?.x) + padding + innerW / 2;
  else if (box?.align === 'right') x = finite(box?.x) + padding + innerW;
  return { size, padding, lineHeight: lh, lines: lines.map((text, i) => ({ text, x, y: top + i * lh })) };
}

/**
 * The canvas `lineWidth` of a box's outline at the size it is drawn, in
 * source pixels: a share of the font size, so the outline keeps its weight
 * whatever the picture's size. Zero when the box draws no outline.
 */
export function strokeLineWidth(box, size) {
  if (box?.strokeOn === false) return 0;
  const pct = clamp(finite(box?.strokeWidth, LIMITS.defaultStroke), 0, LIMITS.maxStroke);
  if (pct <= 0) return 0;
  return Math.max(1, finite(size, 48) * pct / 100);
}

/* --------------------------------- state --------------------------------- */

/** The list of boxes read back from storage, each one checked, ids unique. */
export function normalizeBoxes(list, bounds = null) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list.slice(0, LIMITS.maxBoxes)) {
    const b = normalizeBox(raw, bounds);
    if (seen.has(b.id)) b.id = nextId();
    seen.add(b.id);
    out.push(b);
  }
  return out;
}

/** Boxes carried from one picture to the next: proportions kept. */
export function rescaleBoxes(boxes, from, to) {
  const a = normalizeBounds(from);
  const b = normalizeBounds(to);
  const kx = b.width / a.width;
  const ky = b.height / a.height;
  const k = Math.min(kx, ky);
  return normalizeBoxes(boxes).map((box) => normalizeBox({
    ...box,
    x: box.x * kx, y: box.y * ky, w: box.w * kx, h: box.h * ky,
    size: box.size * k,
  }, b));
}

/* --------------------------------- output -------------------------------- */

export const OUTPUTS = ['png', 'jpeg', 'webp'];
export const isOutput = (value) => OUTPUTS.includes(String(value));

export function outputMime(format) {
  return format === 'jpeg' ? 'image/jpeg' : format === 'webp' ? 'image/webp' : 'image/png';
}

export function outputName(name, format) {
  const raw = String(name ?? '').split(/[\\/]/).pop() || 'image';
  const stem = raw.replace(/\.[^.]*$/, '') || 'image';
  const safe = stem.replace(/[^\p{L}\p{N} ._-]+/gu, '-').replace(/^[-. ]+|[-. ]+$/g, '').slice(0, 80) || 'image';
  const ext = EXTENSION.get(isOutput(format) ? format : 'png') || 'png';
  return `${safe}-meme.${ext}`;
}
