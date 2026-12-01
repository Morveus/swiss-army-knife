import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TOOLS, PALETTE, validateSize, rectFromPoints, constrainLine,
  floodFill, hexToRgba, rgbaToHex, drawStroke, drawShape,
  BASIC_COLORS, FONTS, FONT_SIZES, ZOOMS, flipImage, rotateImage, invertColors, parseBounded, stretchSkew, matchShortcut, safeFileName,
} from '../public/js/lib/paintbrush.js';

test('la boîte à outils conserve les seize outils classiques et la palette de 28 couleurs', () => {
  assert.equal(TOOLS.length, 16);
  assert.equal(new Set(TOOLS).size, 16);
  assert.deepEqual(TOOLS.slice(0, 4), ['free-select', 'select', 'eraser', 'fill']);
  assert.deepEqual(TOOLS.slice(-4), ['rectangle', 'polygon', 'ellipse', 'rounded-rectangle']);
  assert.equal(PALETTE.length, 28);
  assert.equal(new Set(PALETTE).size, 28);
  assert.equal(PALETTE[0], '#000000');
  assert.equal(PALETTE[14], '#ffffff');
});

test('les dimensions restent entières, non nulles et sous les limites mémoire', () => {
  assert.deepEqual(validateSize('1000', '1000'), { width: 1000, height: 1000 });
  assert.deepEqual(validateSize(1, 8192), { width: 1, height: 8192 });
  assert.deepEqual(validateSize(4096, 4096), { width: 4096, height: 4096 });
  assert.deepEqual(validateSize(8192, 2048), { width: 8192, height: 2048 });
  for (const [w, h] of [[0, 1], [-1, 1], [1.5, 2], [8193, 1], [1, 8193], [8192, 2049], [4097, 4096], ['', 3], [null, 1], [true, 3], [[], 4], [NaN, 3], [Infinity, 4], ['12px', 3]]) {
    assert.throws(() => validateSize(w, h), Error, `${w} × ${h}`);
  }
});

test('les rectangles fonctionnent dans les quatre directions, avec un coin fixe sous Maj', () => {
  const a = { x: 20, y: 20 };
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    const b = { x: a.x + sx * 8, y: a.y + sy * 3 };
    assert.deepEqual(rectFromPoints(a, b), { x: sx < 0 ? 12 : 20, y: sy < 0 ? 17 : 20, width: 8, height: 3 });
    assert.deepEqual(rectFromPoints(a, b, true), { x: sx < 0 ? 12 : 20, y: sy < 0 ? 12 : 20, width: 8, height: 8 });
  }
  assert.deepEqual(rectFromPoints(a, a, true), { x: 20, y: 20, width: 0, height: 0 });
});

test('Maj aligne les lignes sur huit directions et conserve leur longueur au pixel près', () => {
  const a = { x: 21, y: 35 };
  for (let angle = 0; angle < Math.PI * 2; angle += 0.1) {
    const b = { x: a.x + Math.cos(angle) * 100, y: a.y + Math.sin(angle) * 100 };
    const p = constrainLine(a, b), dx = p.x - a.x, dy = p.y - a.y;
    assert.ok(dx === 0 || dy === 0 || Math.abs(dx) === Math.abs(dy));
    assert.ok(Math.abs(Math.hypot(dx, dy) - 100) < 1);
  }
  assert.deepEqual(constrainLine(a, a), a);
});

test('la conversion hexadécimale conserve les composantes et accepte le format court', () => {
  assert.deepEqual(hexToRgba('#abc'), [170, 187, 204, 255]);
  assert.deepEqual(hexToRgba('#abcd'), [170, 187, 204, 221]);
  assert.deepEqual(hexToRgba('#1234EF80'), [18, 52, 239, 128]);
  assert.deepEqual(hexToRgba('invalid'), [0, 0, 0, 255]);
  assert.equal(rgbaToHex([18, 52, 239, 128]), '#1234ef');
  assert.equal(rgbaToHex([-1, 270, 4.6]), '#00ff05');
  for (const color of PALETTE) assert.equal(rgbaToHex(hexToRgba(color)), color);
});

function bitmap(rows) {
  const colors = [[255, 255, 255, 255], [0, 0, 0, 255], [255, 255, 255, 0]];
  return { width: rows[0].length, height: rows.length, data: new Uint8ClampedArray(rows.flatMap((row) => [...row].flatMap((c) => colors[Number(c)]))) };
}
const pixel = (image, x, y) => Array.from(image.data.slice((y * image.width + x) * 4, (y * image.width + x + 1) * 4));
const RED = [255, 0, 0, 255];

