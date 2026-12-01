/* Image container surgery: what a picture file says about you, and how to
   take it back out.

   Nothing here decodes pixels — that is the browser's job, through a canvas.
   What lives here is the byte-level work the browser refuses to do: walking
   JPEG segments, PNG chunks and RIFF/WebP chunks, reading the TIFF tree an
   EXIF block hides, and rebuilding a file with every metadata block removed.
   All of it is pure, so all of it is tested.

   The parser treats its input as hostile, because it is: every length and
   every offset it follows comes from the file itself. Hence the rules kept
   throughout — read nothing outside the buffer, never follow an IFD twice,
   cap the number of entries, and return what could be read rather than
   throwing on the first oddity. */

/** A file bigger than this is refused outright: nothing legitimate needs it. */
export const MAX_FILE = 64 * 1024 * 1024;

/** Decompression-bomb guard. 100 Mpx is ~400 MB of RGBA once decoded. */
export const MAX_PIXELS = 100 * 1000 * 1000;

/** No single side beyond this, whatever the pixel count says. */
export const MAX_DIMENSION = 20000;

/* Caps on what a hostile file may make the parser do. */
const MAX_IFD = 32;                // IFDs visited, all trees together
const MAX_ENTRIES = 512;           // entries read in one IFD
const MAX_STRING = 512;            // characters kept from one value
const MAX_VALUES = 64;             // components kept from one numeric value
const MAX_SEGMENTS = 4096;         // segments/chunks walked in one file
const MAX_XMP_PROPS = 200;         // property names listed from an XMP packet
const MAX_IPTC_RECORDS = 512;      // IIM datasets read from an APP13 block

/* -------------------------------------------------------------------------- */
/*                                  formats                                   */
/* -------------------------------------------------------------------------- */

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const asBytes = (input) => {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  return new Uint8Array(0);
};

const at = (b, i) => (i >= 0 && i < b.length ? b[i] : -1);

const ascii = (b, start, len) => {
  let out = '';
  for (let i = 0; i < len; i++) {
    const c = at(b, start + i);
    if (c < 0) break;
    out += String.fromCharCode(c);
  }
  return out;
};

/**
 * Recognises the container from its magic bytes only — never from the name or
 * the declared MIME type, both of which the file's author controls.
 * Returns `'jpeg' | 'png' | 'webp' | 'gif' | 'avif' | 'bmp' | null`.
 */
export function detectFormat(input) {
  const b = asBytes(input);
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (PNG_MAGIC.every((v, i) => b[i] === v)) return 'png';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return 'webp';
  if (ascii(b, 0, 3) === 'GIF') return 'gif';
  if (ascii(b, 4, 4) === 'ftyp') {
    const brand = ascii(b, 8, 4);
    if (brand === 'avif' || brand === 'avis') return 'avif';
    if (brand.startsWith('hei') || brand === 'mif1' || brand === 'msf1') return 'heic';
  }
  if (b[0] === 0x42 && b[1] === 0x4d) return 'bmp';
  return null;
}

/** The MIME type a format is encoded as. Only the three we can write. */
export const MIME = new Map([
  ['png', 'image/png'],
  ['jpeg', 'image/jpeg'],
  ['webp', 'image/webp'],
]);

/** Extension for an output format. */
export const EXTENSION = new Map([['png', 'png'], ['jpeg', 'jpg'], ['webp', 'webp']]);

/** The formats the tool can write. Reading covers more. */
export const OUTPUT_FORMATS = ['png', 'jpeg', 'webp'];

/** True when the format carries a quality setting. PNG is lossless. */
export const isLossy = (format) => format === 'jpeg' || format === 'webp';

/**
 * Names the exported file: original stem, a suffix, the new extension.
 * The stem is sanitised — a name comes from the file, so it is untrusted.
 */
export function outputName(name, format, suffix = 'clean') {
  const raw = String(name ?? '').split(/[\\/]/).pop() || 'image';
  const stem = raw.replace(/\.[^.]*$/, '') || 'image';
  const safe = stem.replace(/[^\p{L}\p{N} ._-]+/gu, '-').replace(/^[-. ]+|[-. ]+$/g, '').slice(0, 80) || 'image';
  const ext = EXTENSION.get(format) || 'bin';
  return suffix ? `${safe}-${suffix}.${ext}` : `${safe}.${ext}`;
}

/* -------------------------------------------------------------------------- */
/*                        container walk: what is in there                    */
/* -------------------------------------------------------------------------- */

/* A segment is `metadata` when it carries information about the picture rather
   than the picture itself. Those are the ones an export must not contain. */
const META_KINDS = new Set(['exif', 'xmp', 'iptc', 'comment', 'icc', 'unknown-app', 'text', 'time', 'other']);

/** True when the segment kind is one an export is expected to be free of. */
export const isMetadataKind = (kind) => META_KINDS.has(kind);

