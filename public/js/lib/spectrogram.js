/* Spectrogramme et mesures d'un fichier audio : tout le calcul, sans DOM.

   Le navigateur décode le fichier (Web Audio API) ; ce module prend les
   échantillons PCM et en tire ce que montrait l'analyse faite à la main avec
   numpy et matplotlib : une STFT Hann de 2 048 points au pas de 10 ms, la
   puissance moyenne des canaux, le niveau crête et RMS par fenêtre de 100 ms,
   le spectre moyen, la sonie intégrée (ITU-R BS.1770), la plage de sonie
   (EBU Tech 3342) et la crête vraie suréchantillonnée.

   Rien ici ne touche au réseau, au DOM ni au temps : le worker l'appelle, les
   tests aussi. */

export const LIMITS = Object.freeze({
  maxBytes: 500 * 1024 * 1024,      // fichier compressé accepté
  maxSamples: 2 ** 28,              // échantillons décodés, tous canaux (1 Gio en float32)
  maxColumns: 4000,                 // colonnes gardées pour l'image, quelle que soit la durée
  maxFrames: 400000,                // trames STFT calculées ; au-delà, le pas s'allonge
  fftSizes: [1024, 2048, 4096, 8192],
});

const EPS = 1e-20;
export const dB = (p) => 10 * Math.log10(p + EPS);

/* ----------------------------------- FFT ---------------------------------- */

/** FFT complexe radix 2, en place. Renvoie une fonction (re, im) => void. */
export function makeFft(n) {
  if (!Number.isInteger(n) || n < 2 || (n & (n - 1)) !== 0) throw new RangeError('fft size');
  const rev = new Uint32Array(n);
  const bits = Math.log2(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = -Math.sin((2 * Math.PI * i) / n); }
  return (re, im) => {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0, w = 0; k < half; k++, w += step) {
          const a = start + k, b = a + half;
          const tr = re[b] * cos[w] - im[b] * sin[w];
          const ti = re[b] * sin[w] + im[b] * cos[w];
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
  };
}

/** Fenêtre de Hann symétrique, identique à `numpy.hanning(n)`. */
export function hann(n) {
  const w = new Float64Array(n);
  if (n === 1) { w[0] = 1; return w; }
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  return w;
}

/* ---------------------------------- STFT ---------------------------------- */

/** Pas en échantillons : 10 ms, allongé si le fichier dépasse `maxFrames`. */
export function hopFor(length, sampleRate, fftSize, maxFrames = LIMITS.maxFrames) {
  const base = Math.max(1, Math.round(sampleRate / 100));
  const span = Math.max(0, length - fftSize);
  return Math.max(base, Math.ceil(span / Math.max(1, maxFrames - 1)));
}

/** Canaux retenus pour l'image : `mix` (moyenne des puissances), `left`, `right`. */
export function pickChannels(count, mode) {
  if (mode === 'left' || count === 1) return [0];
  if (mode === 'right' && count > 1) return [1];
  return Array.from({ length: count }, (_, i) => i);
}

/**
 * STFT, puissance moyenne des canaux retenus, normalisée comme l'analyse de
 * référence : |X|² / (Σw / 2)², donc une sinusoïde pleine échelle vaut 0 dB.
 * Les trames sont regroupées en `columns` colonnes (moyenne des puissances),
 * et le spectre moyen ignore les trames sous `gateDb` dBFS RMS.
 */
