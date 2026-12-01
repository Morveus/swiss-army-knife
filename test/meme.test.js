/* Créateur de mèmes : la géométrie des zones de texte, le retour à la ligne
   et la relecture de l'état.

   Trois idées sont vérifiées ici.

   La première : une zone sortie de ces fonctions est toujours dessinable.
   Entière, dans l'image, d'au moins `minSide` de côté, avec des couleurs
   qui sont des hexadécimaux à six chiffres et rien d'autre. Un glissé
   rapide, une valeur relue du `localStorage`, tout entre ici et rien
   d'invalide n'en ressort.

   La deuxième : redimensionner ne bouge pas le bord opposé. Tirer l'est
   garde l'ouest où il est.

   La troisième : le retour à la ligne est borné et respecte la largeur,
   quelle que soit la fonction de mesure, et l'ajustement automatique
   trouve une taille qui tient dans la zone. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LIMITS, HANDLES, FONTS, ALIGNS, VALIGNS, OUTPUTS, fontFamily, safeColor,
  makeBox, normalizeBox, normalizeBoxes, clampRect, defaultBoxes, newBoxRect, rescaleBoxes,
  fitScale, toImagePoint, moveRect, resizeRect, nudgeRect, handlePoint, hitTest, pickBox, cursorFor,
  displayText, wrapText, lineHeight, fitFontSize, layoutText, strokeLineWidth,
  isOutput, outputMime, outputName,
} from '../public/js/lib/meme.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { setLang, t } from '../public/js/i18n.js';

setLang('fr');

const B = { width: 1000, height: 800 };
const measure = (s) => s.length * 10;            // 10 px par caractère
const measureAt = (size) => (s) => s.length * size * 0.5;

const assertInside = (r, b = B) => {
  for (const k of ['x', 'y', 'w', 'h']) assert.ok(Number.isInteger(r[k]), `${k} entier`);
  assert.ok(r.w >= LIMITS.minSide && r.h >= LIMITS.minSide, 'taille minimale');
  assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= b.width && r.y + r.h <= b.height, 'dans les bornes');
};

test('clampRect : n’importe quoi entre, un rectangle dessinable sort', () => {
  assertInside(clampRect({ x: -50, y: -50, w: 5000, h: 5000 }, B));
  assertInside(clampRect({ x: 'a', y: null, w: NaN, h: -3 }, B));
  assertInside(clampRect(null, B));
  assert.deepEqual(clampRect({ x: 10, y: 20, w: 100, h: 50 }, B), { x: 10, y: 20, w: 100, h: 50 });
});

test('defaultBoxes : deux bandes, haut et bas, dans l’image', () => {
  const boxes = defaultBoxes(B);
  assert.equal(boxes.length, 2);
  for (const b of boxes) assertInside(b);
  assert.ok(boxes[0].y < boxes[1].y);
  assert.notEqual(boxes[0].id, boxes[1].id);
  assert.ok(boxes[0].size >= LIMITS.minFont && boxes[0].size <= LIMITS.maxFont);
});

test('newBoxRect : décalé à chaque ajout, toujours dedans', () => {
  for (let i = 0; i < 10; i++) assertInside(newBoxRect(B, i));
  assert.notDeepEqual(newBoxRect(B, 0), newBoxRect(B, 1));
});

test('normalizeBox : chaque champ est vérifié', () => {
  const b = normalizeBox({
    id: 'x'.repeat(100), x: 1.4, y: 2.6, w: 3, h: 'z', text: 'a'.repeat(1000), size: 99999,
    color: 'red', stroke: '#ABCDEF', strokeOn: 'non', font: 'wingdings', align: 'justify', valign: 'x',
    upper: 0, shadow: 'yes', autoSize: 1,
  }, B);
  assert.equal(b.id.length, 32);
  assert.equal(b.text.length, LIMITS.maxText);
  assert.equal(b.size, LIMITS.maxFont);
  assert.equal(b.color, '#ffffff');
  assert.equal(b.stroke, '#abcdef');
  assert.equal(b.strokeOn, true);
  assert.equal(b.font, 'impact');
  assert.equal(b.align, 'center');
  assert.equal(b.valign, 'middle');
  assert.equal(b.upper, true);
  assert.equal(b.shadow, false);
  assert.equal(b.autoSize, true);
  assert.equal(normalizeBox({ autoSize: false }).autoSize, false);
  assertInside(b);
  assert.equal(normalizeBox(null).text, '');
  assert.equal(normalizeBox('rien').font, 'impact');
});

test('safeColor : hex à six chiffres ou repli', () => {
  assert.equal(safeColor('#FF00aa', '#000000'), '#ff00aa');
  assert.equal(safeColor('url(x)', '#000000'), '#000000');
  assert.equal(safeColor('#fff', '#000000'), '#000000');
  assert.equal(safeColor(null, '#123456'), '#123456');
});

test('normalizeBoxes : liste bornée, ids uniques, entrée hostile tolérée', () => {
  assert.deepEqual(normalizeBoxes('pas une liste'), []);
  assert.deepEqual(normalizeBoxes({ length: 3 }), []);
  const many = Array.from({ length: 100 }, () => ({ id: 'same', x: 0, y: 0, w: 50, h: 50 }));
  const out = normalizeBoxes(many, B);
  assert.equal(out.length, LIMITS.maxBoxes);
  assert.equal(new Set(out.map((b) => b.id)).size, out.length);
  const proto = JSON.parse('[{"__proto__":{"polluted":1},"text":"ok"}]');
  normalizeBoxes(proto);
  assert.equal({}.polluted, undefined);
});

test('rescaleBoxes : proportions gardées d’une image à l’autre', () => {
  const [top] = defaultBoxes(B);
  const [r] = rescaleBoxes([{ ...top, text: 'hey' }], B, { width: 2000, height: 1600 });
  assert.equal(r.x, top.x * 2);
  assert.equal(r.w, top.w * 2);
  assert.equal(r.size, top.size * 2);
  assert.equal(r.text, 'hey');
  assertInside(r, { width: 2000, height: 1600 });
  const [s] = rescaleBoxes([top], B, { width: 100, height: 100 });
  assertInside(s, { width: 100, height: 100 });
});

test('fitScale et toImagePoint', () => {
  assert.equal(fitScale(1000, 800, 500, 500), 0.5);
  assert.equal(fitScale(100, 100, 500, 500), 1);
  assert.deepEqual(toImagePoint({ x: 250, y: 100 }, 0.5, B), { x: 500, y: 200 });
  assert.deepEqual(toImagePoint({ x: -10, y: 9999 }, 0.5, B), { x: 0, y: 800 });
  assert.deepEqual(toImagePoint({ x: 'a' }, 0, B), { x: 0, y: 0 });
});

test('moveRect : borné', () => {
  const r = { x: 100, y: 100, w: 200, h: 100 };
  assert.deepEqual(moveRect(r, 50, -20, B), { x: 150, y: 80, w: 200, h: 100 });
  assert.deepEqual(moveRect(r, 5000, 5000, B), { x: 800, y: 700, w: 200, h: 100 });
  assert.deepEqual(moveRect(r, NaN, undefined, B), r);
});

test('resizeRect : le bord opposé ne bouge pas, taille minimale respectée', () => {
  const r = { x: 100, y: 100, w: 200, h: 100 };
  const e = resizeRect(r, 'e', { x: 400, y: 0 }, B);
  assert.deepEqual(e, { x: 100, y: 100, w: 300, h: 100 });
  const nw = resizeRect(r, 'nw', { x: 50, y: 50 }, B);
  assert.equal(nw.x + nw.w, 300); assert.equal(nw.y + nw.h, 200);
  const crushed = resizeRect(r, 'e', { x: 0, y: 0 }, B);
  assert.equal(crushed.x, 100); assert.equal(crushed.w, LIMITS.minSide);
  const n = resizeRect(r, 'n', { x: 0, y: 5000 }, B);
  assert.equal(n.y + n.h, 200); assert.equal(n.h, LIMITS.minSide);
  assert.deepEqual(resizeRect(r, 'zz', { x: 0, y: 0 }, B), r);
  for (const hd of HANDLES) assertInside(resizeRect(r, hd, { x: -100, y: 9000 }, B));
});

test('handlePoint, hitTest, pickBox, cursorFor', () => {
  const r = { x: 100, y: 100, w: 200, h: 100 };
  assert.deepEqual(handlePoint(r, 'se'), { x: 300, y: 200 });
  assert.deepEqual(handlePoint(r, 'n'), { x: 200, y: 100 });
  assert.equal(hitTest(r, { x: 300, y: 200 }, 5), 'se');
  assert.equal(hitTest(r, { x: 150, y: 150 }, 5), 'inside');
  assert.equal(hitTest(r, { x: 500, y: 500 }, 5), null);
  assert.equal(hitTest(null, { x: 0, y: 0 }, 5), null);
  const a = { ...r, id: 'a' };
  const b = { id: 'b', x: 150, y: 150, w: 200, h: 100 };
  // Le dessus gagne sur le corps ; la poignée de la zone sélectionnée gagne sur tout.
  assert.equal(pickBox([a, b], { x: 200, y: 180 }, 5).box.id, 'b');
  assert.equal(pickBox([a, b], { x: 300, y: 200 }, 5, 'a').hit, 'se');
  assert.equal(pickBox([a, b], { x: 300, y: 200 }, 5, 'b').hit, 'inside');
  assert.equal(pickBox([a, b], { x: 900, y: 700 }, 5), null);
  assert.equal(pickBox('x', { x: 0, y: 0 }, 5), null);
  assert.equal(cursorFor('inside'), 'move');
  assert.equal(cursorFor('ne'), 'nesw-resize');
  assert.equal(cursorFor(null), 'crosshair');
});

test('nudgeRect : sans poignée déplace, avec poignée redimensionne', () => {
  const r = { x: 100, y: 100, w: 200, h: 100 };
  assert.deepEqual(nudgeRect(r, null, 1, 0, B), { ...r, x: 101 });
  assert.deepEqual(nudgeRect(r, 'e', 10, 0, B), { ...r, w: 210 });
  assert.deepEqual(nudgeRect(r, 'n', 0, -10, B), { ...r, y: 90, h: 110 });
});

test('wrapText : respecte la largeur, garde les sauts, coupe les mots trop longs, borné', () => {
  assert.deepEqual(wrapText('un deux trois', 90, measure), ['un deux', 'trois']);
  assert.deepEqual(wrapText('a\n\nb', 100, measure), ['a', '', 'b']);
  assert.deepEqual(wrapText('abcdefghij', 30, measure), ['abc', 'def', 'ghi', 'j']);
  assert.deepEqual(wrapText('', 100, measure), ['']);
  assert.deepEqual(wrapText(null, 100, measure), ['']);
  assert.deepEqual(wrapText('x', 0, measure), ['x']);
  assert.equal(wrapText('a '.repeat(5000), 10, measure).length, 200);
  assert.deepEqual(wrapText('ab cd', 3), ['ab', 'cd']);
});

test('displayText et lineHeight', () => {
  assert.equal(displayText({ text: 'été', upper: true }), 'ÉTÉ');
  assert.equal(displayText({ text: 'été', upper: false }), 'été');
  assert.equal(displayText(null), '');
  assert.equal(lineHeight(100), 115);
});

test('fitFontSize : trouve une taille qui tient, jamais sous le minimum', () => {
  const box = { x: 0, y: 0, w: 200, h: 60, size: 200, text: 'hello world', upper: false };
  const size = fitFontSize(box, measureAt);
  assert.ok(size < 200 && size >= LIMITS.minFont);
  const lines = wrapText('hello world', 200, measureAt(size));
  assert.ok(lines.length * lineHeight(size) <= 60);
  const tiny = fitFontSize({ ...box, w: 20, h: 5, text: 'x'.repeat(400) }, measureAt);
  assert.equal(tiny, LIMITS.minFont);
  assert.equal(fitFontSize({ ...box, size: 20 }, measureAt), 20);
});

test('layoutText : ancres selon l’alignement, lignes dans la zone', () => {
  const box = makeBox({ x: 100, y: 100, w: 400, h: 200 }, 'a b', { size: 40, align: 'center', valign: 'middle', upper: false });
  const lay = layoutText(box, measureAt);
  assert.equal(lay.size, 40);
  assert.equal(lay.lines.length, 1);
  assert.equal(lay.lines[0].x, 100 + lay.padding + (400 - 2 * lay.padding) / 2);
  const left = layoutText({ ...box, align: 'left', valign: 'top' }, measureAt);
  assert.equal(left.lines[0].x, 100 + left.padding);
  assert.equal(left.lines[0].y, 100 + left.padding);
  const bottom = layoutText({ ...box, valign: 'bottom' }, measureAt);
  assert.equal(bottom.lines[0].y + bottom.lineHeight, 300 - bottom.padding);
  const auto = layoutText({ ...box, autoSize: true, size: 400, text: 'x'.repeat(50) }, measureAt);
  assert.ok(auto.size < 400);
});

test('makeBox : valeurs par défaut du mème classique', () => {
  const b = makeBox({ x: 0, y: 0, w: 100, h: 50 }, 'hi');
  assert.equal(b.font, 'impact'); assert.equal(b.color, '#ffffff'); assert.equal(b.stroke, '#000000');
  assert.equal(b.upper, true); assert.equal(b.strokeOn, true); assert.equal(b.align, 'center');
  assert.equal(b.text, 'hi');
});

test('épaisseur du contour : en pourcentage de la police, bornée, 8 par défaut', () => {
  assert.equal(makeBox({ x: 0, y: 0, w: 100, h: 50 }).strokeWidth, LIMITS.defaultStroke);
  assert.equal(normalizeBox({ strokeWidth: 12.4 }).strokeWidth, 12);
  assert.equal(normalizeBox({ strokeWidth: 999 }).strokeWidth, LIMITS.maxStroke);
  assert.equal(normalizeBox({ strokeWidth: -3 }).strokeWidth, 0);
  assert.equal(normalizeBox({ strokeWidth: 'épais' }).strokeWidth, LIMITS.defaultStroke);
  // Un état mémorisé avant le réglage garde l'épaisseur d'avant.
  assert.equal(normalizeBox({ text: 'ancien' }).strokeWidth, 8);
});

test('strokeLineWidth : proportionnelle à la taille dessinée, nulle sans contour', () => {
  const box = normalizeBox({ strokeWidth: 10 });
  assert.equal(strokeLineWidth(box, 50), 5);
  assert.equal(strokeLineWidth(box, 500), 50);
  assert.equal(strokeLineWidth({ ...box, strokeWidth: 1 }, 10), 1, 'jamais sous un pixel');
  assert.equal(strokeLineWidth({ ...box, strokeWidth: 0 }, 100), 0);
  assert.equal(strokeLineWidth({ ...box, strokeOn: false }, 100), 0);
});

test('rescaleBoxes : l’épaisseur relative du contour ne bouge pas', () => {
  const [b] = rescaleBoxes([makeBox({ x: 0, y: 0, w: 100, h: 50 }, 'x', { strokeWidth: 15 })], { width: 400, height: 400 }, { width: 100, height: 100 });
  assert.equal(b.strokeWidth, 15);
});

test('fontFamily : une famille par police, repli sur Impact', () => {
  for (const f of FONTS) assert.ok(fontFamily(f).length > 0);
  assert.match(fontFamily('inconnu'), /Impact/);
  assert.match(fontFamily('mono'), /monospace/);
  assert.equal(ALIGNS.length, 3); assert.equal(VALIGNS.length, 3);
});

test('sortie : formats, mime, nom de fichier', () => {
  assert.deepEqual(OUTPUTS, ['png', 'jpeg', 'webp']);
  assert.ok(isOutput('png')); assert.ok(!isOutput('gif'));
  assert.equal(outputMime('jpeg'), 'image/jpeg');
  assert.equal(outputMime('rien'), 'image/png');
  assert.equal(outputName('photo.jpg', 'png'), 'photo-meme.png');
  assert.equal(outputName('C:\\x\\été.HEIC', 'jpeg'), 'été-meme.jpg');
  assert.equal(outputName('../../<evil>', 'webp'), 'evil-meme.webp');
  assert.equal(outputName('', 'bad'), 'image-meme.png');
});

test('registre et catalogues', () => {
  const tool = byId('meme');
  assert.ok(tool, 'meme absent du registre');
  assert.equal(tool.category, 'media');
  assert.equal(TOOLS.filter((x) => x.id === 'meme').length, 1);
  for (const lang of ['fr', 'en']) {
    setLang(lang);
    assert.ok(t('tool.meme.name').length > 2);
    assert.ok(t('meme.keys').length > 20);
    assert.ok(!/[—–]/.test(t('meme.keys')));
  }
  setLang('fr');
});
