/* Pure logic for the media joiner: what a probe says about a dropped file, how
   a timeline of clips is ordered and measured, and — the heart of it — how the
   `filter_complex` graph handed to ffmpeg is built.

   Nothing here touches the DOM or ffmpeg.wasm. The point is the same as in
   `audio-extract.js`, from which this file borrows its name and time helpers:
   the argument list is *computed*, never concatenated from a string somebody
   typed. A file name, a transition label or a frame rate can therefore never
   introduce an option — every value crossing this boundary is either a literal
   written here, a number we rounded ourselves, or a token picked out of a
   closed table below.

   Two graphs are produced:

   - the plain one, `concat`, which lays the clips end to end;
   - the crossfaded one, `xfade` / `acrossfade`, which is the spec's bonus.
     It is a chain rather than a single filter: each transition consumes the
     accumulated result and the next clip, and needs the exact instant at which
     it starts inside that accumulation — that is what `planTimeline` computes.

   The tests in `test/media-join.test.js` cover this file. */

import {
  FORMATS as AUDIO_FORMATS, formatSpec as audioFormatSpec, normalizeFormat as normalizeAudioFormat,
  normalizeBitrate as normalizeAudioBitrate, normalizeSampleRate, normalizeChannels,
  assertIoName, secs, baseName, MAX_MS,
} from './audio-extract.js';

export {
  AUDIO_FORMATS, audioFormatSpec, normalizeAudioFormat, normalizeAudioBitrate,
  normalizeSampleRate, normalizeChannels, secs, baseName,
};

/** More clips than this is a video editor, not a joiner. */
export const MAX_CLIPS = 24;

/** Below this a clip cannot be crossfaded, and can barely be heard. */
export const MIN_CLIP_MS = 100;

/** Two hours of output: past that the browser is being asked to encode all evening. */
export const MAX_TOTAL_MS = 2 * 3600 * 1000;

/** A transition longer than five seconds is a fade, not a transition. */
export const MAX_TRANSITION_MS = 5000;

/** Shorter than this, a transition is not perceptible: it is rounded to none. */
export const MIN_TRANSITION_MS = 100;

/** The two timelines the tool offers. */
export const MODES = ['audio', 'video'];

/**
 * The video transitions, as `xfade` names them. A closed table: the value
 * handed to ffmpeg is read from here, never from the caller's string.
 * `none` is not an xfade name — it selects the `concat` graph instead.
 */
export const VIDEO_TRANSITIONS = [
  'none', 'fade', 'fadeblack', 'fadewhite', 'dissolve',
  'wipeleft', 'wiperight', 'wipeup', 'wipedown',
  'slideleft', 'slideright', 'circleopen', 'circleclose',
  'radial', 'pixelize', 'smoothleft',
];

/** The `acrossfade` curves offered, same closed-table rule. */
export const AUDIO_CURVES = ['tri', 'qsin', 'esin', 'log'];

/** Output sizes; `source` follows the first clip. */
export const SIZE_PRESETS = [
  { id: 'source', width: 0, height: 0 },
  { id: '2160p', width: 3840, height: 2160 },
  { id: '1080p', width: 1920, height: 1080 },
  { id: '720p', width: 1280, height: 720 },
  { id: '480p', width: 854, height: 480 },
  { id: 'vertical', width: 1080, height: 1920 },
  { id: 'square', width: 1080, height: 1080 },
];

/** Frame rates offered; 0 means "follow the first clip". */
export const FPS_CHOICES = [0, 24, 25, 30, 50, 60];

/** x264 speed presets offered, the slow ones kept out: this runs in a tab. */
export const VIDEO_PRESETS = ['ultrafast', 'veryfast', 'faster', 'medium'];

/** Video bounds. 16 px is a sane floor for x264; 3840 is what the wasm heap survives. */
export const MIN_DIMENSION = 16;
export const MAX_DIMENSION = 3840;

/** Audio bitrates of the muxed track of a joined video. */
export const VIDEO_AUDIO_BITRATES = [96, 128, 160, 192, 256];

/* ------------------------------ normalisers ------------------------------- */

/** One of `MODES`, falling back to audio rather than throwing on a stale setting. */
export const normalizeMode = (mode) => (MODES.includes(mode) ? mode : 'audio');

/** An `xfade` name taken from the table, or `none`. */
export const normalizeTransition = (name) => (VIDEO_TRANSITIONS.includes(name) ? name : 'none');

/** An `acrossfade` curve taken from the table. */
export const normalizeCurve = (name) => (AUDIO_CURVES.includes(name) ? name : 'tri');

