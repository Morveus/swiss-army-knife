/* Flou sélectif : le flou, le contour doux, la vue, l'historique du masque et
   l'arbitrage des gestes.

   Trois idées guident ces tests.

   La première : le flou ne fabrique rien. Une image unie reste unie, la
   somme d'une impulsion est conservée, un pixel transparent ne déteint pas
   sa couleur sur ses voisins, et le bord garde sa propre teinte.

   La deuxième : la vue ne glisse pas sous les doigts. Le point de l'image
   pincé entre deux doigts reste entre eux quand ils s'écartent, et le point
   sous la molette reste sous la molette.

   La troisième : un pincement ne laisse jamais de trait. Le deuxième doigt
   annule le trait commencé par le premier, le doigt restant après un
   pincement ne fait que déplacer l'image, et la paume posée pendant que le
   stylet dessine est ignorée. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

import {
  BRUSHES, LIMITS, clampStrength, clampFeather, clampBrush,
  blurSigma, featherSigma, maskScale, blurScale, scaledSize,
  boxesForGauss, gaussBlur, blurRGBA, featherMask,
  fitView, zoomLimits, toImage, zoomAt, pinchView, panView, clampView,
  addPoint, normalizeOp, normalizeOps, liveOps, hasPaint, emptyHistory, commit, undo, redo,
  createGestures, exportFormat,
} from '../public/js/lib/selective-blur.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { APP_SCRIPTS } from '../public/js/trusted.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => readFileSync(join(REPO, p), 'utf8');
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} ≉ ${b}`);

/* -------------------------------- réglages -------------------------------- */

test('réglages : bornés, et relus du stockage sans surprise', () => {
  assert.equal(clampStrength(500), LIMITS.strength.max);
  assert.equal(clampStrength(-3), LIMITS.strength.min);
  assert.equal(clampStrength('abc'), LIMITS.strength.def);
  assert.equal(clampFeather(-1), 0);
  assert.equal(clampFeather(1e9), 100);
  assert.equal(clampBrush(99), BRUSHES.length - 1);
  assert.equal(clampBrush(-1), 0);
  assert.equal(clampBrush(undefined), 2);
  assert.ok(BRUSHES.length >= 4, 'plusieurs épaisseurs');
  assert.deepEqual([...BRUSHES].sort((a, b) => a - b), BRUSHES);
});

test('intensité : proportionnelle au petit côté, donc le même rendu à toute taille', () => {
  near(blurSigma(50, 4000, 3000) / blurSigma(50, 400, 300), 10, 1e-9);
  assert.equal(blurSigma(100, 2500, 5000), 100);
  assert.ok(blurSigma(1, 10, 10) >= 0.5, 'jamais nul');
  assert.equal(featherSigma(0, 4000, 3000), 0);
  near(featherSigma(100, 5000, 9000), 100, 1e-9);
});

test('échelles de travail : le calcul reste borné, quelle que soit la photo', () => {
  for (const [w, h] of [[100, 80], [4000, 3000], [12000, 8000], [20000, 5000]]) {
    const ms = scaledSize(w, h, maskScale(w, h));
    assert.ok(ms.width * ms.height <= LIMITS.maskPixels * 1.01, `masque ${w}×${h}`);
    for (const strength of [1, 40, 100]) {
      const sigma = blurSigma(strength, w, h);
      const bs = blurScale(w, h, sigma);
      const small = scaledSize(w, h, bs);
      assert.ok(small.width * small.height <= LIMITS.blurPixels * 1.01, `copie réduite ${w}×${h}`);
      assert.ok(bs <= 1);
      // Réduite, l'image garde un flou d'au moins quelques pixels : agrandie,
      // elle ne montre ni marches ni pixels.
      if (bs < 1 && bs === LIMITS.smallSigma / sigma) near(sigma * bs, LIMITS.smallSigma, 1e-9);
    }
  }
  assert.equal(maskScale(800, 600), 1, 'une petite image garde un masque à sa taille');
  assert.equal(blurScale(800, 600, 2), 1);
});

/* ---------------------------------- flou ---------------------------------- */

test('boxesForGauss : trois boîtes dont la variance est celle de la gaussienne', () => {
  for (const sigma of [1, 2.5, 4, 10, 37]) {
    const boxes = boxesForGauss(sigma);
    assert.equal(boxes.length, 3);
    for (const b of boxes) assert.equal(b % 2, 1, 'largeur impaire, centrée');
    const variance = boxes.reduce((acc, w) => acc + (w * w - 1) / 12, 0);
    near(Math.sqrt(variance), sigma, sigma * 0.15 + 0.3, `sigma ${sigma}`);
  }
  assert.deepEqual(boxesForGauss(0), [1, 1, 1]);
});

