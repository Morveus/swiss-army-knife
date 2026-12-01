/* Pure logic for the cut editor: where the cut points fall, which pieces
   survive, and what ffmpeg is asked to do with them.

   Nothing here touches the DOM, a `<video>` element or ffmpeg.wasm. The
   editing state is a plain array of pieces, `[{ start, end, kept }]`, always
   sorted, always contiguous, always covering the whole source from 0 to its
   duration. Every operation returns a *new* array and never mutates the one
   it was given, which is what makes the tool's undo-free reasoning simple:
   the state is whatever the last call returned.

   The second half of the file builds the ffmpeg command lines. As in
   `lib/gif.js` and `lib/media-join.js`, the argument list is computed, never
   pasted together from something the user typed: every file name is generated
   here (`part000.mp4`), every container extension comes out of a closed
   table, and every instant is a number we rounded ourselves and printed with
   `toFixed`. A file name dropped on the tool therefore cannot introduce an
   ffmpeg option.

   Instants are seconds, as a `<video>` element counts them, rounded to the
   microsecond: a frame lasts at least four milliseconds even at 240 images
   per second, so the rounding is three orders of magnitude below what the
   tool has to distinguish.

   `test/video-cut.test.js` covers this file. */

/** Two cut points closer than this are the same cut, and a piece shorter than
    this is not a piece: 0,1 s is roughly three frames at 25 images/s. */
export const MIN_GAP = 0.1;

/** Used when the source does not say how fast it runs. */
export const DEFAULT_FPS = 30;

/** Frame rates worth believing: below 1 or above 480 the metadata is wrong. */
export const MIN_FPS = 1;
export const MAX_FPS = 480;

/** The two export modes, and nothing else. */
export const MODES = ['fast', 'precise'];

/** Re-encoding in wasm above this is an evening's work: the mode is refused. */
export const PRECISE_MAX_BYTES = 500 * 1024 * 1024;

/**
 * Containers the fast mode may write, keyed by the source extension. A copy
 * without re-encoding has to stay in a container that accepts the streams it
 * copies, so the output follows the input rather than guessing.
 *
 * A closed table on purpose: the extension handed to ffmpeg is read from here,
 * never taken from the dropped file's name.
 */
export const CONTAINERS = Object.freeze({
  mp4: 'mp4', m4v: 'mp4', mov: 'mov', qt: 'mov',
  webm: 'webm', mkv: 'mkv', ogv: 'ogv', ogg: 'ogv',
});

/** Rounded to the microsecond; anything unreadable becomes 0. */
export function roundTime(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : 0;
}

/** Rounded, and kept inside `[0, duration]`. */
export function clampTime(value, duration) {
  const max = Math.max(0, roundTime(duration));
  return Math.min(max, Math.max(0, roundTime(value)));
}

/** One frame, in seconds, from a frame rate that may well be nonsense. */
export function frameStep(fps) {
  const n = Number(fps);
  return (Number.isFinite(n) && n >= MIN_FPS && n <= MAX_FPS) ? roundTime(1 / n) : roundTime(1 / DEFAULT_FPS);
}

/** The instant of the nearest frame boundary, inside the source. */
export function snapToFrame(time, fps, duration) {
  const step = frameStep(fps);
  const snapped = roundTime(Math.round(roundTime(time) / step) * step);
  return duration === undefined ? Math.max(0, snapped) : clampTime(snapped, duration);
}

