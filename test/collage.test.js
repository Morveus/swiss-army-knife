/* La logique de composition du générateur de collages.

   Ce que ces tests protègent, dans l'ordre d'importance :

   - la grille reste un *pavage* : jamais un trou, jamais un recouvrement, quoi
     qu'on fusionne, redimensionne ou relise d'un stockage trafiqué ;
   - à bordure nulle, les cases sont jointives au pixel près — c'est la seule
     façon de vérifier sans canvas qu'aucun liseré de fond ne s'ouvre entre
     deux photos ;
   - une photo remplit toujours sa case, quels que soient le zoom, le quart de
     tour et les miroirs : la matrice est vérifiée par les quatre coins ;
   - une composition relue est bornée et désinfectée : `localStorage` est une
     entrée hostile comme une autre. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_COLS, MAX_CELLS, MAX_SIDE, MAX_PIXELS,
  OUTPUT_PRESETS, outputSize, outputPreset,
  TEMPLATES, templateGrid, uniformGrid, cell, validateGrid, orderedCells, cellAt,
  resizeGrid, fillHoles, mergeCell, splitCell, setFraction,
  layout, placeImage, imageCorners, normalizeView,
  autoPlace, movePhoto, removePhoto, prunePlacement,
  parseComposition, defaultComposition, safeColor, DEFAULT_STYLE_STATE,
  previewScale, scaleStyle, outputName,
} from '../public/js/lib/collage.js';

/* --------------------------------- Grilles -------------------------------- */

test('modèles — chacun est un pavage complet de son treillis', () => {
  for (const id of TEMPLATES) {
    const g = templateGrid(id);
    assert.equal(validateGrid(g).ok, true, `le modèle ${id} n'est pas un pavage`);
    const squares = g.cells.reduce((sum, c) => sum + c.cs * c.rs, 0);
    assert.equal(squares, g.cols * g.rows, `le modèle ${id} ne couvre pas son treillis`);
  }
  assert.equal(templateGrid('grid3x3').cells.length, 9);
  assert.equal(templateGrid('feature').cells.length, 4);
  assert.equal(templateGrid('inconnu').cells.length, 4);   // repli sur 2×2
});

test('validation — trou, recouvrement, débordement et identifiants', () => {
  const base = uniformGrid(2, 2);

  const hole = { ...base, cells: base.cells.slice(0, 3) };
  assert.equal(validateGrid(hole).error, 'hole');

  const overlap = { ...base, cells: [...base.cells, cell(0, 0)] };
  assert.equal(validateGrid(overlap).error, 'overlap');

  const outside = { ...base, cells: [cell(0, 0, 3, 1), cell(0, 1, 2, 1)] };
  assert.equal(validateGrid(outside).error, 'bounds');

  const twins = uniformGrid(2, 1);
  twins.cells[1].id = twins.cells[0].id;
  assert.equal(validateGrid(twins).error, 'duplicateId');

  assert.equal(validateGrid({ ...base, cols: 0 }).error, 'cols');
  assert.equal(validateGrid({ ...base, colFr: [1] }).error, 'colFr');
  assert.equal(validateGrid({ ...base, rowFr: [1, 0] }).error, 'rowFr');
  assert.equal(validateGrid({ ...base, cols: MAX_COLS + 1 }).error, 'cols');
  assert.equal(validateGrid(null).error, 'shape');
  assert.equal(validateGrid({ ...base, cells: new Array(MAX_CELLS + 1).fill(cell(0, 0)) }).error, 'tooManyCells');
});

test('ordre de lecture — les cases se remplissent de gauche à droite, de haut en bas', () => {
  const g = templateGrid('mosaic');
  const order = orderedCells(g).map((c) => `${c.r}:${c.c}`);
  assert.deepEqual(order, [...order].sort((a, b) => {
    const [ra, ca] = a.split(':').map(Number);
    const [rb, cb] = b.split(':').map(Number);
    return (ra - rb) || (ca - cb);
  }));
  const big = cellAt(g, 1, 1);
  assert.equal(big.cs, 2);
  assert.equal(cellAt(g, 0, 0).id, big.id);   // la même case couvre les quatre carrés
});

