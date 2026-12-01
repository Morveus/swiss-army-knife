/* Pure logic of the camera tool: everything that can be decided without a
   MediaStream, a canvas or a DOM.

   The tool module keeps the parts that only a browser can do — asking for the
   permission, drawing the frame, encoding the blob. What lives here is what a
   test can pin down: which formats exist, which definitions a device really
   announces, how a device label or a stored preference is made safe before it
   reaches the interface.

   Everything crossing this boundary is treated as hostile. A device label
   comes from the operating system, a `deviceId` from the browser, a stored
   preference from a `localStorage` anyone can edit: none of it is trusted,
   all of it is bounded in length, range and count. */

/* --------------------------------- Formats -------------------------------- */

export const FORMATS = [
  { id: 'png', mime: 'image/png', ext: 'png', lossy: false },
  { id: 'jpeg', mime: 'image/jpeg', ext: 'jpg', lossy: true },
  { id: 'webp', mime: 'image/webp', ext: 'webp', lossy: true },
];

const FORMAT_IDS = FORMATS.map((f) => f.id);

/** The format for an id; falls back to PNG, the only lossless one. */
export function formatById(id) {
  return FORMATS.find((f) => f.id === id) || FORMATS[0];
}

export const MIN_QUALITY = 0.3;
export const MAX_QUALITY = 1;
export const DEFAULT_QUALITY = 0.92;

/** A quality slider value made usable: NaN, a string or an absurd number all
    fall back to the default rather than reaching `toBlob`. */
export function clampQuality(value) {
  const n = typeof value === 'number' ? value : Number.parseFloat(value);
  if (!Number.isFinite(n)) return DEFAULT_QUALITY;
  return Math.min(MAX_QUALITY, Math.max(MIN_QUALITY, Math.round(n * 100) / 100));
}

/**
 * Arguments for `canvas.toBlob`. PNG carries no quality: passing one would be
 * silently ignored by the browser, which is exactly the kind of thing that
 * makes an interface lie.
 */
export function encodeArgs(formatId, quality) {
  const format = formatById(formatId);
  return format.lossy
    ? { mime: format.mime, ext: format.ext, quality: clampQuality(quality) }
    : { mime: format.mime, ext: format.ext, quality: undefined };
}

/* ------------------------------- Definitions ------------------------------ */

/** Upper bound of anything measured in pixels. Beyond this a canvas fails on
    every browser anyway, and the number is more likely a hostile one. */
export const MAX_PIXELS = 16384;
const MAX_RESOLUTIONS = 24;

/** The usual definitions, smallest first. Only those a device announces as
    reachable are ever offered. */
export const STANDARD_RESOLUTIONS = [
  { width: 320, height: 240 },
  { width: 640, height: 480 },
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
  { width: 2560, height: 1440 },
  { width: 3840, height: 2160 },
];

const isSize = (n) => Number.isInteger(n) && n >= 1 && n <= MAX_PIXELS;

/** `1280x720`. The key of a definition, in a select and in a stored setting. */
export const resolutionKey = ({ width, height }) => `${width}x${height}`;

/**
 * Reads back a definition key. Refuses anything that is not two plain integers
 * in range: `1e9x1`, `__proto__`, `12 x 34`, a 10 kB string.
 */
export function parseResolution(value) {
  if (typeof value !== 'string' || value.length > 12) return null;
  const m = /^([0-9]{1,5})x([0-9]{1,5})$/.exec(value);
  if (!m) return null;
  const width = Number(m[1]);
  const height = Number(m[2]);
  return isSize(width) && isSize(height) ? { width, height } : null;
}

const capRange = (range) => {
  if (!range || typeof range !== 'object') return null;
  const min = Number(range.min);
  const max = Number(range.max);
  const lo = isSize(min) ? min : 1;
  const hi = isSize(max) ? max : null;
  return hi === null ? null : { min: Math.min(lo, hi), max: hi };
};

/**
 * The definitions a device really announces.
 *
 * `track.getCapabilities()` gives width and height as ranges; the standard
 * definitions falling inside them are offered, plus the device's own maximum
 * when it is not one of them. A device that announces nothing (Firefox, and
 * Safari until recently) still gets the definition currently in use, so the
 * select is never empty.
 */
export function offeredResolutions(capabilities, settings) {
  const w = capRange(capabilities?.width);
  const h = capRange(capabilities?.height);
  const out = [];
  const seen = new Set();
  const push = (width, height, native = false) => {
    if (!isSize(width) || !isSize(height)) return;
    const key = resolutionKey({ width, height });
    if (seen.has(key) || out.length >= MAX_RESOLUTIONS) return;
    seen.add(key);
    out.push({ width, height, key, native });
  };

  if (w && h) {
    for (const r of STANDARD_RESOLUTIONS) {
      if (r.width >= w.min && r.width <= w.max && r.height >= h.min && r.height <= h.max) {
        push(r.width, r.height);
      }
    }
    push(w.max, h.max, true);
  }

  const cur = { width: Number(settings?.width), height: Number(settings?.height) };
  if (isSize(cur.width) && isSize(cur.height)) push(cur.width, cur.height);

  out.sort((a, b) => a.width * a.height - b.width * b.height);
  return out;
}

/* --------------------------------- Devices -------------------------------- */

const MAX_DEVICES = 16;
const MAX_LABEL = 72;
/** A `deviceId` is opaque, but it is not arbitrary: it is base64-ish, and it
    ends up inside a constraint object. Anything else is dropped. */
const DEVICE_ID = /^[A-Za-z0-9+/=_-]{0,512}$/;

/* Control characters and the bidirectional overrides: a device label is drawn
   as text, so it cannot inject markup, but U+202E alone is enough to make
   "front camera" read backwards in a menu. */
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;

