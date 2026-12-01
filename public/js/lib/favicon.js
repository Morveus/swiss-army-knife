/* Pure part of the favicon / app-icon generator: what gets produced, at which
   size, how each frame is laid out, and how the multi-resolution ICO is
   assembled byte by byte.

   Nothing here touches the DOM, a canvas or a file. The tool module decodes
   the picture and paints it; this module decides the geometry and writes the
   container. Three rules shape the code:

   - **Every number that reaches a canvas or a byte comes from
     `normalizeOptions`.** Padding, radius and sizes are clamped to a closed
     range, so a `NaN`, an `Infinity` or a string smuggled through the
     `localStorage` can never become a buffer length.
   - **The ICO is written by hand into an `ArrayBuffer`**, and `readIco` reads
     the structure back. The test uses the reader on the writer's output, so a
     wrong offset or a wrong little-endian field fails a test rather than a
     browser three months later.
   - **Input is hostile.** Options are read from a fixed whitelist of keys —
     never iterated from the object, which keeps `__proto__` and friends out —
     every string is capped, every loop is bounded, and a malformed ICO makes
     the reader throw a named error rather than read past its buffer. */

/* --------------------------------- Limits -------------------------------- */

export const LIMITS = {
  maxBytes: 12 * 1024 * 1024,   // a source picture, not a video
  minPadding: 0,
  maxPadding: 40,               // % of the side, per edge
  minRadius: 0,
  maxRadius: 50,                // % of the side; 50 % is a circle
  minSide: 1,
  maxSide: 1024,                // the biggest icon anyone ships
  icoMaxEntries: 16,            // the directory count is a u16; we refuse more
  icoMaxBytes: 8 * 1024 * 1024,
  nameMax: 120,
  shortNameMax: 60,
  pathMax: 200,
};

/** The safe zone of a maskable icon: platforms may crop up to 20 % per edge,
    so that frame is always rendered with at least that much breathing room. */
export const MASKABLE_MIN_PADDING = 20;

/* --------------------------------- Assets -------------------------------- */

/* The closed list of what the tool produces. `kind` drives both the HTML
   snippet and the manifest; nothing outside this array is ever emitted. */
export const ASSETS = [
  { id: 'favicon-16', file: 'favicon-16x16.png', size: 16, kind: 'classic' },
  { id: 'favicon-32', file: 'favicon-32x32.png', size: 32, kind: 'classic' },
  { id: 'favicon-48', file: 'favicon-48x48.png', size: 48, kind: 'classic' },
  { id: 'favicon-96', file: 'favicon-96x96.png', size: 96, kind: 'classic' },
  { id: 'apple-180', file: 'apple-touch-icon.png', size: 180, kind: 'apple' },
  { id: 'icon-192', file: 'icon-192.png', size: 192, kind: 'manifest' },
  { id: 'icon-512', file: 'icon-512.png', size: 512, kind: 'manifest' },
  { id: 'maskable-512', file: 'icon-maskable-512.png', size: 512, kind: 'maskable' },
];

/** The resolutions packed into `favicon.ico`. Kept to what Windows and the
    older browsers actually pick from; a 256 px entry triples the file for a
    frame no tab strip ever shows. */
export const ICO_SIZES = [16, 32, 48];

export const ICO_FILE = 'favicon.ico';

/** Every PNG that has to be rasterised, the ICO's own frames included. */
export function renderSizes() {
  const out = new Set(ASSETS.map((a) => a.size));
  for (const s of ICO_SIZES) out.add(s);
  return [...out].sort((a, b) => a - b);
}

/* ------------------------------ Normalisation ---------------------------- */

const num = (value, fallback) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  // `Number('')` is 0, which would turn a missing field into a real zero.
  const text = String(value ?? '').trim();
  if (!text) return fallback;
  const n = Number(text);
  return Number.isFinite(n) ? n : fallback;
};

/** Clamps to an integer inside `[min, max]`, `NaN` and `Infinity` included. */
export function clampInt(value, min, max, fallback) {
  const n = Math.round(num(value, fallback));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** Same range, but a value that is not a finite number in `[min, max]` gives
    `null` rather than a silently clamped neighbour. Used wherever a wrong
    number must stop the operation instead of producing a wrong file. */
export function strictInt(value, min, max) {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isFinite(n) || !Number.isInteger(n)) return null;
  if (n < min || n > max) return null;
  return n;
}

