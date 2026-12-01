/* Recadrage interactif : la géométrie du rectangle, et celle de la loupe.

   Ce qui est vérifié ici tient en trois idées.

   La première : un rectangle sorti de ces fonctions est toujours dessinable.
   Il est entier, il tient dans l'image, il fait au moins un pixel. Un
   `pointermove` pendant un glissé rapide rapporte couramment une position
   hors du cadre, et une valeur relue du `localStorage` peut être n'importe
   quoi — les deux entrent ici, et rien d'invalide n'en ressort.

   La deuxième : le ratio ne bouge pas l'ancre. Tirer le bord est garde le
   bord ouest où il est ; tirer le coin nord-ouest garde le coin sud-est. Une
   contrainte qui déplacerait le point fixe donnerait une poignée qui fuit
   sous le curseur.

   La troisième : la loupe ne ment pas au bord de l'image. Le pixel visé reste
   au centre du réticule, ce qui impose de découper la source et de décaler la
   destination plutôt que de laisser `drawImage` réétaler un rectangle qui
   dépasse. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LIMITS, HANDLES, RATIOS, isHandle, isRatio, ratioValue,
  normalizeBounds, clampRect, fullRect, toImagePoint, fitScale,
  rectFromPoints, moveRect, resizeRect, applyRatio, nudgeRect,
  handlePoint, hitTest, cursorFor,
  clampZoom, magnifierPlacement, magnifierView,
  outputFormat, outputMime, outputExtension, outputName,
} from '../public/js/lib/image-crop.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const BOUNDS = { width: 1000, height: 800 };

/** Un rectangle est valide s'il est entier, positif et dans les bornes. */
const assertInside = (r, b = BOUNDS) => {
  for (const k of ['x', 'y', 'w', 'h']) assert.ok(Number.isInteger(r[k]), `${k} n'est pas entier : ${r[k]}`);
  assert.ok(r.w >= LIMITS.minSide && r.h >= LIMITS.minSide, 'rectangle dégénéré');
  assert.ok(r.x >= 0 && r.y >= 0, 'rectangle hors du bord haut/gauche');
  assert.ok(r.x + r.w <= b.width && r.y + r.h <= b.height, 'rectangle hors du bord bas/droit');
};

/* ------------------------------ les bornes -------------------------------- */

test('normalizeBounds — une taille absurde devient 1 × 1 plutôt qu'
  + ' une division par zéro', () => {
  assert.deepEqual(normalizeBounds({ width: 0, height: -4 }), { width: 1, height: 1 });
  assert.deepEqual(normalizeBounds({ w: 12.6, h: 9.2 }), { width: 13, height: 9 });
  assert.deepEqual(normalizeBounds(null), { width: 1, height: 1 });
  assert.deepEqual(normalizeBounds({ width: NaN, height: Infinity }), { width: 1, height: 1 });
});

test('clampRect — ce qui vient du stockage ressort dessinable', () => {
  assertInside(clampRect({ x: -50, y: -50, w: 5000, h: 5000 }, BOUNDS));
  assert.deepEqual(clampRect({ x: -50, y: -50, w: 5000, h: 5000 }, BOUNDS), { x: 0, y: 0, w: 1000, h: 800 });
  assert.deepEqual(clampRect({ x: 990, y: 790, w: 100, h: 100 }, BOUNDS), { x: 900, y: 700, w: 100, h: 100 });
  // Zéro, NaN, une chaîne, un objet : tout donne un rectangle, jamais un NaN.
  for (const bad of [{ x: NaN, y: 'x', w: 0, h: null }, {}, null, { x: {}, y: [], w: '30', h: '40' }]) {
    assertInside(clampRect(bad, BOUNDS));
  }
  assert.deepEqual(clampRect({ x: 10, y: 10, w: 0, h: 0 }, BOUNDS), { x: 10, y: 10, w: 1, h: 1 });
  // Une largeur négative est une largeur, pas une position.
  assert.deepEqual(clampRect({ x: 100, y: 100, w: -40, h: -30 }, BOUNDS), { x: 100, y: 100, w: 40, h: 30 });
});