/** An x264 preset taken from the table. */
export const normalizePreset = (name) => (VIDEO_PRESETS.includes(name) ? name : 'veryfast');

/** A CRF inside the range this tool accepts; 23 is the default elsewhere in the app. */
export function normalizeCrf(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 23;
  return Math.min(34, Math.max(16, n));
}

/** A size preset id, or `source`. */
export const normalizeSizeId = (id) => (SIZE_PRESETS.some((p) => p.id === id) ? id : 'source');

/** One of `FPS_CHOICES`, or 0 ("follow the first clip"). */
export const normalizeFpsChoice = (n) => (FPS_CHOICES.includes(Number(n)) ? Number(n) : 0);

/** Even, and inside the bounds x264 and the wasm heap can take. */
export function evenDimension(value, fallback) {
  const n = Math.round(Number(value));
  const base = Number.isFinite(n) && n >= MIN_DIMENSION ? n : (Math.round(Number(fallback)) || MIN_DIMENSION);
  const clamped = Math.min(MAX_DIMENSION, Math.max(MIN_DIMENSION, base));
  return clamped - (clamped % 2);
}

/* -------------------------------- probing --------------------------------- */

/**
 * Reads what `ffmpeg -i <file>` printed about a file.
 *
 * The log is ffmpeg's, not the user's, but it carries the file's own metadata —
 * a title, a handler name — so nothing read here is ever re-emitted into an
 * argument: only numbers and booleans leave this function.
 *
 * Returns null when there is no usable duration, which is how an unreadable or
 * empty file is refused.
 */
export function parseProbe(log) {
  const text = String(log ?? '');
  const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
  if (!d) return null;
  const durationMs = Math.round((Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3])) * 1000);
  if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > MAX_MS) return null;

  const videoLine = /Stream #\d+:\d+[^\n]*: Video:[^\n]*/.exec(text);
  const hasVideo = videoLine !== null;
  const hasAudio = /Stream #\d+:\d+[^\n]*: Audio:/.test(text);

  let width = 0; let height = 0; let fps = 0;
  if (videoLine) {
    // The frame size is the only `NNNxNNN` on the line: SAR and DAR ratios are
    // written with colons, so a plain `x` between two runs of digits is
    // unambiguous.
    const size = /(?:^|[\s,])(\d{2,5})x(\d{2,5})(?![\d.])/.exec(videoLine[0]);
    if (size) {
      const w = Number(size[1]); const hgt = Number(size[2]);
      if (w >= MIN_DIMENSION && w <= 16384 && hgt >= MIN_DIMENSION && hgt <= 16384) { width = w; height = hgt; }
    }
    const rate = /(\d+(?:\.\d+)?)\s+fps/.exec(videoLine[0]);
    if (rate) {
      const value = Number(rate[1]);
      if (Number.isFinite(value) && value > 0 && value <= 240) fps = value;
    }
  }
  return { durationMs, hasVideo, hasAudio, width, height, fps };
}

/* --------------------------------- clips ---------------------------------- */

/**
 * A timeline made presentable: every clip typed, the unusable ones dropped,
 * the list capped at `MAX_CLIPS`. The order is the caller's — that is the whole
 * point of a timeline — so nothing is sorted here.
 */
export function normalizeClips(list, mode = 'audio') {
  const wantVideo = normalizeMode(mode) === 'video';
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const clip of list) {
    if (out.length >= MAX_CLIPS) break;
    if (!clip || typeof clip !== 'object') continue;
    const durationMs = Math.round(Number(clip.durationMs));
    if (!Number.isFinite(durationMs) || durationMs < MIN_CLIP_MS || durationMs > MAX_MS) continue;
    const hasVideo = clip.hasVideo === true;
    const hasAudio = clip.hasAudio === true;
    if (wantVideo ? !hasVideo : !hasAudio) continue;
    out.push({
      name: String(clip.name ?? ''),
      durationMs,
      hasVideo,
      hasAudio,
      width: Math.max(0, Math.round(Number(clip.width) || 0)),
      height: Math.max(0, Math.round(Number(clip.height) || 0)),
      fps: Number(clip.fps) > 0 ? Number(clip.fps) : 0,
    });
  }
  return out;
}

/**
 * The transition duration the timeline can actually carry.
 *
 * A crossfade eats from both neighbours, so it can never exceed half of the
 * shortest clip: past that ffmpeg either errors out or silently drops a clip,
 * and a joiner that loses a clip without saying so is worse than one that
 * refuses. Returns 0 when there is nothing left to fade.
 */