export function stft(channels, sampleRate, opts = {}) {
  const fftSize = opts.fftSize || 2048;
  const length = channels[0]?.length || 0;
  const use = pickChannels(channels.length, opts.channel).map((i) => channels[i]);
  const hop = opts.hop || hopFor(length, sampleRate, fftSize, opts.maxFrames);
  const frames = length <= fftSize ? 1 : Math.floor((length - fftSize) / hop) + 1;
  const columns = Math.max(1, Math.min(frames, opts.maxColumns || LIMITS.maxColumns));
  const bins = fftSize / 2 + 1;
  const gate = opts.gateDb ?? -70;

  const win = hann(fftSize);
  let wsum = 0; for (let i = 0; i < fftSize; i++) wsum += win[i];
  const norm = 1 / ((wsum / 2) ** 2);
  const fft = makeFft(fftSize);
  const re = new Float64Array(fftSize), im = new Float64Array(fftSize);

  const out = new Float32Array(columns * bins);
  const acc = new Float64Array(bins);
  const avg = new Float64Array(bins), avgAll = new Float64Array(bins);
  const framePow = new Float64Array(bins);
  let accCount = 0, col = 0, kept = 0;
  const report = opts.onProgress;
  const every = Math.max(1, Math.floor(frames / 100));

  const flush = () => {
    const base = col * bins;
    for (let k = 0; k < bins; k++) out[base + k] = dB(acc[k] / Math.max(1, accCount));
    acc.fill(0); accCount = 0;
  };

  for (let f = 0; f < frames; f++) {
    const start = f * hop;
    framePow.fill(0);
    let ms = 0;
    for (const x of use) {
      for (let i = 0; i < fftSize; i++) {
        const v = x[start + i] || 0;
        ms += v * v;
        re[i] = v * win[i]; im[i] = 0;
      }
      fft(re, im);
      for (let k = 0; k < bins; k++) framePow[k] += (re[k] * re[k] + im[k] * im[k]) * norm;
    }
    const target = Math.min(columns - 1, Math.floor((f * columns) / frames));
    if (target !== col) { flush(); col = target; }
    const loud = dB(ms / (fftSize * use.length)) > gate;
    for (let k = 0; k < bins; k++) {
      const p = framePow[k] / use.length;
      acc[k] += p; avgAll[k] += p;
      if (loud) avg[k] += p;
    }
    if (loud) kept++;
    accCount++;
    if (report && (f % every === 0)) report(f / frames);
  }
  flush();

  const mean = new Float32Array(bins);
  const src = kept ? avg : avgAll, div = kept || frames;
  for (let k = 0; k < bins; k++) mean[k] = dB(src[k] / div);
  const avgPower = new Float64Array(bins);
  for (let k = 0; k < bins; k++) avgPower[k] = src[k] / div;

  return {
    db: out, columns, bins, frames, hop, fftSize, sampleRate,
    duration: length / sampleRate,
    framesKept: kept,
    avgDb: mean, avgPower,
  };
}

/* ------------------------------- Niveaux ---------------------------------- */

/** Crête et RMS (dBFS) par fenêtre de `windowMs`, tous canaux confondus. */
export function levels(channels, sampleRate, windowMs = 100) {
  const length = channels[0]?.length || 0;
  const size = Math.max(1, Math.round((sampleRate * windowMs) / 1000));
  const count = Math.max(1, Math.ceil(length / size));
  const peak = new Float32Array(count), rms = new Float32Array(count);
  for (let w = 0; w < count; w++) {
    const a = w * size, b = Math.min(length, a + size);
    let pk = 0, sq = 0;
    for (const x of channels) {
      for (let i = a; i < b; i++) { const v = x[i]; const av = v < 0 ? -v : v; if (av > pk) pk = av; sq += v * v; }
    }
    const n = Math.max(1, (b - a) * channels.length);
    peak[w] = 20 * Math.log10(pk + 1e-15);
    rms[w] = 10 * Math.log10(sq / n + 1e-30);
  }
  return { peak, rms, windowSeconds: size / sampleRate };
}

/** Crête échantillon (dBFS), échantillons à 0 dBFS ou plus, corrélation L/R. */
export function basics(channels) {
  let pk = 0, clipped = 0;
  for (const x of channels) for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > pk) pk = a; if (a >= 1) clipped++; }
  let correlation = null;
  if (channels.length >= 2) {
    const [l, r] = channels; const n = l.length;
    let sl = 0, sr = 0, sll = 0, srr = 0, slr = 0;
    for (let i = 0; i < n; i++) { const a = l[i], b = r[i]; sl += a; sr += b; sll += a * a; srr += b * b; slr += a * b; }
    const cov = slr / n - (sl / n) * (sr / n);
    const vl = sll / n - (sl / n) ** 2, vr = srr / n - (sr / n) ** 2;
    correlation = vl > 0 && vr > 0 ? cov / Math.sqrt(vl * vr) : null;
  }
  return { samplePeakDb: 20 * Math.log10(pk + 1e-15), samplePeak: pk, clipped, correlation };
}

/* ------------------------------ Sonie BS.1770 ----------------------------- */