test('le remplissage respecte les frontières, les diagonales et la composante alpha', () => {
  const image = bitmap(['00100', '00100', '11111', '00010', '00210']);
  assert.equal(floodFill(image, 0, 0, RED), 4);
  assert.deepEqual(pixel(image, 1, 1), RED);
  assert.deepEqual(pixel(image, 3, 0), [255, 255, 255, 255]);
  assert.deepEqual(pixel(image, 0, 3), [255, 255, 255, 255]);
  assert.equal(floodFill(image, 0, 3, RED), 5);
  assert.deepEqual(pixel(image, 2, 4), [255, 255, 255, 0]);
  const diagonal = bitmap(['01', '10']);
  assert.equal(floodFill(diagonal, 0, 0, RED), 1);
  assert.deepEqual(pixel(diagonal, 1, 1), [255, 255, 255, 255]);
});

test('le remplissage rejoint les branches et ne compte chaque pixel qu’une fois', () => {
  const image = bitmap(['0000000', '0101010', '0000000', '0101010', '0000000']);
  assert.equal(floodFill(image, 3, 2, RED), 29);
  assert.equal(floodFill(image, 3, 2, RED), 0);
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    assert.deepEqual(pixel(image, x, y), y % 2 && x % 2 ? [0, 0, 0, 255] : RED);
  }
});

test('le remplissage hors cadre ne modifie rien et une grande surface ne sature pas la pile', () => {
  const image = bitmap(['000', '000']);
  const before = image.data.slice();
  for (const [x, y] of [[-1, 0], [3, 0], [0, -1], [0, 2], [NaN, 0], [0, Infinity]]) assert.equal(floodFill(image, x, y, RED), 0);
  assert.deepEqual(image.data, before);
  const large = { width: 1000, height: 1000, data: new Uint8ClampedArray(4_000_000) };
  assert.equal(floodFill(large, 500, 500, RED), 1_000_000);
  assert.deepEqual(pixel(large, 0, 0), RED);
  assert.deepEqual(pixel(large, 999, 999), RED);
});

// A minimal pixel surface exercises pencil/eraser coverage without pretending
// to implement the browser's curved-path rasterisation.
function pixelSurface() {
  const pixels = new Map();
  return {
    pixels, save() {}, restore() {},
    fillRect(x, y, width, height) {
      assert.ok([x, y, width, height].every(Number.isInteger));
      for (let py = y; py < y + height; py++) for (let px = x; px < x + width; px++) pixels.set(`${px},${py}`, this.fillStyle);
    },
  };
}

test('le crayon est continu sur un mouvement rapide et un clic reste un seul pixel', () => {
  for (const end of [{ x: 50, y: 7 }, { x: -7, y: 50 }, { x: -50, y: -7 }, { x: 7, y: -50 }]) {
    const ctx = pixelSurface();
    drawStroke(ctx, { x: 0, y: 0 }, end, { tool: 'pencil', foreground: '#ff0000', size: 40 });
    assert.equal(ctx.pixels.size, 51);
    assert.equal(ctx.pixels.get('0,0'), '#ff0000');
    assert.equal(ctx.pixels.get(`${end.x},${end.y}`), '#ff0000');
  }
  const ctx = pixelSurface();
  drawStroke(ctx, { x: 3.2, y: 5.7 }, { x: 3.2, y: 5.7 }, { tool: 'pencil' });
  assert.deepEqual([...ctx.pixels.keys()], ['3,5']);
});

test('la gomme dessine un carré de couleur de fond et les deux brosses obliques diffèrent', () => {
  const ctx = pixelSurface(), a = { x: 10, y: 10 };
  drawStroke(ctx, a, a, { tool: 'eraser', size: 4, foreground: '#ff0000', background: '#ffffff' });
  assert.equal(ctx.pixels.size, 16);
  assert.ok([...ctx.pixels.values()].every((c) => c === '#ffffff'));
  const slash = pixelSurface(), backslash = pixelSurface();
  drawStroke(slash, a, a, { brush: 'slash', size: 3 });
  drawStroke(backslash, a, a, { brush: 'backslash', size: 3 });
  assert.deepEqual([...slash.pixels.keys()], ['9,11', '10,10', '11,9']);
  assert.deepEqual([...backslash.pixels.keys()], ['9,9', '10,10', '11,11']);
});

function pathContext() {
  const calls = [];
  const ctx = { calls };
  for (const name of ['save', 'restore', 'beginPath', 'moveTo', 'lineTo', 'bezierCurveTo', 'quadraticCurveTo', 'rect', 'ellipse', 'closePath', 'fill', 'stroke']) {
    ctx[name] = (...args) => calls.push([name, ...args, ...(name === 'fill' ? [ctx.fillStyle] : name === 'stroke' ? [ctx.strokeStyle] : [])]);
  }
  return ctx;
}

