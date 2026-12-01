/* Pure logic for the audio extractor: which formats exist, how a selection is
   normalised, and — the heart of it — how an ffmpeg command line is built.

   Nothing here touches the DOM, ffmpeg.wasm or the Web Audio API. The point is
   that the argument list handed to the engine is *computed*, never concatenated
   from a string somebody typed: a file name, a label or a timecode can never
   introduce an option. Every value crossing this boundary is typed, validated
   and re-emitted from our own vocabulary — see `buildArgs` below.

   The tests in `test/audio-extract.test.js` cover this file. */

/** Upper bound of a timecode: 24 h, well past anything a browser will decode. */
export const MAX_MS = 24 * 3600 * 1000;

/** A cut shorter than this is not a cut, it is a click. */
export const MIN_SEGMENT_MS = 10;

/** Beyond this, the browser is being asked to encode for an afternoon. */
export const MAX_SEGMENTS = 64;

/** Longest text accepted by `parseSegments`: hostile input stops here. */
export const MAX_SEGMENT_TEXT = 20000;

/** A fade longer than a minute is not a fade. */
export const MAX_FADE_MS = 60000;

/** Sample rates offered; 0 means "keep the source rate". */
export const SAMPLE_RATES = [0, 8000, 16000, 22050, 24000, 32000, 44100, 48000];

/**
 * The four output formats of the tool, each pinned to one encoder and one
 * muxer. `buildArgs` only ever emits values taken from this table, which is
 * what keeps a user-supplied label from becoming an ffmpeg option.
 */
export const FORMATS = {
  mp3: {
    codec: 'libmp3lame', muxer: 'mp3', ext: 'mp3', mime: 'audio/mpeg',
    bitrates: [96, 128, 160, 192, 256, 320], defaultBitrate: 192,
  },
  aac: {
    codec: 'aac', muxer: 'mp4', ext: 'm4a', mime: 'audio/mp4',
    bitrates: [64, 96, 128, 160, 192, 256], defaultBitrate: 160,
  },
  opus: {
    codec: 'libopus', muxer: 'ogg', ext: 'opus', mime: 'audio/ogg',
    bitrates: [32, 48, 64, 96, 128, 192], defaultBitrate: 96,
  },
  wav: {
    codec: 'pcm_s16le', muxer: 'wav', ext: 'wav', mime: 'audio/wav',
    bitrates: [], defaultBitrate: null,
  },
};

export const FORMAT_IDS = Object.keys(FORMATS);

/** `Object.hasOwn`, so that `__proto__` or `constructor` never select a format. */
const own = (obj, key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(obj, key);

/** The format table entry, or null. Never walks the prototype chain. */
export function formatSpec(id) {
  return own(FORMATS, id) ? FORMATS[id] : null;
}

/** A known format id, falling back to MP3 rather than throwing on a stale setting. */
export const normalizeFormat = (id) => (own(FORMATS, id) ? id : 'mp3');

/**
 * Snaps a bitrate to one the format actually offers.
 * Returns null for a lossless format, which has no bitrate at all.
 */
export function normalizeBitrate(format, kbps) {
  const spec = formatSpec(normalizeFormat(format));
  if (!spec.bitrates.length) return null;
  const want = Number(kbps);
  if (!Number.isFinite(want)) return spec.defaultBitrate;
  let best = spec.bitrates[0];
  for (const b of spec.bitrates) if (Math.abs(b - want) < Math.abs(best - want)) best = b;
  return best;
}

/** One of `SAMPLE_RATES`, or 0 ("keep the source rate"). */
export const normalizeSampleRate = (hz) => (SAMPLE_RATES.includes(Number(hz)) ? Number(hz) : 0);

/** 0 keeps the source layout, 1 downmixes to mono, 2 to stereo. */
export const normalizeChannels = (n) => ([0, 1, 2].includes(Number(n)) ? Number(n) : 0);

/* --------------------------- names and integers --------------------------- */

/**
 * A file name usable inside ffmpeg's in-memory filesystem.
 * Refuses anything that could be read as an option (`-…`), a path traversal
 * (`..`, `/`) or an empty name. Throws, because a bad name here is a bug in the
 * caller, not a user mistake to display.
 */
export function assertIoName(name, what = 'file') {
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) || name.includes('..')) {
    throw new Error(`audio-extract: invalid ${what} name`);
  }
  return name;
}