test('gaussBlur : une image unie reste unie, bords compris', () => {
  const w = 17, h = 11;
  const data = new Float32Array(w * h).fill(123);
  gaussBlur(data, w, h, 1, 6);
  for (const v of data) near(v, 123, 1e-3);
});

test('gaussBlur : une impulsion s’étale, symétrique, sans perdre de matière', () => {
  const w = 41, h = 41;
  const data = new Float32Array(w * h);
  data[20 * w + 20] = 1000;
  gaussBlur(data, w, h, 1, 3);
  const sum = data.reduce((a, b) => a + b, 0);
  near(sum, 1000, 0.5, 'somme conservée');
  near(data[20 * w + 17], data[20 * w + 23], 1e-3, 'symétrie horizontale');
  near(data[17 * w + 20], data[23 * w + 20], 1e-3, 'symétrie verticale');
  assert.ok(data[20 * w + 20] > data[20 * w + 22] && data[20 * w + 22] > data[20 * w + 25], 'décroît en s’éloignant');
});

test('blurRGBA : un pixel transparent ne déteint pas sa couleur', () => {
  // Moitié gauche rouge opaque, moitié droite noire mais transparente : en
  // alpha non prémultiplié, un flou naïf assombrirait le rouge du bord.
  const w = 20, h = 4;
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (x < 10) { px[i] = 255; px[i + 3] = 255; }
  }
  const out = blurRGBA(px, w, h, 2);
  for (let x = 6; x < 14; x++) {
    const i = (1 * w + x) * 4;
    if (out[i + 3] > 8) { assert.ok(out[i] >= 250, `rouge gardé en x=${x} (${out[i]})`); assert.equal(out[i + 1], 0); }
  }
  assert.ok(out[(w + 9) * 4 + 3] < 255 && out[(w + 10) * 4 + 3] > 0, 'l’alpha, lui, est flouté');
});

test('blurRGBA : sigma nul : l’image ressort à l’identique', () => {
  const px = new Uint8ClampedArray([10, 20, 30, 255, 200, 100, 50, 255]);
  assert.deepEqual([...blurRGBA(px, 2, 1, 0)], [...px]);
});

test('featherMask : un bord franc devient une rampe douce et monotone', () => {
  const w = 60, h = 3;
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < 30; x++) px[(y * w + x) * 4 + 3] = 255;
  const out = featherMask(px, w, h, 5);
  const alpha = Array.from({ length: w }, (_, x) => out[(w + x) * 4 + 3]);
  for (let x = 1; x < w; x++) assert.ok(alpha[x] <= alpha[x - 1], 'monotone');
  near(alpha[0], 255, 1, 'loin du bord : net');
  near(alpha[w - 1], 0, 1, 'loin du bord : flou');
  near((alpha[29] + alpha[30]) / 2, 127.5, 12, 'moitié au bord');
  assert.ok(alpha[24] < 255 && alpha[35] > 0, 'la rampe s’étend des deux côtés');
  assert.equal(out[(w + 40) * 4], 255, 'le masque est blanc, seul l’alpha porte');
});

/* ---------------------------------- vue ----------------------------------- */

const LIM = { min: 0.05, max: 16 };

test('fitView : toute l’image, centrée, avec une marge', () => {
  const v = fitView(2000, 1000, 1012, 1012, 6);
  near(v.zoom, 0.5, 1e-9);
  near(v.x, 6, 1e-9);
  near(v.y, (1012 - 500) / 2, 1e-9);
  const tall = fitView(100, 400, 500, 300, 0);
  near(tall.zoom, 0.75, 1e-9);
  near(tall.x + 100 * tall.zoom / 2, 250, 1e-9, 'centrée');
});

test('zoomLimits : on peut toujours revenir à l’ajustement, et voir les pixels', () => {
  const l = zoomLimits(0.05);
  assert.ok(l.min <= 0.05 && l.max >= 16);
  const tiny = zoomLimits(40);
  assert.ok(tiny.max >= 40, 'une icône ajustée reste atteignable');
});

test('zoomAt : le point sous la molette reste sous la molette', () => {
  const v0 = { zoom: 0.8, x: 30, y: -12 };
  const p0 = toImage(v0, 210, 140);
  const v1 = zoomAt(v0, 2.4, 210, 140, LIM);
  const p1 = toImage(v1, 210, 140);
  near(p1.x, p0.x, 1e-9); near(p1.y, p0.y, 1e-9);
  assert.equal(v1.zoom, 2.4);
  assert.equal(zoomAt(v0, 1e6, 0, 0, LIM).zoom, 16, 'borné');
});