test('fusion — deux colonnes, puis deux lignes, et le refus quand ça déborde', () => {
  const g = uniformGrid(2, 2);
  const first = orderedCells(g)[0];

  const wide = mergeCell(g, first.id, 'right');
  assert.equal(validateGrid(wide).ok, true);
  assert.equal(wide.cells.find((c) => c.id === first.id).cs, 2);
  assert.equal(wide.cells.length, 3);

  const tall = mergeCell(wide, first.id, 'down');
  assert.equal(validateGrid(tall).ok, true);
  assert.equal(tall.cells.length, 1);         // la case avale toute la grille
  assert.equal(tall.cells[0].rs, 2);

  assert.equal(mergeCell(tall, first.id, 'right'), null);   // plus de place
  assert.equal(mergeCell(g, 'inexistant', 'right'), null);
});

test('fusion — une victime à cheval laisse une grille valide, jamais un trou', () => {
  // 3×2 dont la case du milieu de la ligne du haut est déjà large de deux.
  const g = fillHoles({
    cols: 3, rows: 2, colFr: [1, 1, 1], rowFr: [1, 1],
    cells: [cell(0, 0), cell(1, 0, 2, 1)],
  });
  assert.equal(validateGrid(g).ok, true);
  const bottomLeft = cellAt(g, 0, 1);
  const merged = mergeCell(g, bottomLeft.id, 'right');
  assert.equal(validateGrid(merged).ok, true);
  assert.equal(merged.cells.reduce((s, c) => s + c.cs * c.rs, 0), 6);
});

test('scission — une case fusionnée redevient des cases unitaires', () => {
  const g = templateGrid('feature');
  const big = g.cells.find((c) => c.rs === 3);
  const split = splitCell(g, big.id);
  assert.equal(validateGrid(split).ok, true);
  assert.equal(split.cells.length, 6);
  assert.equal(splitCell(split, big.id), null);   // déjà unitaire
});

test('redimensionnement — ce qui dépasse est rogné, ce qui manque est comblé', () => {
  const g = templateGrid('mosaic');            // 4×4
  const small = resizeGrid(g, 2, 2);
  assert.equal(validateGrid(small).ok, true);
  assert.equal(small.cells.reduce((s, c) => s + c.cs * c.rs, 0), 4);

  const bigger = resizeGrid(small, 5, 3);
  assert.equal(validateGrid(bigger).ok, true);
  assert.equal(bigger.colFr.length, 5);
  assert.equal(bigger.rowFr.length, 3);

  // Une demande absurde est ramenée dans les bornes, pas refusée.
  const clamped = resizeGrid(g, 99, -3);
  assert.equal(clamped.cols, MAX_COLS);
  assert.equal(clamped.rows, 1);
  assert.equal(validateGrid(clamped).ok, true);
});

test('fractions — bornées, et sans effet hors de l’axe', () => {
  const g = uniformGrid(3, 1);
  assert.equal(setFraction(g, 'col', 0, 2.5).colFr[0], 2.5);
  assert.equal(setFraction(g, 'col', 0, 999).colFr[0], 10);
  assert.equal(setFraction(g, 'col', 0, 0).colFr[0], 0.1);
  assert.equal(setFraction(g, 'col', 9, 3), g);          // index hors bornes : inchangé
  assert.equal(setFraction(g, 'row', 0, 3).rowFr[0], 3);
});

/* --------------------------------- Layout --------------------------------- */

const rects = (res) => res.cells.map((c) => [c.x, c.y, c.w, c.h]);

test('layout — sans bordure, les cases pavent exactement la sortie', () => {
  const g = uniformGrid(3, 3);
  const res = layout(g, { width: 1000, height: 700, outer: 0, inner: 0 });
  assert.equal(res.ok, true);

  // Aucun trou, aucun chevauchement : la somme des aires fait celle de l'image.
  const area = res.cells.reduce((s, c) => s + c.w * c.h, 0);
  assert.equal(area, 1000 * 700);

  // Et surtout : les bords se touchent au pixel, pas à l'arrondi près.
  const row = res.cells.filter((c) => c.r === 0).sort((a, b) => a.x - b.x);
  assert.equal(row[0].x, 0);
  assert.equal(row[0].x + row[0].w, row[1].x);
  assert.equal(row[1].x + row[1].w, row[2].x);
  assert.equal(row[2].x + row[2].w, 1000);
});

