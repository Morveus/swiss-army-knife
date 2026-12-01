/* Video → GIF: the pure part of the tool.

   What matters here is not that the GIF looks nice — that is ffmpeg's job —
   but that the two command lines handed to it are built only from bounded
   numbers and from a closed list of dithering names. A tool that pastes user
   input into a filter chain would let a `,` or a `;` add a filter of its own;
   these tests are what stops that from ever compiling. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  LIMITS, DITHERS, SIZE_WARN, SIZE_DANGER,
  normalizeOptions, filterChain, ditherSpec, paletteArgs, gifArgs,
  outputHeight, frameCount, estimateBytes, sizeVerdict,
} from '../public/js/lib/gif.js';
import { byId, toolName, toolDesc } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

const SOURCE = readFileSync(new URL('../public/js/tools/video-gif.js', import.meta.url), 'utf8');
const LIB = readFileSync(new URL('../public/js/lib/gif.js', import.meta.url), 'utf8');

/** A one-minute source, 1920×1080. */
const MINUTE = 60_000;
const HD = { sourceWidth: 1920, sourceHeight: 1080 };

/* ----------------------------- normalisation ----------------------------- */

test('normalizeOptions — the plain case goes through untouched', () => {
  const o = normalizeOptions(
    { start: 2000, end: 7000, fps: 12, width: 480, colors: 128, dither: 'sierra2_4a', loop: true },
    MINUTE, HD,
  );
  assert.deepEqual(
    { start: o.start, end: o.end, fps: o.fps, width: o.width, colors: o.colors, dither: o.dither, loop: o.loop },
    { start: 2000, end: 7000, fps: 12, width: 480, colors: 128, dither: 'sierra2_4a', loop: true },
  );
  assert.deepEqual(o.notes, []);
});

test('normalizeOptions — the bounds stay inside the source and in order', () => {
  const swapped = normalizeOptions({ start: 9000, end: 3000 }, MINUTE, HD);
  assert.equal(swapped.start, 3000);
  assert.equal(swapped.end, 9000);

  const overflow = normalizeOptions({ start: -5000, end: 999_999 }, MINUTE, HD);
  assert.equal(overflow.start, 0);
  assert.ok(overflow.end <= MINUTE);

  // A zero-length extract is nudged to the minimum rather than producing an
  // empty animation ffmpeg would refuse.
  const flat = normalizeOptions({ start: 4000, end: 4000 }, MINUTE, HD);
  assert.ok(flat.end - flat.start >= LIMITS.minMs);
});

test('normalizeOptions — the ceilings bite, and say so', () => {
  const long = normalizeOptions({ start: 0, end: MINUTE, fps: 10 }, MINUTE, HD);
  assert.equal(long.end - long.start, LIMITS.maxMs);
  assert.ok(long.notes.includes('duration'));

  const fast = normalizeOptions({ start: 0, end: 5000, fps: 500 }, MINUTE, HD);
  assert.equal(fast.fps, LIMITS.maxFps);
  assert.ok(fast.notes.includes('fps'));

  const wide = normalizeOptions({ start: 0, end: 2000, width: 100_000 }, MINUTE, HD);
  assert.ok(wide.width <= LIMITS.maxWidth);
  assert.ok(wide.notes.includes('width'));

  const many = normalizeOptions({ start: 0, end: 2000, colors: 4096 }, MINUTE, HD);
  assert.equal(many.colors, LIMITS.maxColors);
  assert.ok(many.notes.includes('colors'));
});

test('normalizeOptions — the frame budget lowers the rate, never blows past it', () => {
  const o = normalizeOptions({ start: 0, end: LIMITS.maxMs, fps: 30 }, MINUTE, HD);
  assert.ok(frameCount(o) <= LIMITS.maxFrames, `${frameCount(o)} frames`);
  assert.ok(o.notes.includes('frames'));
  assert.ok(o.fps >= LIMITS.minFps);
});

test('normalizeOptions — the pixel budget is what lowers the width', () => {
  // 30 s at 20 fps in 1280 px wide on a 16:9 source is far past the budget.
  const o = normalizeOptions({ start: 0, end: LIMITS.maxMs, fps: 20, width: LIMITS.maxWidth }, MINUTE, HD);
  const height = outputHeight(o.width, 1920, 1080);
  assert.ok(frameCount(o) * o.width * height <= LIMITS.maxPixels,
    `${frameCount(o) * o.width * height} pixels beyond the budget`);
  assert.ok(o.notes.includes('pixels'));
  assert.ok(o.width >= LIMITS.minWidth);
});

