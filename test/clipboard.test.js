/* Clipboard inspector.

   The tool itself needs a browser: a `paste` event, a permission prompt, a
   `ClipboardItem`. What is testable is the layer underneath, and that is
   where the mistakes would be made — a MIME type written by another
   operating system walked into a file name, a « clean » that quietly keeps
   the HTML, a preview that puts a whole megabyte in the DOM.

   So these tests are mostly about hostile input, plus the one promise the
   tool makes about itself: it persists nothing. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  FALLBACK_TYPE, MAX_BYTES, MAX_ENTRIES, MAX_HEX_BYTES, MAX_TEXT_CHARS, MAX_TYPE_LEN, SOURCES,
  charsetOf, clampText, decodeText, extensionFor, fileNameFor, hexPreview, htmlToText,
  isSource, isWritableType, kindOf, normalizeType, plainTextOf, previewable, safeFileName,
  sortEntries, stamp, writePlan,
} from '../public/js/lib/clipboard.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { ICON_NAMES } from '../public/js/icons.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/** Comments blanked out, line count kept: the file *talks* about `store()`
    and `localStorage` at length, so a scan for calls must not read its prose. */
const stripComments = (source) => source
  .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:])\/\/.*$/gm, '$1');

const TOOL = read('public/js/tools/clipboard-inspect.js');
const CODE = stripComments(TOOL);

/* --------------------------------- MIME types ------------------------------ */

test('normalizeType — the ordinary cases', () => {
  assert.equal(normalizeType('text/plain'), 'text/plain');
  assert.equal(normalizeType('TEXT/HTML'), 'text/html');
  assert.equal(normalizeType(' text/html ; charset=utf-8'), 'text/html');
  assert.equal(normalizeType('application/vnd.oasis.opendocument.text'), 'application/vnd.oasis.opendocument.text');
});

test('normalizeType — anything unusable becomes the binary type', () => {
  for (const junk of [
    '', null, undefined, 42, {}, [],
    '../../etc/passwd', 'text/plain/../../x', 'text', 'a/b/c',
    'text/pl ain', 'text/<script>', 'text/"quoted"', 'text/plain\nx',
    '/plain', 'text/', 'te xt/plain', 'text/plain\u0000',
    `text/${'x'.repeat(MAX_TYPE_LEN)}`,
  ]) {
    assert.equal(normalizeType(junk), FALLBACK_TYPE, `accepted ${JSON.stringify(junk)}`);
  }
});

test('charsetOf — informative only, and bounded', () => {
  assert.equal(charsetOf('text/html; charset=UTF-8'), 'utf-8');
  assert.equal(charsetOf('text/html;charset="windows-1252"'), 'windows-1252');
  assert.equal(charsetOf('text/html'), '');
  assert.equal(charsetOf(`text/html; charset=${'a'.repeat(80)}`), '');
  assert.equal(charsetOf(null), '');
});

test('kindOf — one preview per family', () => {
  assert.equal(kindOf('text/html'), 'html');
  assert.equal(kindOf('text/plain'), 'text');
  assert.equal(kindOf('text/rtf'), 'text');
  assert.equal(kindOf('application/json'), 'text');
  assert.equal(kindOf('application/ld+json'), 'text');
  assert.equal(kindOf('image/png'), 'image');
  assert.equal(kindOf('image/jpeg'), 'image');
  assert.equal(kindOf('application/pdf'), 'binary');
  assert.equal(kindOf('application/x-qt-windows-mime'), 'binary');
  assert.equal(kindOf('junk'), 'binary');
});

test('kindOf — an SVG is read as source, never rendered as an image', () => {
  // `<svg>` from a clipboard is markup someone else wrote: showing it as a
  // picture would execute what it carries.
  assert.equal(kindOf('image/svg+xml'), 'text');
});

/* --------------------------------- File names ------------------------------ */

