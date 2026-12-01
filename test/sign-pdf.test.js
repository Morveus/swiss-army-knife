/* Signer un PDF : la géométrie, le lissage et les opérateurs de chemin.

   Deux choses sont vérifiées ici, et la seconde est celle qui compte :

   - la logique pure, sans navigateur : le lissage, la conversion d'un point de
     l'écran vers l'espace utilisateur du PDF (rotation et CropBox comprises),
     la construction des chemins, et l'entrée hostile ;

   - le contrat de sortie : ce que l'outil ajoute au document est un chemin
     **vectoriel**, jamais une image. Le dernier bloc produit un vrai PDF avec
     pdf-lib et relit ses octets pour l'établir.

   pdf-lib est vendorisée à la construction de l'image, pas commitée : la suite
   doit donc rester lançable sans elle (`node --test test/*.test.js` d'un clone
   neuf). Le bloc qui en dépend est sauté quand elle est absente, et il le dit.
   Tout ce qui peut être affirmé sans elle l'est sans elle. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';

import {
  LIMITS, INKS, PEN_WIDTHS, SignError,
  applyInverseTransform, applyTransform, checkPdf, cleanName, clampPose, hitPose,
  inkComponents, makePose, mapCommands, newId, normalizeBox, normalizeRotation,
  normalizeSet, normalizeSignature, normalizeSketch, pageBox, parseInk, pickPose,
  poseCommands, poseHeight, poseLineWidth, poseOperators, poseRect, resizePose,
  round6, signedName, simplify, strokeCommands, svgPathData, operatorsToText, thin, viewport,
} from '../public/js/lib/sign-pdf.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

/* ------------------------------- Outillage ------------------------------- */

const bytesOf = (text) => new Uint8Array([...text].map((c) => c.charCodeAt(0)));

/** Le plus petit PDF qui tienne debout pour `checkPdf`. */
const MINIMAL = '%PDF-1.7\n1 0 obj\n<< >>\nendobj\ntrailer\n<< >>\nstartxref\n9\n%%EOF\n';

/** Un trait en arc de cercle, échantillonné : de quoi exercer le lissage. */
function arc(n = 40, radius = 50) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = (Math.PI / 2) * (i / (n - 1));
    out.push({ x: 100 + radius * Math.cos(a), y: 100 + radius * Math.sin(a) });
  }
  return out;
}

/** Une signature normalisée, comme le set en conserve. */
function sampleSignature(color = INKS[0]) {
  const sketch = normalizeSketch([arc(24), [{ x: 110, y: 130 }, { x: 150, y: 128 }]], 2.4);
  return { id: 'sig1', name: 'Moi', color, ...sketch };
}

/* ------------------------------- Le fichier ------------------------------- */

test('checkPdf — un PDF plausible passe, et rend sa version', () => {
  const info = checkPdf(bytesOf(MINIMAL));
  assert.equal(info.version, '1.7');
  assert.equal(info.bytes, MINIMAL.length);

  // L'en-tête peut être décalé : les fichiers réels le sont, les lecteurs
  // l'acceptent.
  assert.equal(checkPdf(bytesOf(`\n\n   ${MINIMAL}`)).version, '1.7');
});

test('checkPdf — entrée hostile : refus lisible, jamais d’exception nue', () => {
  const cases = [
    [new Uint8Array(0), 'empty'],
    [bytesOf('GIF89a'.padEnd(2048, 'x')), 'notPdf'],
    [bytesOf('%PDF-1.4\nun document coupé net'), 'truncated'],
    [null, 'unreadable'],
    ['%PDF-1.4', 'unreadable'],                       // une chaîne n'est pas des octets
  ];
  for (const [input, code] of cases) {
    assert.throws(() => checkPdf(input), (err) => {
      assert.ok(err instanceof SignError, `${code} : une SignError est attendue`);
      assert.equal(err.code, code);
      return true;
    });
  }

  // Trop gros : refusé sur la taille, avant toute lecture.
  const big = new Uint8Array(64);
  big.set(bytesOf('%PDF-1.7'));
  assert.throws(() => checkPdf(big, { maxBytes: 32 }), (err) => {
    assert.equal(err.code, 'tooLarge');
    assert.equal(err.params.max, 32);
    return true;
  });

  assert.equal(LIMITS.fileBytes, 40 * 1024 * 1024);
});

/* --------------------------- Les boîtes de page --------------------------- */