test('pinchView : le point pincé reste entre les doigts', () => {
  const start = { zoom: 1, x: 0, y: 0 };
  const a0 = { x: 100, y: 100 }, b0 = { x: 200, y: 100 };
  assert.deepEqual(pinchView(start, a0, b0, a0, b0, LIM), start, 'doigts immobiles : rien ne bouge');

  // Les doigts s'écartent du double autour du même milieu.
  const v = pinchView(start, a0, b0, { x: 50, y: 100 }, { x: 250, y: 100 }, LIM);
  near(v.zoom, 2, 1e-9);
  const mid = toImage(v, 150, 100);
  near(mid.x, 150, 1e-9); near(mid.y, 100, 1e-9);

  // Les deux doigts glissent ensemble : un simple déplacement.
  const pan = pinchView(start, a0, b0, { x: 130, y: 60 }, { x: 230, y: 60 }, LIM);
  near(pan.zoom, 1, 1e-9); near(pan.x, 30, 1e-9); near(pan.y, -40, 1e-9);

  // Écartés et déplacés : l'image suit le milieu, au nouveau zoom.
  const both = pinchView({ zoom: 0.5, x: 10, y: 20 }, a0, b0, { x: 300, y: 400 }, { x: 500, y: 400 }, LIM);
  const p = toImage({ zoom: 0.5, x: 10, y: 20 }, 150, 100);
  const q = toImage(both, 400, 400);
  near(q.x, p.x, 1e-9); near(q.y, p.y, 1e-9);
});

test('clampView : l’image ne peut pas sortir de l’écran', () => {
  const v = clampView({ zoom: 1, x: -5000, y: 9000 }, 400, 300, 800, 600, 48);
  assert.equal(v.x, 48 - 400);
  assert.equal(v.y, 600 - 48);
  const ok = { zoom: 1, x: 10, y: 10 };
  assert.deepEqual(clampView(ok, 400, 300, 800, 600), ok, 'une vue correcte est laissée telle quelle');
  assert.deepEqual(panView(ok, 5, -3), { zoom: 1, x: 15, y: 7 });
});

/* ------------------------------ masque, historique ------------------------- */

test('addPoint : un trait ne garde que les points utiles', () => {
  const pts = [];
  assert.ok(addPoint(pts, 10, 10, 2));
  assert.ok(!addPoint(pts, 11, 10, 2), 'trop près du précédent');
  assert.ok(addPoint(pts, 13, 10, 2));
  assert.deepEqual(pts, [10, 10, 13, 10]);
});

test('normalizeOp : un trait relu du stockage est rendu sûr', () => {
  const b = { width: 100, height: 50 };
  assert.equal(normalizeOp(null, b), null);
  assert.equal(normalizeOp({ mode: 'evil', size: 3, points: [1, 2] }, b), null);
  assert.equal(normalizeOp({ mode: 'paint', size: 3, points: [] }, b), null);
  assert.equal(normalizeOp({ mode: 'paint', size: 3, points: 'x' }, b), null);
  assert.deepEqual(normalizeOp({ mode: 'clear', junk: 1 }, b), { mode: 'clear' });
  const op = normalizeOp({ mode: 'erase', size: 1e9, points: [1, 2, 'a', 3, 1e9, -1e9, NaN] }, b);
  assert.equal(op.mode, 'erase');
  assert.equal(op.size, 200);
  assert.deepEqual(op.points, [1, 2, 300, -200]);
  assert.equal(normalizeOp({ mode: 'paint', size: 0, points: [5, 5] }, b).size, 0.5);
  assert.equal(normalizeOps('nope', b).length, 0);
  assert.equal(normalizeOps([{ mode: 'paint', size: 2, points: [1, 1] }, 7, { mode: 'clear' }], b).length, 2);
});