/** A device label made safe and short enough for a menu. */
export function sanitizeLabel(raw, fallback = '') {
  if (typeof raw !== 'string') return fallback;
  const clean = raw.replace(UNPRINTABLE, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL);
  return clean || fallback;
}

export const FACINGS = ['user', 'environment'];

/** The side a camera looks at, guessed from its label. `null` when unclear. */
export function guessFacing(label) {
  const s = typeof label === 'string' ? label.toLowerCase() : '';
  if (/\b(back|rear|environment|arri[eè]re|dos|world)\b/.test(s)) return 'environment';
  if (/\b(front|user|face|avant|selfie|facetime)\b/.test(s)) return 'user';
  return null;
}

/**
 * The video inputs among what `enumerateDevices()` returned, cleaned up.
 * `naming` supplies the fallback name of an unnamed device — before the
 * permission is granted, browsers hand out empty labels on purpose.
 */
export function videoDevices(list, naming = (n) => `Camera ${n}`) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const d of list) {
    if (out.length >= MAX_DEVICES) break;
    if (!d || typeof d !== 'object' || d.kind !== 'videoinput') continue;
    if (typeof d.deviceId !== 'string' || !DEVICE_ID.test(d.deviceId)) continue;
    out.push({
      deviceId: d.deviceId,
      label: sanitizeLabel(d.label, naming(out.length + 1)),
      facing: guessFacing(d.label),
    });
  }
  return out;
}

/** The device to select when the user asked for a side rather than a device. */
export function pickByFacing(devices, facing) {
  if (!Array.isArray(devices) || !FACINGS.includes(facing)) return null;
  return devices.find((d) => d.facing === facing) || null;
}

/* ------------------------------- Constraints ------------------------------ */

/**
 * The constraints handed to `getUserMedia`.
 *
 * Audio is never requested: this tool takes photographs, and asking for a
 * microphone it does not use would be both rude and a lie to the permission
 * prompt. The definition is an `ideal`, not an `exact`: a device that cannot
 * do 4K should give its best rather than fail.
 */
export function buildConstraints({ deviceId, facing, width, height } = {}) {
  const video = {};
  if (typeof deviceId === 'string' && deviceId && DEVICE_ID.test(deviceId)) {
    video.deviceId = { exact: deviceId };
  } else if (FACINGS.includes(facing)) {
    video.facingMode = { ideal: facing };
  }
  const w = Number(width);
  const h = Number(height);
  if (isSize(w) && isSize(h)) {
    video.width = { ideal: w };
    video.height = { ideal: h };
  }
  return { audio: false, video: Object.keys(video).length ? video : true };
}

/* --------------------------------- Errors --------------------------------- */

/**
 * Turns a `getUserMedia` rejection into one i18n key. The point is that the
 * user reads a sentence, never a `DOMException` name.
 */
export function errorKey(err) {
  const name = (err && typeof err === 'object' && typeof err.name === 'string') ? err.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'cam.errDenied';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'cam.errNoDevice';
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return 'cam.errBusy';
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return 'cam.errConstraint';
    default:
      return 'cam.errUnknown';
  }
}

/* -------------------------------- Capture --------------------------------- */

/**
 * How to draw the current frame. A mirrored preview must produce a mirrored
 * photograph, otherwise what is downloaded is not what was seen.
 *
 * `scaleX` and `offsetX` go straight into `setTransform(scaleX, 0, 0, 1,
 * offsetX, 0)`: mirroring is `x' = width - x`.
 */
export function drawPlan({ videoWidth, videoHeight, mirror } = {}) {
  const width = Number(videoWidth);
  const height = Number(videoHeight);
  if (!isSize(width) || !isSize(height)) return null;
  return mirror
    ? { width, height, scaleX: -1, offsetX: width }
    : { width, height, scaleX: 1, offsetX: 0 };
}

const pad = (n, size = 2) => String(n).padStart(size, '0');

/** `photo-2026-08-31-142530.jpg`. No device name, no label: a file name is
    often the first thing shared, and it has no business carrying one. */
export function shotName(date, formatId) {
  const d = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date();
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    + `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `photo-${stamp}.${formatById(formatId).ext}`;
}

/* ------------------------------- Preferences ------------------------------ */

export const TIMERS = [0, 3, 5, 10];

export const DEFAULTS = Object.freeze({
  format: 'jpeg',
  quality: DEFAULT_QUALITY,
  mirror: true,
  timer: 0,
  facing: 'user',
  resolution: '1280x720',
});

/**
 * The stored preferences, validated. `localStorage` is editable by hand, by a
 * restored export, or by anything else running on the origin: a setting read
 * back from it is an input like any other, and none of it is allowed through
 * unchecked — including the keys that pollute a prototype.
 */
export function normalizeSettings(raw) {
  const s = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const has = (key) => Object.prototype.hasOwnProperty.call(s, key);
  const format = has('format') && FORMAT_IDS.includes(s.format) ? s.format : DEFAULTS.format;
  const timer = has('timer') && TIMERS.includes(Number(s.timer)) ? Number(s.timer) : DEFAULTS.timer;
  const facing = has('facing') && FACINGS.includes(s.facing) ? s.facing : DEFAULTS.facing;
  const resolution = has('resolution') && parseResolution(s.resolution) ? s.resolution : DEFAULTS.resolution;
  return {
    format,
    quality: has('quality') ? clampQuality(s.quality) : DEFAULTS.quality,
    mirror: has('mirror') && typeof s.mirror === 'boolean' ? s.mirror : DEFAULTS.mirror,
    timer,
    facing,
    resolution,
  };
}