/** `MM:SS.cc`, or `H:MM:SS.cc` past the hour. The hundredth is the spec's. */
export function formatTime(seconds) {
  const total = Math.max(0, roundTime(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total - hours * 3600 - minutes * 60;
  const pad = (n) => String(n).padStart(2, '0');
  // `toFixed` can carry to 60,00: the seconds are floored first, the
  // hundredths computed apart, so 59,999 prints 59,99 rather than 60,00.
  const whole = Math.floor(rest);
  const cents = Math.min(99, Math.floor((rest - whole) * 100));
  const tail = `${pad(whole)}.${pad(cents)}`;
  return hours > 0 ? `${hours}:${pad(minutes)}:${tail}` : `${pad(minutes)}:${tail}`;
}

/** A short duration, for a piece's label. */
export function formatSpan(seconds) {
  const total = Math.max(0, roundTime(seconds));
  return total >= 10 ? `${total.toFixed(1)} s` : `${total.toFixed(2)} s`;
}

/* ------------------------------- the pieces ------------------------------- */

/** The whole source, in one kept piece. */
export function initialSegments(duration) {
  const end = Math.max(0, roundTime(duration));
  return [{ start: 0, end, kept: true }];
}

/** Only named properties are read, so a tampered stored value stays inert. */
const piece = (s) => ({ start: roundTime(s.start), end: roundTime(s.end), kept: s.kept !== false });

/** The internal boundaries: one per cut the user placed. */
export const cutPoints = (segments) => segments.slice(1).map((s) => roundTime(s.start));

/** The source's length, as the pieces know it. */
export const totalDuration = (segments) => (segments.length ? roundTime(segments[segments.length - 1].end) : 0);

/** Index of the piece holding `time`, or -1 past the end. */
export function segmentIndexAt(segments, time) {
  const t = roundTime(time);
  if (!segments.length) return -1;
  if (t <= segments[0].start) return 0;
  for (let i = 0; i < segments.length; i++) {
    if (t < segments[i].end - 1e-9) return i;
  }
  return -1;
}

/**
 * Places a cut at `time`, splitting the piece that holds it in two. Both
 * halves inherit the parent's kept-or-deleted state.
 *
 * Returns the array unchanged (same reference) when the cut is refused: out of
 * the source, or closer than `minGap` to an existing boundary — the ends
 * included, since a first or last piece of thirty milliseconds is not a piece.
 */
export function splitSegments(segments, time, { minGap = MIN_GAP } = {}) {
  const list = segments.map(piece);
  const total = totalDuration(list);
  const t = roundTime(time);
  if (!(t > 0) || t >= total) return segments;
  // The 1e-9 slack keeps a cut placed *exactly* `minGap` away from being
  // refused by the float arithmetic that computed it (5 + 0.1 is 5.0999…).
  for (const bound of [0, ...cutPoints(list), total]) {
    if (Math.abs(bound - t) < minGap - 1e-9) return segments;
  }
  const i = segmentIndexAt(list, t);
  if (i < 0) return segments;
  const seg = list[i];
  return [
    ...list.slice(0, i),
    { start: seg.start, end: t, kept: seg.kept },
    { start: t, end: seg.end, kept: seg.kept },
    ...list.slice(i + 1),
  ];
}

/**
 * Removes the cut nearest `time` and merges the two pieces it separated. The
 * merged piece is kept as soon as one of the two was: undoing a cut must never
 * silently throw away footage the user had decided to keep.
 *
 * Returns the array unchanged when no cut lies within `tolerance`.
 */
export function removeCut(segments, time, { tolerance = MIN_GAP } = {}) {
  const list = segments.map(piece);
  const cuts = cutPoints(list);
  if (!cuts.length) return segments;
  const t = roundTime(time);
  let best = -1, bestDist = Infinity;
  for (let i = 0; i < cuts.length; i++) {
    const d = Math.abs(cuts[i] - t);
    if (d < bestDist) { bestDist = d; best = i; }
  }
  if (best < 0 || bestDist > tolerance) return segments;
  const a = list[best], b = list[best + 1];
  return [
    ...list.slice(0, best),
    { start: a.start, end: b.end, kept: a.kept || b.kept },
    ...list.slice(best + 2),
  ];
}

/** Flips one piece between kept and deleted. */
export function toggleSegment(segments, index) {
  if (!Number.isInteger(index) || index < 0 || index >= segments.length) return segments;
  return segments.map((s, i) => (i === index ? { ...piece(s), kept: !piece(s).kept } : piece(s)));
}

/** Brings every deleted piece back. */
export function restoreAll(segments) {
  return segments.map((s) => ({ ...piece(s), kept: true }));
}

/** Total length of what the export would produce. */
export function keptDuration(segments) {
  return roundTime(segments.reduce((sum, raw) => {
    const s = piece(raw);
    return s.kept ? sum + Math.max(0, s.end - s.start) : sum;
  }, 0));
}

/**
 * The kept pieces, with neighbours welded together: two adjacent kept pieces
 * are one range, so the export cuts and re-muxes as little as it can.
 */
export function keptRanges(segments) {
  const out = [];
  for (const raw of segments) {
    const s = piece(raw);
    if (!s.kept || s.end - s.start <= 0) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last.end - s.start) < 1e-9) last.end = s.end;
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

/**
 * What the player should do at `time` when the montage is being previewed:
 * play on inside a kept piece, jump to the next kept piece out of a deleted
 * one, stop when nothing kept remains ahead.
 */
export function previewJump(segments, time) {
  const i = segmentIndexAt(segments, time);
  if (i < 0) return { action: 'stop' };
  if (piece(segments[i]).kept) return { action: 'play' };
  for (let j = i + 1; j < segments.length; j++) {
    if (piece(segments[j]).kept) return { action: 'seek', time: roundTime(segments[j].start) };
  }
  return { action: 'stop' };
}

/* ------------------------------ the commands ------------------------------ */

/** Seconds as ffmpeg reads them: six decimals, never a comma, never `1e-7`. */
const secs = (value) => Math.max(0, roundTime(value)).toFixed(6);

/** One of `MODES`, falling back to the cheap one rather than throwing. */
export const normalizeMode = (mode) => (MODES.includes(mode) ? mode : 'fast');

/** The output container for a source file name, read from `CONTAINERS`. */
export function containerFor(filename) {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(String(filename || ''));
  const ext = m ? m[1].toLowerCase() : '';
  return Object.hasOwn(CONTAINERS, ext) ? CONTAINERS[ext] : 'mp4';
}

/** `mon film.MP4` becomes `mon-film-montage.mp4`: our characters, our length. */
export function outputName(filename, ext) {
  const base = String(filename || '').replace(/\.[^.]+$/, '').normalize('NFKD')
    .replace(/[^\w-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'video';
  return `${base}-montage.${containerFor(`x.${ext}`) === ext ? ext : 'mp4'}`;
}

/** The MIME type of a produced container, for the blob the browser hands back. */
export const MIME = Object.freeze({
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  mkv: 'video/x-matroska', ogv: 'video/ogg',
});

/** The MIME type for an extension of `CONTAINERS`, mp4 for anything else. */
export const mimeFor = (ext) => (Object.hasOwn(MIME, ext) ? MIME[ext] : MIME.mp4);

/**
 * A thread count safe to hand to libx264, or 0 for "say nothing".
 *
 * This is not a tuning knob, it is a workaround: on the multi-thread core,
 * libx264 *deadlocks* when no `-threads` is given — the encoder starts, prints
 * its stream mapping and never returns. Measured against the vendored core: a
 * three-second extract that finishes in under a second with `-threads 4` never
 * finished at all without it. `video-split.js` passes the same option for the
 * same reason. The single-thread core does not care either way.
 */
export function normalizeThreads(value) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= 1 && n <= 16 ? n : 0;
}

/** Whether the precise mode may be offered for a file of that weight. */
export const preciseAllowed = (size) => Number(size) > 0 && Number(size) <= PRECISE_MAX_BYTES;

/**
 * The whole export, as a list of ffmpeg runs.
 *
 * Returns `{ ok, reason, mode, ext, ranges, passthrough, parts, list, concat,
 * output, files }` where `parts` is one `{ name, args }` per kept range,
 * `list` is the concat demuxer's file (null when a single range makes it
 * pointless), `concat` the run that welds the parts, `output` the name of the
 * file to read back and `files` everything to delete from the virtual
 * filesystem afterwards.
 *
 * `passthrough` says the montage is the source itself: nothing was cut and
 * nothing deleted, so there is no work to do and no quality to lose.
 *
 * `threads` is the libx264 thread count, and it is not optional on the
 * multi-thread core: see `normalizeThreads`.
 */
export function exportPlan(segments, { mode = 'fast', filename = '', input = 'input', threads = 0 } = {}) {
  const m = normalizeMode(mode);
  const ext = m === 'precise' ? 'mp4' : containerFor(filename);
  const ranges = keptRanges(segments);
  const total = totalDuration(segments);
  const base = {
    ok: false, reason: '', mode: m, ext, ranges, passthrough: false,
    parts: [], list: null, concat: null, output: null, files: [],
  };

  if (!ranges.length) return { ...base, reason: 'empty' };
  if (ranges.length === 1 && ranges[0].start <= 0 && Math.abs(ranges[0].end - total) < 1e-9) {
    return { ...base, ok: true, reason: 'passthrough', passthrough: true, ext: containerFor(filename) };
  }

  const jobs = normalizeThreads(threads);
  const parts = ranges.map((r, i) => {
    const name = `part${String(i).padStart(3, '0')}.${ext}`;
    const args = m === 'precise'
      ? ['-ss', secs(r.start), '-to', secs(r.end), '-i', input,
        ...(jobs ? ['-threads', String(jobs)] : []),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-y', name]
      : ['-ss', secs(r.start), '-to', secs(r.end), '-i', input,
        '-c', 'copy', '-avoid_negative_ts', 'make_zero', '-y', name];
    return { name, args, start: r.start, end: r.end };
  });

  if (parts.length === 1) {
    return {
      ...base, ok: true, parts, output: parts[0].name,
      files: [input, parts[0].name],
    };
  }

  const output = `output.${ext}`;
  const list = { name: 'list.txt', content: `${parts.map((p) => `file '${p.name}'`).join('\n')}\n` };
  return {
    ...base,
    ok: true,
    parts,
    list,
    concat: ['-f', 'concat', '-safe', '0', '-i', list.name, '-c', 'copy', '-y', output],
    output,
    files: [input, list.name, output, ...parts.map((p) => p.name)],
  };
}
