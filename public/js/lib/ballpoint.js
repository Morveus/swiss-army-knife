/* A rolling ball deposits translucent ink on fixed paper fibres. Coordinates,
   tip sizes and travel are in CSS pixels. Only the contact patch is rasterised
   in device pixels. No canvas API or clock here: replay uses the same samples. */

const clamp = (v, max = 1) => Math.min(max, Math.max(0, v));
const mix = (a, b, t) => a + (b - a) * t;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function resolution(w, h, dpr) {
  // One RGBA sheet in memory, at most 32 MiB even on a large monitor.
  return Math.min(Math.max(6, dpr), 4096 / Math.max(w, h), Math.sqrt(8388608 / (w * h)));
}

export function sample(previous, e) {
  const dt = previous ? Math.max(1, e.time - previous.time) : 0;
  const speed = previous ? mix(previous.speed, distance(e, previous) / dt, 1 - Math.exp(-dt / 13)) : 0;
  // A mouse reports a constant 0.5. Some digitizers do the same until they
  // have a first reading. A lift (zero pressure) is not another heavy touch.
  const sensed = e.type !== 'mouse' && e.pressure > 0 &&
    (previous?.sensed || (e.pressure !== 0.5 && (e.type === 'pen' || e.pressure < 1)));
  const target = sensed ? e.pressure : previous?.sensed ? previous.p : 0.17 + 0.64 / (1 + 1.65 * speed);
  const p = previous ? mix(previous.p, target, 1 - Math.exp(-dt / 9)) : sensed ? target : 0.52;
  return { x: e.x, y: e.y, time: e.time, speed, sensed, p: clamp(p),
    tx: (e.tiltX || 0) / 90, ty: (e.tiltY || 0) / 90 };
}

// Integer mixing keeps the grain fixed on the sheet through every pass.
function noise(x, y) {
  let n = Math.imul(x, 0x1f123bb5) ^ Math.imul(y, 0x54a91333);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function between(a, b, t) {
  return { x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), p: mix(a.p, b.p, t),
    speed: mix(a.speed, b.speed, t), tx: mix(a.tx, b.tx, t), ty: mix(a.ty, b.ty, t) };
}