test('la courbe garde ses deux extrémités et ajoute successivement ses deux contrôles', () => {
  const p = [{ x: 0, y: 0 }, { x: 20, y: 10 }, { x: 7, y: -8 }, { x: 17, y: 22 }];
  for (const n of [2, 3, 4]) {
    const ctx = pathContext();
    drawShape(ctx, 'curve', p.slice(0, n), { size: 2, fill: 'solid' });
    const name = n === 2 ? 'lineTo' : n === 3 ? 'quadraticCurveTo' : 'bezierCurveTo';
    const command = ctx.calls.find((c) => c[0] === name);
    assert.deepEqual(command.slice(-2), [20, 10]);
    assert.equal(ctx.calls.filter((c) => c[0] === 'fill').length, 0);
    assert.equal(ctx.calls.filter((c) => c[0] === 'stroke').length, 1);
    assert.equal(ctx.calls.at(-1)[0], 'restore');
  }
});

test('les formes fermées respectent les trois modes de contour et de remplissage', () => {
  for (const tool of ['rectangle', 'polygon', 'ellipse', 'rounded-rectangle']) for (const fill of ['outline', 'both', 'solid']) {
    const ctx = pathContext();
    drawShape(ctx, tool, [{ x: 30, y: 40 }, { x: 10, y: 20 }, { x: 35, y: 15 }], { foreground: '#ff0000', background: '#00ff00', fill });
    const fills = ctx.calls.filter((c) => c[0] === 'fill');
    const strokes = ctx.calls.filter((c) => c[0] === 'stroke');
    assert.equal(fills.length, fill === 'outline' ? 0 : 1);
    assert.equal(strokes.length, fill === 'solid' ? 0 : 1);
    if (fills.length) assert.equal(fills[0][1], fill === 'solid' ? '#ff0000' : '#00ff00');
    if (strokes.length) assert.equal(strokes[0][1], '#ff0000');
  }
});

// A 3 × 2 image whose red channel numbers the pixels in reading order.
const numbered = () => ({ width: 3, height: 2, data: new Uint8ClampedArray([0, 1, 2, 3, 4, 5].flatMap((n) => [n, 10, 20, 255])) });
const reds = (image) => Array.from({ length: image.width * image.height }, (_, i) => image.data[i * 4]);