test('historique : annuler, rétablir, effacer, et effacer s’annule aussi', () => {
  const a = { mode: 'paint', size: 4, points: [1, 1] };
  const b = { mode: 'erase', size: 4, points: [2, 2] };
  let hist = emptyHistory();
  assert.equal(commit(hist, { mode: 'clear' }), hist, 'effacer un masque vide n’ajoute rien');
  hist = commit(commit(hist, a), b);
  assert.deepEqual(hist.ops, [a, b]);
  assert.ok(hasPaint(hist.ops));

  hist = commit(hist, { mode: 'clear' });
  assert.deepEqual(liveOps(hist.ops), [], 'après un effacement, plus rien ne compte');
  assert.ok(!hasPaint(hist.ops));

  hist = undo(hist);
  assert.deepEqual(liveOps(hist.ops), [a, b], 'Ctrl+Z rend le masque effacé');
  hist = undo(hist);
  assert.deepEqual(hist.ops, [a]);
  assert.equal(hist.redo.length, 2);
  hist = redo(hist);
  assert.deepEqual(hist.ops, [a, b]);
  hist = commit(hist, a);
  assert.equal(hist.redo.length, 0, 'un nouveau trait efface ce qu’on pouvait rétablir');
  assert.equal(undo(emptyHistory()).ops.length, 0);
  assert.equal(redo(emptyHistory()).ops.length, 0);
  assert.ok(!hasPaint([b]), 'la gomme seule ne protège rien');
});

/* --------------------------------- gestes --------------------------------- */

const kinds = (actions) => actions.map((a) => a.kind);

test('gestes : un doigt dessine', () => {
  const g = createGestures();
  assert.deepEqual(kinds(g.down({ id: 1, type: 'touch', x: 10, y: 10 })), ['draw-start']);
  assert.deepEqual(kinds(g.move({ id: 1, type: 'touch', x: 20, y: 10 })), ['draw-move']);
  assert.deepEqual(kinds(g.up({ id: 1, type: 'touch' })), ['draw-end']);
  assert.ok(!g.drawing);
});

test('gestes : le deuxième doigt annule le trait et ouvre un pincement', () => {
  const g = createGestures();
  g.down({ id: 1, type: 'touch', x: 10, y: 10 });
  g.move({ id: 1, type: 'touch', x: 14, y: 10 });
  const out = g.down({ id: 2, type: 'touch', x: 100, y: 10 });
  assert.deepEqual(kinds(out), ['draw-cancel', 'pinch-start']);
  assert.deepEqual(out[1].a, { x: 14, y: 10 });
  assert.deepEqual(out[1].b, { x: 100, y: 10 });
  assert.ok(g.pinching && !g.drawing);
  const moved = g.move({ id: 2, type: 'touch', x: 150, y: 10 });
  assert.deepEqual(kinds(moved), ['pinch']);
  assert.deepEqual(moved[0].b, { x: 150, y: 10 });
  // Un troisième doigt ne change rien.
  assert.deepEqual(g.down({ id: 3, type: 'touch', x: 0, y: 0 }), []);
  assert.deepEqual(g.move({ id: 3, type: 'touch', x: 5, y: 5 }), []);
});

test('gestes : après un pincement, le doigt restant déplace sans jamais dessiner', () => {
  const g = createGestures();
  g.down({ id: 1, type: 'touch', x: 10, y: 10 });
  g.down({ id: 2, type: 'touch', x: 100, y: 10 });
  assert.deepEqual(g.up({ id: 2, type: 'touch' }), []);
  assert.ok(!g.pinching);
  const pan = g.move({ id: 1, type: 'touch', x: 30, y: 25 });
  assert.deepEqual(pan, [{ kind: 'pan', dx: 20, dy: 15 }]);
  assert.ok(!g.drawing);
  // Un doigt reposé pendant que l'autre est encore là : toujours pas de trait.
  assert.deepEqual(kinds(g.down({ id: 4, type: 'touch', x: 50, y: 50 })), ['pinch-start']);
  g.up({ id: 4, type: 'touch' });
  g.up({ id: 1, type: 'touch' });
  // Tous les doigts levés : un nouveau doigt dessine de nouveau.
  assert.deepEqual(kinds(g.down({ id: 5, type: 'touch', x: 1, y: 1 })), ['draw-start']);
});

test('gestes : la paume est ignorée pendant que le stylet dessine', () => {
  const g = createGestures();
  assert.deepEqual(kinds(g.down({ id: 7, type: 'pen', x: 5, y: 5, button: 0 })), ['draw-start']);
  assert.deepEqual(g.down({ id: 1, type: 'touch', x: 300, y: 300 }), []);
  assert.deepEqual(g.down({ id: 2, type: 'touch', x: 340, y: 300 }), [], 'ni pincement');
  assert.deepEqual(g.move({ id: 1, type: 'touch', x: 310, y: 300 }), []);
  assert.deepEqual(kinds(g.move({ id: 7, type: 'pen', x: 9, y: 5 })), ['draw-move']);
  assert.deepEqual(kinds(g.up({ id: 7, type: 'pen' })), ['draw-end']);
  g.up({ id: 1, type: 'touch' }); g.up({ id: 2, type: 'touch' });
  // Stylet levé : les doigts retrouvent leurs gestes.
  g.down({ id: 3, type: 'touch', x: 0, y: 0 });
  assert.deepEqual(kinds(g.down({ id: 4, type: 'touch', x: 50, y: 0 })), ['draw-cancel', 'pinch-start']);
});