function jpegSegments(b) {
  const out = [];
  const warnings = [];
  if (!(b[0] === 0xff && b[1] === 0xd8)) return { segments: out, warnings: ['truncated'] };
  let i = 2;
  let guard = 0;
  while (i + 1 < b.length && guard++ < MAX_SEGMENTS) {
    if (b[i] !== 0xff) { warnings.push('desync'); break; }
    let marker = b[i + 1];
    // A run of 0xFF fill bytes is legal between segments.
    let j = i + 1;
    while (marker === 0xff && j + 1 < b.length) { j++; marker = b[j]; }
    if (marker === 0xd9) break;                                  // EOI
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i = j + 1; continue; }
    const lenAt = j + 1;
    if (lenAt + 1 >= b.length) { warnings.push('truncated'); break; }
    const len = (b[lenAt] << 8) | b[lenAt + 1];
    if (len < 2 || lenAt + len > b.length) { warnings.push('truncated'); break; }
    const body = lenAt + 2;
    const bodyLen = len - 2;
    let kind = 'structure';
    let name = `FF${marker.toString(16).toUpperCase().padStart(2, '0')}`;
    if (marker === 0xfe) { kind = 'comment'; name = 'COM'; }
    else if (marker >= 0xe0 && marker <= 0xef) {
      name = `APP${marker - 0xe0}`;
      const tag = ascii(b, body, Math.min(32, bodyLen));
      if (tag.startsWith('Exif\0')) kind = 'exif';
      else if (tag.startsWith('http://ns.adobe.com/xap/1.0/')) kind = 'xmp';
      else if (tag.startsWith('http://ns.adobe.com/xmp/extension/')) kind = 'xmp';
      else if (tag.startsWith('Photoshop 3.0\0')) kind = 'iptc';
      else if (tag.startsWith('ICC_PROFILE')) kind = 'icc';
      else if (marker === 0xe0 && tag.startsWith('JFIF')) kind = 'structure';
      else if (marker === 0xe0 && tag.startsWith('JFXX')) kind = 'structure';
      else kind = 'unknown-app';
    }
    out.push({ kind, name, marker, start: i, headerEnd: body, end: body + bodyLen, size: bodyLen });
    i = body + bodyLen;
    if (marker === 0xda) break;   // SOS: entropy-coded data follows, stop walking
  }
  if (guard >= MAX_SEGMENTS) warnings.push('too-many-segments');
  return { segments: out, warnings };
}

const u32be = (b, i) => (at(b, i) < 0 || i + 3 >= b.length ? -1
  : ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3]);
const u32le = (b, i) => (at(b, i) < 0 || i + 3 >= b.length ? -1
  : b[i] + (b[i + 1] << 8) + (b[i + 2] << 16) + ((b[i + 3] << 24) >>> 0));

const PNG_META_CHUNKS = new Map([
  ['tEXt', 'text'], ['zTXt', 'text'], ['iTXt', 'text'],
  ['eXIf', 'exif'], ['tIME', 'time'], ['iCCP', 'icc'], ['dSIG', 'other'],
]);

function pngChunks(b) {
  const out = [];
  const warnings = [];
  let i = 8;
  let guard = 0;
  while (i + 8 <= b.length && guard++ < MAX_SEGMENTS) {
    const len = u32be(b, i);
    const type = ascii(b, i + 4, 4);
    if (len < 0 || len > b.length || i + 12 + len > b.length) { warnings.push('truncated'); break; }
    let kind = PNG_META_CHUNKS.get(type) || 'structure';
    // An iTXt keyed on XMP is an XMP packet, not a plain comment.
    if (type === 'iTXt' && ascii(b, i + 8, 17) === 'XML:com.adobe.xmp') kind = 'xmp';
    out.push({ kind, name: type, start: i, headerEnd: i + 8, end: i + 12 + len, size: len });
    i += 12 + len;
    if (type === 'IEND') break;
  }
  if (guard >= MAX_SEGMENTS) warnings.push('too-many-segments');
  return { segments: out, warnings };
}

const WEBP_META_CHUNKS = new Map([['EXIF', 'exif'], ['XMP ', 'xmp'], ['ICCP', 'icc']]);

function webpChunks(b) {
  const out = [];
  const warnings = [];
  const riff = u32le(b, 4);
  const limit = riff > 0 ? Math.min(b.length, 8 + riff) : b.length;
  let i = 12;
  let guard = 0;
  while (i + 8 <= limit && guard++ < MAX_SEGMENTS) {
    const type = ascii(b, i, 4);
    const len = u32le(b, i + 4);
    if (len < 0 || i + 8 + len > limit) { warnings.push('truncated'); break; }
    const padded = len + (len % 2);
    out.push({
      kind: WEBP_META_CHUNKS.get(type) || 'structure',
      name: type.trim() || type, start: i, headerEnd: i + 8, end: i + 8 + len, size: len, padded,
    });
    i += 8 + padded;
  }
  if (guard >= MAX_SEGMENTS) warnings.push('too-many-segments');
  return { segments: out, warnings };
}