/** Coefficients du pré-filtre K (étagère haute puis passe-haut), à toute fréquence. */
export function kWeighting(sampleRate) {
  const make = (G, Q, fc, type) => {
    const A = 10 ** (G / 40), w0 = (2 * Math.PI * fc) / sampleRate;
    const alpha = Math.sin(w0) / (2 * Q), c = Math.cos(w0), sA = Math.sqrt(A);
    let b, a;
    if (type === 'shelf') {
      b = [A * ((A + 1) + (A - 1) * c + 2 * sA * alpha), -2 * A * ((A - 1) + (A + 1) * c), A * ((A + 1) + (A - 1) * c - 2 * sA * alpha)];
      a = [(A + 1) - (A - 1) * c + 2 * sA * alpha, 2 * ((A - 1) - (A + 1) * c), (A + 1) - (A - 1) * c - 2 * sA * alpha];
    } else {
      b = [(1 + c) / 2, -(1 + c), (1 + c) / 2];
      a = [1 + alpha, -2 * c, 1 - alpha];
    }
    return { b: b.map((v) => v / a[0]), a: [1, a[1] / a[0], a[2] / a[0]] };
  };
  return [make(4.0, 1 / Math.SQRT2, 1500, 'shelf'), make(0, 0.5, 38, 'highpass')];
}

const CHANNEL_GAIN = [1, 1, 1, 0, 1.41, 1.41];

/**
 * Sonie intégrée (LUFS), plage de sonie (LU) : blocs de 400 ms au pas de
 * 100 ms, portes absolue −70 LUFS et relative −10 LU ; plage sur blocs de 3 s,
 * porte relative −20 LU, écart entre 10e et 95e centiles.
 */