test('layout — dimensions indivisibles : la dernière case rattrape l’arrondi', () => {
  for (const width of [1000, 1001, 999, 777]) {
    const res = layout(uniformGrid(7, 1), { width, height: 100 });
    const row = res.cells.sort((a, b) => a.x - b.x);
    assert.equal(row[0].x, 0);
    assert.equal(row[row.length - 1].x + row[row.length - 1].w, width, `largeur ${width}`);
    for (let i = 1; i < row.length; i += 1) assert.equal(row[i - 1].x + row[i - 1].w, row[i].x);
  }
});

test('layout — bordures extérieure et intérieure réglées séparément', () => {
  const res = layout(uniformGrid(2, 2), { width: 400, height: 400, outer: 20, inner: 10 });
  const cells = res.cells;
  assert.equal(cells[0].x, 20);
  assert.equal(cells[0].y, 20);
  // 400 − 2×20 − 10 = 350, réparti en deux.
  assert.equal(cells[0].w, 175);
  assert.equal(cells[1].x, 20 + 175 + 10);
  assert.equal(cells[1].x + cells[1].w, 380);
  const last = cells[3];
  assert.equal(last.y + last.h, 380);
});

test('layout — une case fusionnée reprend la gouttière qu’elle enjambe', () => {
  const g = fillHoles({ cols: 2, rows: 1, colFr: [1, 1], rowFr: [1], cells: [cell(0, 0, 2, 1)] });
  const merged = layout(g, { width: 400, height: 200, outer: 20, inner: 10 });
  assert.equal(merged.cells.length, 1);
  assert.equal(merged.cells[0].w, 360);       // 400 − 2×20, la gouttière comprise

  const split = layout(uniformGrid(2, 1), { width: 400, height: 200, outer: 20, inner: 10 });
  assert.equal(split.cells[0].w + split.cells[1].w + 10, 360);
});

test('layout — proportions respectées, et coins arrondis bornés par la case', () => {
  const g = { ...uniformGrid(2, 1), colFr: [3, 1] };
  const res = layout(g, { width: 400, height: 100, radius: 999 });
  assert.equal(res.cells[0].w, 300);
  assert.equal(res.cells[1].w, 100);
  assert.equal(res.cells[0].radius, 50);       // jamais plus que la demi-hauteur
});

test('layout — refus propre plutôt qu’un rectangle négatif', () => {
  assert.equal(layout(uniformGrid(2, 2), { width: 0, height: 100 }).error, 'size');
  assert.equal(layout(uniformGrid(4, 4), { width: 50, height: 50, outer: 40 }).error, 'tooSmall');
  assert.equal(layout({ cols: 1, rows: 1, colFr: [1], rowFr: [1], cells: [] }, { width: 10, height: 10 }).error, 'cells');
});

/* -------------------------------- Cadrage --------------------------------- */

const image = (width, height) => ({ width, height });
const inside = (pt, rect, eps = 1e-6) =>
  pt.x <= rect.x + eps && pt.y <= rect.y + eps;

/** La case est couverte si son rectangle tient dans le quadrilatère dessiné. */
function coversCell(cellRect, img, view) {
  const m = placeImage(cellRect, img, view);
  const pts = imageCorners(m, img);
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const eps = 1e-6;
  return Math.min(...xs) <= eps && Math.max(...xs) >= cellRect.w - eps
    && Math.min(...ys) <= eps && Math.max(...ys) >= cellRect.h - eps;
}

test('cadrage — la photo couvre toujours la case, quels que soient les réglages', () => {
  const cellRect = { w: 300, h: 200 };
  const images = [image(4000, 3000), image(3000, 4000), image(1000, 1000), image(6000, 1200)];
  for (const img of images) {
    for (const rotate of [0, 1, 2, 3]) {
      for (const zoom of [1, 1.7, 4]) {
        for (const [flipH, flipV] of [[false, false], [true, false], [false, true], [true, true]]) {
          for (const [ox, oy] of [[0, 0], [-1, -1], [1, 1], [0.4, -0.8]]) {
            assert.ok(coversCell(cellRect, img, { zoom, ox, oy, rotate, flipH, flipV }),
              `découvert : ${img.width}×${img.height} rot=${rotate} zoom=${zoom}`);
          }
        }
      }
    }
  }
});