test('normalizeOptions — the width never exceeds the source, and stays even', () => {
  const o = normalizeOptions({ start: 0, end: 2000, width: 1280 }, MINUTE, { sourceWidth: 321, sourceHeight: 240 });
  assert.ok(o.width <= 321);
  assert.equal(o.width % 2, 0);
});

/* ------------------------------- dithering ------------------------------- */

test('filterChain — sampling then scaling, and it clamps on its own too', () => {
  assert.equal(filterChain({ fps: 12, width: 480 }), 'fps=12,scale=480:-2:flags=lanczos');
  // Called with values that never met normalizeOptions, it still refuses to
  // emit anything but two bounded integers.
  assert.equal(filterChain({ fps: 1e6, width: 1e6 }), `fps=${LIMITS.maxFps},scale=${LIMITS.maxWidth}:-2:flags=lanczos`);
  assert.equal(filterChain({ fps: 'x,drawtext=1', width: '480;crop=1' }), `fps=1,scale=${LIMITS.minWidth}:-2:flags=lanczos`);
});


test('ditherSpec — the closed list, and Bayer with its scale', () => {
  for (const d of DITHERS) {
    if (d === 'bayer') continue;
    assert.equal(ditherSpec({ dither: d }), d);
  }
  assert.equal(ditherSpec({ dither: 'bayer', bayerScale: 4 }), 'bayer:bayer_scale=4');
  assert.equal(ditherSpec({ dither: 'bayer', bayerScale: 99 }), `bayer:bayer_scale=${LIMITS.maxBayerScale}`);
  assert.equal(ditherSpec({ dither: 'bayer', bayerScale: 'x' }), 'bayer:bayer_scale=3');
});

test('ditherSpec — anything unknown falls back, it never travels', () => {
  for (const hostile of ['', 'none;crop=1:1', "sierra2_4a'", null, undefined, 42, {}, ['none']]) {
    assert.equal(ditherSpec({ dither: hostile }), 'sierra2_4a', `${String(hostile)} came through`);
  }
});

/* ---------------------------- ffmpeg arguments --------------------------- */

const OPTS = normalizeOptions(
  { start: 1500, end: 6500, fps: 15, width: 640, colors: 64, dither: 'bayer', bayerScale: 2, loop: true },
  MINUTE, HD,
);

test('paletteArgs — first pass: one palette computed over the extract', () => {
  const args = paletteArgs(OPTS);
  assert.deepEqual(args.slice(0, 6), ['-ss', '1.500', '-t', '5.000', '-i', 'input']);
  const vf = args[args.indexOf('-vf') + 1];
  assert.equal(vf, 'fps=15,scale=640:-2:flags=lanczos,palettegen=max_colors=64:stats_mode=full');
  assert.deepEqual(args.slice(-4), ['-frames:v', '1', '-y', 'palette.png']);
});

test('gifArgs — second pass: the same extract mapped onto that palette', () => {
  const args = gifArgs(OPTS);
  assert.deepEqual(args.slice(0, 8), ['-ss', '1.500', '-t', '5.000', '-i', 'input', '-i', 'palette.png']);
  const lavfi = args[args.indexOf('-lavfi') + 1];
  assert.equal(lavfi, 'fps=15,scale=640:-2:flags=lanczos[v];[v][1:v]paletteuse=dither=bayer:bayer_scale=2');
  assert.deepEqual(args.slice(-5), ['-loop', '0', '-an', '-y', 'output.gif']);
});

test('gifArgs — the loop switch is the only thing the checkbox moves', () => {
  const once = gifArgs({ ...OPTS, loop: false });
  assert.equal(once[once.indexOf('-loop') + 1], '-1');
});

test('the arguments are a list, never a command line', () => {
  // ffmpeg.wasm takes an array: no shell, hence nothing to quote. The point of
  // this assertion is that no argument ever grows a space-separated payload.
  for (const args of [paletteArgs(OPTS), gifArgs(OPTS)]) {
    assert.ok(Array.isArray(args));
    for (const a of args) assert.equal(typeof a, 'string');
  }
});

test('seconds are written plainly: three decimals, no comma, no exponent', () => {
  const tiny = normalizeOptions({ start: 0, end: 120 }, MINUTE, HD);
  const args = paletteArgs(tiny);
  for (const flag of ['-ss', '-t']) {
    const value = args[args.indexOf(flag) + 1];
    assert.match(value, /^\d+\.\d{3}$/, `${flag} = ${value}`);
  }
});

