/* Bitmap drawing primitives. Coordinates and brush sizes use image pixels,
   independently of the editor's zoom. No DOM or image is kept by this module. */
import { t } from '../i18n.js';

export const TOOLS = Object.freeze([
  'free-select', 'select', 'eraser', 'fill', 'picker', 'magnifier', 'pencil', 'brush',
  'airbrush', 'text', 'line', 'curve', 'rectangle', 'polygon', 'ellipse', 'rounded-rectangle',
]);

// The classic two rows of fourteen colours, in reading order.
export const PALETTE = Object.freeze([
  '#000000', '#808080', '#800000', '#808000', '#008000', '#008080', '#000080',
  '#800080', '#808040', '#004040', '#0080ff', '#004080', '#4000ff', '#804000',
  '#ffffff', '#c0c0c0', '#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff',
  '#ff00ff', '#ffff80', '#00ff80', '#80ffff', '#8080ff', '#ff0080', '#ff8040',
]);

export function validateSize(width, height) {
  const isValue = (v) => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '');
  const w = Number(width), h = Number(height);
  if (!isValue(width) || !isValue(height) || !Number.isInteger(w) || !Number.isInteger(h)
    || w < 1 || h < 1 || w > 8192 || h > 8192 || w * h > 16_777_216) {
    throw new Error(t('paint.err.size'));
  }
  return { width: w, height: h };
}