// Control characters would be invisible in the copied snippet and could split
// an attribute; they never survive normalisation.
const clean = (value, max) => String(value ?? '')
  .replace(/[\u0000-\u001f\u007f]/g, ' ')
  .trim()
  .slice(0, max);

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * A colour is either a hexadecimal literal or nothing. No `rgb()`, no named
 * colour, no `var(--x)`: the value is written into a canvas `fillStyle`, into
 * a JSON manifest and into an HTML attribute, and a single closed syntax is
 * what makes all three safe at once. The short form is expanded, because an
 * `<input type="color">` only ever accepts the six-digit one.
 */
export function safeColor(value, fallback = '#ffffff') {
  const raw = clean(value, 16).toLowerCase();
  if (!HEX.test(raw)) return fallback;
  if (raw.length === 4) return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
  return raw;
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * The prefix the snippets put in front of every file name. Only a relative or
 * root-relative path survives: a value carrying a scheme is refused outright,
 * which is what keeps `javascript:`, `data:text/html` and `vbscript:` out of
 * the `href` the user is about to paste into their own page.
 */
export function safePath(value, fallback = '/') {
  let raw = clean(value, LIMITS.pathMax).replace(/\s+/g, '');
  if (!raw) return fallback;
  if (SCHEME.test(raw)) return fallback;             // no scheme at all, safe ones included
  if (raw.startsWith('//')) return fallback;         // protocol-relative is a scheme in disguise
  if (/["'<>\\]/.test(raw)) return fallback;
  if (!raw.endsWith('/')) raw += '/';
  return raw;
}

const OPTION_KEYS = ['padding', 'radius', 'background', 'transparent', 'themeColor', 'name', 'shortName', 'path'];

/**
 * Reads the options from a fixed whitelist of keys. The source object is never
 * iterated, so `__proto__`, `constructor` and `prototype` cannot travel from a
 * tampered-with `localStorage` into the returned object.
 */
export function normalizeOptions(raw) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const get = (key) => (Object.prototype.hasOwnProperty.call(src, key) ? src[key] : undefined);
  const seen = Object.create(null);
  for (const key of OPTION_KEYS) seen[key] = get(key);

  const name = clean(seen.name, LIMITS.nameMax) || 'My App';
  return {
    padding: clampInt(seen.padding, LIMITS.minPadding, LIMITS.maxPadding, 0),
    radius: clampInt(seen.radius, LIMITS.minRadius, LIMITS.maxRadius, 0),
    background: safeColor(seen.background, '#ffffff'),
    transparent: seen.transparent === true || seen.transparent === 'true',
    themeColor: safeColor(seen.themeColor, '#ffffff'),
    name,
    shortName: clean(seen.shortName, LIMITS.shortNameMax) || name.slice(0, LIMITS.shortNameMax),
    path: safePath(seen.path, '/'),
  };
}

/* -------------------------------- Geometry ------------------------------- */

/**
 * Where the source picture lands inside a frame of `size` pixels, and how
 * round the frame's corners are. A maskable frame gets the platform safe zone
 * whatever the user asked for: cropping is done by the launcher, not by us.
 */
export function geometry(size, options, kind = 'classic') {
  const side = strictInt(size, LIMITS.minSide, LIMITS.maxSide);
  if (side === null) throw new Error('favicon.badSize');
  const o = normalizeOptions(options);
  const padPct = kind === 'maskable' ? Math.max(o.padding, MASKABLE_MIN_PADDING) : o.padding;
  const inset = Math.round((side * padPct) / 100);
  const box = Math.max(1, side - inset * 2);
  const radius = Math.min(Math.floor(side / 2), Math.round((side * o.radius) / 100));
  return { size: side, inset, box, radius, padding: padPct };
}

/**
 * Scales a `w × h` picture into a `box × box` square without deforming it, and
 * centres it. Returns the destination rectangle, in pixels of the frame.
 */
export function contain(w, h, geo) {
  const sw = Number(w) > 0 && Number.isFinite(Number(w)) ? Number(w) : 1;
  const sh = Number(h) > 0 && Number.isFinite(Number(h)) ? Number(h) : 1;
  const scale = Math.min(geo.box / sw, geo.box / sh);
  const dw = Math.max(1, Math.round(sw * scale));
  const dh = Math.max(1, Math.round(sh * scale));
  return { x: Math.round((geo.size - dw) / 2), y: Math.round((geo.size - dh) / 2), width: dw, height: dh };
}

/* ---------------------------------- PNG ---------------------------------- */

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const asBytes = (data) => {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new Error('favicon.notBytes');
};

export function isPng(data) {
  const b = asBytes(data);
  if (b.length < PNG_MAGIC.length) return false;
  return PNG_MAGIC.every((v, i) => b[i] === v);
}

/**
 * Reads the width and the height out of a PNG's IHDR. Only the fixed 25-byte
 * header is looked at: no chunk walking, no loop, nothing to run away with.
 */
export function pngSize(data) {
  const b = asBytes(data);
  if (!isPng(b) || b.length < 24) throw new Error('favicon.notPng');
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (String.fromCharCode(b[12], b[13], b[14], b[15]) !== 'IHDR') throw new Error('favicon.notPng');
  return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
}

/* ---------------------------------- ICO ---------------------------------- */

export const ICO_HEADER_BYTES = 6;
export const ICO_ENTRY_BYTES = 16;

/**
 * Assembles a multi-resolution ICO from already-encoded PNG frames.
 *
 * The container is the 1990s one: a six-byte directory header, then one
 * sixteen-byte entry per frame, then the frames themselves. Everything is
 * little-endian, and a side of 256 is written as the byte 0 — that is the
 * format's own escape, not a rounding mistake.
 *
 * @param {{size:number, data:Uint8Array|ArrayBuffer}[]} frames
 * @returns {ArrayBuffer}
 */
export function buildIco(frames) {
  if (!Array.isArray(frames) || frames.length === 0) throw new Error('favicon.icoEmpty');
  if (frames.length > LIMITS.icoMaxEntries) throw new Error('favicon.icoTooMany');

  const prepared = [];
  const seen = new Set();
  for (const frame of frames) {
    const size = strictInt(frame?.size, 1, 256);
    if (size === null) throw new Error('favicon.icoBadSize');
    if (seen.has(size)) throw new Error('favicon.icoDuplicate');
    seen.add(size);
    const data = asBytes(frame?.data);
    if (!data.length) throw new Error('favicon.icoEmptyFrame');
    if (!isPng(data)) throw new Error('favicon.icoNotPng');
    prepared.push({ size, data });
  }
  prepared.sort((a, b) => a.size - b.size);

  const payload = prepared.reduce((n, f) => n + f.data.length, 0);
  const total = ICO_HEADER_BYTES + ICO_ENTRY_BYTES * prepared.length + payload;
  if (total > LIMITS.icoMaxBytes) throw new Error('favicon.icoTooBig');

  const buffer = new ArrayBuffer(total);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  view.setUint16(0, 0, true);                    // reserved
  view.setUint16(2, 1, true);                    // 1 = icon (2 would be a cursor)
  view.setUint16(4, prepared.length, true);

  let offset = ICO_HEADER_BYTES + ICO_ENTRY_BYTES * prepared.length;
  prepared.forEach((frame, i) => {
    const p = ICO_HEADER_BYTES + ICO_ENTRY_BYTES * i;
    const side = frame.size >= 256 ? 0 : frame.size;
    bytes[p] = side;                             // width
    bytes[p + 1] = side;                         // height
    bytes[p + 2] = 0;                            // palette size, 0 for truecolour
    bytes[p + 3] = 0;                            // reserved
    view.setUint16(p + 4, 1, true);              // colour planes
    view.setUint16(p + 6, 32, true);             // bits per pixel
    view.setUint32(p + 8, frame.data.length, true);
    view.setUint32(p + 12, offset, true);
    bytes.set(frame.data, offset);
    offset += frame.data.length;
  });
  return buffer;
}

/**
 * Reads an ICO's structure back. Written for the test that checks `buildIco`,
 * and just as careful with a file it did not write: the entry count is capped,
 * every offset and every length is checked against the buffer before a byte is
 * touched, and a malformed file throws a named error instead of reading past
 * its end.
 */
export function readIco(input) {
  const bytes = asBytes(input);
  if (bytes.length < ICO_HEADER_BYTES) throw new Error('favicon.icoTruncated');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(0, true) !== 0) throw new Error('favicon.icoBadHeader');
  if (view.getUint16(2, true) !== 1) throw new Error('favicon.icoNotIcon');
  const count = view.getUint16(4, true);
  if (count === 0) throw new Error('favicon.icoEmpty');
  if (count > LIMITS.icoMaxEntries) throw new Error('favicon.icoTooMany');
  if (bytes.length < ICO_HEADER_BYTES + ICO_ENTRY_BYTES * count) throw new Error('favicon.icoTruncated');

  const entries = [];
  for (let i = 0; i < count; i += 1) {
    const p = ICO_HEADER_BYTES + ICO_ENTRY_BYTES * i;
    const length = view.getUint32(p + 8, true);
    const offset = view.getUint32(p + 12, true);
    if (length === 0) throw new Error('favicon.icoEmptyFrame');
    // The two bounds are checked separately, and the sum is compared to the
    // length rather than the length to the sum: `offset + length` on two u32
    // is exact in a double, so there is no overflow to smuggle a read through.
    if (offset < ICO_HEADER_BYTES + ICO_ENTRY_BYTES * count) throw new Error('favicon.icoBadOffset');
    if (offset + length > bytes.length) throw new Error('favicon.icoBadOffset');
    const data = bytes.subarray(offset, offset + length);
    entries.push({
      width: bytes[p] === 0 ? 256 : bytes[p],
      height: bytes[p + 1] === 0 ? 256 : bytes[p + 1],
      planes: view.getUint16(p + 4, true),
      bitCount: view.getUint16(p + 6, true),
      length,
      offset,
      png: isPng(data),
      data,
    });
  }
  return { count, entries };
}

/* -------------------------------- Snippets ------------------------------- */

const ESCAPES = [['&', '&amp;'], ['<', '&lt;'], ['>', '&gt;'], ['"', '&quot;'], ["'", '&#39;']];

/** Escapes the five HTML-special characters, in text nodes and attributes
    alike. The snippet is displayed as text, but it is meant to be pasted into
    a real page: it must be safe there too. */
export function escapeHtml(value) {
  let out = String(value ?? '');
  for (const [char, entity] of ESCAPES) out = out.split(char).join(entity);
  return out;
}

export const MANIFEST_FILE = 'site.webmanifest';

/** The `<head>` block to paste, one line per declaration. */
export function htmlSnippet(options) {
  const o = normalizeOptions(options);
  const url = (file) => escapeHtml(o.path + file);
  const lines = [
    `<link rel="icon" href="${url(ICO_FILE)}" sizes="any">`,
  ];
  for (const asset of ASSETS) {
    if (asset.kind === 'classic') {
      lines.push(`<link rel="icon" type="image/png" sizes="${asset.size}x${asset.size}" href="${url(asset.file)}">`);
    }
  }
  const apple = ASSETS.find((a) => a.kind === 'apple');
  if (apple) lines.push(`<link rel="apple-touch-icon" sizes="${apple.size}x${apple.size}" href="${url(apple.file)}">`);
  lines.push(`<link rel="manifest" href="${url(MANIFEST_FILE)}">`);
  lines.push(`<meta name="theme-color" content="${escapeHtml(o.themeColor)}">`);
  return lines.join('\n');
}

/* `JSON.stringify` produces valid JSON, but a manifest is also something
   people paste into a page. `<`, `>` and `&` are therefore re-encoded as the
   `\uXXXX` escapes JSON already understands: the parsed value is byte for
   byte the same, and a `</script>` inside a name can never close a tag. */
const JSON_ESCAPES = [['<', '\\u003c'], ['>', '\\u003e'], ['&', '\\u0026'],
                      ['\u2028', '\\u2028'], ['\u2029', '\\u2029']];

function safeJson(value) {
  let out = JSON.stringify(value, null, 2);
  for (const [char, escape] of JSON_ESCAPES) out = out.split(char).join(escape);
  return out;
}

/** The web manifest, built as a plain object and serialised by `JSON.stringify`
    — never by pasting values into a template. */
export function manifestSnippet(options) {
  const o = normalizeOptions(options);
  const icons = [];
  for (const asset of ASSETS) {
    if (asset.kind !== 'manifest' && asset.kind !== 'maskable') continue;
    icons.push({
      src: o.path + asset.file,
      sizes: `${asset.size}x${asset.size}`,
      type: 'image/png',
      purpose: asset.kind === 'maskable' ? 'maskable' : 'any',
    });
  }
  const manifest = {
    name: o.name,
    short_name: o.shortName,
    icons,
    theme_color: o.themeColor,
    background_color: o.transparent ? '#ffffff' : o.background,
    display: 'standalone',
    start_url: o.path,
  };
  return safeJson(manifest);
}