export function clampTransitionMs(ms, clips) {
  const list = Array.isArray(clips) ? clips : [];
  if (list.length < 2) return 0;
  const want = Math.round(Number(ms));
  if (!Number.isFinite(want) || want < MIN_TRANSITION_MS) return 0;
  let shortest = Infinity;
  for (const clip of list) {
    const d = Math.round(Number(clip?.durationMs));
    if (!Number.isFinite(d) || d <= 0) return 0;
    shortest = Math.min(shortest, d);
  }
  const room = Math.floor(shortest / 2);
  const kept = Math.min(MAX_TRANSITION_MS, want, room);
  return kept >= MIN_TRANSITION_MS ? kept : 0;
}

/**
 * Where each transition begins, and how long the result lasts.
 *
 * `xfade` places its transition by an offset counted in the *first* of its two
 * inputs — that is, in everything already joined. So the accumulation is
 * carried along: each step adds a clip and takes the overlap back off.
 */
export function planTimeline(clips, transitionMs = 0) {
  const list = Array.isArray(clips) ? clips : [];
  const d = clampTransitionMs(transitionMs, list);
  const offsets = [];
  let total = 0;
  for (let i = 0; i < list.length; i++) {
    const dur = Math.max(0, Math.round(Number(list[i]?.durationMs) || 0));
    if (i === 0) { total = dur; continue; }
    if (d > 0) { offsets.push(total - d); total = total + dur - d; }
    else total += dur;
  }
  return { transitionMs: d, offsets, totalMs: Math.max(0, total) };
}

/** The size the output is rendered at, from a preset id and the first clip. */
export function resolveSize(sizeId, clips) {
  const preset = SIZE_PRESETS.find((p) => p.id === normalizeSizeId(sizeId)) || SIZE_PRESETS[0];
  if (preset.width > 0 && preset.height > 0) {
    return { width: evenDimension(preset.width, 1920), height: evenDimension(preset.height, 1080) };
  }
  const first = (Array.isArray(clips) ? clips : []).find((c) => Number(c?.width) > 0 && Number(c?.height) > 0);
  return { width: evenDimension(first?.width, 1280), height: evenDimension(first?.height, 720) };
}

/**
 * The frame rate every clip is resampled to. `xfade` needs one common rate for
 * all its inputs, so "follow the source" still has to land on a number: the
 * first clip's, rounded and bounded.
 */
export function resolveFps(choice, clips) {
  const picked = normalizeFpsChoice(choice);
  if (picked > 0) return picked;
  const first = (Array.isArray(clips) ? clips : []).find((c) => Number(c?.fps) > 0);
  const value = Math.round(Number(first?.fps) || 30);
  return Math.min(60, Math.max(5, Number.isFinite(value) ? value : 30));
}

/* ------------------------------ names, graph ------------------------------ */

/** The MEMFS name of the nth input — ours alone, so always safe. */
export const inputName = (index) => `src${String(Math.max(0, Math.round(Number(index) || 0)) % 1000).padStart(3, '0')}`;

const EXT = /^[a-z0-9]{1,5}$/;

/** The MEMFS name of the output — likewise ours. */
export const outputName = (ext) => `joined.${EXT.test(String(ext)) ? ext : 'bin'}`;

/**
 * The name offered for download: the first clip's name, how many were joined,
 * and the output extension. Never a raw file name — `baseName` strips it.
 */
export function downloadName(files, ext, joinedWord = 'joined') {
  const names = (Array.isArray(files) ? files : []).map((f) => baseName(f)).filter(Boolean);
  const word = /^[\w-]{1,24}$/.test(String(joinedWord)) ? String(joinedWord) : 'joined';
  const base = names.length ? names[0] : 'media';
  const suffix = names.length > 1 ? `-${word}-${names.length}` : `-${word}`;
  return `${base}${suffix}.${EXT.test(String(ext)) ? ext : 'bin'}`;
}

/** The `aformat` every audio branch starts with: one common shape, or no concat. */
const aformat = (rate, channels) => `aformat=sample_fmts=fltp:sample_rates=${rate}`
  + `:channel_layouts=${channels === 1 ? 'mono' : 'stereo'}`;

/** Chains `acrossfade` over already-labelled branches; returns the last label. */
function acrossfadeChain(parts, labels, durationMs, curve) {
  let current = labels[0];
  for (let i = 1; i < labels.length; i++) {
    const out = i === labels.length - 1 ? 'axf' : `axf${i}`;
    parts.push(`[${current}][${labels[i]}]acrossfade=d=${secs(durationMs)}:c1=${curve}:c2=${curve}[${out}]`);
    current = out;
  }
  return current;
}

/* --------------------------------- audio ---------------------------------- */

