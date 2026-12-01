/* Visual identity: the logo is a red square carrying a white Swiss cross.
   These tests freeze the official geometry (arms 7 long by 6 wide, cross
   centred) and check the PNGs actually shipped, which are binary files no
   diff review would ever cover. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

import { icon, ICON_NAMES } from '../public/js/icons.js';

const read = (p) => readFileSync(new URL(`../public/${p}`, import.meta.url), 'utf8');

/** Extracts the geometry of a cross drawn as "M x y h w v a h a v w …". */
function crossGeometry(d) {
  const m = /^M(\d+(?:\.\d+)?) (\d+(?:\.\d+)?)h(\d+(?:\.\d+)?)v(\d+(?:\.\d+)?)h(\d+(?:\.\d+)?)v(\d+(?:\.\d+)?)/.exec(d);
  assert.ok(m, `unrecognised cross path: ${d}`);
  const [x, y, bar, arm, arm2, bar2] = m.slice(1).map(Number);
  assert.equal(bar2, bar, 'both bars must have the same width');
  assert.equal(arm2, arm, 'all four arms must have the same length');
  return { x, y, bar, arm, span: 2 * arm + bar };
}

function assertSwissCross(d, size) {
  const g = crossGeometry(d);
  assert.ok(Math.abs(g.arm / g.bar - 7 / 6) < 1e-9,
    `arm/width expected 7:6, got ${g.arm}:${g.bar}`);
  assert.ok(Math.abs(g.x + g.bar / 2 - size / 2) < 1e-9, 'cross not centred horizontally');
  assert.ok(Math.abs(g.y + g.span / 2 - size / 2) < 1e-9, 'cross not centred vertically');
  assert.ok(g.span < size, 'the cross must stay inside the square');
  return g;
}

const REDDISH = (r, g, b) => r > 150 && r > g * 2 && r > b * 2;

test('icon.svg — red square and white Swiss cross', () => {
  const svg = read('icons/icon.svg');

  const stops = [...svg.matchAll(/stop-color="(#[0-9a-fA-F]{6})"/g)].map((m) => m[1]);
  assert.ok(stops.length >= 2, 'the background must be a gradient of at least two shades');
  for (const c of stops) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
    assert.ok(REDDISH(r, g, b), `non-red background shade: ${c}`);
  }

  const cross = /<path d="([^"]+)" fill="#ffffff"\/>/.exec(svg);
  assert.ok(cross, 'the cross must be a white path');
  assertSwissCross(cross[1], 64);

  assert.ok(!/8b6bff|4f46e5/i.test(svg), 'no trace left of the old logo purple');
});

test('icons.js — the brand icon is a solid Swiss cross', () => {
  assert.ok(ICON_NAMES.includes('swiss-cross'));
  assert.ok(!ICON_NAMES.includes('knife'), 'the knife is no longer used');

  const svg = icon('swiss-cross');
  assert.match(svg, /fill="currentColor"/, 'the cross is solid, not stroked');
  assert.match(svg, /stroke="none"/, 'the inherited stroke must be neutralised');
  assertSwissCross(/ d="([^"]+)"/.exec(svg)[1], 24);
});

test('the sidebar banner shows the cross on a fixed red background', () => {
  assert.match(read('js/main.js'), /brand-mark[^)]*icon: 'swiss-cross'/);

  const themes = read('css/themes.css');
  for (const v of ['--logo-red', '--logo-red-deep', '--logo-fg']) {
    assert.ok(themes.includes(`${v}:`), `variable ${v} missing from themes.css`);
  }
  const app = read('css/app.css');
  const mark = /\.brand-mark \{([^}]+)\}/.exec(app);
  assert.ok(mark, '.brand-mark rule not found');
  assert.match(mark[1], /var\(--logo-red\)/, 'the logo background must come from --logo-red');
  assert.match(mark[1], /color: var\(--logo-fg\)/, 'the cross must be white');
  assert.ok(!/var\(--accent/.test(mark[1]),
    'the logo must not follow the accent the user picked');
});

/** Decodes a non-interlaced 8-bit PNG and returns { width, height, at(x, y) }. */
function decodePng(bytes) {
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'PNG signature');
  let width = 0, height = 0, channels = 0;
  const idat = [];
  for (let i = 8; i + 8 <= bytes.length;) {
    const len = bytes.readUInt32BE(i);
    const type = bytes.toString('ascii', i + 4, i + 8);
    const data = bytes.subarray(i + 8, i + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 8, '8-bit depth expected');
      channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[data[9]];
      assert.ok(channels, `unsupported colour type: ${data[9]}`);
      assert.equal(data[12], 0, 'interlacing not supported');
    } else if (type === 'IDAT') idat.push(Buffer.from(data));
    else if (type === 'IEND') break;
    i += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const px = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? px[y * stride + x - channels] : 0;
      const b = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? px[(y - 1) * stride + x - channels] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else assert.equal(filter, 0, `unknown PNG filter: ${filter}`);
      px[y * stride + x] = v & 0xff;
    }
  }
  const at = (x, y) => {
    const o = y * stride + x * channels;
    return channels >= 3 ? [px[o], px[o + 1], px[o + 2]] : [px[o], px[o], px[o]];
  };
  return { width, height, at };
}

for (const [file, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['icon-maskable-512.png', 512]]) {
  test(`${file} — white cross on a red field, in the right format`, () => {
    const png = decodePng(readFileSync(new URL(`../public/icons/${file}`, import.meta.url)));
    assert.equal(png.width, size);
    assert.equal(png.height, size);

    const [r, g, b] = png.at(size >> 1, size >> 1);
    assert.deepEqual([r, g, b], [255, 255, 255], 'the centre of the logo is the white heart of the cross');

    // A quarter of the way along the diagonal: still in the red field, outside the cross.
    const q = Math.round(size * 0.22);
    const [r2, g2, b2] = png.at(q, q);
    assert.ok(REDDISH(r2, g2, b2), `field not red at (${q}, ${q}): ${[r2, g2, b2]}`);
  });
}

/* What is served to the browser names a single host of its domain:
   `swissarmy.morve.us`, the public address of the application. */

const SOURCES = ['.html', '.js', '.css', '.json', '.webmanifest', '.svg', '.txt'];

/** Every text file served from `public/`, paths relative to it. */
function publicSources(dir = '') {
  const base = new URL(`../public/${dir}`, import.meta.url);
  return readdirSync(base, { withFileTypes: true }).flatMap((e) => {
    const rel = dir + e.name;
    if (e.isDirectory()) return publicSources(`${rel}/`);
    return SOURCES.some((ext) => rel.endsWith(ext)) ? [rel] : [];
  });
}

test('public/ names no host of the domain but its own', () => {
  const files = publicSources();
  assert.ok(files.length > 30, `unexpected public tree: ${files.length} files`);

  const offenders = [];
  for (const file of files) {
    const lines = read(file).split('\n');
    lines.forEach((line, i) => {
      const hits = line.match(/[\w.-]*\bmorve\.us\b/gi) ?? [];
      for (const hit of hits) {
        if (hit.toLowerCase() === 'swissarmy.morve.us') continue;
        offenders.push(`${file}:${i + 1} → ${hit}`);
      }
    });
  }
  assert.deepEqual(offenders, [], `other hosts to remove:\n${offenders.join('\n')}`);
});