test('gestes : le stylet posé sur une paume qui dessinait reprend la main', () => {
  const g = createGestures();
  g.down({ id: 1, type: 'touch', x: 300, y: 300 });
  const out = g.down({ id: 7, type: 'pen', x: 5, y: 5, button: 0 });
  assert.deepEqual(kinds(out), ['draw-cancel', 'draw-start']);
  assert.deepEqual(kinds(g.move({ id: 7, type: 'pen', x: 8, y: 5 })), ['draw-move']);
  assert.deepEqual(g.move({ id: 1, type: 'touch', x: 330, y: 300 }), [], 'la paume ne dessine plus');
});

test('gestes : souris : bouton principal pour peindre, milieu ou Espace pour déplacer', () => {
  const g = createGestures();
  assert.deepEqual(g.down({ id: 1, type: 'mouse', x: 0, y: 0, button: 1 }), []);
  assert.deepEqual(g.move({ id: 1, type: 'mouse', x: 4, y: 6 }), [{ kind: 'pan', dx: 4, dy: 6 }]);
  g.up({ id: 1, type: 'mouse' });
  assert.deepEqual(g.down({ id: 1, type: 'mouse', x: 0, y: 0, button: 0, pan: true }), []);
  assert.deepEqual(g.move({ id: 1, type: 'mouse', x: -3, y: 0 }), [{ kind: 'pan', dx: -3, dy: 0 }]);
  g.up({ id: 1, type: 'mouse' });
  assert.deepEqual(g.down({ id: 1, type: 'mouse', x: 0, y: 0, button: 2 }), [], 'clic droit : rien');
  assert.deepEqual(kinds(g.down({ id: 1, type: 'mouse', x: 0, y: 0, button: 0 })), ['draw-start']);
  assert.deepEqual(kinds(g.up({ id: 1, type: 'mouse' }, true)), ['draw-cancel'], 'pointercancel : le trait est abandonné');
});

/* --------------------------------- export --------------------------------- */

test('exportFormat : le format de la source quand on sait l’écrire, sinon PNG', () => {
  assert.equal(exportFormat('jpeg'), 'jpeg');
  assert.equal(exportFormat('webp'), 'webp');
  assert.equal(exportFormat('png'), 'png');
  assert.equal(exportFormat('gif'), 'png');
  assert.equal(exportFormat(null), 'png');
});

/* ------------------------------- intégration ------------------------------ */

test('l’outil est inscrit dans la famille Média, traduit et cherchable', () => {
  const tool = byId('selective-blur');
  assert.ok(tool);
  assert.equal(tool.category, 'media');
  assert.equal(TOOLS.filter((x) => x.id === 'selective-blur').length, 1);
  const keys = Object.keys(FR).filter((k) => k.startsWith('sblur.'));
  assert.ok(keys.length > 20);
  for (const k of keys) assert.ok(EN[k], `${k} absent en anglais`);
  assert.match(FR['tool.selective-blur.keywords'], /flou/);
  assert.match(EN['tool.selective-blur.keywords'], /blur/);
  // Toute clé citée par le module existe.
  const src = read('public/js/tools/selective-blur.js');
  for (const [, key] of src.matchAll(/t\('(sblur\.[\w.]+)'/g)) assert.ok(FR[key], `${key} manquante`);
});

test('le module de l’outil et son worker se compilent, et le worker est autorisé', () => {
  for (const file of ['public/js/tools/selective-blur.js', 'public/js/workers/selective-blur-worker.js']) {
    execFileSync(process.execPath, ['--input-type=module', '--check'], { input: read(file) });
  }
  assert.ok(APP_SCRIPTS.includes('/js/workers/selective-blur-worker.js'));
});

test('Ctrl+V n’importe où dans la page charge l’image, sans bouton ni zone à viser', () => {
  const src = read('public/js/tools/selective-blur.js');
  assert.match(src, /document\.addEventListener\('paste', onPaste\)/);
  assert.match(src, /document\.removeEventListener\('paste', onPaste\)/, 'et l’écoute s’arrête en quittant l’outil');
});

test('la toile neutralise les gestes du navigateur', () => {
  const css = read('public/css/app.css');
  const block = /\.sb-canvas \{[^}]*\}/.exec(css);
  assert.ok(block);
  assert.match(block[0], /touch-action:\s*none/);
});
