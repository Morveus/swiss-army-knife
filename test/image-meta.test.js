/* The image tool. The pixels are the browser's business; what is
   testable under Node is everything that reads and rewrites the container —
   which is precisely the part with a security promise attached.

   Two claims matter here and are asserted on real bytes rather than on
   intentions: an EXIF parser fed a hostile file must come back, bounded, with
   whatever it could read; and an export must contain no metadata segment at
   all — read back from the produced bytes, not deduced from "the canvas
   re-encodes, so it must be fine". */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  MAX_FILE, MAX_PIXELS, MAX_DIMENSION, OUTPUT_FORMATS, MIME, EXTENSION, isLossy,
  detectFormat, scanSegments, metadataSegments, stripMetadata, isMetadataKind,
  parseTiff, parseXmp, parseIptc, findIptcBlock, readMetadata, gpsPosition,
  formatValue, isSensitive, orientationTransform, orientedSize, swapsAxes,
  computeResize, resampleSteps, checkSize, clampQuality, outputName, withOrientation,
} from '../public/js/lib/image-meta.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

const SOURCE = readFileSync(new URL('../public/js/tools/image-convert.js', import.meta.url), 'utf8');
const LIB = readFileSync(new URL('../public/js/lib/image-meta.js', import.meta.url), 'utf8');

/* ---------------------------- synthetic files ----------------------------- */