test('clampRect — une pollution de prototype ne traverse pas', () => {
  const hostile = JSON.parse('{"x":10,"y":10,"w":50,"h":50,"__proto__":{"polluted":true}}');
  const r = clampRect(hostile, BOUNDS);
  assert.deepEqual(Object.keys(r).sort(), ['h', 'w', 'x', 'y']);
  assert.equal({}.polluted, undefined);
  assert.equal(r.polluted, undefined);
});

test('fullRect — toute l’image, et fitScale n’agrandit jamais', () => {
  assert.deepEqual(fullRect(BOUNDS), { x: 0, y: 0, w: 1000, h: 800 });
  assert.equal(fitScale(1000, 800, 500, 800), 0.5);
  assert.equal(fitScale(1000, 800, 500, 200), 0.25);
  // Une image plus petite que le cadre est montrée à sa taille : pas de pixels
  // inventés sous le curseur.
  assert.equal(fitScale(100, 80, 900, 600), 1);
  assert.equal(fitScale(0, 0, 900, 600), 1);
});

test('toImagePoint — la position affichée redevient un pixel de l’original', () => {
  assert.deepEqual(toImagePoint({ x: 50, y: 40 }, 0.5, BOUNDS), { x: 100, y: 80 });
  // Un pointeur qui sort du cadre est ramené dedans, pas propagé.
  assert.deepEqual(toImagePoint({ x: -30, y: 10000 }, 0.5, BOUNDS), { x: 0, y: 800 });
  assert.deepEqual(toImagePoint({ x: NaN, y: undefined }, 0, BOUNDS), { x: 0, y: 0 });
});

/* -------------------------------- le glissé ------------------------------- */

test('rectFromPoints — le glissé donne le même rectangle dans les quatre sens', () => {
  const a = { x: 100, y: 100 };
  const b = { x: 300, y: 250 };
  const expected = { x: 100, y: 100, w: 200, h: 150 };
  assert.deepEqual(rectFromPoints(a, b, BOUNDS), expected);
  assert.deepEqual(rectFromPoints(b, a, BOUNDS), expected);
  assert.deepEqual(rectFromPoints({ x: 300, y: 100 }, { x: 100, y: 250 }, BOUNDS), expected);
  assert.deepEqual(rectFromPoints({ x: 100, y: 250 }, { x: 300, y: 100 }, BOUNDS), expected);
});

test('rectFromPoints — un clic sans déplacement donne le plus petit rectangle', () => {
  const r = rectFromPoints({ x: 40, y: 40 }, { x: 40, y: 40 }, BOUNDS);
  assert.deepEqual(r, { x: 40, y: 40, w: 1, h: 1 });
});

test('rectFromPoints — le glissé sort du cadre, le rectangle non', () => {
  const r = rectFromPoints({ x: 900, y: 700 }, { x: 4000, y: -900 }, BOUNDS);
  assertInside(r);
  assert.deepEqual(r, { x: 900, y: 0, w: 100, h: 700 });
});

test('rectFromPoints — un ratio imposé tient dès le tracé', () => {
  const r = rectFromPoints({ x: 100, y: 100 }, { x: 500, y: 150 }, BOUNDS, '1:1');
  assertInside(r);
  assert.equal(r.w, r.h);
  // La largeur mène, et le coin de départ ne bouge pas.
  assert.equal(r.x, 100);
  assert.equal(r.y, 100);
});

/* ------------------------------- déplacement ------------------------------ */

test('moveRect — la taille ne change pas, et le rectangle bute sur le bord', () => {
  const r = { x: 100, y: 100, w: 200, h: 150 };
  assert.deepEqual(moveRect(r, 50, -30, BOUNDS), { x: 150, y: 70, w: 200, h: 150 });
  const far = moveRect(r, 100000, 100000, BOUNDS);
  assert.deepEqual(far, { x: 800, y: 650, w: 200, h: 150 });
  const back = moveRect(r, -100000, -100000, BOUNDS);
  assert.deepEqual(back, { x: 0, y: 0, w: 200, h: 150 });
  assert.deepEqual(moveRect(r, NaN, undefined, BOUNDS), r);
});

/* ----------------------------- redimensionnement -------------------------- */

