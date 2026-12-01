/* Pure helpers for the audio trimmer: timecodes to the millisecond, sample
   ranges, waveform peaks and WAV encoding.

   Nothing here touches the DOM or the Web Audio API: the browser decodes the
   file, these functions do the arithmetic — which is what the tests cover. */

/** Upper bound of a timecode: 24 h, well past anything a browser will decode. */
export const MAX_MS = 24 * 3600 * 1000;

const round = (ms) => (Number.isFinite(ms) && ms >= 0 && ms <= MAX_MS ? Math.round(ms) : null);

/**
 * Reads a timecode into milliseconds.
 * Accepted: `12.345` (seconds), `1500ms`, `MM:SS.mmm`, `HH:MM:SS.mmm`.
 * A comma is accepted as decimal separator. Returns null when unreadable.
 */
export function parseTimecode(input) {
  const raw = String(input ?? '').trim().replace(',', '.');
  if (!raw) return null;

  const ms = /^(\d+(?:\.\d+)?)\s*ms$/i.exec(raw);
  if (ms) return round(Number(ms[1]));

  const sec = /^(\d+(?:\.\d+)?)\s*s?$/i.exec(raw);
  if (sec) return round(Number(sec[1]) * 1000);

  const parts = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(raw);
  if (!parts) return null;
  const [, hh, mm, ss] = parts;
  if (Number(mm) > 59 || Number(ss) >= 60) return null;
  return round(((Number(hh || 0) * 60 + Number(mm)) * 60 + Number(ss)) * 1000);
}

/** Milliseconds to `HH:MM:SS.mmm` — always three decimals, the point of the tool. */
export function formatTimecode(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0));
  const h = Math.floor(total / 3600000);
  const m = Math.floor((total % 3600000) / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const milli = total % 1000;
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(milli, 3)}`;
}

/** A duration, in seconds and milliseconds: `62.500 s`. */
export function formatDuration(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0));
  return `${(total / 1000).toFixed(3)} s`;
}

/**
 * Keeps a selection inside the file and at least one millisecond long.
 * `moved` says which handle the caller just touched, so the other one gives way.
 */
export function clampSelection({ start, end, duration, moved = 'start' }) {
  const dur = Math.max(1, Math.round(Number(duration) || 0));
  let a = Math.min(Math.max(Math.round(Number(start) || 0), 0), dur);
  let b = Math.min(Math.max(Math.round(Number(end) || 0), 0), dur);
  if (b - a < 1) {
    if (moved === 'start') { b = Math.min(dur, a + 1); a = Math.min(a, b - 1); }
    else { a = Math.max(0, b - 1); b = Math.max(b, a + 1); }
  }
  return { start: a, end: b };
}

/** Sample window for a millisecond range: rounded, never out of the buffer. */
export function sampleRange(startMs, endMs, sampleRate, totalFrames) {
  const rate = Number(sampleRate) || 0;
  const total = Number.isFinite(totalFrames) ? Math.max(0, Math.floor(totalFrames)) : Infinity;
  const from = Math.min(Math.max(0, Math.round((Number(startMs) || 0) * rate / 1000)), total);
  const to = Math.min(Math.max(from, Math.round((Number(endMs) || 0) * rate / 1000)), total);
  return { from, to, frames: to - from };
}

/**
 * Min/max pair per column, for drawing a waveform.
 * Returns a Float32Array of `buckets * 2` values: min, max, min, max…
 */
export function peaks(channel, buckets) {
  const n = Math.max(1, Math.floor(buckets));
  const out = new Float32Array(n * 2);
  const len = channel?.length || 0;
  if (!len) return out;
  for (let i = 0; i < n; i++) {
    const from = Math.floor((i * len) / n);
    const to = Math.max(from + 1, Math.floor(((i + 1) * len) / n));
    let min = 1, max = -1;
    for (let j = from; j < to && j < len; j++) {
      const v = channel[j];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    out[i * 2] = min > max ? 0 : min;
    out[i * 2 + 1] = min > max ? 0 : max;
  }
  return out;
}

/**
 * RIFF/WAVE container around raw PCM.
 * `channels` is an array of Float32Array of the same length, in [-1, 1].
 * 16-bit integer by default; `float: true` keeps 32-bit floats (no quantisation).
 */
export function encodeWav(channels, sampleRate, { float = false } = {}) {
  const chans = Array.isArray(channels) ? channels : [channels];
  if (!chans.length) throw new Error('encodeWav: no channel');
  const frames = chans[0].length;
  for (const c of chans) if (c.length !== frames) throw new Error('encodeWav: channels of different lengths');

  const bytesPerSample = float ? 4 : 2;
  const blockAlign = chans.length * bytesPerSample;
  const dataSize = frames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const ascii = (offset, text) => { for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i)); };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);                       // PCM header length
  view.setUint16(20, float ? 3 : 1, true);            // 3 = IEEE float, 1 = integer
  view.setUint16(22, chans.length, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bytesPerSample * 8, true);
  ascii(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < frames; i++) {
    for (const c of chans) {
      const v = Math.max(-1, Math.min(1, c[i] || 0));
      if (float) { view.setFloat32(offset, v, true); offset += 4; }
      else { view.setInt16(offset, Math.round(v < 0 ? v * 0x8000 : v * 0x7fff), true); offset += 2; }
    }
  }
  return new Uint8Array(buffer);
}

/** `Ma bande-son.mp3` + [1200, 4500] → `ma-bande-son-1.200-4.500.wav`. */
export function extractName(filename, startMs, endMs, ext = 'wav') {
  const base = String(filename || '').replace(/\.[^.]+$/, '').normalize('NFKD')
    .replace(/[^\w-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60).toLowerCase() || 'audio';
  const stamp = (ms) => (Math.max(0, Math.round(Number(ms) || 0)) / 1000).toFixed(3);
  return `${base}-${stamp(startMs)}-${stamp(endMs)}.${ext}`;
}