const u8 = (...parts) => {
  const arrays = parts.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let i = 0;
  for (const a of arrays) { out.set(a, i); i += a.length; }
  return out;
};
const str = (s) => Uint8Array.from([...s].map((c) => c.charCodeAt(0) & 0xff));
const be16 = (n) => Uint8Array.from([(n >> 8) & 0xff, n & 0xff]);
const be32 = (n) => Uint8Array.from([(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
const le32 = (n) => Uint8Array.from([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff]);

/** A big-endian TIFF block: IFD0 entries, plus an optional GPS sub-IFD. */
function tiff({ entries = [], gps = [] } = {}) {
  // Layout: header (8) | IFD0 | [GPS IFD] | heap
  const all = gps.length ? [...entries, { tag: 0x8825, type: 4, count: 1, pointer: true }] : entries;
  const ifd0Size = 2 + all.length * 12 + 4;
  const gpsOffset = 8 + ifd0Size;
  const gpsSize = gps.length ? 2 + gps.length * 12 + 4 : 0;
  let heapAt = 8 + ifd0Size + gpsSize;

  const heap = [];
  const encodeEntry = (e) => {
    if (e.pointer) return u8(be16(e.tag), be16(4), be32(1), be32(gpsOffset));
    const payload = e.bytes;
    if (payload.length <= 4) {
      const padded = new Uint8Array(4);
      padded.set(payload, 0);
      return u8(be16(e.tag), be16(e.type), be32(e.count), padded);
    }
    const offset = heapAt;
    heap.push(payload);
    heapAt += payload.length + (payload.length % 2);
    if (payload.length % 2) heap.push(Uint8Array.from([0]));
    return u8(be16(e.tag), be16(e.type), be32(e.count), be32(offset));
  };

  const ifd0 = u8(be16(all.length), ...all.map(encodeEntry), be32(0));
  const gpsIfd = gps.length ? u8(be16(gps.length), ...gps.map(encodeEntry), be32(0)) : new Uint8Array(0);
  return u8(str('MM'), be16(42), be32(8), ifd0, gpsIfd, ...heap);
}

const asciiEntry = (tag, value) => {
  const bytes = u8(str(value), [0]);
  return { tag, type: 2, count: bytes.length, bytes };
};
const shortEntry = (tag, value) => ({ tag, type: 3, count: 1, bytes: be16(value) });
const rationalTriplet = (tag, triples) => ({
  tag, type: 5, count: triples.length,
  bytes: u8(...triples.flatMap(([n, d]) => [be32(n), be32(d)])),
});

const jpegSegment = (marker, payload) => u8([0xff, marker], be16(payload.length + 2), payload);

/** A JPEG carrying whatever segments are asked for, plus a minimal SOS/EOI. */
function jpeg({ exif = null, xmp = null, iptc = null, comment = null, jfif = true } = {}) {
  const parts = [Uint8Array.from([0xff, 0xd8])];
  if (jfif) parts.push(jpegSegment(0xe0, u8(str('JFIF'), [0, 1, 1, 0], be16(1), be16(1), [0, 0])));
  if (exif) parts.push(jpegSegment(0xe1, u8(str('Exif'), [0, 0], exif)));
  if (xmp) parts.push(jpegSegment(0xe1, u8(str('http://ns.adobe.com/xap/1.0/'), [0], str(xmp))));
  if (iptc) parts.push(jpegSegment(0xed, u8(str('Photoshop 3.0'), [0], iptc)));
  if (comment) parts.push(jpegSegment(0xfe, str(comment)));
  parts.push(jpegSegment(0xdb, new Uint8Array(65)));                    // a plausible DQT
  parts.push(jpegSegment(0xda, Uint8Array.from([1, 1, 0, 0, 63, 0])));  // SOS
  parts.push(Uint8Array.from([0x12, 0x34, 0xff, 0xd9]));
  return u8(...parts);
}

const pngChunk = (type, data) => u8(be32(data.length), str(type), data, be32(0));  // CRC is not read back

function png({ text = null, exif = null, time = false } = {}) {
  const parts = [Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])];
  parts.push(pngChunk('IHDR', u8(be32(1), be32(1), [8, 2, 0, 0, 0])));
  if (text) parts.push(pngChunk('tEXt', u8(str('Comment'), [0], str(text))));
  if (exif) parts.push(pngChunk('eXIf', exif));
  if (time) parts.push(pngChunk('tIME', u8(be16(2026), [8, 31, 12, 0, 0])));
  parts.push(pngChunk('IDAT', Uint8Array.from([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01])));
  parts.push(pngChunk('IEND', new Uint8Array(0)));
  return u8(...parts);
}

const riffChunk = (type, data) => u8(str(type), le32(data.length), data, data.length % 2 ? [0] : []);

function webp({ exif = null, xmp = null } = {}) {
  const body = [
    riffChunk('VP8X', Uint8Array.from([0b00001100, 0, 0, 0, 0, 0, 0, 0, 0, 0])),
    riffChunk('VP8 ', Uint8Array.from([1, 2, 3, 4])),
  ];
  if (exif) body.push(riffChunk('EXIF', exif));
  if (xmp) body.push(riffChunk('XMP ', str(xmp)));
  const payload = u8(str('WEBP'), ...body);
  return u8(str('RIFF'), le32(payload.length), payload);
}

/* -------------------------------- formats --------------------------------- */

test('detectFormat — the magic bytes, never the file name', () => {
  assert.equal(detectFormat(jpeg({})), 'jpeg');
  assert.equal(detectFormat(png({})), 'png');
  assert.equal(detectFormat(webp({})), 'webp');
  assert.equal(detectFormat(u8(str('GIF89a'), new Uint8Array(20))), 'gif');
  assert.equal(detectFormat(u8(new Uint8Array(4), str('ftypavif'), new Uint8Array(8))), 'avif');
  assert.equal(detectFormat(u8(new Uint8Array(4), str('ftypheic'), new Uint8Array(8))), 'heic');
  assert.equal(detectFormat(new Uint8Array(4)), null, 'too short to say anything');
  assert.equal(detectFormat(str('not an image at all')), null);
  assert.equal(detectFormat(null), null);
  assert.equal(detectFormat('%PNG'), null, 'a string is not bytes');
});

test('outputName — sanitised stem, right extension, no path traversal', () => {
  assert.equal(outputName('IMG_1234.HEIC', 'jpeg'), 'IMG_1234-clean.jpg');
  assert.equal(outputName('photo.png', 'webp', ''), 'photo.webp');
  assert.equal(outputName('../../etc/passwd', 'png'), 'passwd-clean.png');
  assert.equal(outputName('a/b\\c<script>.jpg', 'png'), 'c-script-clean.png');
  assert.equal(outputName('', 'jpeg'), 'image-clean.jpg');
  assert.equal(outputName('vacances été.jpg', 'jpeg'), 'vacances été-clean.jpg', 'accents survive');
  assert.ok(!outputName('x'.repeat(500), 'png').includes('x'.repeat(200)), 'the stem is capped');
});

test('formats — the three we can write, and what carries a quality', () => {
  assert.deepEqual(OUTPUT_FORMATS, ['png', 'jpeg', 'webp']);
  for (const f of OUTPUT_FORMATS) {
    assert.ok(MIME.get(f).startsWith('image/'));
    assert.ok(EXTENSION.get(f));
  }
  assert.equal(isLossy('png'), false);
  assert.equal(isLossy('jpeg'), true);
  assert.equal(isLossy('webp'), true);
  assert.equal(clampQuality(85), 0.85);
  assert.equal(clampQuality(0), 0.05, 'never zero: toBlob would produce mush');
  assert.equal(clampQuality(500), 1);
  assert.equal(clampQuality('nope'), 0.85);
});

/* ------------------------------ container walk ---------------------------- */

test('scanSegments — a JPEG is walked marker by marker', () => {
  const bytes = jpeg({ exif: tiff({ entries: [asciiEntry(0x0131, 'Cam OS 4.2')] }), comment: 'hello' });
  const { format, segments } = scanSegments(bytes);
  assert.equal(format, 'jpeg');
  const kinds = segments.map((s) => s.kind);
  assert.ok(kinds.includes('exif'));
  assert.ok(kinds.includes('comment'));
  assert.equal(segments.find((s) => s.name === 'APP0').kind, 'structure', 'JFIF is not metadata');
  for (const s of segments) assert.ok(s.end <= bytes.length, `${s.name} stays inside the file`);
});

test('scanSegments — PNG chunks and WebP chunks are classified too', () => {
  const p = scanSegments(png({ text: 'shot on a phone', time: true }));
  assert.equal(p.format, 'png');
  assert.deepEqual(p.segments.map((s) => s.name), ['IHDR', 'tEXt', 'tIME', 'IDAT', 'IEND']);
  assert.equal(p.segments.find((s) => s.name === 'tEXt').kind, 'text');
  assert.equal(p.segments.find((s) => s.name === 'IHDR').kind, 'structure');

  const w = scanSegments(webp({ exif: tiff({ entries: [shortEntry(0x0112, 6)] }), xmp: '<x:xmpmeta/>' }));
  assert.equal(w.format, 'webp');
  assert.deepEqual(w.segments.map((s) => s.kind), ['structure', 'structure', 'exif', 'xmp']);
});

test('scanSegments — a truncated or nonsensical file is reported, never thrown', () => {
  assert.deepEqual(scanSegments(new Uint8Array(0)).warnings, ['unknown-format']);
  assert.deepEqual(scanSegments(u8(str('GIF89a'), new Uint8Array(20))).warnings, ['unsupported-container']);

  const cut = jpeg({ comment: 'x'.repeat(40) }).slice(0, 24);
  const r = scanSegments(cut);
  assert.ok(r.warnings.length, 'a truncated JPEG says so');
  for (const s of r.segments) assert.ok(s.end <= cut.length);

  // A JPEG segment claiming a length beyond the end of the file.
  const lying = u8([0xff, 0xd8, 0xff, 0xe1], be16(0x7fff), str('Exif'), [0, 0]);
  assert.ok(scanSegments(lying).warnings.includes('truncated'));
  assert.equal(scanSegments(lying).segments.length, 0, 'nothing is read past the end');

  // A PNG chunk with an absurd length.
  const bomb = u8([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], be32(0x7ffffff0), str('tEXt'), new Uint8Array(8));
  assert.ok(scanSegments(bomb).warnings.includes('truncated'));
});

/* ------------------------------- EXIF / TIFF ------------------------------ */

test('parseTiff — reads names, values and the orientation', () => {
  const block = tiff({
    entries: [
      asciiEntry(0x010f, 'ACME'),
      asciiEntry(0x0110, 'Model X'),
      shortEntry(0x0112, 6),
      asciiEntry(0x0131, 'FirmWare 1.2'),
      asciiEntry(0x0132, '2026:08:31 12:00:00'),
      asciiEntry(0xa431, 'SN-000-42'),
    ],
  });
  const { entries, orientation, warnings } = parseTiff(block);
  assert.deepEqual(warnings, []);
  assert.equal(orientation, 6);
  const by = (name) => entries.find((e) => e.name === name);
  assert.equal(by('Make').text, 'ACME');
  assert.equal(by('Model').text, 'Model X');
  assert.equal(by('Software').text, 'FirmWare 1.2');
  assert.equal(by('BodySerialNumber').text, 'SN-000-42');
  assert.equal(by('Orientation').text, '6', 'and it is listed like any other tag');
});

test('parseTiff — sensitivity flags the where, the when and the which body', () => {
  const block = tiff({
    entries: [asciiEntry(0x010f, 'ACME'), asciiEntry(0x0131, 'v1'), asciiEntry(0x9003, '2026:01:01 00:00:00')],
    gps: [asciiEntry(0x0001, 'N'), rationalTriplet(0x0002, [[48, 1], [51, 1], [2976, 100]])],
  });
  const { entries } = parseTiff(block);
  const sensitive = entries.filter((e) => e.sensitive).map((e) => e.name).sort();
  assert.deepEqual(sensitive, ['DateTimeOriginal', 'GPSLatitude', 'GPSLatitudeRef', 'Software']);
  assert.equal(entries.find((e) => e.name === 'Make').sensitive, false, 'a brand is not a fingerprint');
  assert.equal(isSensitive('gps', 'anything'), true);
  assert.equal(isSensitive('exif', 'LensSerialNumber'), true);
  assert.equal(isSensitive('exif', 'FNumber'), false);
});

test('gpsPosition — degrees, minutes and seconds become decimal degrees', () => {
  const block = tiff({
    entries: [],
    gps: [
      asciiEntry(0x0001, 'N'), rationalTriplet(0x0002, [[48, 1], [51, 1], [2976, 100]]),
      asciiEntry(0x0003, 'W'), rationalTriplet(0x0004, [[2, 1], [17, 1], [2820, 100]]),
    ],
  });
  const pos = gpsPosition(parseTiff(block).entries);
  assert.ok(Math.abs(pos.latitude - 48.858267) < 1e-5);
  assert.ok(Math.abs(pos.longitude + 2.291167) < 1e-5, 'a W reference makes the longitude negative');
  assert.equal(pos.text, '48.858267, -2.291167');
  assert.equal(gpsPosition([]), null, 'no fix, nothing to report — the state we are after');
});

test('parseTiff — a hostile file is bounded on every axis', () => {
  // 1. An IFD0 pointing at itself: a naive walker recurses until the stack goes.
  const loop = u8(str('MM'), be16(42), be32(8),
    be16(1), be16(0x8769), be16(4), be32(1), be32(8), be32(8));
  const looped = parseTiff(loop);
  assert.ok(looped.warnings.includes('ifd-loop'), 'the cycle is named, not followed');
  assert.ok(looped.entries.length < 10);

  // 2. An entry whose value offset lands far outside the buffer.
  const outside = u8(str('MM'), be16(42), be32(8),
    be16(1), be16(0x010f), be16(2), be32(0x7ffffff0), be32(0x7ffffff0), be32(0));
  const far = parseTiff(outside);
  assert.deepEqual(far.entries, []);
  assert.ok(far.warnings.includes('bad-offset'));

  // 3. An IFD claiming 65 535 entries in a buffer that holds none of them.
  const overclaim = u8(str('MM'), be16(42), be32(8), be16(0xffff));
  const over = parseTiff(overclaim);
  assert.ok(over.warnings.includes('too-many-entries'));
  assert.ok(over.warnings.includes('truncated'));
  assert.deepEqual(over.entries, []);

  // 4. Garbage, an empty buffer, a wrong byte order: a report, never a throw.
  assert.deepEqual(parseTiff(new Uint8Array(0)).entries, []);
  assert.ok(parseTiff(u8(str('XX'), be16(42), be32(8))).warnings.includes('bad-byte-order'));
  assert.doesNotThrow(() => parseTiff(Uint8Array.from({ length: 4096 }, (_, i) => (i * 37) & 0xff)));
});

test('parseTiff — a chain of sub-IFDs cannot be used to make the parser spin', () => {
  // Twenty entries each pointing at the same Exif IFD: visited once, then skipped.
  const count = 20;
  const entries = [];
  for (let i = 0; i < count; i++) entries.push(u8(be16(0x8769), be16(4), be32(1), be32(8 + 2 + count * 12 + 4)));
  const target = u8(be16(1), be16(0x010f), be16(2), be32(3), str('hi'), [0], be32(0));
  const block = u8(str('MM'), be16(42), be32(8), be16(count), ...entries, be32(0), target);
  const r = parseTiff(block);
  assert.ok(r.entries.length <= 2, 'the shared IFD is read at most once');
  assert.ok(r.warnings.includes('ifd-loop'));
});

test('formatValue — never returns anything but a plain string', () => {
  assert.equal(formatValue('plain'), 'plain');
  assert.equal(formatValue(null), '');
  assert.equal(formatValue({ values: [{ n: 1, d: 2 }, { n: 4, d: 1 }], count: 2 }), '1/2, 4');
  assert.equal(formatValue({ values: [1, 2, 3], truncated: true, count: 900 }), '1, 2, 3 …');
  assert.equal(typeof formatValue({ bytes: [0, 1, 2], count: 3 }), 'string');
  const control = formatValue({ bytes: [...'a<b>c'].map((c) => c.charCodeAt(0)), count: 5 });
  assert.equal(control, 'a<b>c', 'angle brackets are kept verbatim — the UI uses textContent');
});

/* --------------------------------- XMP, IPTC ------------------------------- */

test('parseXmp — property names and short values, without building a DOM', () => {
  const packet = `<x:xmpmeta xmlns:x="adobe:ns:meta/">
    <rdf:Description xmp:CreatorTool="Camera OS 9" photoshop:DateCreated="2026-08-31">
      <dc:title>Vacances</dc:title>
      <exif:GPSLatitude>48,51.49N</exif:GPSLatitude>
    </rdf:Description></x:xmpmeta>`;
  const props = parseXmp(packet);
  const by = (n) => props.find((p) => p.name === n);
  assert.equal(by('dc:title').text, 'Vacances');
  assert.equal(by('xmp:CreatorTool').text, 'Camera OS 9');
  assert.equal(by('exif:GPSLatitude').sensitive, true);
  assert.equal(by('photoshop:DateCreated').sensitive, true);
  assert.equal(by('dc:title').sensitive, false);
  assert.ok(!props.some((p) => p.name.startsWith('xmlns:')), 'namespace declarations are not properties');
});

test('parseXmp — hostile packets are bounded and cannot pollute a prototype', () => {
  const many = parseXmp(Array.from({ length: 5000 }, (_, i) => `<ns:p${i}>v</ns:p${i}>`).join(''));
  assert.ok(many.length <= 200, `capped, got ${many.length}`);

  const nasty = parseXmp('<a:__proto__>x</a:__proto__><b:constructor>y</b:constructor>');
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.ok(Array.isArray(nasty));

  // A billion-laughs style packet: bounded slice, bounded loop, no entities resolved.
  const bomb = `<!DOCTYPE x [${'<!ENTITY a "aaaaaaaaaa">'.repeat(200)}]><ns:v>&a;</ns:v>`;
  const t0 = Date.now();
  const out = parseXmp(bomb);
  assert.ok(Date.now() - t0 < 1000, 'returns promptly');
  assert.equal(out.find((p) => p.name === 'ns:v').text, '&a;', 'the entity is text, not expanded');

  assert.deepEqual(parseXmp(null), []);
  assert.deepEqual(parseXmp(''), []);
});

test('parseIptc — IIM datasets out of a Photoshop resource block', () => {
  const dataset = (id, text) => u8([0x1c, 0x02, id], be16(text.length), str(text));
  const iim = u8(dataset(0x05, 'Titre'), dataset(0x50, 'Jean Photographe'), dataset(0x37, '2026-08-31'));
  const irb = u8(str('8BIM'), be16(0x0404), [0, 0], be32(iim.length), iim, iim.length % 2 ? [0] : []);

  const found = findIptcBlock(irb);
  assert.ok(found, 'the 0x0404 resource is located');
  const records = parseIptc(found);
  const by = (n) => records.find((r) => r.name === n);
  assert.equal(by('ObjectName').text, 'Titre');
  assert.equal(by('Byline').text, 'Jean Photographe');
  assert.equal(by('DateCreated').text, '2026-08-31');
  assert.equal(by('DateCreated').sensitive, true);
  assert.equal(by('ObjectName').sensitive, false);
});

test('parseIptc — a lying length stops the walk instead of reading past the end', () => {
  const lying = u8([0x1c, 0x02, 0x05], be16(0x7ff0), str('short'));
  assert.deepEqual(parseIptc(lying), [], 'nothing is invented from bytes that are not there');
  assert.deepEqual(parseIptc(new Uint8Array(0)), []);
  assert.equal(findIptcBlock(u8(str('8BIM'), be16(0x0404), [0, 0], be32(0x7ffffff0))), null);
  assert.doesNotThrow(() => parseIptc(Uint8Array.from({ length: 4096 }, () => 0x1c)));
});

/* ----------------------------- the whole report --------------------------- */

test('readMetadata — a photo confesses everything it knows', () => {
  const exif = tiff({
    entries: [asciiEntry(0x010f, 'ACME'), shortEntry(0x0112, 6), asciiEntry(0x0131, 'CamOS 9')],
    gps: [
      asciiEntry(0x0001, 'N'), rationalTriplet(0x0002, [[48, 1], [51, 1], [2976, 100]]),
      asciiEntry(0x0003, 'E'), rationalTriplet(0x0004, [[2, 1], [17, 1], [2820, 100]]),
    ],
  });
  const iim = u8([0x1c, 0x02, 0x50], be16(4), str('Jean'));
  const irb = u8(str('8BIM'), be16(0x0404), [0, 0], be32(iim.length), iim, [0]);
  const file = jpeg({ exif, iptc: irb, xmp: '<x:xmpmeta><xmp:CreatorTool>CamOS 9</xmp:CreatorTool></x:xmpmeta>', comment: 'note' });

  const r = readMetadata(file);
  assert.equal(r.format, 'jpeg');
  assert.equal(r.orientation, 6);
  assert.equal(r.hasMetadata, true);
  assert.ok(r.gps, 'the GPS fix is surfaced, not buried in a table');
  assert.equal(r.gps.text, '48.858267, 2.291167');
  assert.ok(r.exif.some((e) => e.name === 'Software'));
  assert.ok(r.xmp.some((e) => e.name === 'xmp:CreatorTool'));
  assert.ok(r.iptc.some((e) => e.name === 'Byline'));
  assert.ok(r.sensitiveCount >= 3);
  assert.deepEqual(r.warnings, []);
});

test('readMetadata — a clean file says so, and garbage does not throw', () => {
  const bare = readMetadata(jpeg({}));
  assert.equal(bare.hasMetadata, false, 'a JFIF header alone is not metadata');
  assert.equal(bare.sensitiveCount, 0);
  assert.equal(bare.gps, null);

  assert.equal(readMetadata(new Uint8Array(0)).format, null);
  assert.doesNotThrow(() => readMetadata(Uint8Array.from({ length: 8192 }, (_, i) => (i * 251) & 0xff)));
  const fuzzed = jpeg({ exif: Uint8Array.from({ length: 300 }, (_, i) => (i * 97) & 0xff) });
  assert.doesNotThrow(() => readMetadata(fuzzed));
});

/* --------------------------- the cleaning guarantee ------------------------ */

test('stripMetadata — the produced JPEG is read back and holds no metadata at all', () => {
  const exif = tiff({ entries: [asciiEntry(0x0131, 'CamOS'), asciiEntry(0x0132, '2026:08:31 12:00:00')] });
  const irb = u8(str('8BIM'), be16(0x0404), [0, 0], be32(4), [0x1c, 0x02, 0x50, 0x00]);
  const dirty = jpeg({ exif, iptc: irb, xmp: '<x:xmpmeta><dc:title>x</dc:title></x:xmpmeta>', comment: 'private note' });
  assert.ok(metadataSegments(dirty).length >= 4, 'the fixture really is dirty');

  const { bytes, stripped, format } = stripMetadata(dirty);
  assert.equal(format, 'jpeg');
  assert.ok(stripped >= 4);

  // The claim of the spec, asserted on the bytes rather than on the method.
  assert.deepEqual(metadataSegments(bytes), [], 'not one metadata segment left');
  const back = readMetadata(bytes);
  assert.equal(back.hasMetadata, false);
  assert.deepEqual(back.exif, []);
  assert.deepEqual(back.xmp, []);
  assert.deepEqual(back.iptc, []);
  assert.equal(back.gps, null);

  // And what makes it a picture is still there, byte for byte.
  assert.equal(bytes[0], 0xff);
  assert.equal(bytes[1], 0xd8);
  const kept = scanSegments(bytes).segments.map((s) => s.name);
  assert.ok(kept.includes('APP0'), 'the JFIF header survives');
  assert.ok(kept.includes('FFDB'), 'the quantisation table survives');
  assert.ok(bytes.length < dirty.length);
  assert.equal(bytes[bytes.length - 1], 0xd9, 'the file still ends on an EOI');
});

test('stripMetadata — PNG and WebP are cleaned too, and stay valid containers', () => {
  const dirtyPng = png({ text: 'shot at home', exif: tiff({ entries: [asciiEntry(0x0131, 'x')] }), time: true });
  assert.ok(metadataSegments(dirtyPng).length >= 3);
  const cleanPng = stripMetadata(dirtyPng).bytes;
  assert.deepEqual(metadataSegments(cleanPng), []);
  assert.equal(detectFormat(cleanPng), 'png');
  const names = scanSegments(cleanPng).segments.map((s) => s.name);
  assert.deepEqual(names, ['IHDR', 'IDAT', 'IEND'], 'only the picture is left');

  const dirtyWebp = webp({ exif: tiff({ entries: [asciiEntry(0x0131, 'x')] }), xmp: '<x:xmpmeta/>' });
  assert.equal(metadataSegments(dirtyWebp).length, 2);
  const cleanWebp = stripMetadata(dirtyWebp).bytes;
  assert.deepEqual(metadataSegments(cleanWebp), []);
  assert.equal(detectFormat(cleanWebp), 'webp');
  // The RIFF length must follow the chunks that left, or a decoder reads noise.
  const declared = cleanWebp[4] + (cleanWebp[5] << 8) + (cleanWebp[6] << 16) + (cleanWebp[7] << 24);
  assert.equal(declared, cleanWebp.length - 8);
  assert.equal(cleanWebp[20] & 0b00001100, 0, 'the VP8X EXIF/XMP flags are cleared');
});

test('stripMetadata — a clean or unknown file comes back untouched', () => {
  const clean = jpeg({});
  const r = stripMetadata(clean);
  assert.equal(r.stripped, 0);
  assert.deepEqual([...r.bytes], [...clean], 'nothing to remove, nothing rewritten');

  const gif = u8(str('GIF89a'), new Uint8Array(20));
  const g = stripMetadata(gif);
  assert.equal(g.stripped, 0);
  assert.deepEqual([...g.bytes], [...gif], 'an unsupported container is left alone rather than mangled');
  assert.doesNotThrow(() => stripMetadata(new Uint8Array(0)));
});

test('isMetadataKind — the classification the guarantee rests on', () => {
  for (const kind of ['exif', 'xmp', 'iptc', 'comment', 'icc', 'unknown-app', 'text', 'time']) {
    assert.equal(isMetadataKind(kind), true, kind);
  }
  assert.equal(isMetadataKind('structure'), false);
  assert.equal(isMetadataKind('__proto__'), false);
});

test('withOrientation — the probe file the tool asks the browser about', () => {
  const flat = jpeg({});
  assert.equal(readMetadata(flat).orientation, 1, 'the fixture starts upright');

  const tagged = withOrientation(flat, 6);
  const r = readMetadata(tagged);
  assert.equal(r.format, 'jpeg');
  assert.equal(r.orientation, 6, 'the tag is readable by our own parser');
  assert.equal(r.exif.length, 1, 'and it is the only thing in there');
  assert.equal(metadataSegments(tagged).length, 1);
  assert.deepEqual(metadataSegments(stripMetadata(tagged).bytes), [], 'and it comes straight back out');

  // Bounds, and anything that is not a JPEG is left alone.
  assert.equal(readMetadata(withOrientation(flat, 99)).orientation, 8);
  assert.equal(readMetadata(withOrientation(flat, 0)).orientation, 1);
  assert.equal(readMetadata(withOrientation(flat, 'x')).orientation, 1);
  const p = png({});
  assert.deepEqual([...withOrientation(p, 6)], [...p], 'a PNG is not a JPEG');
});

/* -------------------------- orientation and sizing ------------------------- */

test('orientationTransform — the eight cases map the corners where they belong', () => {
  const apply = (m, x, y) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];
  const W = 4, H = 2;

  assert.deepEqual(apply(orientationTransform(1, W, H), 0, 0), [0, 0]);
  assert.deepEqual(apply(orientationTransform(3, W, H), 0, 0), [W, H], '180°: the origin goes opposite');
  assert.deepEqual(apply(orientationTransform(2, W, H), 0, 0), [W, 0], 'mirrored horizontally');
  assert.deepEqual(apply(orientationTransform(4, W, H), 0, 0), [0, H], 'mirrored vertically');
  assert.deepEqual(apply(orientationTransform(6, W, H), 0, 0), [H, 0], '90° CW');
  assert.deepEqual(apply(orientationTransform(6, W, H), W, H), [0, W]);
  assert.deepEqual(apply(orientationTransform(8, W, H), 0, 0), [0, W], '90° CCW');
  assert.deepEqual(apply(orientationTransform(5, W, H), W, H), [H, W]);
  assert.deepEqual(apply(orientationTransform(7, W, H), 0, 0), [H, W]);

  // Whatever the orientation, the four corners must land inside the target.
  for (let o = 1; o <= 8; o++) {
    const size = orientedSize(o, W, H);
    const m = orientationTransform(o, W, H);
    for (const [x, y] of [[0, 0], [W, 0], [0, H], [W, H]]) {
      const [px, py] = apply(m, x, y);
      assert.ok(px >= 0 && px <= size.width, `orientation ${o}: x inside`);
      assert.ok(py >= 0 && py <= size.height, `orientation ${o}: y inside`);
    }
  }
  assert.deepEqual(orientationTransform(99, W, H), orientationTransform(1, W, H), 'an absurd tag is the identity');
});