test('cadrage — centré et sans zoom, une photo au bon rapport tombe pile', () => {
  const m = placeImage({ w: 300, h: 200 }, image(600, 400), { zoom: 1, ox: 0, oy: 0 });
  const pts = imageCorners(m, image(600, 400));
  assert.equal(Math.round(pts[0].x), 0);
  assert.equal(Math.round(pts[0].y), 0);
  assert.equal(Math.round(pts[2].x), 300);
  assert.equal(Math.round(pts[2].y), 200);
  assert.equal(m.freeX, 0);
  assert.equal(m.freeY, 0);
});

test('cadrage — un quart de tour échange les dimensions utiles', () => {
  const portrait = image(1000, 2000);
  const flat = placeImage({ w: 400, h: 200 }, portrait, { rotate: 0 });
  const turned = placeImage({ w: 400, h: 200 }, portrait, { rotate: 1 });
  // Debout, il faut zoomer beaucoup pour couvrir ; couchée, bien moins.
  assert.ok(turned.scale < flat.scale);
  assert.equal(Math.round(turned.drawW), 400);
});

test('cadrage — le miroir inverse le sens, sans changer la couverture', () => {
  const img = image(800, 600);
  const plain = placeImage({ w: 200, h: 200 }, img, {});
  const mirrored = placeImage({ w: 200, h: 200 }, img, { flipH: true });
  assert.equal(mirrored.a, -plain.a);
  assert.equal(mirrored.d, plain.d);
  assert.ok(coversCell({ w: 200, h: 200 }, img, { flipH: true }));
});

test('cadrage — le décalage est relatif, donc indépendant du format de sortie', () => {
  const img = image(4000, 2000);
  const small = placeImage({ w: 300, h: 300 }, img, { ox: 1 });
  const big = placeImage({ w: 1200, h: 1200 }, img, { ox: 1 });
  // Le même « tout à droite » dans les deux tailles : les bords coïncident.
  assert.ok(Math.abs((small.e / 300) - (big.e / 1200)) < 1e-9);
});

test('vue — les valeurs aberrantes sont ramenées dans leurs bornes', () => {
  assert.deepEqual(normalizeView({ zoom: 1e9, ox: 42, oy: -42, rotate: -1, flipH: 'oui' }),
    { zoom: 8, ox: 1, oy: -1, rotate: 3, flipH: true, flipV: false });
  assert.deepEqual(normalizeView({ zoom: NaN, rotate: 7 }).rotate, 3);
  assert.equal(normalizeView().zoom, 1);
  assert.equal(normalizeView({ zoom: 0.2 }).zoom, 1);   // jamais en dessous du remplissage
});

/* -------------------------------- Placement ------------------------------- */

test('placement — dans l’ordre d’import, puis échange par glisser-déposer', () => {
  const g = uniformGrid(2, 2);
  const ids = orderedCells(g).map((c) => c.id);
  let p = autoPlace(g, {}, ['p1', 'p2', 'p3']);
  assert.deepEqual([p[ids[0]], p[ids[1]], p[ids[2]]], ['p1', 'p2', 'p3']);
  assert.equal(p[ids[3]], undefined);

  // Une photo déjà posée n'est pas reposée ailleurs.
  p = autoPlace(g, p, ['p2', 'p4']);
  assert.equal(p[ids[3]], 'p4');

  const swapped = movePhoto(p, ids[0], ids[1]);
  assert.equal(swapped[ids[0]], 'p2');
  assert.equal(swapped[ids[1]], 'p1');

  const moved = movePhoto(removePhoto(p, ids[3]), ids[0], ids[3]);
  assert.equal(moved[ids[0]], undefined);
  assert.equal(moved[ids[3]], 'p1');

  assert.deepEqual(movePhoto(p, ids[0], ids[0]), p);
  assert.deepEqual(movePhoto({}, ids[0], ids[1]), {});
});