export function sheet(image, scale) {
  const { width, height, data } = image;
  let bounds, dirty;
  function reset() {
    data.fill(0);
    bounds = null;
    dirty = { x: 0, y: 0, right: width, bottom: height };
  }
  function mark(rect, x, y, right, bottom) {
    if (!rect) return { x, y, right, bottom };
    rect.x = Math.min(rect.x, x);
    rect.y = Math.min(rect.y, y);
    rect.right = Math.max(rect.right, right);
    rect.bottom = Math.max(rect.bottom, bottom);
    return rect;
  }

  function pen({ color, seed, size }) {
    const [red, green, blue] = color.slice(1).match(/../g).map((hex) => parseInt(hex, 16));
    let last, anchor, travel = 0, remainder = 0, dx = 0, dy = 0;
    const step = 0.22 * size;

    function deposit(pt, pool = 0) {
      const { p, speed, tx, ty } = pt;
      const tilt = dy * tx - dx * ty;
      const roll = noise(seed, Math.floor(travel * 2));
      const radius = scale * size * (0.44 + 0.93 * p + 0.19 * pool)
        * (0.93 + 0.14 * roll + 0.12 * Math.abs(tilt));
      const cx = pt.x * scale + radius * tx * 0.24;
      const cy = pt.y * scale + radius * ty * 0.24;
      const margin = 1.25 * radius + 1;
      const x0 = Math.max(0, Math.floor(cx - margin)), x1 = Math.min(width, Math.ceil(cx + margin));
      const y0 = Math.max(0, Math.floor(cy - margin)), y1 = Math.min(height, Math.ceil(cy + margin));
      if (x1 <= x0 || y1 <= y0) return;
      dirty = mark(dirty, x0, y0, x1, y1);
      bounds = mark(bounds, x0, y0, x1, y1);

      // At speed a dry spot on the ball can miss a short stretch. The
      // longitudinal streak drifts slowly as the ball rotates in its socket.
      const fast = clamp((speed - 0.55) / 1.5);
      const skip = noise(seed + 1, Math.floor(travel / 1.55)) < 0.06 * fast;
      const flow = (skip && !pool ? 0.048 : 1) * (0.78 + 0.34 * roll)
        * (0.27 + 0.14 * p + 0.6 * pool) * (1 - 0.24 * fast);
      const streak = Math.sin(travel * 0.071 + seed) * 0.48 + 0.24 * tilt;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const u = (x + 0.5 - cx) / radius, v = (y + 0.5 - cy) / radius;
          const r2 = u * u + v * v;
          if (r2 > 1.55) continue;
          const tooth = noise(x, y);
          const fibre = noise(Math.floor((x + y * 0.35) / 3), y);
          const grain = 0.65 * tooth + 0.35 * fibre;
          const edge = clamp((0.93 - r2 + (grain - 0.5) * 0.68) * 2);
          const across = v * dx - u * dy;
          const groove = !pool && Math.abs(across - streak) < 0.13 ? 0.32 : 1;
          const a = clamp(flow * edge * groove * (0.23 + 0.27 * pool + 1.45 * grain + tilt * across * 0.32));
          if (!a) continue;
          const i = (y * width + x) * 4;
          const old = data[i + 3] / 255, alpha = old + a * (1 - old);
          // Wet ink darkens where passes meet, even near full opacity.
          const tone = 1 - 0.24 * old * old * old - 0.09 * pool;
          data[i] = mix(data[i], red * tone, a / alpha);
          data[i + 1] = mix(data[i + 1], green * tone, a / alpha);
          data[i + 2] = mix(data[i + 2], blue * tone, a / alpha);
          data[i + 3] = 255 * alpha;
        }
      }
    }

    // Quadratic between successive midpoints. Carry the unused length to
    // the next curve: ink per millimetre is independent of event batching.
    function curve(end) {
      const start = anchor;
      const count = Math.max(1, Math.ceil((distance(start, last) + distance(last, end)) / 1.2));
      for (let i = 1; i <= count; i++) {
        const t = i / count;
        const next = between(between(start, last, t), between(last, end, t), t);
        const length = distance(anchor, next);
        if (!length) continue;
        const ux = (next.x - anchor.x) / length, uy = (next.y - anchor.y) / length;
        const turn = dx || dy ? 1 - ux * dx - uy * dy : 0;
        if (turn > 0.16) deposit(anchor, Math.min(1, turn));
        dx = ux;
        dy = uy;
        for (let d = step - remainder; d <= length; d += step) {
          travel += step;
          deposit(between(anchor, next, d / length));
        }
        remainder = (length + remainder) % step;
        anchor = next;
      }
    }

    function add(point) {
      if (!last) {
        anchor = point;
        deposit(point, 0.85);
      } else {
        curve(between(last, point, 0.5));
        if (point.time - last.time > 90 && distance(point, last) < 1) deposit(point, 0.65);
      }
      last = point;
    }
    function finish() {
      if (!last) return;
      curve(last);
      deposit(last, 0.35 + last.p * 0.65);
    }
    return { add, finish };
  }

  function flush(paint) {
    if (dirty) paint(image, dirty.x, dirty.y, dirty.right - dirty.x, dirty.bottom - dirty.y);
    dirty = null;
  }

  function crop() {
    if (!bounds) return null;
    const padding = Math.ceil(3 * scale);
    return { x: bounds.x - padding, y: bounds.y - padding,
      width: bounds.right - bounds.x + padding * 2, height: bounds.bottom - bounds.y + padding * 2 };
  }
  return { pen, reset, flush, crop };
}