/** Short and full RGB/RGBA hex colours. Invalid stored values fall back to black. */
export function hexToRgba(hex) {
  let value = String(hex ?? '').replace(/^#/, '');
  if (!/^(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)) return [0, 0, 0, 255];
  if (value.length < 5) value = [...value].map((c) => c + c).join('');
  return [0, 2, 4, 6].map((offset) => offset >= value.length ? 255 : parseInt(value.slice(offset, offset + 2), 16));
}

const byte = (value) => Math.min(255, Math.max(0, Math.round(Number(value) || 0)));

/** A sampled pixel becomes an opaque colour for the colour input. */
export function rgbaToHex(rgba) {
  return '#' + [0, 1, 2].map((i) => byte(rgba?.[i]).toString(16).padStart(2, '0')).join('');
}

/** Normalise a drag in any direction; Shift keeps its starting corner fixed. */
export function rectFromPoints(a, b, constrain = false) {
  let dx = b.x - a.x, dy = b.y - a.y;
  if (constrain) {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    dx = (dx < 0 ? -1 : 1) * side;
    dy = (dy < 0 ? -1 : 1) * side;
  }
  return { x: Math.min(a.x, a.x + dx), y: Math.min(a.y, a.y + dy), width: Math.abs(dx), height: Math.abs(dy) };
}

/** Snap a line to the nearest multiple of 45 degrees, keeping its length. */
export function constrainLine(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * Math.PI / 4;
  const length = Math.hypot(dx, dy);
  return { x: a.x + Math.round(Math.cos(angle) * length), y: a.y + Math.round(Math.sin(angle) * length) };
}

/** Exact, four-connected RGBA fill. Scanline spans avoid recursive stack limits
 * and the per-pixel queues that make filling a large empty canvas expensive. */
export function floodFill(imageData, x, y, rgba) {
  const { width, height, data } = imageData;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
  x = Math.floor(x); y = Math.floor(y);
  if (x < 0 || y < 0 || x >= width || y >= height || data.length < width * height * 4) return 0;
  const offset = (y * width + x) * 4;
  const target = Array.from(data.subarray(offset, offset + 4));
  const replacement = [byte(rgba[0]), byte(rgba[1]), byte(rgba[2]), byte(rgba[3] ?? 255)];
  if (target.every((v, i) => v === replacement[i])) return 0;
  const matches = (pixel) => {
    const i = pixel * 4;
    return data[i] === target[0] && data[i + 1] === target[1]
      && data[i + 2] === target[2] && data[i + 3] === target[3];
  };
  const stack = [y * width + x];
  let changed = 0;
  while (stack.length) {
    const seed = stack.pop();
    if (!matches(seed)) continue;
    const row = Math.floor(seed / width), rowStart = row * width, rowEnd = rowStart + width;
    let left = seed;
    while (left > rowStart && matches(left - 1)) left--;
    let above = false, below = false;
    for (let p = left; p < rowEnd && matches(p); p++) {
      const i = p * 4;
      data[i] = replacement[0]; data[i + 1] = replacement[1];
      data[i + 2] = replacement[2]; data[i + 3] = replacement[3];
      changed++;
      const matchAbove = row > 0 && matches(p - width);
      const matchBelow = row + 1 < height && matches(p + width);
      if (matchAbove && !above) stack.push(p - width);
      if (matchBelow && !below) stack.push(p + width);
      above = matchAbove; below = matchBelow;
    }
  }
  return changed;
}

const brushSize = (size) => Math.min(128, Math.max(1, Math.round(Number(size) || 1)));

function roundedPath(ctx, x, y, width, height) {
  const r = Math.min(16, width / 4, height / 4);
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/** Curve points follow the gestures: start, end, first bend, second bend.
 * Closed shapes support an outline, background fill + outline, or solid ink. */
export function drawShape(ctx, tool, points, { foreground = '#000000', background = '#ffffff', size = 1, fill = 'outline' } = {}) {
  if (points.length < 2) return;
  ctx.save();
  try {
    ctx.strokeStyle = foreground;
    ctx.fillStyle = fill === 'solid' ? foreground : background;
    ctx.lineWidth = brushSize(size);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    // Odd-width strokes sit on pixel centres for crisp horizontal/vertical edges.
    const offset = ctx.lineWidth % 2 ? 0.5 : 0;
    const p = points.map(({ x, y }) => ({ x: Math.round(x) + offset, y: Math.round(y) + offset }));
    const [a, b, c, d] = p;
    ctx.beginPath();
    if (tool === 'line' || tool === 'curve') {
      ctx.moveTo(a.x, a.y);
      if (tool === 'curve' && d) ctx.bezierCurveTo(c.x, c.y, d.x, d.y, b.x, b.y);
      else if (tool === 'curve' && c) ctx.quadraticCurveTo(c.x, c.y, b.x, b.y);
      else ctx.lineTo(b.x, b.y);
      ctx.stroke();
      return;
    }
    if (tool === 'polygon') {
      ctx.moveTo(a.x, a.y);
      for (const point of p.slice(1)) ctx.lineTo(point.x, point.y);
      ctx.closePath();
    } else {
      const { x, y, width, height } = rectFromPoints(a, b);
      if (tool === 'rectangle') ctx.rect(x, y, width, height);
      else if (tool === 'ellipse') ctx.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
      else if (tool === 'rounded-rectangle') roundedPath(ctx, x, y, width, height);
      else return;
    }
    if (fill === 'both' || fill === 'solid') ctx.fill();
    if (fill !== 'solid') ctx.stroke();
  } finally { ctx.restore(); }
}

/** Integer raster traversal keeps the pencil one pixel wide, including a click.
 * Stamping the other brush tips at every visited pixel prevents gaps when the
 * pointer moves faster than the browser's event delivery. */
export function drawStroke(ctx, from, to, { tool = 'brush', foreground = '#000000', background = '#ffffff', size = 4, brush = 'round' } = {}) {
  if (![from.x, from.y, to.x, to.y].every(Number.isFinite)) return;
  const thickness = tool === 'pencil' ? 1 : brushSize(size);
  const tip = tool === 'eraser' || tool === 'pencil' ? 'square' : brush;
  ctx.save();
  try {
    ctx.fillStyle = tool === 'eraser' ? background : foreground;
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = 1;
    ctx.lineCap = 'square';
    let x = Math.floor(from.x), y = Math.floor(from.y);
    const endX = Math.floor(to.x), endY = Math.floor(to.y);
    const dx = Math.abs(endX - x), dy = -Math.abs(endY - y);
    const sx = x < endX ? 1 : -1, sy = y < endY ? 1 : -1;
    let error = dx + dy;
    const half = Math.floor(thickness / 2);
    for (;;) {
      if (tip === 'round' && thickness > 1) {
        ctx.beginPath();
        ctx.arc(x + 0.5, y + 0.5, thickness / 2, 0, Math.PI * 2);
        ctx.fill();
      } else if (tip === 'slash' || tip === 'backslash') {
        for (let i = 0; i < thickness; i++) {
          ctx.fillRect(x - half + i, y - half + (tip === 'slash' ? thickness - 1 - i : i), 1, 1);
        }
      } else ctx.fillRect(x - half, y - half, thickness, thickness);
      if (x === endX && y === endY) break;
      const twice = 2 * error;
      if (twice >= dy) { error += dy; x += sx; }
      if (twice <= dx) { error += dx; y += sy; }
    }
  } finally { ctx.restore(); }
}

// The forty-eight basic colours of the classic "Edit colours" dialog, by rows
// of eight. The duplicate in the last row is the original's, kept on purpose.
export const BASIC_COLORS = Object.freeze([
  '#ff8080', '#ffff80', '#80ff80', '#00ff80', '#80ffff', '#0080ff', '#ff80c0', '#ff80ff',
  '#ff0000', '#ffff00', '#80ff00', '#00ff40', '#00ffff', '#0080c0', '#8080c0', '#ff00ff',
  '#804040', '#ff8040', '#00ff00', '#008080', '#004080', '#8080ff', '#800040', '#ff0080',
  '#800000', '#ff8000', '#008000', '#008040', '#0000ff', '#0000a0', '#800080', '#8000ff',
  '#400000', '#804000', '#004000', '#004040', '#000080', '#000040', '#400040', '#400080',
  '#000000', '#808000', '#808040', '#808080', '#408080', '#c0c0c0', '#400040', '#ffffff',
]);

export const FONTS = Object.freeze(['Arial', 'Tahoma', 'Verdana', 'Times New Roman', 'Courier New', 'Comic Sans MS']);
export const FONT_SIZES = Object.freeze([8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72]);
export const ZOOMS = Object.freeze([0.25, 0.5, 1, 2, 4, 6, 8]);

/** Mirror a bitmap; returns a new { width, height, data } and leaves the input alone. */
export function flipImage({ width, height, data }, axis) {
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const from = (y * width + x) * 4;
    const to = axis === 'vertical' ? ((height - 1 - y) * width + x) * 4 : (y * width + (width - 1 - x)) * 4;
    out[to] = data[from]; out[to + 1] = data[from + 1]; out[to + 2] = data[from + 2]; out[to + 3] = data[from + 3];
  }
  return { width, height, data: out };
}

/** Rotate clockwise by 90, 180 or 270 degrees; a quarter turn swaps the sides. */
export function rotateImage({ width, height, data }, degrees) {
  const turns = ((Math.round(Number(degrees) / 90) % 4) + 4) % 4;
  const w = turns % 2 ? height : width, hh = turns % 2 ? width : height;
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [nx, ny] = turns === 1 ? [height - 1 - y, x] : turns === 2 ? [width - 1 - x, height - 1 - y] : turns === 3 ? [y, width - 1 - x] : [x, y];
    const from = (y * width + x) * 4, to = (ny * w + nx) * 4;
    out[to] = data[from]; out[to + 1] = data[from + 1]; out[to + 2] = data[from + 2]; out[to + 3] = data[from + 3];
  }
  return { width: w, height: hh, data: out };
}