test('placement — retirer une photo laisse la case, pas un trou dans la grille', () => {
  const g = uniformGrid(2, 1);
  const ids = orderedCells(g).map((c) => c.id);
  const p = removePhoto(autoPlace(g, {}, ['p1', 'p2']), ids[0]);
  assert.equal(p[ids[0]], undefined);
  assert.equal(p[ids[1]], 'p2');
  assert.equal(validateGrid(g).ok, true);
  assert.equal(g.cells.length, 2);
});

test('placement — les renvois vers une case ou une photo disparue sont purgés', () => {
  const g = uniformGrid(2, 1);
  const ids = orderedCells(g).map((c) => c.id);
  const p = { ...autoPlace(g, {}, ['p1', 'p2']), fantome: 'p9' };
  const pruned = prunePlacement(g, p, ['p1']);
  assert.deepEqual(Object.keys(pruned), [ids[0]]);
});

/* ------------------------------ Format de sortie --------------------------- */

test('sortie — les préréglages, et la taille libre bornée', () => {
  assert.equal(OUTPUT_PRESETS.length, 6);
  assert.deepEqual(outputSize('story').width, 1080);
  assert.equal(outputPreset('inconnu'), null);
  assert.equal(outputSize('inconnu').width, 2000);       // repli sur le carré

  const custom = outputSize('custom', { width: 1234, height: 567 });
  assert.deepEqual([custom.width, custom.height], [1234, 567]);

  const huge = outputSize('custom', { width: 99999, height: 99999 });
  assert.ok(huge.width <= MAX_SIDE && huge.height <= MAX_SIDE);
  assert.ok(huge.width * huge.height <= MAX_PIXELS);
  assert.equal(huge.clamped, true);

  const absurd = outputSize('custom', { width: -5, height: NaN });
  assert.equal(absurd.width, 1);
  assert.equal(absurd.height, 1200);                      // NaN retombe sur le défaut
});

test('aperçu — l’échelle réduit, n’agrandit jamais, et les bordures suivent', () => {
  assert.equal(previewScale(400, 300, 900), 1);
  assert.equal(previewScale(1800, 900, 900), 0.5);
  const s = scaleStyle({ outer: 24, inner: 12, radius: 8, shadowBlur: 18, border: '#fff' }, 0.5);
  assert.deepEqual([s.outer, s.inner, s.radius, s.shadowBlur], [12, 6, 4, 9]);
  assert.equal(s.border, '#fff');
});

test('nom de fichier — daté, et l’extension suit le format', () => {
  const d = new Date(2026, 7, 31);
  assert.equal(outputName(d, 'png'), 'collage-2026-08-31.png');
  assert.equal(outputName(d, 'jpeg'), 'collage-2026-08-31.jpg');
  assert.match(outputName(new Date('pas une date'), 'png'), /^collage-\d{4}-\d{2}-\d{2}\.png$/);
});

/* ------------------------ Relecture d'une composition ---------------------- */

test('relecture — une composition vide ou absurde retombe sur le défaut', () => {
  for (const bad of [null, undefined, 42, 'texte', [], true]) {
    const c = parseComposition(bad);
    assert.equal(validateGrid(c.grid).ok, true);
    assert.equal(c.output, 'square');
  }
  const d = defaultComposition();
  assert.equal(validateGrid(d.grid).ok, true);
  assert.deepEqual(d.placement, {});
});

test('relecture — un aller-retour conserve la composition', () => {
  const c = defaultComposition();
  c.grid = templateGrid('mosaic');
  c.template = 'mosaic';
  c.output = 'a4';
  c.style.outer = 40;
  c.style.border = '#102030';
  c.placement = { [c.grid.cells[0].id]: 'p1' };
  c.views = [{ zoom: 2, ox: 0.5, oy: -0.5, rotate: 1, flipH: true, flipV: false }];

  const back = parseComposition(JSON.parse(JSON.stringify(c)));
  assert.equal(back.output, 'a4');
  assert.equal(back.template, 'mosaic');
  assert.equal(back.style.outer, 40);
  assert.equal(back.style.border, '#102030');
  assert.equal(back.grid.cells.length, c.grid.cells.length);
  assert.equal(back.placement[c.grid.cells[0].id], 'p1');
  assert.deepEqual(back.views[0], c.views[0]);
});