export function loudness(channels, sampleRate, onProgress) {
  const seg = Math.max(1, Math.round(sampleRate / 10));
  const length = channels[0]?.length || 0;
  const segs = Math.floor(length / seg);
  const [s1, s2] = kWeighting(sampleRate);
  const energy = new Float64Array(segs);      // Σ G·z par segment de 100 ms
  channels.forEach((x, ch) => {
    const g = CHANNEL_GAIN[ch] ?? 1;
    if (!g) return;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, u1 = 0, u2 = 0;
    for (let s = 0; s < segs; s++) {
      let sum = 0;
      for (let i = s * seg, end = i + seg; i < end; i++) {
        const v = x[i];
        const y = s1.b[0] * v + s1.b[1] * x1 + s1.b[2] * x2 - s1.a[1] * y1 - s1.a[2] * y2;
        x2 = x1; x1 = v;
        const u = s2.b[0] * y + s2.b[1] * y1 + s2.b[2] * y2 - s2.a[1] * u1 - s2.a[2] * u2;
        y2 = y1; y1 = y; u2 = u1; u1 = u;
        sum += u * u;
      }
      energy[s] += (g * sum) / seg;
    }
    onProgress?.((ch + 1) / channels.length);
  });

  const blocks = (n) => {
    const out = [];
    for (let s = 0; s + n <= segs; s++) {
      let e = 0; for (let k = 0; k < n; k++) e += energy[s + k];
      out.push(e / n);
    }
    return out;
  };
  const lufs = (e) => -0.691 + 10 * Math.log10(e + 1e-30);

  const momentary = blocks(4);
  let integrated = null;
  const abs = momentary.filter((e) => lufs(e) > -70);
  if (abs.length) {
    const rel = lufs(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
    const kept = abs.filter((e) => lufs(e) > rel);
    if (kept.length) integrated = lufs(kept.reduce((a, b) => a + b, 0) / kept.length);
  }

  let range = null;
  const short = blocks(30).filter((e) => lufs(e) > -70);
  if (short.length) {
    const rel = lufs(short.reduce((a, b) => a + b, 0) / short.length) - 20;
    const vals = short.map(lufs).filter((l) => l > rel).sort((a, b) => a - b);
    if (vals.length) {
      const q = (p) => vals[Math.min(vals.length - 1, Math.max(0, Math.round(p * (vals.length - 1))))];
      range = q(0.95) - q(0.10);
    }
  }
  return { integrated, range };
}

/**
 * Crête vraie (dBTP) par suréchantillonnage ×4 (sinus cardinal fenêtré, 16
 * coefficients par phase). On n'interpole qu'autour des échantillons à moins
 * de 6 dB de la crête échantillon : ailleurs, aucune crête inter-échantillon
 * ne peut la dépasser de façon réaliste, et un fichier d'une heure reste
 * calculable.
 */
export function truePeak(channels, samplePeak) {
  const TAPS = 8, PHASES = 4;
  const kernel = [];
  for (let p = 1; p < PHASES; p++) {
    const frac = p / PHASES, row = [];
    let sum = 0;
    for (let j = -TAPS + 1; j <= TAPS; j++) {
      const t = frac - j;
      const s = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
      const w = 0.5 + 0.5 * Math.cos((Math.PI * t) / TAPS);
      row.push(s * w); sum += s * w;
    }
    kernel.push(row.map((v) => v / sum));
  }
  const thresh = samplePeak * 0.5;
  let best = samplePeak;
  for (const x of channels) {
    const n = x.length;
    for (let i = 0; i < n - 1; i++) {
      const a = x[i], b = x[i + 1];
      if (Math.abs(a) < thresh && Math.abs(b) < thresh) continue;
      for (const row of kernel) {
        let y = 0;
        for (let j = -TAPS + 1, k = 0; j <= TAPS; j++, k++) {
          const idx = i + j;
          if (idx >= 0 && idx < n) y += x[idx] * row[k];
        }
        const ay = Math.abs(y);
        if (ay > best) best = ay;
      }
    }
  }
  return 20 * Math.log10(best + 1e-15);
}

/* --------------------------- Lecture du spectre --------------------------- */

/** Énergie de chaque bande, en dB relatifs à l'énergie totale (comme `mesures.json`). */
export function bandEnergies(avgPower, sampleRate, fftSize, edgesKHz = [0, 1, 4, 8, 12, 16, 20, 24]) {
  const hz = sampleRate / fftSize;
  let total = 0; for (const p of avgPower) total += p;
  const out = [];
  const nyq = sampleRate / 2000;
  for (let i = 0; i + 1 < edgesKHz.length; i++) {
    const lo = edgesKHz[i], hi = edgesKHz[i + 1];
    if (lo >= nyq) break;
    let e = 0;
    for (let k = 0; k < avgPower.length; k++) { const f = k * hz; if (f >= lo * 1000 && f < hi * 1000) e += avgPower[k]; }
    out.push({ lo, hi, db: 10 * Math.log10(e / (total || 1) + 1e-30) });
  }
  return out;
}

const smooth = (v, r) => {
  const out = new Float64Array(v.length);
  for (let i = 0; i < v.length; i++) {
    let s = 0, n = 0;
    for (let k = Math.max(0, i - r); k <= Math.min(v.length - 1, i + r); k++) { s += v[k]; n++; }
    out[i] = s / n;
  }
  return out;
};

/**
 * Coupures franches du spectre moyen : un passe-bas d'encodeur (MP3, AAC,
 * Opus) laisse une marche de plusieurs dizaines de dB sur quelques centaines
 * de hertz, qu'un mixage naturel ne produit pas. On cherche les chutes d'au
 * moins `minDrop` dB entre les 400 Hz qui précèdent et ceux qui suivent.
 */
export function detectCutoffs(avgDb, sampleRate, fftSize, { minDrop = 15, minHz = 2000, max = 3 } = {}) {
  const hz = sampleRate / fftSize;
  const k = Math.max(2, Math.round(400 / hz));
  const v = smooth(Array.from(avgDb, (x) => Math.max(-140, x)), 1);
  const drop = new Float64Array(v.length);
  for (let i = k; i < v.length - k; i++) {
    let before = 0, after = 0;
    for (let j = 1; j <= k; j++) { before += v[i - j]; after += v[i + j]; }
    drop[i] = (before - after) / k;
  }
  const found = [];
  for (let i = k; i < v.length - k; i++) {
    if (i * hz < minHz || drop[i] < minDrop) continue;
    let top = true;
    for (let j = i - k; j <= i + k; j++) if (drop[j] > drop[i] || (drop[j] === drop[i] && j < i)) { top = false; break; }
    if (top) found.push({ hz: i * hz, dropDb: drop[i] });
  }
  return found.sort((a, b) => b.dropDb - a.dropDb).slice(0, max).sort((a, b) => a.hz - b.hz);
}

/**
 * Raies dominantes du spectre moyen : maxima locaux qui dépassent de
 * `minProminence` dB la médiane de leur voisinage, entre `fmin` et `fmax`,
 * fréquence affinée par interpolation parabolique.
 */
export function findPeaks(avgDb, sampleRate, fftSize, { fmin = 30, fmax = 8000, minProminence = 8, max = 6 } = {}) {
  const hz = sampleRate / fftSize;
  const r = Math.max(4, Math.round(120 / hz));
  const out = [];
  const lo = Math.max(2, Math.ceil(fmin / hz)), hi = Math.min(avgDb.length - 3, Math.floor(fmax / hz));
  for (let i = lo; i <= hi; i++) {
    const y = avgDb[i];
    if (!(y > avgDb[i - 1] && y >= avgDb[i + 1] && y > avgDb[i - 2] && y >= avgDb[i + 2])) continue;
    const near = [];
    for (let j = Math.max(0, i - r); j <= Math.min(avgDb.length - 1, i + r); j++) near.push(avgDb[j]);
    near.sort((a, b) => a - b);
    const prominence = y - near[near.length >> 1];
    if (prominence < minProminence) continue;
    const a = avgDb[i - 1], c = avgDb[i + 1], den = a - 2 * y + c;
    const delta = den ? 0.5 * (a - c) / den : 0;
    out.push({ hz: (i + delta) * hz, db: y - 0.25 * (a - c) * delta, prominence });
  }
  return out.sort((a, b) => b.db - a.db).slice(0, max).sort((a, b) => a.hz - b.hz);
}

/** Note la plus proche d'une fréquence (La 4 = 440 Hz) : indice MIDI et écart en cents. */
export function nearestNote(hz) {
  if (!(hz > 0)) return null;
  const m = 69 + 12 * Math.log2(hz / 440);
  const midi = Math.round(m);
  return { midi, cents: Math.round((m - midi) * 100), pitch: ((midi % 12) + 12) % 12, octave: Math.floor(midi / 12) - 1 };
}

/* ------------------------------- Axes et image ---------------------------- */

/** Graduations « rondes » (1, 2, 5 × 10ⁿ) entre `min` et `max`. */
export function niceTicks(min, max, count = 6) {
  if (!(max > min)) return [min];
  const raw = (max - min) / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || 10 * mag;
  const out = [];
  for (let v = Math.ceil(min / step - 1e-9) * step; v <= max + step * 1e-9; v += step) out.push(Math.round(v / step) * step);
  return out.map((v) => (Math.abs(v) < step * 1e-9 ? 0 : v));
}

/** Graduations d'un axe logarithmique de fréquences, en hertz. */
export function logTicks(fmin, fmax) {
  const out = [];
  for (let d = 10 ** Math.floor(Math.log10(fmin)); d <= fmax; d *= 10) {
    for (const m of [1, 2, 5]) { const v = m * d; if (v >= fmin && v <= fmax) out.push(v); }
  }
  return out;
}

/** Position relative (0 en bas, 1 en haut) d'une fréquence sur l'axe choisi. */
export function freqToUnit(f, fmin, fmax, scale) {
  if (scale === 'log') return (Math.log(Math.max(f, fmin)) - Math.log(fmin)) / (Math.log(fmax) - Math.log(fmin));
  return (f - fmin) / (fmax - fmin);
}
export function unitToFreq(u, fmin, fmax, scale) {
  if (scale === 'log') return Math.exp(Math.log(fmin) + u * (Math.log(fmax) - Math.log(fmin)));
  return fmin + u * (fmax - fmin);
}

/** Les 256 couleurs de la palette « magma » de matplotlib, en RVB. */
const MAGMA_FULL = [
  '00000401000501010601010802010902020b02020d03030f03031204041405041606051806051a07061c08071e090720',
  '0a08220b09240c09260d0a290e0b2b100b2d110c2f120d31130d34140e36150e38160f3b180f3d19103f1a10421c1044',
  '1d11471e114920114b21114e22115024125325125527125829115a2a115c2c115f2d11612f1163311165331067341069',
  '36106b38106c390f6e3b0f703d0f713f0f72400f74420f75440f764510774710784910784a10794c117a4e117b4f127b',
  '51127c52137c54137d56147d57157e59157e5a167e5c167f5d177f5f187f601880621980641a80651a80671b80681c81',
  '6a1c816b1d816d1d816e1e81701f81721f817320817521817621817822817922827b23827c23827e2482802582812581',
  '8326818426818627818827818928818b29818c29818e2a81902a81912b81932b80942c80962c80982d80992d809b2e7f',
  '9c2e7f9e2f7fa02f7fa1307ea3307ea5317ea6317da8327daa337dab337cad347cae347bb0357bb2357bb3367ab5367a',
  'b73779b83779ba3878bc3978bd3977bf3a77c03a76c23b75c43c75c53c74c73d73c83e73ca3e72cc3f71cd4071cf4070',
  'd0416fd2426fd3436ed5446dd6456cd8456cd9466bdb476adc4869de4968df4a68e04c67e24d66e34e65e44f64e55064',
  'e75263e85362e95462ea5661eb5760ec5860ed5a5fee5b5eef5d5ef05f5ef1605df2625df2645cf3655cf4675cf4695c',
  'f56b5cf66c5cf66e5cf7705cf7725cf8745cf8765cf9785df9795df97b5dfa7d5efa7f5efa815ffb835ffb8560fb8761',
  'fc8961fc8a62fc8c63fc8e64fc9065fd9266fd9467fd9668fd9869fd9a6afd9b6bfe9d6cfe9f6dfea16efea36ffea571',
  'fea772fea973feaa74feac76feae77feb078feb27afeb47bfeb67cfeb77efeb97ffebb81febd82febf84fec185fec287',
  'fec488fec68afec88cfeca8dfecc8ffecd90fecf92fed194fed395fed597fed799fed89afdda9cfddc9efddea0fde0a1',
  'fde2a3fde3a5fde5a7fde7a9fde9aafdebacfcecaefceeb0fcf0b2fcf2b4fcf4b6fcf6b8fcf7b9fcf9bbfcfbbdfcfdbf',
].join('');
export const MAGMA = (() => {
  const hex = MAGMA_FULL;
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256 * 3; i++) lut[i] = parseInt(hex.substr(i * 2, 2), 16);
  return lut;
})();