test('resizeRect — chaque poignée laisse le côté opposé où il est', () => {
  const r = { x: 200, y: 200, w: 300, h: 200 };
  const e = resizeRect(r, 'e', { x: 700, y: 0 }, BOUNDS);
  assert.deepEqual(e, { x: 200, y: 200, w: 500, h: 200 });
  const w = resizeRect(r, 'w', { x: 100, y: 0 }, BOUNDS);
  assert.deepEqual(w, { x: 100, y: 200, w: 400, h: 200 });
  const n = resizeRect(r, 'n', { x: 0, y: 50 }, BOUNDS);
  assert.deepEqual(n, { x: 200, y: 50, w: 300, h: 350 });
  const s = resizeRect(r, 's', { x: 0, y: 600 }, BOUNDS);
  assert.deepEqual(s, { x: 200, y: 200, w: 300, h: 400 });
  const nw = resizeRect(r, 'nw', { x: 50, y: 60 }, BOUNDS);
  assert.deepEqual(nw, { x: 50, y: 60, w: 450, h: 340 });
  const se = resizeRect(r, 'se', { x: 800, y: 700 }, BOUNDS);
  assert.deepEqual(se, { x: 200, y: 200, w: 600, h: 500 });
});

test('resizeRect — une poignée poussée au-delà du côté opposé ne retourne pas le rectangle', () => {
  const r = { x: 200, y: 200, w: 300, h: 200 };
  const w = resizeRect(r, 'w', { x: 900, y: 0 }, BOUNDS);
  assertInside(w);
  assert.equal(w.x + w.w, 500, 'le bord est doit rester en place');
  assert.equal(w.w, LIMITS.minSide);
  const n = resizeRect(r, 'n', { x: 0, y: 900 }, BOUNDS);
  assert.equal(n.y + n.h, 400);
  assert.equal(n.h, LIMITS.minSide);
});

test('resizeRect — une poignée tirée hors de l’image s’arrête au bord', () => {
  const r = { x: 200, y: 200, w: 300, h: 200 };
  for (const handle of HANDLES) {
    assertInside(resizeRect(r, handle, { x: -5000, y: -5000 }, BOUNDS));
    assertInside(resizeRect(r, handle, { x: 9e9, y: 9e9 }, BOUNDS));
    assertInside(resizeRect(r, handle, { x: NaN, y: 'boum' }, BOUNDS));
  }
  // Une poignée inconnue est traitée comme « se » plutôt que d'échouer.
  assertInside(resizeRect(r, '__proto__', { x: 600, y: 600 }, BOUNDS));
});

test('resizeRect — le ratio tient, et l’ancre ne bouge pas', () => {
  const r = { x: 200, y: 200, w: 300, h: 200 };
  const se = resizeRect(r, 'se', { x: 600, y: 700 }, BOUNDS, '1:1');
  assert.equal(se.x, 200, 'le coin nord-ouest est l’ancre');
  assert.equal(se.y, 200);
  assert.equal(se.w, se.h);

  const nw = resizeRect(r, 'nw', { x: 100, y: 150 }, BOUNDS, '16:9');
  assert.equal(nw.x + nw.w, 500, 'le bord est reste en place');
  assert.equal(nw.y + nw.h, 400, 'le bord sud reste en place');
  assert.ok(Math.abs(nw.w / nw.h - 16 / 9) < 0.02);
});

test('resizeRect — un ratio qui ne rentre pas est rétréci, pas déplacé', () => {
  // Coin sud-est tiré au-delà du bord : le résultat garde le ratio, garde
  // l'ancre, et tient dans l'image.
  const r = { x: 700, y: 600, w: 100, h: 100 };
  const out = resizeRect(r, 'se', { x: 5000, y: 5000 }, BOUNDS, '1:1');
  assertInside(out);
  assert.equal(out.x, 700);
  assert.equal(out.y, 600);
  assert.equal(out.w, out.h);
  assert.equal(out.h, 200, 'la hauteur disponible (800 - 600) mène');
});