/**
 * Lists the top-level blocks of a picture file: JPEG segments, PNG chunks or
 * RIFF chunks, each tagged with what it carries. Never throws — a malformed
 * file yields what could be walked plus a warning.
 */
export function scanSegments(input) {
  const b = asBytes(input);
  const format = detectFormat(b);
  let walked = { segments: [], warnings: [] };
  if (format === 'jpeg') walked = jpegSegments(b);
  else if (format === 'png') walked = pngChunks(b);
  else if (format === 'webp') walked = webpChunks(b);
  else if (format) walked = { segments: [], warnings: ['unsupported-container'] };
  else walked = { segments: [], warnings: ['unknown-format'] };
  return { format, segments: walked.segments, warnings: walked.warnings };
}

/**
 * The metadata blocks a file still carries. An export is clean when this is
 * empty — which is what the tests assert on the produced bytes, rather than
 * trusting the canvas to have dropped everything.
 */
export function metadataSegments(input) {
  return scanSegments(input).segments.filter((s) => isMetadataKind(s.kind));
}

/* -------------------------------------------------------------------------- */
/*                              stripping metadata                            */
/* -------------------------------------------------------------------------- */

function concat(parts, total) {
  const out = new Uint8Array(total);
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}

/**
 * Rebuilds the file without a single metadata block. Re-encoding through a
 * canvas already drops them; this pass is what makes the guarantee checkable
 * instead of merely likely, and it is the one the export runs last.
 *
 * Unknown or unsupported containers come back untouched, with `stripped: 0` —
 * refusing quietly beats returning something corrupt.
 */
export function stripMetadata(input) {
  const b = asBytes(input);
  const { format, segments, warnings } = scanSegments(b);
  if (!format || segments.length === 0) return { bytes: b, format, stripped: 0, removed: [], warnings };

  const drop = segments.filter((s) => isMetadataKind(s.kind));
  if (drop.length === 0) return { bytes: b, format, stripped: 0, removed: [], warnings };

  const keep = [];
  let total = 0;
  let cursor = 0;
  const push = (start, end) => {
    if (end > start) { keep.push(b.subarray(start, end)); total += end - start; }
  };
  for (const seg of drop) {
    const end = format === 'webp' ? seg.start + 8 + (seg.padded ?? seg.size) : seg.end;
    push(cursor, seg.start);
    cursor = end;
  }
  push(cursor, b.length);
  let out = concat(keep, total);

  if (format === 'webp') out = fixRiff(out);
  return { bytes: out, format, stripped: drop.length, removed: drop.map((s) => s.name), warnings };
}

/* A WebP whose chunks moved needs its RIFF length rewritten, and its VP8X
   feature flags cleared, or a decoder still expects the blocks we removed. */
function fixRiff(b) {
  if (b.length < 12) return b;
  const size = b.length - 8;
  b[4] = size & 0xff; b[5] = (size >> 8) & 0xff; b[6] = (size >> 16) & 0xff; b[7] = (size >>> 24) & 0xff;
  if (ascii(b, 12, 4) === 'VP8X' && b.length > 21) {
    b[20] &= ~0b00101100;   // ICC (0x20), EXIF (0x08), XMP (0x04)
  }
  return b;
}

/**
 * Returns the JPEG with a minimal EXIF block declaring `orientation`, and
 * nothing else. It exists for one job: letting a tool ask the browser, at run
 * time, whether it already applies the orientation tag itself — a question
 * no feature-detection flag answers, and getting it wrong turns a portrait
 * photo on its side.
 *
 * Anything that is not a JPEG comes back untouched.
 */
export function withOrientation(input, orientation = 1) {
  const b = asBytes(input);
  if (detectFormat(b) !== 'jpeg') return b;
  const o = Math.min(8, Math.max(1, Math.round(Number(orientation) || 1)));
  const tiff = Uint8Array.from([
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,     // MM, 42, IFD0 at 8
    0x00, 0x01,                                         // one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01,     // Orientation, SHORT, count 1
    (o >> 8) & 0xff, o & 0xff, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,                             // no next IFD
  ]);
  const header = Uint8Array.from([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]);   // "Exif\0\0"
  const len = header.length + tiff.length + 2;
  const app1 = Uint8Array.from([0xff, 0xe1, (len >> 8) & 0xff, len & 0xff]);
  const total = 2 + app1.length + header.length + tiff.length + (b.length - 2);
  return concat([b.subarray(0, 2), app1, header, tiff, b.subarray(2)], total);
}

/* -------------------------------------------------------------------------- */
/*                                 EXIF / TIFF                                */
/* -------------------------------------------------------------------------- */