/**
 * Image RVBA du spectrogramme : `columns` × `rows`, la ligne 0 en haut (fréquence
 * la plus haute). Chaque ligne prend le maximum des bins qu'elle couvre, pour
 * qu'une raie fine reste visible quand l'image est plus basse que le spectre.
 */
export function renderImage(spec, { rows, fmin = 0, fmax, scale = 'linear', dbMin = -100, dbMax = -10, lut = MAGMA }) {
  const { db, columns, bins, sampleRate, fftSize } = spec;
  const hz = sampleRate / fftSize;
  fmax = fmax || sampleRate / 2;
  const lo = new Int32Array(rows), hi = new Int32Array(rows);
  for (let r = 0; r < rows; r++) {
    const fTop = unitToFreq(1 - r / rows, fmin, fmax, scale);
    const fBot = unitToFreq(1 - (r + 1) / rows, fmin, fmax, scale);
    // La borne haute appartient à la ligne du dessus, sauf pour la première.
    const a = Math.min(bins - 1, Math.max(0, Math.round(fBot / hz)));
    const b = Math.min(bins - 1, Math.round(fTop / hz) - (r === 0 ? 0 : 1));
    lo[r] = a; hi[r] = Math.max(a, b);
  }
  const span = dbMax - dbMin || 1;
  const px = new Uint8ClampedArray(columns * rows * 4);
  for (let c = 0; c < columns; c++) {
    const base = c * bins;
    for (let r = 0; r < rows; r++) {
      let v = -Infinity;
      for (let k = lo[r]; k <= hi[r]; k++) { const x = db[base + k]; if (x > v) v = x; }
      const idx = Math.max(0, Math.min(255, Math.round(((v - dbMin) / span) * 255)));
      const o = (r * columns + c) * 4;
      px[o] = lut[idx * 3]; px[o + 1] = lut[idx * 3 + 1]; px[o + 2] = lut[idx * 3 + 2]; px[o + 3] = 255;
    }
  }
  return px;
}