test('normalizeBox — remise dans l’ordre, et refus du dégénéré', () => {
  assert.deepEqual(normalizeBox([0, 0, 612, 792]), [0, 0, 612, 792]);
  assert.deepEqual(normalizeBox([612, 792, 0, 0]), [0, 0, 612, 792]);   // coins échangés
  assert.equal(normalizeBox([0, 0, 0, 792]), null);                     // largeur nulle
  assert.equal(normalizeBox([0, 0, 612]), null);
  assert.equal(normalizeBox(['0', 0, 612, 792]), null);
  assert.equal(normalizeBox([0, 0, 612, Infinity]), null);
  assert.equal(normalizeBox(null), null);
});

test('pageBox — CropBox intersectée avec MediaBox, comme le fait pdf.js', () => {
  const media = [0, 0, 612, 792];
  assert.deepEqual(pageBox(media, null), media);
  assert.deepEqual(pageBox(media, [20, 30, 500, 700]), [20, 30, 500, 700]);
  // Une CropBox qui dépasse est rognée par la MediaBox.
  assert.deepEqual(pageBox(media, [-100, -100, 5000, 5000]), media);
  // Une CropBox disjointe ou dégénérée est ignorée : une page vide serait pire.
  assert.deepEqual(pageBox(media, [900, 900, 1000, 1000]), media);
  assert.deepEqual(pageBox(media, [10, 10, 10.5, 700]), media);
  assert.throws(() => pageBox([0, 0, 0, 0]), (e) => e.code === 'badPage');
});

test('normalizeRotation — multiples de 90, le reste vaut zéro', () => {
  assert.equal(normalizeRotation(0), 0);
  assert.equal(normalizeRotation(90), 90);
  assert.equal(normalizeRotation(-90), 270);
  assert.equal(normalizeRotation(450), 90);
  assert.equal(normalizeRotation(37), 0);
  assert.equal(normalizeRotation('180'), 180);
  assert.equal(normalizeRotation(undefined), 0);
});

/* ---------------------- De l'écran à l'espace du PDF ---------------------- */

/** Les quatre coins de la page affichée, dans l'ordre. */
const canvasCorners = (v) => [
  { x: 0, y: 0 }, { x: v.width, y: 0 }, { x: v.width, y: v.height }, { x: 0, y: v.height },
];

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