/* ------------------------------ hostile input ---------------------------- */

test('hostile input — a filter chain cannot be smuggled into the arguments', () => {
  const o = normalizeOptions({
    start: '0;crop=1:1',
    end: "5000'",
    fps: '15,drawtext=text=pwned',
    width: '640:flags=neighbor',
    colors: '64,scale=2:2',
    dither: 'none,crop=1:1',
    bayerScale: '3;rm -rf /',
    loop: 'yes',
  }, MINUTE, HD);

  const joined = [...paletteArgs(o), ...gifArgs(o)].join(' ');
  for (const needle of ['crop', 'drawtext', 'neighbor', 'pwned', 'rm -rf', "'", ';rm']) {
    assert.ok(!joined.includes(needle), `"${needle}" reached the arguments`);
  }
  // The unreadable numbers fell back to the defaults rather than to NaN.
  assert.equal(Number.isFinite(o.fps) && Number.isFinite(o.width) && Number.isFinite(o.colors), true);
  assert.equal(o.dither, 'sierra2_4a');
  assert.ok(o.notes.includes('dither'));
});

test('hostile input — non-finite values and a missing bag do not throw', () => {
  for (const bad of [null, undefined, 0, 'nope', [], () => {}]) {
    const o = normalizeOptions(bad, MINUTE, HD);
    assert.ok(Number.isFinite(o.start) && Number.isFinite(o.end) && o.end > o.start);
  }
  const wild = normalizeOptions(
    { start: NaN, end: Infinity, fps: -Infinity, width: NaN, colors: Infinity, bayerScale: NaN },
    MINUTE, HD,
  );
  for (const v of [wild.start, wild.end, wild.fps, wild.width, wild.colors, wild.bayerScale]) {
    assert.ok(Number.isFinite(v), `non-finite value produced: ${v}`);
  }
  assert.ok(wild.fps >= LIMITS.minFps && wild.fps <= LIMITS.maxFps);
});

test('hostile input — prototype pollution goes nowhere', () => {
  const payload = JSON.parse('{"__proto__":{"polluted":"yes"},"constructor":{"x":1},"fps":10}');
  const o = normalizeOptions(payload, MINUTE, HD);
  assert.equal(o.fps, 10);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(Object.getPrototypeOf(o), Object.prototype);

  // And the arguments carry nothing of it.
  assert.ok(!gifArgs(o).join(' ').includes('polluted'));
});

test('hostile input — a zero-length or reversed source is still bounded', () => {
  for (const duration of [0, -1, NaN, undefined, 'x']) {
    const o = normalizeOptions({ start: 0, end: 5000 }, duration, HD);
    assert.ok(o.end >= o.start, `${String(duration)}: reversed bounds`);
    assert.ok(o.end - o.start <= LIMITS.maxMs);
    assert.ok(Number.isFinite(frameCount(o)) && frameCount(o) >= 1);
  }
});

/* ---------------------------- size and geometry --------------------------- */

test('outputHeight — the aspect ratio is kept and the height stays even', () => {
  assert.equal(outputHeight(480, 1920, 1080), 270);
  assert.equal(outputHeight(640, 1080, 1920), 1138);   // portrait, kept even
  assert.equal(outputHeight(480, 0, 0), 270);          // no source: assume 16:9
  for (const w of [64, 321, 480, 1280]) assert.equal(outputHeight(w, 1000, 563) % 2, 0);
});

test('frameCount — the frames actually written', () => {
  assert.equal(frameCount({ start: 0, end: 1000, fps: 12 }), 12);
  assert.equal(frameCount({ start: 1000, end: 2500, fps: 10 }), 15);
  assert.equal(frameCount({ start: 0, end: 0, fps: 10 }), 1);   // never zero
});

test('estimateBytes — grows with every knob, and dithering costs', () => {
  const base = { width: 480, height: 270, fps: 12, start: 0, end: 5000, colors: 128, dither: 'none' };
  const b = estimateBytes(base);
  assert.ok(b > 0);
  assert.ok(estimateBytes({ ...base, width: 960, height: 540 }) > b * 3);
  assert.ok(estimateBytes({ ...base, fps: 24 }) > b * 1.8);
  assert.ok(estimateBytes({ ...base, end: 10_000 }) > b * 1.8);
  assert.ok(estimateBytes({ ...base, colors: 256 }) > b);
  assert.ok(estimateBytes({ ...base, dither: 'sierra2_4a' }) > b);
});