const TYPE_SIZE = new Map([[1, 1], [2, 1], [3, 2], [4, 4], [5, 8], [6, 1], [7, 1], [8, 2], [9, 4], [10, 8], [11, 4], [12, 8]]);

const TAGS = new Map([
  [0x0100, 'ImageWidth'], [0x0101, 'ImageLength'], [0x010e, 'ImageDescription'],
  [0x010f, 'Make'], [0x0110, 'Model'], [0x0112, 'Orientation'],
  [0x011a, 'XResolution'], [0x011b, 'YResolution'], [0x0128, 'ResolutionUnit'],
  [0x0131, 'Software'], [0x0132, 'DateTime'], [0x013b, 'Artist'],
  [0x8298, 'Copyright'], [0x829a, 'ExposureTime'], [0x829d, 'FNumber'],
  [0x8769, 'ExifIFDPointer'], [0x8822, 'ExposureProgram'], [0x8825, 'GPSIFDPointer'],
  [0x8827, 'ISOSpeedRatings'], [0x9000, 'ExifVersion'],
  [0x9003, 'DateTimeOriginal'], [0x9004, 'DateTimeDigitized'],
  [0x9010, 'OffsetTime'], [0x9011, 'OffsetTimeOriginal'], [0x9012, 'OffsetTimeDigitized'],
  [0x9201, 'ShutterSpeedValue'], [0x9202, 'ApertureValue'], [0x9204, 'ExposureBiasValue'],
  [0x9207, 'MeteringMode'], [0x9209, 'Flash'], [0x920a, 'FocalLength'],
  [0x927c, 'MakerNote'], [0x9286, 'UserComment'],
  [0xa000, 'FlashpixVersion'], [0xa001, 'ColorSpace'],
  [0xa002, 'PixelXDimension'], [0xa003, 'PixelYDimension'], [0xa005, 'InteroperabilityIFDPointer'],
  [0xa402, 'ExposureMode'], [0xa403, 'WhiteBalance'], [0xa404, 'DigitalZoomRatio'],
  [0xa405, 'FocalLengthIn35mmFilm'], [0xa406, 'SceneCaptureType'],
  [0xa420, 'ImageUniqueID'], [0xa430, 'CameraOwnerName'], [0xa431, 'BodySerialNumber'],
  [0xa432, 'LensSpecification'], [0xa433, 'LensMake'], [0xa434, 'LensModel'], [0xa435, 'LensSerialNumber'],
]);

const GPS_TAGS = new Map([
  [0x0000, 'GPSVersionID'], [0x0001, 'GPSLatitudeRef'], [0x0002, 'GPSLatitude'],
  [0x0003, 'GPSLongitudeRef'], [0x0004, 'GPSLongitude'], [0x0005, 'GPSAltitudeRef'],
  [0x0006, 'GPSAltitude'], [0x0007, 'GPSTimeStamp'], [0x0008, 'GPSSatellites'],
  [0x0009, 'GPSStatus'], [0x000c, 'GPSSpeedRef'], [0x000d, 'GPSSpeed'],
  [0x0010, 'GPSImgDirectionRef'], [0x0011, 'GPSImgDirection'],
  [0x0012, 'GPSMapDatum'], [0x0013, 'GPSDestLatitudeRef'], [0x0014, 'GPSDestLatitude'],
  [0x0015, 'GPSDestLongitudeRef'], [0x0016, 'GPSDestLongitude'],
  [0x001d, 'GPSDateStamp'], [0x001f, 'GPSHPositioningError'],
]);

/* What the spec calls sensitive: where, when, which body, which software. */
const SENSITIVE_TAGS = new Set([
  'Software', 'DateTime', 'DateTimeOriginal', 'DateTimeDigitized',
  'OffsetTime', 'OffsetTimeOriginal', 'OffsetTimeDigitized',
  'Artist', 'Copyright', 'CameraOwnerName', 'BodySerialNumber', 'LensSerialNumber',
  'ImageUniqueID', 'UserComment', 'MakerNote',
]);

/** Says whether a metadata entry identifies the photographer, the moment or
    the device. Group `gps` is sensitive whole — a coordinate is a home. */
export function isSensitive(group, tag) {
  if (group === 'gps') return true;
  const name = String(tag ?? '');
  if (SENSITIVE_TAGS.has(name)) return true;
  return /serial|gps|geo|location|date|creat|owner|author|artist|software|creatortool/i.test(name);
}

class Reader {
  constructor(bytes, little) { this.b = bytes; this.le = little; }
  u16(i) {
    if (i < 0 || i + 1 >= this.b.length) return null;
    return this.le ? this.b[i] | (this.b[i + 1] << 8) : (this.b[i] << 8) | this.b[i + 1];
  }
  u32(i) {
    if (i < 0 || i + 3 >= this.b.length) return null;
    return this.le ? u32le(this.b, i) : u32be(this.b, i);
  }
  i32(i) { const v = this.u32(i); return v === null ? null : (v | 0); }
}