test('resizeRect — un bord contraint grandit autour de son axe', () => {
  const r = { x: 200, y: 300, w: 200, h: 100 };
  const e = resizeRect(r, 'e', { x: 600, y: 0 }, BOUNDS, '1:1');
  assert.equal(e.x, 200, 'le bord ouest est l’ancre');
  assert.equal(e.w, e.h);
  // La hauteur a poussé de part et d'autre de l'axe horizontal d'origine (350).
  assert.equal(e.y + e.h / 2, 350);
});

test('applyRatio — un ratio choisi après coup part du coin haut gauche', () => {
  const r = { x: 100, y: 100, w: 400, h: 400 };
  const wide = applyRatio(r, '16:9', BOUNDS);
  assert.equal(wide.x, 100);
  assert.equal(wide.y, 100);
  assert.ok(Math.abs(wide.w / wide.h - 16 / 9) < 0.02);
  assertInside(wide);
  // « libre » ne touche à rien.
  assert.deepEqual(applyRatio(r, 'free', BOUNDS), r);
  assert.deepEqual(applyRatio(r, 'n’importe quoi', BOUNDS), r);
});

test('nudgeRect — les flèches déplacent le rectangle, ou la poignée active', () => {
  const r = { x: 100, y: 100, w: 200, h: 150 };
  assert.deepEqual(nudgeRect(r, null, 1, 0, BOUNDS), { x: 101, y: 100, w: 200, h: 150 });
  // Avec une poignée, c'est elle qui bouge : la taille change, pas la position
  // du côté opposé.
  const e = nudgeRect(r, 'e', 1, 0, BOUNDS);
  assert.deepEqual(e, { x: 100, y: 100, w: 201, h: 150 });
  const nw = nudgeRect(r, 'nw', -1, -1, BOUNDS);
  assert.deepEqual(nw, { x: 99, y: 99, w: 201, h: 151 });
  // Au bord, le nudge ne fait rien plutôt que de sortir.
  assert.deepEqual(nudgeRect({ x: 0, y: 0, w: 10, h: 10 }, null, -1, -1, BOUNDS), { x: 0, y: 0, w: 10, h: 10 });
});

/* ------------------------------ les poignées ------------------------------ */

test('handlePoint — les huit poignées tombent où elles le disent', () => {
  const r = { x: 100, y: 200, w: 300, h: 100 };
  assert.deepEqual(handlePoint(r, 'nw'), { x: 100, y: 200 });
  assert.deepEqual(handlePoint(r, 'ne'), { x: 400, y: 200 });
  assert.deepEqual(handlePoint(r, 'se'), { x: 400, y: 300 });
  assert.deepEqual(handlePoint(r, 'sw'), { x: 100, y: 300 });
  assert.deepEqual(handlePoint(r, 'n'), { x: 250, y: 200 });
  assert.deepEqual(handlePoint(r, 's'), { x: 250, y: 300 });
  assert.deepEqual(handlePoint(r, 'w'), { x: 100, y: 250 });
  assert.deepEqual(handlePoint(r, 'e'), { x: 400, y: 250 });
});

test('hitTest — le coin l’emporte sur le bord, l’intérieur sur rien', () => {
  const r = { x: 100, y: 100, w: 300, h: 200 };
  assert.equal(hitTest(r, { x: 100, y: 100 }, 8), 'nw');
  assert.equal(hitTest(r, { x: 400, y: 300 }, 8), 'se');
  // À trois pixels du coin, c'est encore le coin, pas le bord qui y passe.
  assert.equal(hitTest(r, { x: 103, y: 102 }, 8), 'nw');
  assert.equal(hitTest(r, { x: 250, y: 100 }, 8), 'n');
  assert.equal(hitTest(r, { x: 100, y: 200 }, 8), 'w');
  assert.equal(hitTest(r, { x: 250, y: 200 }, 8), 'inside');
  assert.equal(hitTest(r, { x: 900, y: 700 }, 8), null);
  assert.equal(hitTest(r, { x: NaN, y: NaN }, 8), null);
});

test('hitTest — la tolérance est en pixels de l’image, donc elle suit l’échelle', () => {
  const r = { x: 100, y: 100, w: 300, h: 200 };
  // Une image affichée au huitième : 12 px d'écran valent 96 px d'image.
  assert.equal(hitTest(r, { x: 160, y: 160 }, 96), 'nw');
  assert.equal(hitTest(r, { x: 160, y: 160 }, 8), 'inside');
});