test('orientedSize — only the quarter turns swap the sides', () => {
  for (const o of [1, 2, 3, 4]) assert.deepEqual(orientedSize(o, 400, 300), { width: 400, height: 300 });
  for (const o of [5, 6, 7, 8]) assert.deepEqual(orientedSize(o, 400, 300), { width: 300, height: 400 });
  assert.equal(swapsAxes(6), true);
  assert.equal(swapsAxes(1), false);
});

test('computeResize — the three ways of asking, and the ratio kept', () => {
  const src = { srcWidth: 4000, srcHeight: 3000 };
  assert.deepEqual(computeResize({ mode: 'none', ...src }), { width: 4000, height: 3000, clamped: false, invalid: false });
  assert.deepEqual(computeResize({ mode: 'width', width: 1000, ...src }), { width: 1000, height: 750, clamped: false, invalid: false });
  assert.deepEqual(computeResize({ mode: 'height', height: 600, ...src }), { width: 800, height: 600, clamped: false, invalid: false });
  assert.deepEqual(computeResize({ mode: 'percent', percent: 25, ...src }), { width: 1000, height: 750, clamped: false, invalid: false });
  assert.deepEqual(computeResize({ mode: 'fit', width: 1000, height: 1000, ...src }), { width: 1000, height: 750, clamped: false, invalid: false });

  // Ratio off: the second side is obeyed as given.
  assert.deepEqual(computeResize({ mode: 'width', width: 1000, height: 1000, keepRatio: false, ...src }),
    { width: 1000, height: 1000, clamped: false, invalid: false });

  // A ratio that would round to zero still gives a pixel.
  assert.deepEqual(computeResize({ mode: 'width', width: 1, srcWidth: 4000, srcHeight: 3 }),
    { width: 1, height: 1, clamped: false, invalid: false });
});