const cleanString = (s) => s.replace(/\0[\s\S]*$/, '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_STRING);

function readValue(r, type, count, valueAt) {
  const unit = TYPE_SIZE.get(type);
  if (!unit) return null;
  const total = unit * count;
  if (!Number.isSafeInteger(total) || total < 0) return null;
  const start = total <= 4 ? valueAt : r.u32(valueAt);
  if (start === null || start < 0 || start + total > r.b.length) return null;

  if (type === 2) {                              // ASCII
    return cleanString(ascii(r.b, start, Math.min(count, MAX_STRING + 1)));
  }
  if (type === 7 || type === 1 || type === 6) {  // UNDEFINED / BYTE
    const n = Math.min(count, MAX_VALUES);
    const out = [];
    for (let i = 0; i < n; i++) out.push(r.b[start + i]);
    return { bytes: out, truncated: count > n, count };
  }
  const n = Math.min(count, MAX_VALUES);
  const out = [];
  for (let i = 0; i < n; i++) {
    const o = start + i * unit;
    if (type === 3) out.push(r.u16(o));
    else if (type === 8) { const v = r.u16(o); out.push(v === null ? null : (v << 16) >> 16); }
    else if (type === 4) out.push(r.u32(o));
    else if (type === 9) out.push(r.i32(o));
    else if (type === 5 || type === 10) {
      const a = type === 5 ? r.u32(o) : r.i32(o);
      const b2 = type === 5 ? r.u32(o + 4) : r.i32(o + 4);
      if (a === null || b2 === null) out.push(null);
      else out.push({ n: a, d: b2 });
    } else out.push(null);
  }
  return { values: out, truncated: count > n, count };
}

const ratio = (v) => (v && typeof v === 'object' && 'n' in v ? (v.d ? v.n / v.d : null) : v);

/** Renders a parsed value as text. Never as HTML: this string is the file
    author's, and the UI puts it in a `textContent`. */
export function formatValue(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (value.bytes) {
    const printable = value.bytes.every((c) => c >= 0x20 && c < 0x7f);
    const text = printable ? cleanString(value.bytes.map((c) => String.fromCharCode(c)).join('')) : '';
    if (text) return text + (value.truncated ? '…' : '');
    return `${value.count} octet(s)`;
  }
  const parts = (value.values || []).map((v) => {
    if (v === null) return '?';
    if (typeof v === 'object') return v.d === 1 ? String(v.n) : `${v.n}/${v.d}`;
    return String(v);
  });
  return parts.join(', ') + (value.truncated ? ' …' : '');
}

/**
 * Walks a TIFF block — the payload of an EXIF segment, minus its `Exif\0\0`
 * header. Bounded on every axis: offsets are checked against the buffer, an
 * IFD already seen is never followed again, and both the number of IFDs and
 * the number of entries per IFD are capped.
 */
export function parseTiff(input) {
  const b = asBytes(input);
  const entries = [];
  const warnings = [];
  if (b.length < 8) return { entries, warnings: ['truncated'], orientation: 1 };

  const order = ascii(b, 0, 2);
  if (order !== 'II' && order !== 'MM') return { entries, warnings: ['bad-byte-order'], orientation: 1 };
  const r = new Reader(b, order === 'II');
  if (r.u16(2) !== 42) warnings.push('bad-magic');

  const seen = new Set();
  let ifdBudget = MAX_IFD;
  let orientation = 1;

  const queue = [{ offset: r.u32(4), group: 'ifd0' }];
  while (queue.length && ifdBudget-- > 0) {
    const { offset, group } = queue.shift();
    if (offset === null || offset < 8 || offset + 2 > b.length) { warnings.push('bad-offset'); continue; }
    if (seen.has(offset)) { warnings.push('ifd-loop'); continue; }
    seen.add(offset);

    const count = r.u16(offset);
    if (count === null) { warnings.push('truncated'); continue; }
    if (count > MAX_ENTRIES) warnings.push('too-many-entries');
    const n = Math.min(count, MAX_ENTRIES);
    if (offset + 2 + n * 12 > b.length) { warnings.push('truncated'); continue; }

    for (let i = 0; i < n; i++) {
      const e = offset + 2 + i * 12;
      const tag = r.u16(e);
      const type = r.u16(e + 2);
      const cnt = r.u32(e + 4);
      if (tag === null || type === null || cnt === null) { warnings.push('truncated'); break; }

      const name = (group === 'gps' ? GPS_TAGS.get(tag) : TAGS.get(tag)) || `0x${tag.toString(16).padStart(4, '0')}`;
      if (name === 'ExifIFDPointer' || name === 'GPSIFDPointer' || name === 'InteroperabilityIFDPointer') {
        const target = r.u32(e + 8);
        const sub = name === 'GPSIFDPointer' ? 'gps' : (name === 'ExifIFDPointer' ? 'exif' : 'interop');
        if (target !== null && !seen.has(target)) queue.push({ offset: target, group: sub });
        continue;
      }
      const value = readValue(r, type, cnt, e + 8);
      if (value === null) { warnings.push('bad-offset'); continue; }
      if (name === 'Orientation') {
        const o = value.values?.[0];
        if (Number.isInteger(o) && o >= 1 && o <= 8) orientation = o;
      }
      entries.push({ group, tag, name, type, value, text: formatValue(value), sensitive: isSensitive(group, name) });
    }

    if (group === 'ifd0') {
      const next = r.u32(offset + 2 + n * 12);
      if (next) queue.push({ offset: next, group: 'ifd1' });
    }
  }
  if (ifdBudget < 0) warnings.push('too-many-ifds');
  return { entries, warnings: [...new Set(warnings)], orientation };
}

/**
 * Turns the GPS entries into decimal degrees, when both a coordinate and its
 * hemisphere are present. `null` when the picture says nothing about where it
 * was taken — which is the state we are trying to reach.
 */
export function gpsPosition(entries) {
  const find = (name) => entries.find((e) => e.group === 'gps' && e.name === name);
  const dms = (entry) => {
    const v = entry?.value?.values;
    if (!v || v.length < 3) return null;
    const [d, m, s] = v.map(ratio);
    if ([d, m, s].some((x) => typeof x !== 'number' || !Number.isFinite(x))) return null;
    return d + m / 60 + s / 3600;
  };
  const lat = dms(find('GPSLatitude'));
  const lon = dms(find('GPSLongitude'));
  if (lat === null || lon === null) return null;
  const latRef = (find('GPSLatitudeRef')?.text || 'N').toUpperCase();
  const lonRef = (find('GPSLongitudeRef')?.text || 'E').toUpperCase();
  const signed = (v, ref, neg) => (ref.startsWith(neg) ? -v : v);
  const latitude = signed(lat, latRef, 'S');
  const longitude = signed(lon, lonRef, 'W');
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude, text: `${latitude.toFixed(6)}, ${longitude.toFixed(6)}` };
}