test('fileNameFor — built from the normalised type, never from the raw one', () => {
  const when = new Date(2026, 7, 31, 12, 4);
  assert.equal(fileNameFor('text/html; charset=utf-8', when), 'clipboard-20260831-1204-text-html.html');
  assert.equal(fileNameFor('image/png', when), 'clipboard-20260831-1204-image-png.png');
  assert.equal(fileNameFor('application/ld+json', when), 'clipboard-20260831-1204-application-ld+json.json');
  for (const junk of ['../../etc/passwd', 'text/../..', null, 'a/b/c']) {
    const name = fileNameFor(junk, when);
    assert.equal(name, 'clipboard-20260831-1204-application-octet-stream.bin', `from ${String(junk)}`);
  }
});

test('fileNameFor — no path segment, ever', () => {
  for (const type of ['text/plain', '../../x', 'image/svg+xml', 'application/octet-stream']) {
    const name = fileNameFor(type, new Date(0));
    assert.doesNotMatch(name, /[\\/]/);
    assert.doesNotMatch(name, /\.\./);
  }
});

test('stamp — an unusable date does not produce an unusable name', () => {
  assert.match(stamp(new Date(2026, 0, 2, 3, 4)), /^20260102-0304$/);
  for (const junk of [new Date('nope'), null, 'yesterday', 42]) {
    assert.match(stamp(junk), /^\d{8}-\d{4}$/, `from ${String(junk)}`);
  }
});

test('extensionFor — a convenience, never a claim', () => {
  assert.equal(extensionFor('text/plain'), 'txt');
  assert.equal(extensionFor('image/jpeg'), 'jpg');
  assert.equal(extensionFor('text/x-anything'), 'txt');
  assert.equal(extensionFor('application/x-thing'), 'bin');
  assert.equal(extensionFor('application/vnd.thing+xml'), 'xml');
});

test('safeFileName — a name written by a file manager is not a path', () => {
  assert.equal(safeFileName('photo.png'), 'photo.png');
  assert.equal(safeFileName('../../etc/passwd'), '..-..-etc-passwd');
  assert.equal(safeFileName('C:\\Users\\me\\secret.txt'), 'C:-Users-me-secret.txt');
  assert.equal(safeFileName('a\u0000b\u001fc\u007f.txt'), 'abc.txt');
  assert.equal(safeFileName('..'), 'clipboard-file');
  assert.equal(safeFileName('   '), 'clipboard-file');
  assert.equal(safeFileName(null), 'clipboard-file');
  assert.equal(safeFileName('x'.repeat(400)).length, 120);
});

/* ---------------------------------- Ordering ------------------------------- */

test('sortEntries — plain text first, HTML second, images, then the rest', () => {
  const list = sortEntries([
    { type: 'application/x-qt-windows-mime' },
    { type: 'image/png' },
    { type: 'text/html' },
    { type: 'text/rtf' },
    { type: 'text/plain' },
  ]);
  assert.deepEqual(list.map((e) => e.type), [
    'text/plain', 'text/html', 'image/png', 'text/rtf', 'application/x-qt-windows-mime',
  ]);
  assert.deepEqual(list.map((e) => e.kind), ['text', 'html', 'image', 'text', 'binary']);
});

test('sortEntries — deduplicated by normalised type, capped, junk dropped', () => {
  const dupes = sortEntries([
    { type: 'text/plain', text: 'first' },
    { type: 'TEXT/PLAIN; charset=utf-8', text: 'second' },
    null, 'nope', 42,
  ]);
  assert.equal(dupes.length, 1);
  assert.equal(dupes[0].text, 'first');

  const many = sortEntries(Array.from({ length: 200 }, (_, i) => ({ type: `text/x-${i}` })));
  assert.equal(many.length, MAX_ENTRIES);
});

/* ---------------------------------- Previews ------------------------------- */