/**
 * The command line that joins the audio clips already written to ffmpeg's
 * in-memory filesystem into a single track.
 *
 * Every name goes through `assertIoName`, so a file called `-y` throws instead
 * of becoming an option, and the filter graph itself is assembled from the
 * closed tables above plus integers.
 */
export function buildAudioArgs({
  clips = [],
  format = 'mp3',
  bitrate,
  sampleRate = 0,
  channels = 0,
  transitionMs = 0,
  curve = 'tri',
  normalize = false,
  output,
  threads = 0,
} = {}) {
  const list = Array.isArray(clips) ? clips.slice(0, MAX_CLIPS) : [];
  if (!list.length) throw new Error('media-join: no clip');
  assertIoName(output, 'output');

  const id = normalizeAudioFormat(format);
  const spec = AUDIO_FORMATS[id];
  const rate = normalizeSampleRate(sampleRate) || 48000;
  const ch = normalizeChannels(channels) || 2;
  const fade = clampTransitionMs(transitionMs, list);
  const curveId = normalizeCurve(curve);

  const args = ['-nostdin'];
  const nThreads = Math.min(8, Math.max(0, Math.round(Number(threads) || 0)));
  if (nThreads > 0) args.push('-threads', String(nThreads));
  for (const clip of list) args.push('-i', assertIoName(clip?.name, 'input'));

  const parts = [];
  const labels = [];
  list.forEach((clip, i) => {
    parts.push(`[${i}:a]${aformat(rate, ch)},asetpts=PTS-STARTPTS[a${i}]`);
    labels.push(`a${i}`);
  });

  let last;
  if (labels.length === 1) last = labels[0];
  else if (fade > 0) last = acrossfadeChain(parts, labels, fade, curveId);
  else {
    parts.push(`${labels.map((l) => `[${l}]`).join('')}concat=n=${labels.length}:v=0:a=1[acat]`);
    last = 'acat';
  }
  if (normalize === true) {
    parts.push(`[${last}]loudnorm=I=-16:TP=-1.5:LRA=11[aout]`);
    last = 'aout';
  }

  args.push('-filter_complex', parts.join(';'), '-map', `[${last}]`, '-map_metadata', '-1', '-vn');
  args.push('-ar', String(rate), '-ac', String(ch), '-c:a', spec.codec);
  const kbps = normalizeAudioBitrate(id, bitrate);
  if (kbps !== null) args.push('-b:a', `${kbps}k`);
  if (id === 'aac') args.push('-movflags', '+faststart');
  args.push('-f', spec.muxer, '-y', output);
  return args;
}

/* --------------------------------- video ---------------------------------- */

/**
 * The command line that joins the video clips.
 *
 * Clips rarely agree on anything, so each branch is normalised first — scaled
 * inside the output frame, padded, squared to a 1:1 pixel ratio, resampled to
 * one frame rate and one pixel format. `concat` merely prefers this; `xfade`
 * refuses to run without it.
 *
 * A clip with no sound track gets a silent one of its own length, appended as
 * an extra `anullsrc` input: without it, `concat` would be handed fewer audio
 * streams than video streams and would fail on the whole timeline because of
 * one mute clip.
 */