/** Invert the red, green and blue channels in place; alpha is untouched. */
export function invertColors({ data }) {
  for (let i = 0; i < data.length; i += 4) { data[i] = 255 - data[i]; data[i + 1] = 255 - data[i + 1]; data[i + 2] = 255 - data[i + 2]; }
}

/** A whole number within bounds, as typed in a dialog; anything else is refused. */
export function parseBounded(value, min, max) {
  const text = String(value ?? '').trim();
  if (!/^[-+]?\d{1,6}$/.test(text)) return null;
  const n = Number(text);
  return n >= min && n <= max ? n : null;
}

/** Stretch in percent, then skew in degrees: the size of the result and the
 * canvas transform that draws the stretched source into it. Exposed corners are
 * left for the caller to paint with the background colour. */
export function stretchSkew(width, height, { stretchX = 100, stretchY = 100, skewX = 0, skewY = 0 } = {}) {
  const w = Math.max(1, Math.round(width * stretchX / 100)), hh = Math.max(1, Math.round(height * stretchY / 100));
  const tx = Math.tan(skewX * Math.PI / 180), ty = Math.tan(skewY * Math.PI / 180);
  const xs = [0, w, hh * tx, w + hh * tx], ys = [0, w * ty, hh, hh + w * ty];
  const minX = Math.min(...xs), minY = Math.min(...ys);
  return {
    width: Math.max(1, Math.round(Math.max(...xs) - minX)), height: Math.max(1, Math.round(Math.max(...ys) - minY)),
    drawWidth: w, drawHeight: hh, matrix: [1, ty, tx, 1, -minX, -minY],
  };
}

const KEY_NAMES = { del: 'delete', suppr: 'delete', pageup: 'pageup', pagedown: 'pagedown' };
/** "Ctrl+Alt+N" against a keydown event. Letters are read from the layout (e.key),
 * falling back on the physical key when a modifier turns them into a symbol. */
export function matchShortcut(event, shortcut) {
  if (!shortcut) return false;
  const parts = shortcut.toLowerCase().split('+');
  const key = parts.pop();
  const want = { ctrl: parts.includes('ctrl'), alt: parts.includes('alt'), shift: parts.includes('shift') };
  if (want.ctrl !== !!(event.ctrlKey || event.metaKey) || want.alt !== !!event.altKey || want.shift !== !!event.shiftKey) return false;
  const typed = String(event.key || '');
  let pressed = /^[a-z]$/i.test(typed) ? typed.toLowerCase() : typed.toLowerCase();
  if (key.length === 1 && !/^[a-z]$/.test(pressed) && /^Key[A-Z]$/.test(event.code || '')) pressed = event.code.slice(3).toLowerCase();
  if (key === 'numpadadd' || key === 'numpadsubtract') return (event.code || '').toLowerCase() === key;
  return pressed === (KEY_NAMES[key] || key);
}

/** A file name the browser will accept, with the extension of the chosen format. */
export function safeFileName(name, extension, fallback = 'paintbrush') {
  const base = String(name ?? '').replace(/\.(png|jpe?g|bmp|gif|webp)$/i, '').replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '').trim().slice(0, 100).replace(/^\.+/, '');
  return `${base || fallback}.${extension}`;
}
