/* Colour-space conversions and WCAG contrast. */

/** Normalises any CSS colour into {r,g,b,a} using the browser's own engine. */
export function parseColor(input) {
  const v = String(input).trim();
  if (!v) return null;
  const probe = document.createElement('span');
  probe.style.color = '';
  probe.style.color = v;                       // an invalid value leaves the string empty
  if (!probe.style.color) return null;
  probe.style.display = 'none';
  document.body.appendChild(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.%]+))?/i.exec(computed);
  if (!m) return null;
  let a = m[4] === undefined ? 1 : (m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]));
  return { r: Math.round(+m[1]), g: Math.round(+m[2]), b: Math.round(+m[3]), a };
}

export const toHex = ({ r, g, b, a = 1 }) =>
  '#' + [r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('') + (a < 1 ? Math.round(a * 255).toString(16).padStart(2, '0') : '');

export function rgbToHsl({ r, g, b }) {
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), min = Math.min(R, G, B), d = max - min;
  let hue = 0;
  if (d) {
    if (max === R) hue = ((G - B) / d) % 6;
    else if (max === G) hue = (B - R) / d + 2;
    else hue = (R - G) / d + 4;
    hue *= 60; if (hue < 0) hue += 360;
  }
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  return { h: Math.round(hue), s: Math.round(s * 100), l: Math.round(l * 100) };
}

export function hslToRgb({ h, s, l }) {
  const S = s / 100, L = l / 100;
  const c = (1 - Math.abs(2 * L - 1)) * S;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = L - c / 2;
  const [r1, g1, b1] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
    : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return { r: Math.round((r1 + m) * 255), g: Math.round((g1 + m) * 255), b: Math.round((b1 + m) * 255) };
}

export function rgbToHsv({ r, g, b }) {
  const { h } = rgbToHsl({ r, g, b });
  const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255;
  return { h, s: Math.round(max ? ((max - min) / max) * 100 : 0), v: Math.round(max * 100) };
}

export function rgbToCmyk({ r, g, b }) {
  const R = r / 255, G = g / 255, B = b / 255;
  const k = 1 - Math.max(R, G, B);
  const d = 1 - k;
  return {
    c: Math.round((d ? (d - R) / d : 0) * 100), m: Math.round((d ? (d - G) / d : 0) * 100),
    y: Math.round((d ? (d - B) / d : 0) * 100), k: Math.round(k * 100),
  };
}

const lin = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
export const luminance = ({ r, g, b }) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
export function contrast(a, b) {
  const l1 = luminance(a), l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
