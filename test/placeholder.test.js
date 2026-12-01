/* Placeholder image generator.

   Two things are worth testing here. The geometry, because a placeholder that
   does not carry the size it claims is useless. And, above all, the escaping:
   the label typed by the user lands inside an XML document, inside an `alt`
   attribute and inside a `data:` URI — three contexts, three ways of getting
   it wrong. The last block of this file is the hostile input. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LIMITS, PRESETS, PRESET_GROUPS, presetById, FONT_STACKS, fontStackById,
  escapeXml, clampInt, clampDim, clampFont, safeColor, safeFontFamily, safeText,
  defaultLabel, autoFontSize, normalize, buildSvg, percentEncode, toDataUri,
  toCssUrl, toImgTag, render, fileName,
} from '../public/js/lib/placeholder.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

/* ------------------------------- The image ------------------------------- */

test('SVG — the document carries the requested size', () => {
  const svg = buildSvg({ width: 640, height: 360 });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="640" height="360"/);
  assert.match(svg, /viewBox="0 0 640 360"/);
  assert.match(svg, /<rect width="640" height="360" fill="#cccccc"\/>/);
  assert.match(svg, />640×360<\/text>/);
  assert.ok(svg.endsWith('</svg>'));
  // Indented, one element per line: it is meant to be read.
  assert.equal(svg.split('\n').length, 5);
});

test('SVG — the label defaults to the dimensions, and can be replaced', () => {
  assert.equal(defaultLabel(300, 250), '300×250');
  assert.match(buildSvg({ width: 300, height: 250 }), />300×250<\/text>/);
  assert.match(buildSvg({ width: 300, height: 250, text: 'Hero' }), />Hero<\/text>/);
  // An empty label is not a missing label: it falls back on the dimensions.
  assert.match(buildSvg({ width: 300, height: 250, text: '   ' }), />300×250<\/text>/);
});

test('SVG — text can be removed entirely', () => {
  const svg = buildSvg({ width: 120, height: 120, showText: false });
  assert.ok(!svg.includes('<text'), 'no text element');
  assert.ok(svg.includes('<rect'), 'the background stays');
  // The accessible name survives: an empty image still says what it is.
  assert.match(svg, /aria-label="120×120"/);
});

test('SVG — the text is centred and sized to fit the box', () => {
  const o = normalize({ width: 800, height: 200 });
  const svg = buildSvg({ width: 800, height: 200 });
  assert.match(svg, /x="400" y="100"/);
  assert.match(svg, /text-anchor="middle"/);
  assert.match(svg, /dominant-baseline="central"/);
  assert.ok(o.fontSize <= 200 * 0.32 + 1, 'the size must fit the height');
});

test('automatic font size — shrinks with the label, never leaves the bounds', () => {
  const short = autoFontSize(400, 400, 'A');
  const long = autoFontSize(400, 400, 'A'.repeat(60));
  assert.ok(long < short, 'a longer label must be typeset smaller');
  assert.ok(short <= LIMITS.maxFont && long >= LIMITS.minFont);
  assert.equal(autoFontSize(1, 1, 'x'), LIMITS.minFont);
  assert.ok(autoFontSize(10000, 10000, 'x') <= LIMITS.maxFont);
});

test('font size — automatic by default, pinned on request', () => {
  const auto = normalize({ width: 600, height: 400 });
  const pinned = normalize({ width: 600, height: 400, autoFontSize: false, fontSize: 12 });
  assert.notEqual(auto.fontSize, 12);
  assert.equal(pinned.fontSize, 12);
  // An unusable pinned size falls back on the automatic one rather than on 0.
  assert.equal(normalize({ width: 600, height: 400, autoFontSize: false, fontSize: 'x' }).fontSize, auto.fontSize);
});

/* ------------------------------- Presets --------------------------------- */

test('presets — unique, sane, and translated on both sides', () => {
  assert.ok(PRESETS.length >= 16);
  assert.equal(new Set(PRESETS.map((p) => p.id)).size, PRESETS.length);
  const groups = new Set();
  for (const p of PRESETS) {
    assert.ok(PRESET_GROUPS.includes(p.group), `unknown group for ${p.id}`);
    groups.add(p.group);
    assert.ok(p.w >= LIMITS.minDim && p.w <= LIMITS.maxDim, `width out of bounds for ${p.id}`);
    assert.ok(p.h >= LIMITS.minDim && p.h <= LIMITS.maxDim, `height out of bounds for ${p.id}`);
    assert.equal(p.w, Math.round(p.w));
    assert.ok(EN[`ph.preset.${p.id}`] && FR[`ph.preset.${p.id}`], `${p.id} is not translated`);
  }
  // The four families the spec asks for are all represented.
  assert.deepEqual([...groups].sort(), [...PRESET_GROUPS].sort());
  for (const g of PRESET_GROUPS) assert.ok(EN[`ph.group.${g}`] && FR[`ph.group.${g}`], `group ${g}`);
  for (const f of FONT_STACKS) assert.ok(EN[`ph.font.${f.id}`] && FR[`ph.font.${f.id}`], `font ${f.id}`);
});