test('sizeVerdict — the three bands', () => {
  assert.equal(sizeVerdict(0), 'ok');
  assert.equal(sizeVerdict(SIZE_WARN - 1), 'ok');
  assert.equal(sizeVerdict(SIZE_WARN), 'warn');
  assert.equal(sizeVerdict(SIZE_DANGER), 'danger');
  assert.equal(sizeVerdict(1e12), 'danger');
  assert.equal(sizeVerdict('nonsense'), 'ok');
});

test('a default extract stays under the warning threshold', () => {
  // The defaults the tool ships with must not open on a red chip.
  const o = normalizeOptions({ start: 0, end: 5000, fps: 12, width: 480, colors: 128, dither: 'sierra2_4a' }, MINUTE, HD);
  const guess = estimateBytes({ ...o, height: outputHeight(o.width, 1920, 1080) });
  assert.equal(sizeVerdict(guess), 'ok', `default extract estimated at ${guess} bytes`);
});

/* ------------------------------ the tool ------------------------------ */

test('registry — the entry exists and is translated on both sides', () => {
  const entry = byId('video-gif');
  assert.ok(entry, 'video-gif missing from the catalogue');
  assert.equal(entry.category, 'media');
  for (const [id, cat] of [['en', EN], ['fr', FR]]) {
    setLang(id);
    assert.match(toolName(entry), /gif/i, `name without "GIF" in ${id}`);
    assert.match(toolDesc(entry), /gif/i, `description without "GIF" in ${id}`);
    assert.ok(cat['tool.video-gif.keywords'].includes('gif'));
  }
  setLang('en');
});

test('i18n — every key the module asks for exists in both catalogues', () => {
  const keys = new Set([...SOURCE.matchAll(/\bt\('([a-z0-9.]+)'/gi)].map((m) => m[1]));
  // The dithering labels are built from the list, not written literally.
  for (const d of DITHERS) keys.add(`vg.dither.${d}`);
  // As are the clamp notes.
  for (const n of ['duration', 'fps', 'width', 'colors', 'frames', 'pixels', 'dither']) keys.add(`vg.note.${n}`);
  assert.ok(keys.size > 20, 'the key scan found almost nothing — has the module moved?');
  for (const key of keys) {
    assert.ok(EN[key], `${key} missing in English`);
    assert.ok(FR[key], `${key} missing in French`);
  }
});

test('the module builds its arguments through the library, never by hand', () => {
  // A literal `-vf` or `-lavfi` in the tool would mean a second, untested way
  // of building a filter chain.
  const code = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/'-vf'|"-vf"|'-lavfi'|"-lavfi"/.test(code), 'a filter chain is built inside the tool');
  assert.match(code, /paletteArgs\(/);
  assert.match(code, /gifArgs\(/);
  assert.match(code, /normalizeOptions\(/);
});

test('the engine is pinned to the single-thread core', () => {
  // Not a preference: the multi-thread build of ffmpeg.wasm deadlocks inside
  // `paletteuse`, whatever the threading options — and `paletteuse` is the
  // whole point of the second pass. Falling back to `crossOriginIsolated` to
  // pick core-mt, as the video splitter does, freezes the tab in production
  // and nowhere else. Losing this line is not a slowdown, it is a hang.
  const code = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(code.includes("'/vendor/core/'"), 'the single-thread core is no longer named');
  assert.ok(!code.includes('core-mt'), 'the multi-thread core is back');
  assert.ok(!/crossOriginIsolated/.test(code), 'the engine choice depends on isolation again');
});

test('no HTML sink, and the engine goes through the Trusted Types relay', () => {
  for (const sink of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'eval(', 'new Function']) {
    assert.ok(!SOURCE.includes(sink), `${sink} in the module`);
    assert.ok(!LIB.includes(sink), `${sink} in the library`);
  }
  assert.match(SOURCE, /classWorkerURL:\s*[^,]*ffmpeg-class-worker\.js/);
  // Nothing is fetched from anywhere: the engine is vendored on our origin.
  assert.ok(!/\bfetch\(|XMLHttpRequest|WebSocket|https?:\/\//.test(SOURCE.replace(/\/\*[\s\S]*?\*\//g, '')));
});

test('the produced buffers are released', () => {
  // A GIF and its source video are tens of megabytes: leaving the object URLs
  // and the wasm files behind would cost a tab per conversion.
  assert.match(SOURCE, /revokeObjectURL/);
  assert.match(SOURCE, /deleteFile\('input'\)|deleteFile\(name\)/);
  assert.match(SOURCE, /sak:unmount/);
});