const intMs = (value, { min = 0, max = MAX_MS } = {}) => {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, n));
};

/** Milliseconds as ffmpeg seconds: always the same shape, never a locale comma. */
export const secs = (ms) => (Math.max(0, Math.round(Number(ms) || 0)) / 1000).toFixed(3);

/* ------------------------------- timecodes -------------------------------- */

/**
 * Reads a timecode into milliseconds.
 * Accepted: `12.345` (seconds), `1500ms`, `MM:SS.mmm`, `HH:MM:SS.mmm`.
 * A comma is accepted as decimal separator. Returns null when unreadable.
 */
export function parseTimecode(input) {
  const raw = String(input ?? '').trim().replace(',', '.');
  if (!raw || raw.length > 32) return null;
  const round = (ms) => (Number.isFinite(ms) && ms >= 0 && ms <= MAX_MS ? Math.round(ms) : null);

  const ms = /^(\d{1,12}(?:\.\d{1,6})?)\s*ms$/i.exec(raw);
  if (ms) return round(Number(ms[1]));

  const sec = /^(\d{1,9}(?:\.\d{1,6})?)\s*s?$/i.exec(raw);
  if (sec) return round(Number(sec[1]) * 1000);

  const parts = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2}(?:\.\d{1,6})?)$/.exec(raw);
  if (!parts) return null;
  const [, hh, mm, ss] = parts;
  if (Number(mm) > 59 || Number(ss) >= 60) return null;
  return round(((Number(hh || 0) * 60 + Number(mm)) * 60 + Number(ss)) * 1000);
}