test('computeResize — an absurd request is clamped and says so', () => {
  const huge = computeResize({ mode: 'percent', percent: 100000, srcWidth: 4000, srcHeight: 3000 });
  assert.equal(huge.clamped, true);
  assert.ok(huge.width <= MAX_DIMENSION && huge.height <= MAX_DIMENSION);
  assert.ok(huge.width * huge.height <= MAX_PIXELS);

  const wide = computeResize({ mode: 'width', width: 10 ** 9, srcWidth: 100, srcHeight: 100 });
  assert.equal(wide.clamped, true);
  assert.ok(wide.width <= MAX_DIMENSION);

  for (const bad of [null, undefined, 0, -5, NaN, 'x', Infinity]) {
    const r = computeResize({ mode: 'width', width: bad, srcWidth: 800, srcHeight: 600 });
    assert.equal(r.invalid, true, `width ${String(bad)} is refused`);
    assert.deepEqual([r.width, r.height], [800, 600], 'and the source size is kept');
  }
  assert.equal(computeResize().width, 1, 'no arguments at all: still a valid size');
});

test('resampleSteps — halving down, never up, always ending on the target', () => {
  const steps = resampleSteps(4000, 3000, 200, 150);
  assert.deepEqual(steps[steps.length - 1], { width: 200, height: 150 });
  assert.ok(steps.length > 1, 'a 20× downscale is not done in one draw');
  for (let i = 1; i < steps.length; i++) {
    assert.ok(steps[i].width <= steps[i - 1].width, 'monotonically shrinking');
    assert.ok(steps[i].width >= 200);
  }
  assert.deepEqual(resampleSteps(800, 600, 800, 600), [{ width: 800, height: 600 }], 'same size: one step');
  assert.deepEqual(resampleSteps(200, 150, 800, 600), [{ width: 800, height: 600 }], 'upscaling is a single draw');
  assert.ok(resampleSteps(10 ** 9, 10 ** 9, 1, 1).length <= 17, 'the halving loop is capped');
});