test('viewport — les coins de la boîte tombent sur les coins de la page affichée', () => {
  // C'est le contrôle qui vaut pour toute la conversion : si les quatre coins
  // tombent juste, pour les quatre rotations et une CropBox décalée, la
  // transformation est la bonne.
  const box = [20, 30, 620, 830];          // 600 × 800, origine hors de zéro
  for (const rotate of [0, 90, 180, 270]) {
    const v = viewport({ box, rotate, scale: 1 });
    const quarter = rotate === 90 || rotate === 270;
    assert.equal(v.width, quarter ? 800 : 600, `largeur à ${rotate}°`);
    assert.equal(v.height, quarter ? 600 : 800, `hauteur à ${rotate}°`);

    const boxCorners = [
      { x: box[0], y: box[1] }, { x: box[2], y: box[1] },
      { x: box[2], y: box[3] }, { x: box[0], y: box[3] },
    ];
    const got = boxCorners.map(({ x, y }) => applyTransform(v.transform, x, y));
    const want = canvasCorners(v);
    for (const p of got) {
      assert.ok(want.some((q) => near(p.x, q.x, 1e-6) && near(p.y, q.y, 1e-6)),
        `à ${rotate}°, le coin (${p.x}, ${p.y}) ne tombe sur aucun coin de la page`);
    }
    // Une bijection : quatre coins distincts sur quatre coins distincts.
    assert.equal(new Set(got.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`)).size, 4);
  }
});

test('viewport — sans rotation, le haut de l’écran est le haut de la page', () => {
  const v = viewport({ box: [0, 0, 612, 792], rotate: 0, scale: 1 });
  // L'écran compte vers le bas, le PDF vers le haut : (0, 0) à l'écran, c'est
  // le coin haut gauche, donc y = 792 dans l'espace utilisateur.
  const top = applyInverseTransform(v.transform, 0, 0);
  assert.ok(near(top.x, 0, 1e-9) && near(top.y, 792, 1e-9), `${top.x}, ${top.y}`);
  const bottom = applyInverseTransform(v.transform, 0, v.height);
  assert.ok(near(bottom.y, 0, 1e-9));
});

test('viewport — l’échelle multiplie l’écran, pas l’espace du PDF', () => {
  const box = [0, 0, 300, 400];
  const v2 = viewport({ box, scale: 2 });
  assert.equal(v2.width, 600);
  assert.equal(v2.height, 800);
  // Le même point de l'écran à l'échelle 2 est deux fois plus loin.
  const a = applyInverseTransform(v2.transform, 200, 200);
  const b = applyInverseTransform(viewport({ box, scale: 1 }).transform, 100, 100);
  assert.ok(near(a.x, b.x, 1e-9) && near(a.y, b.y, 1e-9));
  assert.throws(() => viewport({ box, scale: 0 }), (e) => e.code === 'badScale');
  assert.throws(() => viewport({ box: [0, 0, 0, 0] }), (e) => e.code === 'badPage');
});

test('applyTransform — l’aller et le retour se referment', () => {
  for (const rotate of [0, 90, 180, 270]) {
    const { transform } = viewport({ box: [10, 20, 410, 620], rotate, scale: 1.5 });
    for (const p of [{ x: 0, y: 0 }, { x: 37.5, y: 211.25 }, { x: 599, y: 899 }]) {
      const back = applyTransform(transform, ...Object.values(applyInverseTransform(transform, p.x, p.y)));
      assert.ok(near(back.x, p.x, 1e-6) && near(back.y, p.y, 1e-6), `${rotate}° : ${back.x}, ${back.y}`);
    }
  }
});

/* -------------------------------- Le lissage -------------------------------- */

test('thin — les échantillons trop serrés partent, les bouts restent', () => {
  const dense = Array.from({ length: 50 }, (_, i) => ({ x: i * 0.1, y: 0 }));
  const kept = thin(dense, 1);
  assert.ok(kept.length < dense.length);
  assert.deepEqual(kept[0], { x: 0, y: 0 });
  assert.deepEqual(kept[kept.length - 1], dense[dense.length - 1]);
  // Écart minimal nul : rien n'est retiré.
  assert.equal(thin(dense, 0).length, dense.length);
  // Les points illisibles ne comptent pas.
  assert.deepEqual(thin([{ x: 1, y: 2 }, { x: NaN, y: 0 }, null, { x: 'a', y: 1 }]), [{ x: 1, y: 2 }]);
  assert.deepEqual(thin(null), []);
  // Borné : un trait interminable est coupé, il ne fait pas ramer l'onglet.
  assert.equal(thin(Array.from({ length: LIMITS.points + 500 }, () => ({ x: 0, y: 0 })), 0).length, LIMITS.points);
});

test('simplify — une droite se réduit à ses deux bouts, un angle survit', () => {
  const line = Array.from({ length: 20 }, (_, i) => ({ x: i, y: 0 }));
  assert.deepEqual(simplify(line, 0.1), [{ x: 0, y: 0 }, { x: 19, y: 0 }]);

  const corner = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];
  const kept = simplify(corner, 0.5);
  assert.deepEqual(kept, [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]);

  // Tolérance nulle : rien ne bouge. Deux points : rien à simplifier.
  assert.equal(simplify(line, 0).length, 20);
  assert.equal(simplify(line.slice(0, 2), 5).length, 2);

  // Un trait très long ne remplit pas la pile d'appels : la simplification
  // porte une pile explicite.
  const zigzag = Array.from({ length: 20000 }, (_, i) => ({ x: i, y: i % 2 }));
  assert.ok(simplify(zigzag, 0.1).length > 2);
});

test('strokeCommands — une polyligne sans tension, des courbes avec', () => {
  const pts = [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 0 }];
  const flat = strokeCommands(pts, { tension: 0, tolerance: 0, minDistance: 0 });
  assert.deepEqual(flat, [['m', 0, 0], ['l', 10, 10], ['l', 20, 0]]);

  const curved = strokeCommands(pts, { tolerance: 0, minDistance: 0 });
  assert.equal(curved[0][0], 'm');
  assert.equal(curved.length, 3);
  for (const cmd of curved.slice(1)) {
    assert.equal(cmd[0], 'c');
    assert.equal(cmd.length, 7);
  }
  // Une spline de Catmull-Rom passe par les points : le bout de chaque courbe
  // est un point d'origine, jamais une approximation.
  assert.deepEqual(curved[1].slice(5), [10, 10]);
  assert.deepEqual(curved[2].slice(5), [20, 0]);
});

test('strokeCommands — un point isolé est un rond, pas rien', () => {
  const dot = strokeCommands([{ x: 4, y: 7 }]);
  assert.deepEqual(dot, [['m', 4, 7], ['l', 4, 7]]);
  assert.deepEqual(strokeCommands([]), []);
  assert.deepEqual(strokeCommands(null), []);
});

test('mapCommands — le lissage commute avec la transformation', () => {
  // C'est ce qui garantit qu'on montre puis qu'on exporte la même courbe :
  // lisser dans le cadre de la signature puis déplacer donne exactement le
  // même résultat que déplacer puis lisser.
  const pts = arc(12);
  const f = (x, y) => ({ x: 3 * x - 2 * y + 17, y: 0.5 * x + 4 * y - 9 });   // affine quelconque
  const a = mapCommands(strokeCommands(pts, { tolerance: 0, minDistance: 0 }), f);
  const b = strokeCommands(pts.map((p) => f(p.x, p.y)), { tolerance: 0, minDistance: 0 });
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) {
    assert.equal(a[i][0], b[i][0]);
    for (let k = 1; k < a[i].length; k++) assert.ok(near(a[i][k], b[i][k], 1e-6));
  }
  // Une commande malformée est écartée, pas propagée.
  assert.deepEqual(mapCommands([['m', 1], ['c', 1, 2], 'nope', null], f), []);
});

test('svgPathData — un « d » lisible, arrondi, sans zéro négatif', () => {
  const d = svgPathData([['m', 0.004, -0.001], ['c', 1, 2, 3, 4, 5, 6], ['l', 7.128, 8]]);
  assert.equal(d, 'M0 0 C1 2 3 4 5 6 L7.13 8');
});

/* --------------------- La signature et ses poses --------------------- */

test('normalizeSketch — le cadre propre de la signature', () => {
  const sketch = normalizeSketch([[{ x: 100, y: 50 }, { x: 300, y: 150 }]], 4);
  // Le cadre est gonflé d'une demi-épaisseur : 200 + 4 de large, 100 + 4 de haut.
  assert.ok(near(sketch.ratio, 204 / 104, 1e-6));
  assert.ok(near(sketch.width, 4 / 204, 1e-6));
  const [p0, p1] = sketch.strokes[0];
  assert.ok(near(p0.x, 2 / 204, 1e-6) && near(p0.y, 2 / 204, 1e-6));
  assert.ok(near(p1.x, 202 / 204, 1e-6));
  // L'échelle est la même sur les deux axes : une signature ne se déforme pas.
  const sx = (p1.x - p0.x) / 200;
  const sy = (p1.y - p0.y) / 100;
  assert.ok(near(sx, sy, 1e-9));

  // Un point unique reste posable : son cadre est celui de son épaisseur.
  const dot = normalizeSketch([[{ x: 5, y: 5 }]], 3);
  assert.ok(near(dot.ratio, 1, 1e-9));
  assert.ok(near(dot.width, 1, 1e-9));

  assert.throws(() => normalizeSketch([], 2), (e) => e.code === 'emptySketch');
  assert.throws(() => normalizeSketch([[{ x: NaN, y: 0 }]], 2), (e) => e.code === 'emptySketch');
});

test('poses — proportions gardées, jamais hors de la page', () => {
  const sig = sampleSignature();
  const page = { width: 612, height: 792 };
  const pose = makePose(sig, { x: 300, y: 400 }, page);
  assert.ok(near(pose.w, 612 * 0.28, 1e-6));
  assert.ok(near(poseHeight(pose), pose.w / sig.ratio, 1e-9));
  // Centrée sur le point tapé.
  assert.ok(near(pose.x + pose.w / 2, 300, 1e-6));

  // Tapé dans un coin : la pose s'appuie contre le bord, elle ne dépasse pas.
  const corner = makePose(sig, { x: 2, y: 2 }, page);
  assert.equal(corner.x, 0);
  assert.equal(corner.y, 0);
  const far = makePose(sig, { x: 610, y: 790 }, page);
  assert.ok(near(far.x + far.w, page.width, 1e-6));
  assert.ok(near(far.y + poseHeight(far), page.height, 1e-6));

  // Une pose plus large que la page est ramenée à la page.
  const wide = clampPose({ ...pose, w: 5000 }, page);
  assert.equal(wide.w, page.width);
  assert.equal(wide.x, 0);
});

test('resizePose — le coin opposé est le point fixe, le ratio est tenu', () => {
  const sig = sampleSignature();
  const page = { width: 600, height: 800 };
  const pose = clampPose({ ...makePose(sig, { x: 300, y: 300 }, page), x: 100, y: 100, w: 200 }, page);
  const rect = poseRect(pose);

  const se = resizePose(pose, 'se', { x: 400, y: 999 }, page);
  assert.equal(se.x, rect.x);
  assert.equal(se.y, rect.y);
  assert.ok(near(poseHeight(se), se.w / sig.ratio, 1e-6));

  const nw = resizePose(pose, 'nw', { x: 50, y: 50 }, page);
  // Le coin sud-est ne bouge pas.
  assert.ok(near(nw.x + nw.w, rect.x + rect.w, 1e-6));
  assert.ok(near(nw.y + poseHeight(nw), rect.y + rect.h, 1e-6));

  // Tirer à l'envers ne retourne pas la pose : elle se réduit au minimum.
  const tiny = resizePose(pose, 'se', { x: -500, y: -500 }, page);
  assert.equal(tiny.w, LIMITS.minWidth);
  // Une poignée inconnue ne change rien.
  assert.equal(resizePose(pose, 'nowhere', { x: 0, y: 0 }, page), pose);

  // Le redimensionnement reste dans la page, hauteur comprise.
  const bottom = resizePose({ ...pose, x: 10, y: 700 }, 'se', { x: 5000, y: 5000 }, page);
  assert.ok(bottom.y + poseHeight(bottom) <= page.height + 1e-6);
});

test('hitPose, pickPose — les poignées d’abord, la dernière posée gagne', () => {
  const sig = sampleSignature();
  const pose = { ...sampleSignature(), id: 'a', x: 100, y: 100, w: 200, ratio: sig.ratio, strokes: sig.strokes, width: sig.width };
  const rect = poseRect(pose);
  assert.equal(hitPose(pose, { x: rect.x, y: rect.y }, 10), 'nw');
  assert.equal(hitPose(pose, { x: rect.x + rect.w, y: rect.y + rect.h }, 10), 'se');
  assert.equal(hitPose(pose, { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 }, 10), 'inside');
  assert.equal(hitPose(pose, { x: 0, y: 0 }, 10), null);

  const other = { ...pose, id: 'b' };
  assert.deepEqual(pickPose([pose, other], { x: rect.x + 20, y: rect.y + 20 }, 10), { index: 1, hit: 'inside' });
  assert.equal(pickPose([pose], { x: 999, y: 999 }, 10), null);
});

/* -------------------------- Les opérateurs PDF -------------------------- */

test('parseInk, inkComponents — du dièse aux composantes PDF', () => {
  assert.deepEqual(parseInk('#1b3a8c'), { r: 27, g: 58, b: 140 });
  assert.deepEqual(parseInk('abc'), { r: 170, g: 187, b: 204 });
  assert.equal(parseInk('rgb(1,2,3)'), null);
  assert.equal(parseInk(''), null);
  const black = inkComponents('#000000');
  assert.deepEqual(black, { r: 0, g: 0, b: 0 });
  const white = inkComponents('#ffffff');
  assert.deepEqual(white, { r: 1, g: 1, b: 1 });
  // Une couleur illisible ne fait pas exploser l'export : elle est noire.
  assert.deepEqual(inkComponents('bleu nuit'), { r: 0, g: 0, b: 0 });
  for (const ink of INKS) assert.ok(parseInk(ink), `encre illisible : ${ink}`);
  for (const pen of PEN_WIDTHS) assert.ok(pen >= LIMITS.minPen && pen <= LIMITS.maxPen);
});

test('poseOperators — des chemins vectoriels, et rien d’autre', () => {
  const sig = sampleSignature('#1b3a8c');
  const page = { width: 612, height: 792 };
  const v = viewport({ box: [0, 0, 612, 792], rotate: 0, scale: 1 });
  const pose = clampPose({ ...makePose(sig, { x: 306, y: 600 }, page) }, page);
  const ops = poseOperators(pose, v.transform);

  const names = ops.map((o) => o[0]);
  assert.deepEqual(names.slice(0, 5), ['q', 'w', 'J', 'j', 'RG']);
  assert.deepEqual(names.slice(-2), ['S', 'Q']);
  assert.equal(names.filter((n) => n === 'm').length, sig.strokes.length);
  assert.ok(names.includes('c'), 'les traits doivent sortir en courbes de Bézier');

  // Le vocabulaire est clos : aucun opérateur d'image, aucun XObject.
  const allowed = new Set(['q', 'Q', 'w', 'J', 'j', 'RG', 'm', 'l', 'c', 'S']);
  for (const n of names) assert.ok(allowed.has(n), `opérateur inattendu : ${n}`);
  for (const banned of ['Do', 'BI', 'ID', 'EI', 'cs', 'scn']) {
    assert.ok(!names.includes(banned), `${banned} n'a rien à faire ici`);
  }

  // L'épaisseur suit la taille de la pose, la couleur est celle de l'encre.
  assert.ok(near(ops[1][1], round6(poseLineWidth(pose)), 1e-6));
  assert.deepEqual(ops[4].slice(1), [round6(27 / 255), round6(58 / 255), round6(140 / 255)]);

  // Tous les points tombent dans la page, et du bon côté : la pose a été posée
  // en bas de l'écran, donc en bas de la page, donc à faible ordonnée.
  let maxY = -Infinity;
  for (const [op, ...args] of ops) {
    if (!'mlc'.includes(op)) continue;
    for (let i = 0; i < args.length; i += 2) {
      assert.ok(args[i] >= -1 && args[i] <= 613, `x hors page : ${args[i]}`);
      assert.ok(args[i + 1] >= -1 && args[i + 1] <= 793, `y hors page : ${args[i + 1]}`);
      maxY = Math.max(maxY, args[i + 1]);
    }
  }
  assert.ok(maxY < 400, `la pose du bas de l’écran doit être en bas de la page (y max ${maxY})`);

  assert.deepEqual(poseOperators({ ...pose, strokes: [] }, v.transform), []);
});

test('poseOperators — la page tournée ne déplace pas la signature', () => {
  // Une page à 90° est affichée en paysage : une pose au centre de l'écran doit
  // rester au centre de la page, quelle que soit la rotation.
  const sig = sampleSignature();
  const box = [0, 0, 400, 600];
  for (const rotate of [0, 90, 180, 270]) {
    const v = viewport({ box, rotate, scale: 1 });
    const page = { width: v.width, height: v.height };
    const pose = makePose(sig, { x: v.width / 2, y: v.height / 2 }, page);
    const ops = poseOperators(pose, v.transform);
    const xs = [];
    const ys = [];
    for (const [op, ...args] of ops) {
      if (!'mlc'.includes(op)) continue;
      for (let i = 0; i < args.length; i += 2) { xs.push(args[i]); ys.push(args[i + 1]); }
    }
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    assert.ok(Math.abs(cx - 200) < 12, `à ${rotate}°, centre en x = ${cx}`);
    assert.ok(Math.abs(cy - 300) < 12, `à ${rotate}°, centre en y = ${cy}`);
  }
});

test('operatorsToText — les opérateurs s’écrivent arguments puis nom', () => {
  assert.equal(operatorsToText([['q'], ['w', 1.5], ['m', 10, 20], ['S'], ['Q']]),
    'q\n1.5 w\n10 20 m\nS\nQ');
});

/* ---------------------------- Le set conservé ---------------------------- */

test('normalizeSignature — le stockage est relu, pas cru', () => {
  const sig = sampleSignature();
  const back = normalizeSignature(JSON.parse(JSON.stringify(sig)));
  assert.equal(back.name, 'Moi');
  assert.equal(back.ratio, sig.ratio);
  assert.equal(back.strokes.length, sig.strokes.length);

  for (const hostile of [
    null, 42, 'x', [],
    { strokes: [], ratio: 1, width: 0.1 },                       // sans trait
    { strokes: [[{ x: 0, y: 0 }]], ratio: 0, width: 0.1 },       // ratio nul
    { strokes: [[{ x: 0, y: 0 }]], ratio: 2, width: 4 },         // épaisseur absurde
    { strokes: [[{ x: 0, y: 0 }]], ratio: 'deux', width: 0.1 },
  ]) {
    assert.equal(normalizeSignature(hostile), null, `accepté à tort : ${JSON.stringify(hostile)}`);
  }

  // Rien de ce que porte le stockage ne survit, sauf ce qui est nommé.
  const polluted = JSON.parse('{"strokes":[[{"x":1,"y":2,"exec":"rm"}]],"ratio":2,"width":0.05,"id":"__proto__","danger":1,"__proto__":{"polluted":true}}');
  const clean = normalizeSignature(polluted);
  assert.deepEqual(Object.keys(clean).sort(), ['color', 'id', 'name', 'ratio', 'strokes', 'width']);
  assert.equal(Object.getPrototypeOf(clean), null);
  assert.notEqual(clean.id, '__proto__');
  assert.deepEqual(clean.strokes[0][0], { x: 1, y: 2 });
  assert.equal({}.polluted, undefined);
  assert.equal(clean.color, INKS[0]);
});

test('normalizeSet — borné, dédoublonné, et silencieux sur l’illisible', () => {
  const sig = sampleSignature();
  const many = Array.from({ length: LIMITS.signatures + 5 }, (_, i) => ({ ...sig, id: `s${i}` }));
  assert.equal(normalizeSet(many).length, LIMITS.signatures);
  assert.equal(normalizeSet([sig, { ...sig }]).length, 1, 'même id : une seule entrée');
  assert.deepEqual(normalizeSet([null, 1, 'x']), []);
  assert.deepEqual(normalizeSet('pas un tableau'), []);
});

test('cleanName, newId, signedName', () => {
  assert.equal(cleanName('  Jean   Dupont '), 'Jean Dupont');
  assert.equal(cleanName(''), 'Signature');
  assert.equal(cleanName('a'.repeat(200)).length, LIMITS.nameChars);
  assert.match(newId(), /^[0-9a-f]{18}$/);
  assert.notEqual(newId(), newId());

  assert.equal(signedName('contrat.pdf'), 'contrat-signé.pdf');
  assert.equal(signedName('contrat.PDF'), 'contrat-signé.pdf');
  assert.equal(signedName('bail 2026'), 'bail 2026-signé.pdf');
  assert.equal(signedName(''), 'document-signé.pdf');
  assert.equal(signedName('../../etc/passwd.pdf'), '....etcpasswd-signé.pdf');
  assert.equal(signedName(null), 'document-signé.pdf');
});

/* ------------------------- L'outil dans le catalogue ------------------------- */

test('l’outil est inscrit au catalogue et traduit des deux côtés', () => {
  const entry = TOOLS.find((x) => x.id === 'sign-pdf');
  assert.ok(entry, 'sign-pdf absent du catalogue');
  assert.equal(entry.category, 'media');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.sign-pdf.${suffix}`], `tool.sign-pdf.${suffix} manquant en anglais`);
    assert.ok(FR[`tool.sign-pdf.${suffix}`], `tool.sign-pdf.${suffix} manquant en français`);
  }
  // La mise en garde eIDAS n'est pas une option : sans elle, l'outil laisserait
  // croire à une signature certifiée.
  assert.match(FR['signpdf.notCertified'], /eIDAS/);
  assert.match(EN['signpdf.notCertified'], /eIDAS/);
});

/* ------------------- Le contrat de sortie, avec pdf-lib ------------------- */

/* pdf-lib est vendorisée à la construction de l'image : absente d'un clone
   neuf, présente là où l'on construit. Le bloc ci-dessous est donc sauté
   plutôt que faux quand elle manque. */
let pdfLib = null;
try { pdfLib = await import('pdf-lib'); } catch { /* non vendorisée ici */ }
const withPdfLib = { skip: pdfLib ? false : 'pdf-lib n’est pas installée dans ce clone' };

/**
 * Le contenu décomprimé de tous les flux `FlateDecode` d'un PDF. Les indices
 * d'une chaîne latin1 sont les offsets d'octets, à un pour un : c'est ce qui
 * permet de découper le tampon d'après un motif lu comme du texte.
 */
function inflatedStreams(bytes) {
  const buf = Buffer.from(bytes);
  const text = buf.toString('latin1');
  const out = [];
  /* Le mot « endstream » contient « stream » : sans la limite de gauche, le
     balayage repartirait au milieu du marqueur de fin et raterait le flux
     suivant. */
  const re = /(?:^|[^a-zA-Z])stream\r?\n/g;
  let m;
  while ((m = re.exec(text))) {
    const from = m.index + m[0].length;
    const to = text.indexOf('endstream', from);
    if (to === -1) break;
    try { out.push(inflateSync(buf.subarray(from, to)).toString('latin1')); } catch { /* pas un flux comprimé */ }
    re.lastIndex = to + 'endstream'.length;
  }
  return out;
}

/** Les opérateurs d'une pose, tels que pdf-lib les écrira. */
function toPdfLibOperators(ops) {
  const { PDFOperator, PDFOperatorNames: N } = pdfLib;
  const NAMES = {
    q: N.PushGraphicsState, Q: N.PopGraphicsState, w: N.SetLineWidth,
    J: N.SetLineCapStyle, j: N.SetLineJoinStyle, RG: N.StrokingColorRgb,
    m: N.MoveTo, l: N.LineTo, c: N.AppendBezierCurve, S: N.StrokePath,
  };
  return ops.map(([op, ...args]) => {
    assert.ok(NAMES[op], `opérateur sans équivalent pdf-lib : ${op}`);
    return PDFOperator.of(NAMES[op], args.map(String));
  });
}

test('pdf-lib — l’export ajoute des chemins vectoriels, et aucune image', withPdfLib, async () => {
  const { PDFDocument } = pdfLib;

  // Un document de départ, avec deux pages de tailles différentes, dont une
  // tournée : c'est le cas qui fait mentir une conversion de coordonnées.
  const source = await PDFDocument.create();
  source.addPage([612, 792]);
  const second = source.addPage([400, 600]);
  second.setRotation(pdfLib.degrees(90));
  const before = await source.save();
  assert.ok(!Buffer.from(before).includes('/Image'), 'le document de départ ne doit porter aucune image');

  const doc = await PDFDocument.load(before);
  const sig = sampleSignature();
  const pages = doc.getPages();
  let operatorCount = 0;

  for (const page of pages) {
    const media = page.getMediaBox();
    const crop = page.getCropBox();
    const box = pageBox(
      [media.x, media.y, media.x + media.width, media.y + media.height],
      [crop.x, crop.y, crop.x + crop.width, crop.y + crop.height],
    );
    const v = viewport({ box, rotate: page.getRotation().angle, scale: 1 });
    const pose = makePose(sig, { x: v.width / 2, y: v.height * 0.75 }, { width: v.width, height: v.height });
    const ops = poseOperators(pose, v.transform);
    assert.ok(ops.length > 8);
    operatorCount += ops.length;
    page.pushOperators(...toPdfLibOperators(ops));
  }

  const after = await doc.save();
  const text = Buffer.from(after).toString('latin1');
  // pdf-lib comprime les flux de contenu : c'est dedans qu'il faut regarder,
  // pas dans les octets bruts, sans quoi le test passerait sur du vide.
  const streams = inflatedStreams(after);
  assert.ok(streams.length >= 2, `flux comprimés introuvables (${streams.length})`);
  /* Les flux comprimés d'un PDF ne sont pas tous des flux de contenu : la
     table des objets en est un aussi. Les nôtres sont les seuls à poser une
     couleur de tracé, les pages de départ étant vides. */
  const ours = streams.filter((text_) => / RG\n/.test(text_));
  assert.equal(ours.length, 2, 'un flux ajouté par page est attendu');
  const content = ours.join('\n');

  // Les opérateurs de chemin sont bien dans le fichier produit.
  assert.match(content, /(^|\n)q\n/, 'l’état graphique doit être empilé');
  assert.match(content, /-?[\d.]+ -?[\d.]+ m\n/, 'un « moveto » est attendu');
  assert.match(content, /(-?[\d.]+ ){6}c\n/, 'une courbe de Bézier est attendue');
  assert.match(content, /\nS\n/, 'le chemin doit être tracé');
  assert.match(content, /(-?[\d.]+ ){3}RG\n/, 'la couleur de tracé est attendue');
  // Le vocabulaire du flux ajouté est clos : rien d'autre que des chemins.
  for (const line of content.split('\n').filter(Boolean)) {
    assert.match(line, /^(-?[\d.]+ )*(q|Q|w|J|j|RG|m|l|c|S)$/,
      `opérateur inattendu dans le flux ajouté : ${line}`);
  }

  // Et aucune image n'est apparue : ni XObject d'image, ni image en ligne.
  // Les dictionnaires, eux, ne sont pas comprimés : ils se lisent en clair.
  assert.ok(!/\/Subtype\s*\/Image/.test(text), 'aucun XObject d’image ne doit être ajouté');
  assert.ok(!/\bDCTDecode\b|\bJPXDecode\b/.test(text), 'aucun flux d’image ne doit être ajouté');
  assert.ok(!/(^|\n)BI\n/.test(content), 'aucune image en ligne ne doit être ajoutée');
  assert.ok(!/\/[A-Za-z0-9]+ Do\b/.test(content), 'aucun objet externe ne doit être invoqué');

  // Le document d'origine est intact : les deux pages sont toujours là, à leur
  // taille, et l'export n'en a pas ajouté.
  const reread = await PDFDocument.load(after);
  assert.equal(reread.getPageCount(), 2);
  assert.equal(Math.round(reread.getPages()[0].getWidth()), 612);
  assert.equal(Math.round(reread.getPages()[1].getWidth()), 400);
  assert.equal(reread.getPages()[1].getRotation().angle, 90);
  assert.ok(operatorCount > 16);
});

test('pdf-lib — les deux filets se complètent sur un fichier douteux', withPdfLib, async () => {
  const { PDFDocument } = pdfLib;

  // pdf-lib refuse ce qui n'a pas d'en-tête PDF, avec son propre message.
  await assert.rejects(() => PDFDocument.load(bytesOf('pas un pdf du tout')), /No PDF header/);

  /* Mais elle accepte un fichier qui porte l'en-tête et plus rien d'utile :
     c'est exactement ce que `checkPdf` intercepte avant elle, et c'est la
     raison d'être de ce contrôle. Sans lui, l'utilisateur verrait un document
     vide sans savoir pourquoi. */
  const headerOnly = bytesOf('%PDF-1.7\nrien de suivable\n');
  await assert.doesNotReject(() => PDFDocument.load(headerOnly));
  assert.throws(() => checkPdf(headerOnly), (e) => e.code === 'truncated');
});

test('pdf-lib — nos tuples s’écrivent exactement comme les opérateurs attendus', withPdfLib, () => {
  const ops = [['q'], ['w', 1.5], ['m', 10, 20], ['c', 1, 2, 3, 4, 5, 6], ['S'], ['Q']];
  const written = toPdfLibOperators(ops).map((o) => o.toString().trim()).join('\n');
  assert.equal(written, operatorsToText(ops));
});