test('decodeText — bytes read as UTF-8, invalid ones replaced rather than thrown', () => {
  assert.equal(decodeText(new TextEncoder().encode('héllo')), 'héllo');
  assert.equal(decodeText('already text'), 'already text');
  assert.equal(decodeText(new Uint8Array([0xff, 0xfe])), '\uFFFD\uFFFD');
  assert.equal(decodeText(null), '');
});

test('clampText — a preview is bounded, and says so', () => {
  const small = clampText('abc');
  assert.deepEqual(small, { text: 'abc', truncated: false, shown: 3, total: 3 });

  const big = clampText('x'.repeat(MAX_TEXT_CHARS + 10));
  assert.equal(big.truncated, true);
  assert.equal(big.text.length, MAX_TEXT_CHARS);
  assert.equal(big.total, MAX_TEXT_CHARS + 10);

  assert.equal(clampText('abcdef', 2).text, 'ab');
  assert.equal(clampText('abcdef', -1).truncated, false);   // a nonsense cap falls back
});

test('hexPreview — the head of the bytes, and the whole size', () => {
  const bytes = new Uint8Array([0x01, 0x02, 0x41]);
  const dump = hexPreview(bytes);
  assert.match(dump.text, /01 02 41/);
  assert.equal(dump.truncated, false);
  assert.equal(dump.total, 3);

  const huge = hexPreview(new Uint8Array(MAX_HEX_BYTES + 32));
  assert.equal(huge.truncated, true);
  assert.equal(huge.shown, MAX_HEX_BYTES);
  assert.equal(huge.total, MAX_HEX_BYTES + 32);
});

test('previewable — an absurd size is not previewed', () => {
  assert.equal(previewable(0), true);
  assert.equal(previewable(MAX_BYTES), true);
  assert.equal(previewable(MAX_BYTES + 1), false);
  for (const junk of [-1, NaN, Infinity, null, undefined, '10']) {
    assert.equal(previewable(junk), false, `accepted ${String(junk)}`);
  }
});

/* --------------------------------- Plain text ------------------------------ */

test('htmlToText — the words survive, the markup does not', () => {
  assert.equal(htmlToText('<p>Bonjour <b>monde</b></p>'), 'Bonjour monde');
  assert.equal(htmlToText(''), '');
  assert.equal(htmlToText(null), '');
});

test('htmlToText — a script in a pasted fragment never becomes text to paste back', () => {
  const text = htmlToText('<p>ok</p><script>alert(1)</script><style>b{color:red}</style>');
  assert.equal(text.includes('alert(1)'), false);
  assert.equal(text.includes('color:red'), false);
  assert.match(text, /ok/);
});

test('plainTextOf — the real text/plain wins over the derived one', () => {
  const text = plainTextOf([
    { type: 'text/html', text: '<p>from the HTML</p>' },
    { type: 'text/plain', text: 'from the clipboard' },
  ]);
  assert.equal(text, 'from the clipboard');
});

test('plainTextOf — without text/plain, the HTML is reduced to its words', () => {
  assert.equal(plainTextOf([{ type: 'text/html', text: '<p>Bonjour <i>monde</i></p>' }]), 'Bonjour monde');
  assert.equal(plainTextOf([{ type: 'text/x-markdown', text: '# titre' }]), '# titre');
  assert.equal(plainTextOf([{ type: 'image/png' }]), '');
  assert.equal(plainTextOf([]), '');
  assert.equal(plainTextOf(null), '');
});

/* ---------------------------------- Writing -------------------------------- */

test('isWritableType — the three types a browser actually accepts', () => {
  for (const ok of ['text/plain', 'text/html', 'image/png', 'IMAGE/PNG; foo=bar']) {
    assert.equal(isWritableType(ok), true, `refused ${ok}`);
  }
  for (const no of ['image/jpeg', 'image/svg+xml', 'application/pdf', 'text/rtf', '', null]) {
    assert.equal(isWritableType(no), false, `accepted ${String(no)}`);
  }
});