/** Bornes de couleur automatiques : du 5e centile au maximum, arrondies à 5 dB. */
export function autoRange(db) {
  const step = Math.max(1, Math.floor(db.length / 200000));
  const sample = [];
  for (let i = 0; i < db.length; i += step) if (Number.isFinite(db[i])) sample.push(db[i]);
  if (!sample.length) return { min: -100, max: -10 };
  sample.sort((a, b) => a - b);
  const max = Math.ceil(sample[sample.length - 1] / 5) * 5;
  const min = Math.max(max - 140, Math.floor(sample[Math.floor(sample.length * 0.05)] / 5) * 5);
  return { min: Math.min(min, max - 20), max };
}

/** Lignes repères saisies en kHz (« 16, 20 »), bornées à la fréquence de Nyquist. */
export function parseMarkers(text, nyquistHz) {
  const out = [];
  for (const part of String(text ?? '').split(/[;\s]+|,(?!\d)/)) {
    const v = Number(part.replace(',', '.'));
    if (part && Number.isFinite(v) && v > 0 && v * 1000 < nyquistHz && out.length < 12) out.push(v * 1000);
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

/* -------------------- Fréquence d'échantillonnage native ------------------- */

/**
 * Lit la fréquence d'échantillonnage dans l'en-tête du fichier. Le navigateur
 * rééchantillonne tout ce qu'il décode à la fréquence du contexte audio : sans
 * elle, un fichier à 96 kHz perdrait tout ce qui dépasse 24 kHz, et un MP3 à
 * 44,1 kHz montrerait une fausse coupure à 22 kHz.
 * `head` est le début du fichier, `tail` éventuellement sa fin (MP4 dont
 * l'atome `moov` est en queue). Renvoie { format, sampleRate } ou null.
 */
export function sniffSampleRate(head, tail = null) {
  const b = head instanceof Uint8Array ? head : new Uint8Array(head);
  const str = (o, n, buf = b) => String.fromCharCode(...buf.subarray(o, o + n));
  const u32le = (o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const u32be = (o, buf = b) => ((buf[o] << 24) | (buf[o + 1] << 16) | (buf[o + 2] << 8) | buf[o + 3]) >>> 0;
  if (b.length < 12) return null;

  if ((str(0, 4) === 'RIFF' || str(0, 4) === 'RF64') && str(8, 4) === 'WAVE') {
    let o = 12;
    while (o + 8 <= b.length) {
      const id = str(o, 4), size = u32le(o + 4);
      if (id === 'fmt ') return o + 16 <= b.length ? { format: 'wav', sampleRate: u32le(o + 12) } : null;
      o += 8 + size + (size & 1);
    }
    return null;
  }
  if (str(0, 4) === 'FORM' && (str(8, 4) === 'AIFF' || str(8, 4) === 'AIFC')) {
    let o = 12;
    while (o + 8 <= b.length) {
      const id = str(o, 4), size = u32be(o + 4);
      if (id === 'COMM' && o + 26 <= b.length) {
        const e = o + 16, exp = ((b[e] & 0x7f) << 8 | b[e + 1]) - 16383;
        const mant = u32be(e + 2) + u32be(e + 6) / 2 ** 32;
        return { format: 'aiff', sampleRate: Math.round(mant * 2 ** (exp - 31)) };
      }
      o += 8 + size + (size & 1);
    }
    return null;
  }
  if (str(0, 4) === 'fLaC' && b.length >= 21) {
    return { format: 'flac', sampleRate: (b[18] << 12) | (b[19] << 4) | (b[20] >> 4) };
  }
  if (str(0, 4) === 'OggS' && b.length >= 28) {
    const p = 27 + b[26];
    if (str(p, 8) === 'OpusHead') return { format: 'opus', sampleRate: 48000 };
    if (b[p] === 1 && str(p + 1, 6) === 'vorbis') return { format: 'vorbis', sampleRate: u32le(p + 12) };
    if (str(p + 1, 4) === 'FLAC' && str(p + 9, 4) === 'fLaC') {
      const s = p + 13 + 4 + 10;
      return { format: 'flac', sampleRate: (b[s] << 12) | (b[s + 1] << 4) | (b[s + 2] >> 4) };
    }
    return null;
  }
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    // Matroska / WebM : on ne lit que le cas courant, Opus (toujours décodé à 48 kHz).
    return str(0, b.length).includes('A_OPUS') ? { format: 'opus', sampleRate: 48000 } : null;
  }
  if (str(4, 4) === 'ftyp') {
    for (const buf of [b, tail ? new Uint8Array(tail) : null]) {
      if (!buf) continue;
      for (const type of ['mp4a', 'alac', 'fLaC', 'Opus']) {
        const at = indexOf(buf, type);
        if (at >= 4 && at + 30 <= buf.length) {
          let sr = (buf[at + 28] << 8) | buf[at + 29];
          if (type === 'Opus') sr = 48000;
          // AAC HE annonce souvent la moitié de la fréquence de sortie (SBR implicite).
          if (type === 'mp4a' && sr && sr <= 24000) sr *= 2;
          if (sr) return { format: type === 'mp4a' ? 'aac' : type.toLowerCase(), sampleRate: sr };
        }
      }
    }
    return null;
  }
  // MP3 : on saute un éventuel ID3v2, puis on lit le premier en-tête de trame.
  let o = 0;
  if (str(0, 3) === 'ID3' && b.length >= 10) o = 10 + ((b[6] & 0x7f) << 21 | (b[7] & 0x7f) << 14 | (b[8] & 0x7f) << 7 | (b[9] & 0x7f));
  for (let i = o; i + 4 <= b.length && i < o + 65536; i++) {
    if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) continue;
    const ver = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3, sri = (b[i + 2] >> 2) & 3, bri = b[i + 2] >> 4;
    if (ver === 1 || layer === 0 || sri === 3 || bri === 15) continue;
    const base = [44100, 48000, 32000][sri];
    const sr = ver === 3 ? base : ver === 2 ? base / 2 : base / 4;
    return { format: 'mp3', sampleRate: sr };
  }
  return null;
}

function indexOf(buf, ascii) {
  const c = [...ascii].map((ch) => ch.charCodeAt(0));
  outer: for (let i = 0; i + c.length <= buf.length; i++) {
    for (let j = 0; j < c.length; j++) if (buf[i + j] !== c[j]) continue outer;
    return i;
  }
  return -1;
}

/* ------------------------------ Analyse entière ---------------------------- */

/**
 * Tout ce que l'outil affiche, à partir des canaux décodés. `onProgress(phase,
 * ratio)` est appelé régulièrement ; le worker le relaie à l'interface.
 */
export function analyse(channels, sampleRate, opts = {}, onProgress = () => {}) {
  const fftSize = LIMITS.fftSizes.includes(opts.fftSize) ? opts.fftSize : 2048;
  const spec = stft(channels, sampleRate, { fftSize, channel: opts.channel, onProgress: (r) => onProgress('spectrum', r) });
  const lv = levels(channels, sampleRate, 100);
  const base = basics(channels);
  onProgress('loudness', 0);
  const loud = loudness(channels, sampleRate, (r) => onProgress('loudness', r));
  onProgress('truepeak', 0);
  const tp = truePeak(channels, base.samplePeak);
  return {
    spec,
    levels: lv,
    measures: {
      samplePeakDb: base.samplePeakDb,
      truePeakDb: tp,
      clipped: base.clipped,
      correlation: base.correlation,
      integratedLufs: loud.integrated,
      loudnessRange: loud.range,
      bands: bandEnergies(spec.avgPower, sampleRate, fftSize),
      cutoffs: detectCutoffs(spec.avgDb, sampleRate, fftSize),
      peaks: findPeaks(spec.avgDb, sampleRate, fftSize),
    },
  };
}

/* ------------------------------ Analyse gardée ----------------------------- */

/** Version du format gardé dans IndexedDB : un changement de forme l'incrémente. */
export const SAVED_VERSION = 1;

/**
 * Relit l'analyse gardée par l'outil (IndexedDB, donc une valeur qui peut venir
 * d'une version précédente ou avoir été altérée). Renvoie `{ file, result,
 * channel, audio }` si la forme est celle attendue et cohérente, sinon `null` :
 * une analyse douteuse ne s'affiche pas, l'outil repart vide. `audio` vaut le
 * fichier d'origine, ou `null` s'il n'a pas pu être gardé.
 */
export function savedAnalysis(value) {
  if (!value || typeof value !== 'object' || value.v !== SAVED_VERSION) return null;
  const { file, result } = value;
  if (!file || typeof file !== 'object' || !result || typeof result !== 'object') return null;
  const num = (x) => typeof x === 'number' && Number.isFinite(x);
  if (typeof file.name !== 'string' || !num(file.size) || !num(file.sampleRate) || !(file.sampleRate > 0)
    || !Number.isInteger(file.channels) || file.channels < 1 || !num(file.duration) || !(file.duration > 0)) return null;
  const { spec, levels: lv, measures: m } = result;
  if (!spec || !lv || !m) return null;
  if (!(spec.db instanceof Float32Array) || !(spec.avgDb instanceof Float32Array)) return null;
  if (!Number.isInteger(spec.columns) || !Number.isInteger(spec.bins) || spec.columns < 1 || spec.bins < 2) return null;
  if (spec.db.length !== spec.columns * spec.bins || spec.avgDb.length !== spec.bins) return null;
  if (!LIMITS.fftSizes.includes(spec.fftSize) || !num(spec.sampleRate) || !num(spec.duration)) return null;
  if (!(lv.peak instanceof Float32Array) || !(lv.rms instanceof Float32Array) || !num(lv.windowSeconds)) return null;
  if (!Array.isArray(m.bands) || !Array.isArray(m.cutoffs) || !Array.isArray(m.peaks)) return null;
  const channel = ['mix', 'left', 'right'].includes(value.channel) ? value.channel : 'mix';
  const audio = typeof Blob !== 'undefined' && value.audio instanceof Blob ? value.audio : null;
  return { file, result, channel, audio };
}