/** Milliseconds to `HH:MM:SS.mmm` — always three decimals. */
export function formatTimecode(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0));
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(Math.floor(total / 3600000))}:${pad(Math.floor((total % 3600000) / 60000))}`
    + `:${pad(Math.floor((total % 60000) / 1000))}.${pad(total % 1000, 3)}`;
}

/* ------------------------------- segments --------------------------------- */

/**
 * Clamps one segment inside `[0, duration]` and keeps it at least
 * `MIN_SEGMENT_MS` long. Returns null when there is no room left.
 */
export function clampSegment(seg, duration) {
  const dur = intMs(duration, { min: 0 });
  if (!dur || dur < MIN_SEGMENT_MS) return null;
  let start = intMs(seg?.start, { max: dur });
  let end = intMs(seg?.end, { max: dur });
  if (start === null || end === null) return null;
  if (end < start) [start, end] = [end, start];
  if (end - start < MIN_SEGMENT_MS) {
    end = Math.min(dur, start + MIN_SEGMENT_MS);
    start = Math.max(0, end - MIN_SEGMENT_MS);
  }
  return end - start >= MIN_SEGMENT_MS ? { start, end } : null;
}

/**
 * A whole selection, made presentable: each segment clamped, the empty ones
 * dropped, the list sorted and capped at `MAX_SEGMENTS`. Never mutates its
 * argument, never returns objects carrying anything but `start` and `end`.
 */
export function normalizeSegments(list, duration) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const seg of list.slice(0, MAX_SEGMENTS * 4)) {
    const clamped = clampSegment(seg, duration);
    if (clamped) out.push(clamped);
    if (out.length >= MAX_SEGMENTS) break;
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * Reads a list of bounds typed by hand — one segment per line, the two bounds
 * separated by `-`, `–`, `→`, `,`, `;` or whitespace.
 *
 * Hostile input is the norm here, so everything is bounded: the text length,
 * the number of lines and the number of segments kept. Unreadable lines are
 * reported rather than thrown, since the field is edited as it is typed.
 */
export function parseSegments(text, duration) {
  const raw = String(text ?? '');
  const segments = [];
  const errors = [];
  if (raw.length > MAX_SEGMENT_TEXT) return { segments, errors: [{ line: 1, text: 'too-long' }], truncated: true };

  const lines = raw.split(/\r?\n/, MAX_SEGMENTS * 4 + 1);
  let truncated = lines.length > MAX_SEGMENTS * 4;
  for (let i = 0; i < lines.length && segments.length < MAX_SEGMENTS; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const halves = line.split(/\s*(?:-{1,2}|–|—|→|,|;|\s)\s*/).filter(Boolean);
    if (halves.length !== 2) { errors.push({ line: i + 1, text: line.slice(0, 80) }); continue; }
    const start = parseTimecode(halves[0]);
    const end = parseTimecode(halves[1]);
    if (start === null || end === null) { errors.push({ line: i + 1, text: line.slice(0, 80) }); continue; }
    const seg = clampSegment({ start, end }, duration);
    if (seg) segments.push(seg); else errors.push({ line: i + 1, text: line.slice(0, 80) });
  }
  if (segments.length >= MAX_SEGMENTS) truncated = true;
  return { segments: normalizeSegments(segments, duration), errors, truncated };
}

/** The segments written back as text, the shape `parseSegments` reads. */
export const segmentsToText = (segments) => (Array.isArray(segments) ? segments : [])
  .map((s) => `${formatTimecode(s.start)} - ${formatTimecode(s.end)}`).join('\n');

/* -------------------------------- filters --------------------------------- */

/**
 * The `-af` chain, as a single string built only from numbers we computed.
 * Order matters: loudness normalisation is a gain over the whole segment, so it
 * comes first and the fades are applied to the normalised signal — the other
 * way round, the normaliser would partly undo the fades.
 * Returns '' when there is nothing to do.
 */
export function buildFilters({ fadeIn = 0, fadeOut = 0, normalize = false, durationMs = 0 } = {}) {
  // `durationMs === 0` means "unknown length": a fade-in still makes sense
  // there, a fade-out cannot be placed and is dropped.
  const room = intMs(durationMs, { min: 0 }) || 0;
  let inMs = intMs(fadeIn, { max: MAX_FADE_MS }) || 0;
  let outMs = room > 0 ? (intMs(fadeOut, { max: MAX_FADE_MS }) || 0) : 0;
  if (room > 0) {
    inMs = Math.min(inMs, room);
    outMs = Math.min(outMs, room);
    // Two fades may not overlap: shorten them proportionally rather than let
    // ffmpeg produce a segment that dips to silence in the middle.
    if (inMs + outMs > room) {
      const scale = room / (inMs + outMs);
      inMs = Math.floor(inMs * scale);
      outMs = Math.floor(outMs * scale);
    }
  }

  const chain = [];
  if (normalize === true) chain.push('loudnorm=I=-16:TP=-1.5:LRA=11');
  if (inMs > 0) chain.push(`afade=t=in:st=0:d=${secs(inMs)}`);
  if (outMs > 0 && room > 0) chain.push(`afade=t=out:st=${secs(room - outMs)}:d=${secs(outMs)}`);
  return chain.join(',');
}

/* ------------------------------ the arguments ----------------------------- */

/** `ffmpeg -i input` alone: fails on purpose, but prints the metadata. */
export function buildProbeArgs(input = 'input') {
  return ['-i', assertIoName(input, 'input')];
}

/**
 * The command line that turns the file already written to ffmpeg's in-memory
 * filesystem into one mono/stereo preview WAV, cheap enough to decode and draw
 * as a waveform whatever the source weighs.
 */
export function buildPreviewArgs({ input = 'input', output = 'preview.wav', rate = 8000 } = {}) {
  assertIoName(input, 'input');
  assertIoName(output, 'output');
  const hz = SAMPLE_RATES.includes(Number(rate)) && Number(rate) > 0 ? Number(rate) : 8000;
  return ['-i', input, '-vn', '-map', '0:a:0', '-ac', '1', '-ar', String(hz), '-c:a', 'pcm_s16le', '-f', 'wav', output];
}

/**
 * The export command line for one segment — the function the spec asks to be
 * pure and tested.
 *
 * Every element of the returned array comes either from a literal here or from
 * a number we rounded ourselves: no caller-supplied string is ever interpolated
 * into an argument. The two names are checked by `assertIoName`, so a file
 * called `-y` or `../../etc/passwd` throws instead of becoming an option.
 */
export function buildArgs({
  input = 'input',
  output,
  format = 'mp3',
  bitrate,
  start = 0,
  end = null,
  fadeIn = 0,
  fadeOut = 0,
  normalize = false,
  sampleRate = 0,
  channels = 0,
  threads = 0,
} = {}) {
  assertIoName(input, 'input');
  assertIoName(output, 'output');

  const id = normalizeFormat(format);
  const spec = FORMATS[id];

  const from = intMs(start) ?? 0;
  const to = end === null || end === undefined ? null : intMs(end);
  if (to !== null && to - from < MIN_SEGMENT_MS) throw new Error('audio-extract: segment too short');
  const durationMs = to === null ? 0 : to - from;

  // A fade-out is placed relative to the end of the segment: without an end
  // bound there is nothing to place it against, so the caller is at fault.
  if (to === null && (intMs(fadeOut, { max: MAX_FADE_MS }) || 0) > 0) {
    throw new Error('audio-extract: fade-out needs an end bound');
  }
  const filters = buildFilters({ fadeIn, fadeOut, normalize, durationMs });

  const args = ['-nostdin'];
  const nThreads = Math.min(8, Math.max(0, Math.round(Number(threads) || 0)));
  if (nThreads > 0) args.push('-threads', String(nThreads));
  // Input seeking: with a re-encode ffmpeg still lands on the exact millisecond,
  // and the output timestamps restart at zero — which is what the fades assume.
  if (from > 0) args.push('-ss', secs(from));
  args.push('-i', input);
  if (to !== null) args.push('-t', secs(durationMs));
  args.push('-vn', '-map', '0:a:0', '-map_metadata', '-1');
  if (filters) args.push('-af', filters);

  const hz = normalizeSampleRate(sampleRate);
  if (hz > 0) args.push('-ar', String(hz));
  const ch = normalizeChannels(channels);
  if (ch > 0) args.push('-ac', String(ch));

  args.push('-c:a', spec.codec);
  const kbps = normalizeBitrate(id, bitrate);
  if (kbps !== null) args.push('-b:a', `${kbps}k`);
  if (id === 'aac') args.push('-movflags', '+faststart');

  args.push('-f', spec.muxer, '-y', output);
  return args;
}

/* --------------------------------- names ---------------------------------- */

/** `Ma bande-son.mp4` → `ma-bande-son`, safe for a download name. */
export function baseName(filename) {
  return String(filename ?? '').replace(/\.[^.]+$/, '').normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')          // les accents décomposés partent, la lettre reste
    .replace(/[^\w-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
    .slice(0, 60).toLowerCase() || 'audio';
}

/**
 * The name offered for download: the source name, the segment bounds in
 * seconds, and the format's extension. Never the raw file name.
 */
export function outputName(filename, seg, format, index = null) {
  const spec = formatSpec(normalizeFormat(format));
  const base = baseName(filename);
  const n = Number.isInteger(index) && index >= 0 ? `-${String(index + 1).padStart(2, '0')}` : '';
  if (!seg) return `${base}${n}.${spec.ext}`;
  return `${base}${n}-${secs(seg.start)}-${secs(seg.end)}.${spec.ext}`;
}

/** The MEMFS name of the nth output — ours alone, so always safe. */
export const workName = (index, format) => `out${String(Math.max(0, Math.round(Number(index) || 0)) % 1000)
  .padStart(3, '0')}.${formatSpec(normalizeFormat(format)).ext}`;

/** Rough weight of an encoded segment, to warn before a long export. */
export function estimateBytes(durationMs, format, bitrate, { sampleRate = 44100, channels = 2 } = {}) {
  const ms = Math.max(0, Math.round(Number(durationMs) || 0));
  const id = normalizeFormat(format);
  const kbps = normalizeBitrate(id, bitrate);
  if (kbps === null) {
    const hz = normalizeSampleRate(sampleRate) || 44100;
    const ch = normalizeChannels(channels) || 2;
    return Math.round((ms / 1000) * hz * ch * 2) + 44;
  }
  return Math.round((ms / 1000) * kbps * 125);
}