test('relecture hostile — pollution de prototype, débordements et grille truquée', () => {
  const hostile = JSON.parse(`{
    "grid": {
      "cols": 3, "rows": 2,
      "colFr": [1, "beaucoup", -4],
      "rowFr": null,
      "cells": [
        { "id": "__proto__", "c": 0, "r": 0, "cs": 99, "rs": 99 },
        { "id": "a", "c": 0, "r": 0, "cs": 1, "rs": 1 },
        { "id": "<img src=x onerror=alert(1)>", "c": 1, "r": 0 }
      ]
    },
    "template": "javascript:alert(1)",
    "output": "__proto__",
    "customWidth": 1e12,
    "customHeight": -3,
    "style": {
      "outer": 1e9, "inner": "12", "radius": null,
      "border": "red; background: url(http://ailleurs)",
      "bg1": "#GGGGGG", "shadowAlpha": 42, "gradient": 1
    },
    "placement": { "__proto__": "x", "constructor": "y", "a": "<script>" },
    "views": [{ "zoom": 1e9, "rotate": 1e9 }]
  }`);

  const before = Object.prototype.polluted;
  const c = parseComposition(hostile);

  // Rien n'a coulé sur Object.prototype, ni par la grille ni par le placement.
  assert.equal(Object.prototype.polluted, before);
  assert.equal({}.__proto__ === Object.prototype, true);
  assert.equal(Object.getPrototypeOf(c.placement), Object.prototype);
  assert.ok(!Object.prototype.hasOwnProperty.call(c.placement, 'constructor')
    || c.placement.constructor === Object.prototype.constructor);

  // Ce qui sort est utilisable : un pavage, des couleurs valides, des bornes.
  assert.equal(validateGrid(c.grid).ok, true);
  assert.equal(c.grid.cells.reduce((s, x) => s + x.cs * x.rs, 0), c.grid.cols * c.grid.rows);
  assert.equal(c.template, 'grid2x2');
  assert.equal(c.output, 'square');
  assert.ok(c.customWidth <= MAX_SIDE && c.customHeight >= 1);
  assert.equal(c.style.border, '#ffffff');           // la chaîne CSS est refusée
  assert.equal(c.style.bg1, DEFAULT_STYLE_STATE.bg1);   // le défaut, pas la chaîne truquée
  assert.ok(c.style.outer <= 400);
  assert.equal(c.style.shadowAlpha, 1);
  assert.equal(c.style.gradient, true);
  assert.equal(c.views[0].zoom, 8);
  assert.equal(c.views[0].rotate, 0);

  // Et la composition relue se dessine sans lever.
  const res = layout(c.grid, { width: 2400, height: 2400, outer: c.style.outer, inner: c.style.inner });
  assert.equal(res.ok, true);
  // Une bordure trop large pour la sortie se refuse proprement, elle non plus
  // ne produit pas de rectangle négatif.
  assert.equal(layout(c.grid, { width: 400, height: 400, outer: c.style.outer }).error, 'tooSmall');
});

test('relecture — les listes démesurées sont tronquées, pas parcourues', () => {
  const cells = Array.from({ length: 5000 }, (_, i) => ({ id: `c${i}`, c: 0, r: 0, cs: 1, rs: 1 }));
  const c = parseComposition({ grid: { cols: 2, rows: 2, cells } });
  assert.equal(validateGrid(c.grid).ok, true);
  assert.equal(c.grid.cells.length, 4);              // la grille truquée est ignorée

  const placement = Object.create(null);
  for (let i = 0; i < 5000; i += 1) placement[`p${i}`] = 'x';
  const c2 = parseComposition({ placement });
  assert.ok(Object.keys(c2.placement).length <= 256);

  const views = Array.from({ length: 5000 }, () => ({ zoom: 2 }));
  assert.equal(parseComposition({ views }).views.length, 256);
});

test('couleurs — seul un #rrggbb passe, tout le reste retombe sur le défaut', () => {
  assert.equal(safeColor('#A1B2C3', '#000000'), '#a1b2c3');
  assert.equal(safeColor('#abc', '#000000'), '#000000');
  assert.equal(safeColor('rgb(1,2,3)', '#000000'), '#000000');
  assert.equal(safeColor('#fff; url(javascript:alert(1))', '#000000'), '#000000');
  assert.equal(safeColor(null, '#123456'), '#123456');
});