test('writePlan — what will be written, and why the rest will not', () => {
  const plan = writePlan({ text: 'hello', html: '<p>hello</p>', image: { type: 'image/png', size: 1024 } });
  assert.deepEqual(plan.entries.map((e) => e.type), ['text/plain', 'text/html', 'image/png']);
  assert.deepEqual(plan.rejected, []);

  const empty = writePlan({});
  assert.deepEqual(empty.entries, []);
  assert.deepEqual(empty.rejected, []);

  const badType = writePlan({ text: 'x', image: { type: 'image/jpeg', size: 10 } });
  assert.deepEqual(badType.entries.map((e) => e.type), ['text/plain']);
  assert.deepEqual(badType.rejected, [{ type: 'image/jpeg', reason: 'type' }]);

  const tooBig = writePlan({ image: { type: 'image/png', size: MAX_BYTES + 1 } });
  assert.deepEqual(tooBig.entries, []);
  assert.deepEqual(tooBig.rejected, [{ type: 'image/png', reason: 'size' }]);
});

test('writePlan — junk in the draft writes nothing rather than something wrong', () => {
  for (const junk of [null, undefined, 42, 'text', { text: 42, html: [] }, { image: 'png' }]) {
    const plan = writePlan(junk);
    assert.deepEqual(plan.entries, [], `entries from ${JSON.stringify(junk)}`);
  }
});

test('sources — the list says which path produced it', () => {
  assert.deepEqual([...SOURCES], ['paste', 'read']);
  assert.equal(isSource('paste'), true);
  assert.equal(isSource('read'), true);
  assert.equal(isSource('guess'), false);
});

/* ------------------------------- The tool itself --------------------------- */

test('catalogue — the tool is declared, translated and drawn', () => {
  const entry = byId('clipboard-inspect');
  assert.ok(entry, 'clipboard-inspect missing from the registry');
  assert.equal(entry.category, 'io');
  assert.ok(ICON_NAMES.includes(entry.icon), `unknown icon ${entry.icon}`);
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.clipboard-inspect.${suffix}`], `English ${suffix} missing`);
    assert.ok(FR[`tool.clipboard-inspect.${suffix}`], `French ${suffix} missing`);
  }
  assert.equal(TOOLS.filter((x) => x.id === 'clipboard-inspect').length, 1);
});

test('catalogue — every clip.* key exists on both sides', () => {
  const used = [...CODE.matchAll(/t\(\s*'(clip\.[a-zA-Z.]+)'/g)].map((m) => m[1]);
  assert.ok(used.length > 20, `only ${used.length} keys used, the scan is wrong`);
  for (const key of new Set(used)) {
    assert.ok(EN[key], `${key} missing in English`);
    assert.ok(FR[key], `${key} missing in French`);
  }
  // The kinds are built as `clip.kind.${entry.kind}`, so they are named here.
  for (const kind of ['text', 'html', 'image', 'binary', 'file']) {
    assert.ok(EN[`clip.kind.${kind}`] && FR[`clip.kind.${kind}`], `clip.kind.${kind}`);
  }
});

test('the tool persists nothing — no store, no localStorage', () => {
  // The clipboard may hold a password. This is the promise the whole file is
  // shaped around, and it is the one a later edit would break without noticing.
  assert.equal(/\bstore\s*\(/.test(CODE), false, 'the tool must not use store()');
  assert.equal(CODE.includes('localStorage'), false, 'the tool must not touch localStorage');
  assert.equal(CODE.includes('sessionStorage'), false, 'the tool must not touch sessionStorage');
  assert.match(CODE, /sak:unmount/, 'the content must be dropped on unmount');
  assert.match(CODE, /revokeObjectURL/, 'object URLs must be revoked');
});

test('the tool renders clipboard HTML through the sanitiser, never through a sink', () => {
  assert.match(CODE, /sanitize\(parseHtml\(/);
  assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|srcdoc/.test(CODE), false,
    'no HTML sink may appear in this file');
});