test('cursorFor — chaque poignée a le curseur de son axe', () => {
  assert.equal(cursorFor('inside'), 'move');
  assert.equal(cursorFor('n'), 'ns-resize');
  assert.equal(cursorFor('e'), 'ew-resize');
  assert.equal(cursorFor('nw'), 'nwse-resize');
  assert.equal(cursorFor('se'), 'nwse-resize');
  assert.equal(cursorFor('ne'), 'nesw-resize');
  assert.equal(cursorFor(null), 'crosshair');
});

/* --------------------------------- ratios --------------------------------- */

test('ratioValue — la liste fermée, et rien d’autre', () => {
  assert.equal(ratioValue('free'), 0);
  assert.equal(ratioValue('1:1'), 1);
  assert.equal(ratioValue('16:9'), 16 / 9);
  assert.equal(ratioValue('9:16'), 9 / 16);
  // Un ratio inventé ne devient pas une contrainte.
  assert.equal(ratioValue('7:3'), 0);
  assert.equal(ratioValue('__proto__'), 0);
  assert.equal(ratioValue(null), 0);
  for (const id of RATIOS) assert.ok(isRatio(id));
  assert.ok(!isRatio('toString'));
  for (const key of HANDLES) assert.ok(isHandle(key));
  assert.ok(!isHandle('constructor'));
});

/* --------------------------------- loupe ---------------------------------- */

test('magnifierPlacement — la loupe se met à côté du curseur, jamais dessous', () => {
  const frame = { frameWidth: 800, frameHeight: 600, size: 148, gap: 18 };
  const middle = magnifierPlacement({ x: 400, y: 300, ...frame });
  assert.ok(middle.fits);
  assert.equal(middle.x, 418, 'à droite du curseur');
  assert.equal(middle.y, 300 - 18 - 148, 'au-dessus du curseur');
  // Le curseur n'est jamais dans la fenêtre.
  const inside = (p, x, y) => x >= p.x && x <= p.x + p.size && y >= p.y && y <= p.y + p.size;
  assert.ok(!inside(middle, 400, 300));
});

test('magnifierPlacement — elle bascule plutôt que de sortir du cadre', () => {
  const frame = { frameWidth: 800, frameHeight: 600, size: 148, gap: 18 };
  // Coin haut droit : ni à droite, ni au-dessus. Elle passe en bas à gauche.
  const corner = magnifierPlacement({ x: 790, y: 10, ...frame });
  assert.ok(corner.fits);
  assert.ok(corner.x + corner.size <= 800 && corner.y + corner.size <= 600);
  assert.ok(corner.x >= 0 && corner.y >= 0);
  const inside = (p, x, y) => x >= p.x && x <= p.x + p.size && y >= p.y && y <= p.y + p.size;
  assert.ok(!inside(corner, 790, 10));

  // Aux quatre coins et au centre, elle tient toujours dans le cadre.
  for (const [x, y] of [[0, 0], [800, 0], [0, 600], [800, 600], [400, 300], [1, 599]]) {
    const p = magnifierPlacement({ x, y, ...frame });
    assert.ok(p.fits, `pas de place trouvée en ${x},${y}`);
    assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.size <= 800 && p.y + p.size <= 600);
    assert.ok(!inside(p, x, y), `la loupe passe sous le curseur en ${x},${y}`);
  }
});

test('magnifierPlacement — un cadre trop petit le dit, et reste dedans', () => {
  const p = magnifierPlacement({ x: 40, y: 40, frameWidth: 120, frameHeight: 120, size: 148 });
  assert.equal(p.fits, false);
  assert.equal(p.x, 0);
  assert.equal(p.y, 0);
});

