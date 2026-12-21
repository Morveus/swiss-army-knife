import test from 'node:test';
import assert from 'node:assert/strict';
import { sample, sheet, resolution } from '../public/js/lib/ballpoint.js';
import { search, byId, loadTool } from '../public/js/registry.js';

test('signature lives in Media and can be found in either language', async () => {
  assert.equal(byId('signature').category, 'media');
  assert.equal((await loadTool('signature')).id, 'signature');
  for (const q of ['stylo bille', 'signature électronique', 'ballpoint', 'handwritten signature']) {
    assert.equal(search(q)[0].id, 'signature');
  }
});

test('pressure, inclination, constant touch pressure and pen lift', () => {
  const start = sample(null, { type: 'pen', x: 1, y: 1, time: 0, pressure: 0.8, tiltX: 45, tiltY: -30 });
  assert.equal(start.tx, 0.5);
  assert.equal(start.ty, -1 / 3);
  assert.equal(start.p, 0.8);
  assert.equal(sample(start, { ...start, pressure: 0, time: 30 }).p, start.p);
  for (const [type, pressure] of [['mouse', 0.5], ['touch', 0.5], ['touch', 1], ['pen', 0]]) {
    const point = { type, pressure, x: 2, y: 3, time: 0 };
    const previous = sample(null, point);
    const move = (x) => sample(previous, { ...point, x, time: 25 });
    assert.ok(move(3).p > move(80).p + 0.4);
  }
});

const width = 900, height = 180, scale = 6;
function setup() {
  const data = new Uint8ClampedArray(width * height * 4);
  const surface = sheet({ width, height, data }, scale);
  function stroke({ seed = 12, p = 0.55, speed = 0.35, tx = 0, ty = 0, color = '#16389f',
    path = [[5, 15], [145, 15]] } = {}) {
    const pen = surface.pen({ size: 1, seed, color });
    path.forEach(([x, y], i) => pen.add({ x, y, p, speed, tx, ty, time: i * 10 }));
    pen.finish();
    return data;
  }
  return { data, surface, stroke };
}

const density = (data) => data.reduce((n, v, i) => n + (i % 4 === 3 ? v : 0), 0);

test('same paper, same seed, identical pixels after undo and redraw', () => {
  const { surface, data, stroke } = setup();
  const first = stroke().slice();
  stroke({ seed: 130, path: [[40, 4], [40, 26]] });
  assert.notDeepEqual(data, first);
  surface.reset();
  assert.equal(surface.crop(), null);
  assert.deepEqual(stroke(), first);
  assert.notDeepEqual(setup().stroke({ seed: 7 }), first);
  assert.notDeepEqual(setup().stroke({ tx: 0.6, ty: 0.5 }), first);
});

test('pressure widens the stroke, speed starves the ball and passes darken each other', () => {
  const light = setup().stroke({ p: 0.12 });
  const heavy = setup().stroke({ p: 0.95 });
  assert.ok(density(heavy) > density(light) * 2);
  assert.ok(density(setup().stroke({ speed: 3 })) < density(setup().stroke()) * 0.93);
  const { stroke } = setup();
  const centre = 4 * (width * height / 2 + width / 2);
  const before = stroke().slice(centre, centre + 4);
  const after = stroke({ path: [[75, 4], [75, 26]] }).slice(centre, centre + 4);
  assert.ok(after[3] >= before[3] && after[2] < before[2]);
});

test('a single touch leaves a cropped dot, with transparent padding even at the edge', () => {
  const { surface, stroke } = setup();
  const data = stroke({ path: [[0, 0]], color: '#ff0000' });
  assert.ok(data[0] > 170 && data[1] === 0 && data[3] > 100);
  const rect = surface.crop();
  assert.ok(rect.x < 0 && rect.y < 0 && rect.width < 60 && rect.height < 60);
  let count = 0;
  surface.flush((image, x, y, w, h) => {
    count++;
    assert.ok(w * h < width * height / 100);
  });
  surface.flush(() => count++);
  assert.equal(count, 1);
});

test('phone export is at least 3x, large screens stay within the raster budget', () => {
  for (const [w, h] of [[350, 485], [680, 435], [800, 700], [3840, 2160]]) {
    const ratio = resolution(w, h, 3);
    if (w < 1000) assert.ok(ratio >= 3);
    assert.ok(w * ratio <= 4096 && w * h * ratio ** 2 <= 8388608.01);
  }
});