test('checkSize — a decompression bomb is refused before it is decoded', () => {
  assert.deepEqual(checkSize({ bytes: 1000, width: 4000, height: 3000 }), { ok: true, reason: null });
  assert.equal(checkSize({ bytes: MAX_FILE + 1 }).reason, 'file-too-big');
  assert.equal(checkSize({ bytes: 10, width: MAX_DIMENSION + 1, height: 10 }).reason, 'dimension-too-big');
  assert.equal(checkSize({ bytes: 10, width: 19999, height: 19999 }).reason, 'too-many-pixels');
  assert.equal(checkSize().ok, true, 'nothing known yet: nothing to refuse');
});

/* ------------------------------ tool wiring ------------------------------- */

test('the tool is registered, translated and reachable', () => {
  const entry = byId('image-convert');
  assert.ok(entry, 'declared in the registry');
  assert.equal(entry.category, 'media');
  assert.equal(entry.icon, 'image');
  assert.ok(TOOLS.filter((x) => x.id === 'image-convert').length === 1);
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.image-convert.${suffix}`]);
    assert.ok(FR[`tool.image-convert.${suffix}`]);
  }
});

test('the tool module keeps the rules of the repository', () => {
  assert.match(SOURCE, /export default \{/);
  assert.match(SOURCE, /id: 'image-convert'/);

  // No network, in any of its spellings.
  for (const forbidden of ['fetch(', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'navigator.sendBeacon', 'importScripts']) {
    assert.ok(!SOURCE.includes(forbidden), `${forbidden} has nothing to do here`);
    assert.ok(!LIB.includes(forbidden), `${forbidden} has nothing to do in the library`);
  }
  // No HTML sink, no dynamic evaluation.
  for (const forbidden of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'eval(', 'new Function', 'document.write']) {
    assert.ok(!SOURCE.includes(forbidden), `${forbidden} has nothing to do here`);
    assert.ok(!LIB.includes(forbidden), `${forbidden} has nothing to do in the library`);
  }
  assert.ok(!SOURCE.includes('Math.random'), 'no randomness needed, and none of that kind anyway');

  // Blob URLs are created, and every one of them is revoked.
  assert.ok(SOURCE.includes('createObjectURL'));
  assert.ok(SOURCE.includes('revokeObjectURL'));
  assert.ok(SOURCE.includes("sak:unmount"), 'the blob URLs are released when the tool goes away');

  // Every i18n key the module asks for by hand exists in both catalogues.
  const keys = [...SOURCE.matchAll(/\bt\('([a-z][\w.-]*)'/g)].map((m) => m[1]);
  assert.ok(keys.length > 20, `expected the tool to be translated, found ${keys.length} keys`);
  for (const key of new Set(keys)) {
    assert.ok(EN[key] !== undefined, `${key} missing in English`);
    assert.ok(FR[key] !== undefined, `${key} missing in French`);
  }
  // …including the ones built from a template.
  for (const f of OUTPUT_FORMATS) assert.ok(EN[`ic.fmt.${f}`] && FR[`ic.fmt.${f}`]);
  for (const m of ['none', 'width', 'height', 'percent']) assert.ok(EN[`ic.mode.${m}`] && FR[`ic.mode.${m}`]);
  for (const r of ['file-too-big', 'dimension-too-big', 'too-many-pixels']) assert.ok(EN[`ic.guard.${r}`] && FR[`ic.guard.${r}`]);
  for (const w of ['truncated', 'desync', 'too-many-segments', 'unsupported-container', 'unknown-format',
                   'bad-byte-order', 'bad-magic', 'bad-offset', 'ifd-loop', 'too-many-entries', 'too-many-ifds']) {
    assert.ok(EN[`ic.warn.${w}`] && FR[`ic.warn.${w}`], `ic.warn.${w}`);
  }
});