/* -------------------------------------------------------------------------- */
/*                                  XMP, IPTC                                 */
/* -------------------------------------------------------------------------- */

/**
 * Lists the property names an XMP packet declares. It does not build a DOM
 * and does not resolve entities: an XMP packet is untrusted XML, and all the
 * UI needs is which properties are present and their short text values.
 */
export function parseXmp(text) {
  const src = String(text ?? '').slice(0, 512 * 1024);
  const seen = new Map();
  const add = (name, value) => {
    if (seen.size >= MAX_XMP_PROPS || !name) return;
    const key = name.slice(0, 120);
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return;   // never a live key anyway
    const prev = seen.get(key);
    if (!prev || (!prev.text && value)) seen.set(key, { name: key, text: cleanString(String(value || '')) });
  };

  // The closing `<` is looked ahead at, not consumed: swallowing it would hide
  // the very next element, which is how nested XMP loses half its properties.
  const element = /<([A-Za-z][\w.-]*:[\w.-]+)(?:\s[^>]{0,2000})?>([^<]{0,600})(?=<)/g;
  for (let m = element.exec(src), guard = 0; m && guard < MAX_XMP_PROPS * 4; m = element.exec(src), guard++) {
    add(m[1], m[2]);
  }
  const attribute = /\s([A-Za-z][\w.-]*:[\w.-]+)="([^"]{0,600})"/g;
  for (let m = attribute.exec(src), guard = 0; m && guard < MAX_XMP_PROPS * 4; m = attribute.exec(src), guard++) {
    if (!/^xmlns:/.test(m[1])) add(m[1], m[2]);
  }
  return [...seen.values()].map((p) => ({ ...p, sensitive: isSensitive('xmp', p.name.split(':').pop()) }));
}

const IPTC_DATASETS = new Map([
  [5, 'ObjectName'], [10, 'Urgency'], [15, 'Category'], [20, 'SupplementalCategory'],
  [25, 'Keywords'], [40, 'SpecialInstructions'], [55, 'DateCreated'], [60, 'TimeCreated'],
  [62, 'DigitalCreationDate'], [63, 'DigitalCreationTime'],
  [65, 'OriginatingProgram'], [70, 'ProgramVersion'], [80, 'Byline'], [85, 'BylineTitle'],
  [90, 'City'], [92, 'SubLocation'], [95, 'ProvinceState'], [100, 'CountryCode'],
  [101, 'CountryName'], [103, 'TransmissionReference'], [105, 'Headline'],
  [110, 'Credit'], [115, 'Source'], [116, 'CopyrightNotice'], [118, 'Contact'], [120, 'Caption'],
  [122, 'WriterEditor'],
]);

/**
 * Reads the IIM datasets out of a Photoshop APP13 block. Every length comes
 * from the file, so every read is bounded and the loop is capped.
 */
