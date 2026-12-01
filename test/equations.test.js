/* Équations : second degré et système 2×2. Ce qui est testé ici est surtout la
   dégénérescence — un `a` nul, un déterminant nul — parce que c'est là qu'un
   outil ordinaire répond `NaN` et se tait. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  quadratic, linear2x2, rootText, parabolaPoints, parabolaWindow,
} from '../public/js/lib/equations.js';

test('second degré — deux racines réelles, sommet et forme canonique', () => {
  const r = quadratic({ a: 1, b: -3, c: 2 });
  assert.equal(r.kind, 'two');
  assert.equal(r.discriminant, 1);
  assert.deepEqual(r.roots.map((x) => x.re), [1, 2]);
  assert.deepEqual(r.vertex, { x: 1.5, y: -0.25 });
  assert.deepEqual(r.canonical, { a: 1, alpha: 1.5, beta: -0.25 });
});

test('second degré — racine double, et racines complexes conjuguées', () => {
  const d = quadratic({ a: 1, b: -2, c: 1 });
  assert.equal(d.kind, 'double');
  assert.equal(d.discriminant, 0);
  assert.deepEqual(d.roots, [{ re: 1, im: 0 }]);

  const c = quadratic({ a: 1, b: 0, c: 1 });
  assert.equal(c.kind, 'complex');
  assert.equal(c.discriminant, -4);
  assert.deepEqual(c.roots, [{ re: 0, im: -1 }, { re: 0, im: 1 }]);
  assert.equal(rootText(c.roots[1]), '0 + 1 i');
  assert.equal(rootText(c.roots[0]), '0 − 1 i');
});

test('second degré — les cas limites sont dits, pas subis', () => {
  const lin = quadratic({ a: 0, b: 2, c: -4 });
  assert.equal(lin.kind, 'linear');
  assert.equal(lin.degraded, true);
  assert.deepEqual(lin.roots, [{ re: 2, im: 0 }]);

  assert.equal(quadratic({ a: 0, b: 0, c: 5 }).kind, 'none');
  assert.equal(quadratic({ a: 0, b: 0, c: 0 }).kind, 'any');
  assert.equal(quadratic({ a: 1, b: NaN, c: 0 }).ok, false);
  assert.equal(quadratic({ a: 1, b: '2', c: 0 }).ok, false);
});

test('second degré — la forme stable ne perd pas ses chiffres', () => {
  // b² très grand devant 4ac : la formule naïve rend 0 pour la petite racine.
  const r = quadratic({ a: 1, b: -1e8, c: 1 });
  assert.equal(r.kind, 'two');
  assert.ok(Math.abs(r.roots[0].re - 1e-8) < 1e-15, `petite racine : ${r.roots[0].re}`);
  assert.ok(Math.abs(r.roots[1].re - 1e8) < 1, `grande racine : ${r.roots[1].re}`);
});

test('tracé — points bornés et fenêtre qui contient sommet et racines', () => {
  const pts = parabolaPoints({ a: 1, b: -3, c: 2 }, -1, 4, 10);
  assert.equal(pts.length, 11);
  assert.equal(parabolaPoints({ a: 1, b: 0, c: 0 }, 5, 1).length, 0);
  // Le nombre de points est plafonné, quoi qu'on demande.
  assert.equal(parabolaPoints({ a: 1, b: 0, c: 0 }, -1, 1, 1e9).length, 401);

  const w = parabolaWindow(quadratic({ a: 1, b: -3, c: 2 }), { a: 1, b: -3, c: 2 });
  assert.ok(w.xMin < 1 && w.xMax > 2);
  assert.ok(w.yMin < 0 && w.yMax > 0);
});

test('système 2×2 — solution unique par Cramer', () => {
  const r = linear2x2({ a: 2, b: 1, e: 5, c: 1, d: -1, f: 1 });
  assert.equal(r.kind, 'unique');
  assert.equal(r.x, 2);
  assert.equal(r.y, 1);
  assert.equal(r.determinant, -3);
});

test('système 2×2 — parallèles et confondues, dites en clair', () => {
  const par = linear2x2({ a: 1, b: 1, e: 2, c: 2, d: 2, f: 5 });
  assert.equal(par.kind, 'parallel');
  assert.equal(par.x, null);
  assert.equal(par.y, null);

  const same = linear2x2({ a: 1, b: 1, e: 2, c: 2, d: 2, f: 4 });
  assert.equal(same.kind, 'coincident');

  const empty = linear2x2({ a: 0, b: 0, e: 0, c: 0, d: 0, f: 0 });
  assert.equal(empty.kind, 'coincident');
  assert.equal(empty.degenerate, true);

  const impossible = linear2x2({ a: 0, b: 0, e: 1, c: 0, d: 0, f: 0 });
  assert.equal(impossible.kind, 'parallel');

  assert.equal(linear2x2({ a: 1, b: 1, e: 1, c: 1, d: 1, f: Infinity }).ok, false);
});