test('retourner et faire pivoter déplacent chaque pixel sans en perdre ni toucher à l’original', () => {
  const image = numbered();
  assert.deepEqual(reds(flipImage(image, 'horizontal')), [2, 1, 0, 5, 4, 3]);
  assert.deepEqual(reds(flipImage(image, 'vertical')), [3, 4, 5, 0, 1, 2]);
  const quarter = rotateImage(image, 90);
  assert.deepEqual([quarter.width, quarter.height], [2, 3]);
  assert.deepEqual(reds(quarter), [3, 0, 4, 1, 5, 2]);
  assert.deepEqual(reds(rotateImage(image, 180)), [5, 4, 3, 2, 1, 0]);
  const three = rotateImage(image, 270);
  assert.deepEqual([three.width, three.height], [2, 3]);
  assert.deepEqual(reds(three), [2, 5, 1, 4, 0, 3]);
  assert.deepEqual(reds(rotateImage(rotateImage(image, 90), 270)), reds(image));
  assert.deepEqual(reds(rotateImage(image, 360)), reds(image));
  assert.deepEqual(reds(image), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(Array.from(flipImage(image, 'horizontal').data.slice(0, 4)), [2, 10, 20, 255]);
});

test('inverser les couleurs garde la transparence et revient à l’identique en deux fois', () => {
  const image = { data: new Uint8ClampedArray([0, 128, 255, 40, 10, 20, 30, 255]) };
  invertColors(image);
  assert.deepEqual(Array.from(image.data), [255, 127, 0, 40, 245, 235, 225, 255]);
  invertColors(image);
  assert.deepEqual(Array.from(image.data), [0, 128, 255, 40, 10, 20, 30, 255]);
});

test('les boîtes de dialogue n’acceptent que des entiers dans leurs bornes', () => {
  assert.equal(parseBounded('100', 1, 500), 100);
  assert.equal(parseBounded(' -89 ', -89, 89), -89);
  assert.equal(parseBounded('+5', 1, 500), 5);
  for (const v of ['', '0', '501', '1.5', '1e2', '12px', 'abc', null, undefined, '9999999', '--1']) assert.equal(parseBounded(v, 1, 500), null, String(v));
});

test('étirer et incliner donnent la taille du résultat et une transformation qui y tient', () => {
  assert.deepEqual(stretchSkew(100, 50), { width: 100, height: 50, drawWidth: 100, drawHeight: 50, matrix: [1, 0, 0, 1, -0, -0] });
  const half = stretchSkew(100, 50, { stretchX: 50, stretchY: 200 });
  assert.deepEqual([half.width, half.height, half.drawWidth, half.drawHeight], [50, 100, 50, 100]);
  for (const angle of [45, -45]) {
    const skewed = stretchSkew(100, 50, { skewX: angle });
    assert.deepEqual([skewed.width, skewed.height], [150, 50]);
    // Every corner of the stretched source lands inside the result.
    const [a, b, c, d, e, f] = skewed.matrix;
    for (const [x, y] of [[0, 0], [100, 0], [0, 50], [100, 50]]) {
      const nx = a * x + c * y + e, ny = b * x + d * y + f;
      assert.ok(nx >= -1e-9 && nx <= skewed.width + 1e-9 && ny >= -1e-9 && ny <= skewed.height + 1e-9, `${angle}° ${x},${y}`);
    }
  }
  assert.equal(stretchSkew(100, 50, { skewY: 45 }).height, 150);
  assert.deepEqual([stretchSkew(1, 1, { stretchX: 1, stretchY: 1 }).width, stretchSkew(1, 1, { stretchX: 1, stretchY: 1 }).height], [1, 1]);
});

const key = (key, mods = {}, code = '') => ({ key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
test('les raccourcis se lisent sur la disposition du clavier, modificateurs exacts', () => {
  assert.ok(matchShortcut(key('z', { ctrlKey: true }, 'KeyW'), 'Ctrl+Z'), 'AZERTY : Ctrl+Z est la touche Z de la disposition');
  assert.ok(matchShortcut(key('Z', { metaKey: true }), 'Ctrl+Z'), 'Cmd vaut Ctrl sur Mac');
  assert.ok(!matchShortcut(key('z', { ctrlKey: true, shiftKey: true }), 'Ctrl+Z'));
  assert.ok(!matchShortcut(key('z'), 'Ctrl+Z'));
  assert.ok(matchShortcut(key('˜', { ctrlKey: true, altKey: true }, 'KeyN'), 'Ctrl+Alt+N'), 'Option change la lettre, la touche physique la retrouve');
  assert.ok(matchShortcut(key('N', { ctrlKey: true, altKey: true, shiftKey: true }), 'Ctrl+Alt+Shift+N'));
  assert.ok(matchShortcut(key('Delete'), 'Delete'));
  assert.ok(!matchShortcut(key('Delete', { ctrlKey: true }), 'Delete'));
  assert.ok(matchShortcut(key('F11'), 'F11'));
  assert.ok(matchShortcut(key('PageUp', { ctrlKey: true, altKey: true }), 'Ctrl+Alt+PageUp'));
  assert.ok(!matchShortcut(key('PageUp', { ctrlKey: true }), 'Ctrl+Alt+PageUp'));
  assert.ok(!matchShortcut(key('f'), undefined));
});

test('le nom de fichier enregistré est nettoyé et prend l’extension du format', () => {
  assert.equal(safeFileName('Mon dessin', 'png'), 'Mon dessin.png');
  assert.equal(safeFileName('photo.JPG', 'png'), 'photo.png');
  assert.equal(safeFileName('../../etc/passwd', 'jpg'), 'etcpasswd.jpg');
  assert.equal(safeFileName('a<b>c:d"e|f?g*h', 'png'), 'abcdefgh.png');
  assert.equal(safeFileName('   ', 'png', 'sans-titre'), 'sans-titre.png');
  assert.equal(safeFileName(null, 'jpg'), 'paintbrush.jpg');
  assert.equal(safeFileName('x'.repeat(300), 'png').length, 104);
  assert.equal(safeFileName('\u0000\u001f..secret', 'png'), 'secret.png');
});

test('les listes de la boîte de dialogue et de la barre de texte reprennent celles de l’original', () => {
  assert.equal(BASIC_COLORS.length, 48);
  assert.ok(BASIC_COLORS.every((c) => /^#[\da-f]{6}$/.test(c)));
  assert.equal(BASIC_COLORS[40], '#000000');
  assert.equal(BASIC_COLORS[47], '#ffffff');
  assert.ok(FONTS.includes('Arial') && FONTS.includes('Courier New'));
  assert.deepEqual([...FONT_SIZES].sort((a, b) => a - b), [...FONT_SIZES]);
  assert.ok(ZOOMS.includes(1) && ZOOMS.includes(4) && ZOOMS.includes(8));
});