test('presets — lookup by id, and nothing inherited', () => {
  assert.equal(presetById('social-og').w, 1200);
  assert.equal(presetById('nope'), null);
  assert.equal(presetById(''), null);
  assert.equal(presetById(null), null);
  // A prototype key is an unknown id like any other, not an object handed back.
  for (const hostile of ['__proto__', 'constructor', 'prototype', 'toString']) {
    assert.equal(presetById(hostile), null, `${hostile} must not resolve`);
  }
});

test('font stacks — a known id, and a fallback that is never empty', () => {
  assert.match(fontStackById('mono'), /monospace/);
  assert.equal(fontStackById('unknown'), FONT_STACKS[0].stack);
  assert.equal(fontStackById(undefined), FONT_STACKS[0].stack);
});

/* ------------------------------- Encodings -------------------------------- */

test('data URI — percent encoded, and decodes back to the document', () => {
  const svg = buildSvg({ width: 32, height: 32 });
  const uri = toDataUri(svg);
  assert.ok(uri.startsWith('data:image/svg+xml,'));
  const body = uri.slice('data:image/svg+xml,'.length);
  // Nothing that would break an attribute or a url() may survive raw.
  for (const c of ['<', '>', '"', "'", '#', ' ', '(', ')']) {
    assert.ok(!body.includes(c), `${c} must be encoded`);
  }
  assert.equal(decodeURIComponent(body), svg);
  assert.equal(toCssUrl(svg), `url("${uri}")`);
});

test('percent encoding — the characters encodeURIComponent leaves behind', () => {
  assert.equal(percentEncode(`!'()*`), '%21%27%28%29%2A');
});