export function buildVideoArgs({
  clips = [],
  width = 1280,
  height = 720,
  fps = 30,
  transition = 'none',
  transitionMs = 0,
  crf = 23,
  preset = 'veryfast',
  audioBitrate = 128,
  audioRate = 48000,
  output,
  threads = 0,
} = {}) {
  const list = Array.isArray(clips) ? clips.slice(0, MAX_CLIPS) : [];
  if (!list.length) throw new Error('media-join: no clip');
  assertIoName(output, 'output');

  const w = evenDimension(width, 1280);
  const hgt = evenDimension(height, 720);
  const rate = Math.min(60, Math.max(5, Math.round(Number(fps) || 30)));
  const name = normalizeTransition(transition);
  const fade = name === 'none' ? 0 : clampTransitionMs(transitionMs, list);
  const effective = fade > 0 ? name : 'none';
  const plan = planTimeline(list, fade);
  const arate = normalizeSampleRate(audioRate) || 48000;
  const abr = VIDEO_AUDIO_BITRATES.includes(Number(audioBitrate)) ? Number(audioBitrate) : 128;

  const args = ['-nostdin'];
  const nThreads = Math.min(8, Math.max(0, Math.round(Number(threads) || 0)));
  if (nThreads > 0) args.push('-threads', String(nThreads));
  for (const clip of list) args.push('-i', assertIoName(clip?.name, 'input'));

  // The silent inputs come after the files, so the file indices stay 0..n-1.
  const audioIndex = [];
  let next = list.length;
  for (const clip of list) {
    if (clip?.hasAudio === true) { audioIndex.push(null); continue; }
    args.push('-f', 'lavfi', '-t', secs(clip?.durationMs), '-i',
      `anullsrc=channel_layout=stereo:sample_rate=${arate}`);
    audioIndex.push(next);
    next += 1;
  }

  const parts = [];
  const vLabels = [];
  const aLabels = [];
  list.forEach((clip, i) => {
    // `fps` comes last, and deliberately so: it is the only filter here that
    // guarantees the constant frame rate `xfade` demands, and any filter after
    // it — `setpts`, `settb` — leaves the link's rate unknown (`1/0`), which
    // xfade refuses with "the inputs needs to be a constant frame rate".
    parts.push(`[${i}:v]scale=${w}:${hgt}:force_original_aspect_ratio=decrease,`
      + `pad=${w}:${hgt}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,setpts=PTS-STARTPTS,fps=${rate}[v${i}]`);
    vLabels.push(`v${i}`);
    const src = audioIndex[i] === null ? `${i}:a` : `${audioIndex[i]}:a`;
    parts.push(`[${src}]${aformat(arate, 2)},asetpts=PTS-STARTPTS[a${i}]`);
    aLabels.push(`a${i}`);
  });

  let lastV = vLabels[0];
  let lastA = aLabels[0];
  if (vLabels.length > 1 && effective !== 'none') {
    for (let i = 1; i < vLabels.length; i++) {
      const out = i === vLabels.length - 1 ? 'vout' : `vxf${i}`;
      parts.push(`[${lastV}][${vLabels[i]}]xfade=transition=${effective}:duration=${secs(fade)}`
        + `:offset=${secs(plan.offsets[i - 1])}[${out}]`);
      lastV = out;
    }
    lastA = acrossfadeChain(parts, aLabels, fade, 'tri');
  } else if (vLabels.length > 1) {
    const pairs = vLabels.map((v, i) => `[${v}][${aLabels[i]}]`).join('');
    parts.push(`${pairs}concat=n=${vLabels.length}:v=1:a=1[vout][aout]`);
    lastV = 'vout';
    lastA = 'aout';
  }

  args.push('-filter_complex', parts.join(';'), '-map', `[${lastV}]`, '-map', `[${lastA}]`, '-map_metadata', '-1');
  args.push('-c:v', 'libx264', '-preset', normalizePreset(preset), '-crf', String(normalizeCrf(crf)),
    '-pix_fmt', 'yuv420p', '-r', String(rate));
  args.push('-c:a', 'aac', '-b:a', `${abr}k`, '-ar', String(arate), '-ac', '2');
  args.push('-movflags', '+faststart', '-f', 'mp4', '-y', output);
  return args;
}

/* ------------------------------- estimates -------------------------------- */

/**
 * A rough video bitrate, from the frame size, the rate and the CRF. Not a
 * promise — x264 decides — but the right order of magnitude, which is all a
 * "this will weigh about…" line needs.
 */
export function estimateVideoKbps(width, height, fps, crf) {
  const pixels = evenDimension(width, 1280) * evenDimension(height, 720);
  const rate = Math.min(60, Math.max(5, Math.round(Number(fps) || 30)));
  const quality = 2 ** ((23 - normalizeCrf(crf)) / 6);
  return Math.max(200, Math.round(pixels * rate * 0.00007 * quality));
}

/** Rough weight of the joined output, to warn before a long encode. */
export function estimateBytes(totalMs, {
  mode = 'audio', format = 'mp3', bitrate = 192, videoKbps = 0, audioKbps = 128,
} = {}) {
  const ms = Math.max(0, Math.round(Number(totalMs) || 0));
  if (normalizeMode(mode) === 'video') {
    const v = Math.max(200, Math.round(Number(videoKbps) || 0));
    const a = VIDEO_AUDIO_BITRATES.includes(Number(audioKbps)) ? Number(audioKbps) : 128;
    return Math.round((ms / 1000) * (v + a) * 125);
  }
  const id = normalizeAudioFormat(format);
  const kbps = normalizeAudioBitrate(id, bitrate);
  if (kbps === null) return Math.round((ms / 1000) * 48000 * 2 * 2) + 44;
  return Math.round((ms / 1000) * kbps * 125);
}

/**
 * What keeps the tool from starting an encode it cannot finish. Returns an
 * identifier the caller turns into a sentence, or null when all is well.
 */
export function timelineIssue(clips, mode, totalMs) {
  const list = normalizeClips(clips, mode);
  if (list.length < 2) return 'tooFew';
  if (Math.round(Number(totalMs) || 0) > MAX_TOTAL_MS) return 'tooLong';
  return null;
}