export function parseIptc(input) {
  const b = asBytes(input);
  const out = [];
  let i = 0;
  let guard = 0;
  while (i + 4 < b.length && guard++ < MAX_IPTC_RECORDS) {
    if (b[i] !== 0x1c) { i++; continue; }
    const record = b[i + 1];
    const dataset = b[i + 2];
    let len = (b[i + 3] << 8) | b[i + 4];
    let head = 5;
    if (len & 0x8000) {                       // extended dataset: 4-byte length
      const size = len & 0x7fff;
      if (size !== 4 || i + 9 > b.length) break;
      len = u32be(b, i + 5);
      head = 9;
    }
    if (len < 0 || i + head + len > b.length) break;
    if (record === 2) {
      const name = IPTC_DATASETS.get(dataset) || `2:${dataset}`;
      const text = cleanString(ascii(b, i + head, Math.min(len, MAX_STRING + 1)));
      out.push({ dataset, name, text, sensitive: isSensitive('iptc', name) });
    }
    i += head + len;
  }
  return out;
}

/** Finds the IPTC IIM payload inside a Photoshop 3.0 image-resource block. */
export function findIptcBlock(input) {
  const b = asBytes(input);
  let i = 0;
  let guard = 0;
  while (i + 12 <= b.length && guard++ < MAX_SEGMENTS) {
    if (ascii(b, i, 4) !== '8BIM') { i++; continue; }
    const id = (b[i + 4] << 8) | b[i + 5];
    const nameLen = b[i + 6];
    let p = i + 6 + 1 + nameLen;
    p += p % 2;                                   // Pascal name is padded to even
    const size = u32be(b, p);
    if (size < 0 || p + 4 + size > b.length) break;
    if (id === 0x0404) return b.subarray(p + 4, p + 4 + size);
    i = p + 4 + size + (size % 2);
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/*                          the whole picture, read out                       */
/* -------------------------------------------------------------------------- */

const EXIF_HEADER = 'Exif\0\0';

/**
 * Everything a file says about itself: EXIF entries, XMP properties, IPTC
 * datasets, the orientation to apply, and the GPS fix if it kept one.
 *
 * Returns a plain report — arrays of entries, no dynamic object keys, so a
 * `__proto__` coming out of a file can never become a live property.
 */
export function readMetadata(input) {
  const b = asBytes(input);
  const { format, segments, warnings } = scanSegments(b);
  const report = {
    format, orientation: 1, exif: [], xmp: [], iptc: [], gps: null,
    segments, warnings: [...warnings], hasMetadata: false,
  };

  for (const seg of segments) {
    if (seg.kind === 'exif') {
      let start = seg.headerEnd;
      let end = seg.end;
      if (format === 'jpeg' && ascii(b, start, 6) === EXIF_HEADER) start += 6;
      if (end <= start) continue;
      const tiff = parseTiff(b.subarray(start, end));
      report.exif.push(...tiff.entries);
      report.warnings.push(...tiff.warnings);
      if (tiff.orientation !== 1) report.orientation = tiff.orientation;
    } else if (seg.kind === 'xmp') {
      const text = ascii(b, seg.headerEnd, Math.min(seg.size, 512 * 1024));
      const packet = text.slice(text.indexOf('<x:xmpmeta') >= 0 ? text.indexOf('<x:xmpmeta') : 0);
      report.xmp.push(...parseXmp(packet));
    } else if (seg.kind === 'iptc') {
      const block = findIptcBlock(b.subarray(seg.headerEnd, seg.end));
      if (block) report.iptc.push(...parseIptc(block));
    }
  }

  report.gps = gpsPosition(report.exif);
  report.warnings = [...new Set(report.warnings)];
  report.hasMetadata = segments.some((s) => isMetadataKind(s.kind));
  report.sensitiveCount = report.exif.filter((e) => e.sensitive).length
    + report.xmp.filter((e) => e.sensitive).length
    + report.iptc.filter((e) => e.sensitive).length;
  return report;
}

/* -------------------------------------------------------------------------- */
/*                             orientation and size                           */
/* -------------------------------------------------------------------------- */

/**
 * The canvas transform that bakes an EXIF orientation into the pixels — the
 * step without which stripping the tag silently rotates the picture.
 * Returns the matrix to pass to `setTransform`, for a target of size
 * `orientedSize(orientation, w, h)`.
 */
export function orientationTransform(orientation, width, height) {
  const w = Math.max(0, Math.round(Number(width) || 0));
  const h = Math.max(0, Math.round(Number(height) || 0));
  switch (Number(orientation)) {
    case 2: return { a: -1, b: 0, c: 0, d: 1, e: w, f: 0 };
    case 3: return { a: -1, b: 0, c: 0, d: -1, e: w, f: h };
    case 4: return { a: 1, b: 0, c: 0, d: -1, e: 0, f: h };
    case 5: return { a: 0, b: 1, c: 1, d: 0, e: 0, f: 0 };
    case 6: return { a: 0, b: 1, c: -1, d: 0, e: h, f: 0 };
    case 7: return { a: 0, b: -1, c: -1, d: 0, e: h, f: w };
    case 8: return { a: 0, b: -1, c: 1, d: 0, e: 0, f: w };
    default: return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  }
}

/** True when the orientation swaps width and height. */
export const swapsAxes = (orientation) => [5, 6, 7, 8].includes(Number(orientation));

/** The size a picture takes once its orientation is applied to the pixels. */
export function orientedSize(orientation, width, height) {
  const w = Math.max(0, Math.round(Number(width) || 0));
  const h = Math.max(0, Math.round(Number(height) || 0));
  return swapsAxes(orientation) ? { width: h, height: w } : { width: w, height: h };
}

/**
 * The target size, from whichever of the three ways of asking for it the user
 * picked: a width, a height, or a percentage. The ratio is kept unless both
 * sides are given and `keepRatio` is off.
 *
 * Always lands on at least 1×1, never past `MAX_DIMENSION` or `MAX_PIXELS`,
 * and says so in `clamped` rather than silently obeying an absurd request.
 */
export function computeResize({ mode = 'none', width, height, percent, srcWidth, srcHeight, keepRatio = true } = {}) {
  const sw = Math.max(1, Math.round(Number(srcWidth) || 0));
  const sh = Math.max(1, Math.round(Number(srcHeight) || 0));
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);

  let w = sw;
  let h = sh;
  if (mode === 'width') {
    const target = num(width);
    if (target === null) return { width: sw, height: sh, clamped: false, invalid: true };
    w = Math.round(target);
    h = keepRatio ? Math.round((w * sh) / sw) : (num(height) ? Math.round(num(height)) : sh);
  } else if (mode === 'height') {
    const target = num(height);
    if (target === null) return { width: sw, height: sh, clamped: false, invalid: true };
    h = Math.round(target);
    w = keepRatio ? Math.round((h * sw) / sh) : (num(width) ? Math.round(num(width)) : sw);
  } else if (mode === 'percent') {
    const p = num(percent);
    if (p === null) return { width: sw, height: sh, clamped: false, invalid: true };
    const factor = Math.min(1000, p) / 100;
    w = Math.round(sw * factor);
    h = Math.round(sh * factor);
  } else if (mode === 'fit') {
    const bw = num(width) || sw;
    const bh = num(height) || sh;
    const factor = Math.min(bw / sw, bh / sh);
    w = Math.round(sw * factor);
    h = Math.round(sh * factor);
  }

  w = Math.max(1, w);
  h = Math.max(1, h);
  let clamped = false;
  const scale = Math.min(1, MAX_DIMENSION / Math.max(w, h), Math.sqrt(MAX_PIXELS / (w * h)));
  if (scale < 1) {
    clamped = true;
    w = Math.max(1, Math.floor(w * scale));
    h = Math.max(1, Math.floor(h * scale));
  }
  return { width: w, height: h, clamped, invalid: false };
}

/**
 * Halving steps between a source and a target size. Downscaling in one go
 * makes a canvas alias badly; halving until the last factor is above one half
 * is the cheap fix, and it is arithmetic, so it is tested.
 */
export function resampleSteps(srcWidth, srcHeight, dstWidth, dstHeight, maxSteps = 16) {
  const steps = [];
  let w = Math.max(1, Math.round(Number(srcWidth) || 1));
  let h = Math.max(1, Math.round(Number(srcHeight) || 1));
  const dw = Math.max(1, Math.round(Number(dstWidth) || 1));
  const dh = Math.max(1, Math.round(Number(dstHeight) || 1));
  let guard = 0;
  while ((w > dw * 2 || h > dh * 2) && guard++ < maxSteps) {
    w = Math.max(dw, Math.round(w / 2));
    h = Math.max(dh, Math.round(h / 2));
    if (w === dw && h === dh) break;
    steps.push({ width: w, height: h });
  }
  steps.push({ width: dw, height: dh });
  return steps;
}

/**
 * Refuses a file before it is decoded. Size and declared dimensions are the
 * two things a decompression bomb lies about, so both are checked — the
 * second once the browser has told us the intrinsic size.
 */
export function checkSize({ bytes, width, height } = {}) {
  if (Number(bytes) > MAX_FILE) return { ok: false, reason: 'file-too-big' };
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w > MAX_DIMENSION || h > MAX_DIMENSION) return { ok: false, reason: 'dimension-too-big' };
  if (w * h > MAX_PIXELS) return { ok: false, reason: 'too-many-pixels' };
  return { ok: true, reason: null };
}

/** A quality slider value, kept inside the range `toBlob` accepts. */
export const clampQuality = (q) => Math.min(1, Math.max(0.05, Number.isFinite(Number(q)) ? Number(q) / 100 : 0.85));