test('img tag — a data: source, the size, and an escaped alt', () => {
  const tag = toImgTag({ width: 64, height: 64, text: 'a "b" & c' });
  assert.match(tag, /^<img src="data:image\/svg\+xml,%3Csvg/);
  assert.match(tag, /width="64" height="64"/);
  assert.match(tag, /alt="a &quot;b&quot; &amp; c">$/);
  // The source is an image, never a document or a script.
  assert.ok(!/src="(javascript|vbscript|data:text\/html)/i.test(tag));
});

test('render — one call gives the interface everything it shows', () => {
  const r = render({ width: 200, height: 100, text: 'ok' });
  assert.equal(r.width, 200);
  assert.equal(r.height, 100);
  assert.equal(r.text, 'ok');
  assert.equal(r.svg, buildSvg({ width: 200, height: 100, text: 'ok' }));
  assert.equal(r.dataUri, toDataUri(r.svg));
  assert.equal(r.cssUrl, `url("${r.dataUri}")`);
  assert.equal(r.imgTag, toImgTag({ width: 200, height: 100, text: 'ok' }));
  assert.equal(r.bytes, Buffer.byteLength(r.svg, 'utf8'));
});

test('file name — built from the numbers, never from the label', () => {
  assert.equal(fileName({ width: 300, height: 250 }), 'placeholder-300x250.svg');
  assert.equal(fileName({ width: 300, height: 250, text: '../../etc/passwd' }), 'placeholder-300x250.svg');
});

/* ---------------------------- Hostile input ------------------------------ */

test('hostile — a label that tries to close the text element', () => {
  const attack = '</text><script>alert(1)</script><text>';
  const svg = buildSvg({ width: 400, height: 300, text: attack });
  assert.ok(!svg.includes('<script'), 'no script element may appear');
  assert.ok(!svg.includes('</text><'), 'the element must not be closed early');
  assert.equal(svg.match(/<text/g).length, 1, 'exactly one text element');
  assert.match(svg, /&lt;\/text&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  // The same string in the title, the aria-label and the alt attribute.
  assert.ok(!toImgTag({ width: 400, height: 300, text: attack }).includes('<script'));
  // And the encoded form still decodes back to exactly this document.
  assert.equal(decodeURIComponent(toDataUri(svg).slice(19)), svg);
});

test('hostile — quotes, ampersands and control characters', () => {
  assert.equal(escapeXml(`&<>"'`), '&amp;&lt;&gt;&quot;&apos;');
  // A NUL or a lone form feed would make the document unparsable: they go.
  assert.equal(escapeXml('a\u0000b\u000Cc'), 'abc');
  // A tab and a newline are legal XML and are kept by the escaper.
  assert.equal(escapeXml('a\tb\nc'), 'a\tb\nc');
  const svg = buildSvg({ width: 100, height: 100, text: 'x" onload="alert(1)' });
  assert.ok(!svg.includes('onload="alert'), 'no attribute may be injected');
  assert.match(svg, /&quot; onload=&quot;alert\(1\)/);
});

test('hostile — a colour is a colour, or it is the default', () => {
  // Accepted shapes.
  assert.equal(safeColor('#ABC'), '#abc');
  assert.equal(safeColor('#a1b2c3'), '#a1b2c3');
  assert.equal(safeColor('#a1b2c3ff'), '#a1b2c3ff');
  assert.equal(safeColor('rgb(1, 2, 3)'), 'rgb(1, 2, 3)');
  assert.equal(safeColor('hsl(210 40% 50%)'), 'hsl(210 40% 50%)');
  assert.equal(safeColor('rebeccapurple'), 'rebeccapurple');
  // Refused shapes: everything falls back rather than reaching the document.
  for (const hostile of [
    'url(#x)', 'javascript:alert(1)', 'expression(alert(1))', '"/><script>a</script>',
    'red;fill:url(http://evil.example/x)', '#12', '#1234567', 'rgb(1,2,3', '', null, undefined, 42,
  ]) {
    assert.equal(safeColor(hostile, '#000000'), '#000000', `${String(hostile)} must be refused`);
  }
  const svg = buildSvg({ width: 10, height: 10, background: 'url(#evil)', color: '"/><script>' });
  assert.ok(!svg.includes('url(#evil)') && !svg.includes('<script'));
});

test('hostile — a font family is rebuilt, not filtered', () => {
  assert.equal(safeFontFamily('Inter, sans-serif'), 'Inter, sans-serif');
  assert.equal(safeFontFamily('"><script>alert(1)</script>'), 'script alert 1 script');
  assert.equal(safeFontFamily("url('http://evil.example/f.woff')"), 'url http evil.example f.woff');
  assert.equal(safeFontFamily('   '), FONT_STACKS[0].stack);
  assert.equal(safeFontFamily(null), FONT_STACKS[0].stack);
  // Bounded in length and in number of families.
  assert.ok(safeFontFamily('a,'.repeat(500)).length <= 120);
  const svg = buildSvg({ width: 10, height: 10, fontFamily: '"><script>x</script>' });
  assert.ok(!svg.includes('<script'));
});

test('hostile — dimensions that are not dimensions', () => {
  assert.equal(clampInt('  12  ', 1, 100, 5), 12);
  assert.equal(clampInt('abc', 1, 100, 5), 5);
  assert.equal(clampInt(NaN, 1, 100, 5), 5);
  assert.equal(clampInt(Infinity, 1, 100, 5), 100);    // an overflow clamps
  assert.equal(clampInt(-Infinity, 1, 100, 5), 1);
  assert.equal(clampInt(null, 1, 100, 5), 5);
  assert.equal(clampInt({}, 1, 100, 5), 5);
  assert.equal(clampInt(12.6, 1, 100, 5), 13);           // whole pixels only
  assert.equal(clampDim(-40), LIMITS.minDim);
  assert.equal(clampDim(1e9), LIMITS.maxDim);
  assert.equal(clampDim('1e999'), LIMITS.maxDim);
  assert.equal(clampFont(0), LIMITS.minFont);
  assert.equal(clampFont(99999), LIMITS.maxFont);

  const svg = buildSvg({ width: '99999999', height: -3 });
  assert.match(svg, new RegExp(`width="${LIMITS.maxDim}" height="${LIMITS.minDim}"`));
});

test('hostile — a very long label cannot blow the output up', () => {
  const huge = 'A'.repeat(2_000_000);
  const started = Date.now();
  const svg = buildSvg({ width: 600, height: 400, text: huge });
  assert.ok(Date.now() - started < 2000, 'the generator must not stall on a big paste');
  assert.equal(safeText(huge).length, LIMITS.maxText);
  assert.ok(svg.length < 2000, `the document stays small, got ${svg.length}`);
  // Multi-line pastes collapse onto one line: an SVG <text> has no wrapping.
  assert.equal(safeText('a\n\n  b\tc  '), 'a b c');
  // Astral characters are counted as characters, never split in half.
  assert.equal([...safeText('🙂'.repeat(400))].length, LIMITS.maxText);
});

test('hostile — nothing an options bag carries can pollute a prototype', () => {
  const payload = JSON.parse('{"__proto__": {"polluted": "yes"}, "width": 10, "height": 10}');
  const o = normalize(payload);
  assert.equal(o.width, 10);
  assert.equal({}.polluted, undefined, 'Object.prototype must stay clean');
  assert.equal(Object.prototype.polluted, undefined);
  // Only the known keys are read back: nothing extra rides along.
  assert.deepEqual(Object.keys(o).sort(),
    ['background', 'color', 'fontFamily', 'fontSize', 'height', 'showText', 'text', 'width']);
  // A non-object is not a crash.
  for (const junk of [null, undefined, 'x', 7, []]) {
    assert.equal(normalize(junk).width, 600, `${String(junk)} must fall back`);
  }
});