test('magnifierView — le pixel visé reste au centre du réticule', () => {
  const v = magnifierView({ x: 500, y: 400, imageWidth: 1000, imageHeight: 800, zoom: 8, size: 160 });
  assert.equal(v.empty, false);
  assert.equal(v.sw, 20, '160 px de fenêtre à ×8 montrent 20 px de source');
  assert.equal(v.sh, 20);
  // Le centre de la source tombe sur le centre du pixel visé.
  assert.equal(v.sx + v.sw / 2, 500.5);
  assert.equal(v.sy + v.sh / 2, 400.5);
  assert.deepEqual([v.dx, v.dy], [0, 0]);
  assert.deepEqual([v.dw, v.dh], [160, 160]);
});

test('magnifierView — au bord, la source est découpée et la destination décalée', () => {
  const v = magnifierView({ x: 0, y: 0, imageWidth: 100, imageHeight: 100, zoom: 8, size: 160 });
  assert.equal(v.sx, 0);
  assert.equal(v.sy, 0);
  // Le rectangle demandé partait à -9,5 px : ce qui manque devient un décalage
  // à la destination, et surtout pas un réétalement de ce qui reste.
  assert.equal(v.dx, 9.5 * 8);
  assert.equal(v.dy, 9.5 * 8);
  assert.equal(v.dw, v.sw * 8, 'l’échelle reste exactement le zoom');
  assert.equal(v.dh, v.sh * 8);
  // Et le pixel visé est toujours au centre de la fenêtre.
  assert.equal(v.dx + (0.5 - v.sx) * 8, 80);

  const far = magnifierView({ x: 100, y: 100, imageWidth: 100, imageHeight: 100, zoom: 8, size: 160 });
  assert.equal(far.sx + far.sw, 100, 'la source s’arrête au bord de l’image');
  assert.equal(far.dx, 0);
});

test('magnifierView — une image d’un pixel se montre sans déborder', () => {
  const v = magnifierView({ x: 0, y: 0, imageWidth: 1, imageHeight: 1, zoom: 24, size: 148 });
  assert.equal(v.empty, false);
  assert.equal(v.sw, 1);
  assert.equal(v.sh, 1);
  assert.equal(v.dw, 24);
});

test('clampZoom — le zoom reste dans ce que la loupe sait montrer', () => {
  assert.equal(clampZoom(10), 10);
  assert.equal(clampZoom(0), LIMITS.minZoom);
  assert.equal(clampZoom(9999), LIMITS.maxZoom);
  assert.equal(clampZoom('12'), 12);
  assert.equal(clampZoom(NaN), 8);
  assert.equal(clampZoom(undefined), 8);
});

/* --------------------------------- export --------------------------------- */

test('outputFormat — le JPEG est gardé, tout le reste devient du PNG', () => {
  assert.equal(outputFormat('jpeg'), 'jpeg');
  assert.equal(outputFormat('png'), 'png');
  assert.equal(outputFormat('webp'), 'png');
  assert.equal(outputFormat('gif'), 'png');
  assert.equal(outputFormat(null), 'png');
  assert.equal(outputMime('jpeg'), 'image/jpeg');
  assert.equal(outputMime('avif'), 'image/png');
  assert.equal(outputExtension('jpeg'), 'jpg');
  assert.equal(outputExtension('webp'), 'png');
});

test('outputName — le nom vient du fichier, donc il est désinfecté', () => {
  assert.equal(outputName('photo.jpg', 'jpeg'), 'photo-crop.jpg');
  assert.equal(outputName('capture.PNG', 'png'), 'capture-crop.png');
  // Un chemin, des caractères de contrôle, une extension menteuse : rien de
  // tout cela ne ressort dans le nom proposé au téléchargement.
  assert.equal(outputName('../../etc/passwd', 'png'), 'passwd-crop.png');
  assert.equal(outputName('C:\\Users\\a\\b.png', 'png'), 'b-crop.png');
  assert.ok(!outputName('a"b<c>d|e.png', 'png').match(/["<>|]/));
  assert.equal(outputName('', 'png'), 'image-crop.png');
  assert.equal(outputName(null, 'png'), 'image-crop.png');
});

/* -------------------------------- catalogue ------------------------------- */

test('l’outil est inscrit au catalogue, une seule fois', () => {
  const tool = byId('image-crop');
  assert.ok(tool, 'image-crop absent du catalogue');
  assert.equal(tool.category, 'media');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
});
