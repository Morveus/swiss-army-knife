/* Les deux équations qu'on résout encore à la main : le second degré, et le
   système linéaire 2×2.

   Le point de l'outil n'est pas la formule, c'est ce qu'on en dit quand elle
   dégénère. Un `a` nul n'est pas une erreur, c'est une équation du premier
   degré ; un déterminant nul n'est pas un `NaN`, ce sont deux droites
   parallèles ou confondues. Chaque résultat porte donc un `kind` stable, que
   l'interface traduit — jamais l'inverse. */

const EPS = 1e-12;

const round = (n, d = 10) => (Number.isFinite(n) ? Number(n.toFixed(d)) : n);

/* ------------------------------ Second degré ------------------------------ */

/**
 * `a x² + b x + c = 0`.
 *
 * `kind` vaut `two` (deux racines réelles), `double` (racine double),
 * `complex` (deux racines conjuguées), `linear` (a nul, une racine),
 * `none` (a et b nuls, c non nul : aucune solution),
 * `any` (tout est nul : tout réel convient).
 */
export function quadratic({ a, b, c }) {
  if (![a, b, c].every((x) => typeof x === 'number' && Number.isFinite(x))) {
    return { ok: false, reason: 'missing' };
  }
  if (Math.abs(a) < EPS) {
    if (Math.abs(b) < EPS) {
      return Math.abs(c) < EPS
        ? { ok: true, kind: 'any', roots: [], discriminant: null, vertex: null, canonical: null }
        : { ok: true, kind: 'none', roots: [], discriminant: null, vertex: null, canonical: null };
    }
    return {
      ok: true, kind: 'linear',
      roots: [{ re: round(-c / b), im: 0 }],
      discriminant: null, vertex: null, canonical: null,
      degraded: true,
    };
  }

  const d = b * b - 4 * a * c;
  const vertexX = -b / (2 * a);
  const vertexY = a * vertexX * vertexX + b * vertexX + c;
  const vertex = { x: round(vertexX), y: round(vertexY) };
  // Forme canonique : a (x − α)² + β, avec α et β les coordonnées du sommet.
  const canonical = { a: round(a), alpha: vertex.x, beta: vertex.y };

  if (Math.abs(d) < EPS * Math.max(1, Math.abs(b * b), Math.abs(4 * a * c))) {
    return {
      ok: true, kind: 'double', discriminant: 0,
      roots: [{ re: round(vertexX), im: 0 }],
      vertex, canonical,
    };
  }
  if (d > 0) {
    // Forme numériquement stable : soustraire deux nombres proches perd des
    // chiffres, la forme de Citardauq n'en perd pas.
    const sq = Math.sqrt(d);
    const q = -0.5 * (b + Math.sign(b || 1) * sq);
    const r1 = q / a;
    const r2 = q === 0 ? 0 : c / q;
    const [lo, hi] = r1 <= r2 ? [r1, r2] : [r2, r1];
    return {
      ok: true, kind: 'two', discriminant: round(d),
      roots: [{ re: round(lo), im: 0 }, { re: round(hi), im: 0 }],
      vertex, canonical,
    };
  }
  const im = Math.sqrt(-d) / (2 * a);
  return {
    ok: true, kind: 'complex', discriminant: round(d),
    roots: [
      { re: round(vertexX), im: round(-Math.abs(im)) },
      { re: round(vertexX), im: round(Math.abs(im)) },
    ],
    vertex, canonical,
  };
}

/** Une racine écrite : `2`, `−1,5`, `0,5 − 1,32 i`. */
export function rootText(root, fmt = (n) => String(n)) {
  if (!root) return '';
  if (!root.im) return fmt(root.re);
  const sign = root.im < 0 ? '−' : '+';
  return `${fmt(root.re)} ${sign} ${fmt(Math.abs(root.im))} i`;
}

/**
 * Les points d'une parabole entre `xMin` et `xMax`, pour le tracé. Le nombre
 * de points est fixé ici, jamais dicté par l'entrée.
 */
export function parabolaPoints({ a, b, c }, xMin, xMax, count = 120) {
  const pts = [];
  if (!Number.isFinite(xMin) || !Number.isFinite(xMax) || xMax <= xMin) return pts;
  const n = Math.max(2, Math.min(400, Math.trunc(count)));
  for (let i = 0; i <= n; i++) {
    const x = xMin + (xMax - xMin) * i / n;
    pts.push({ x, y: a * x * x + b * x + c });
  }
  return pts;
}

/** Une fenêtre de tracé qui montre le sommet et les racines s'il y en a. */
export function parabolaWindow(result, { a, b, c }) {
  const xs = [];
  if (result.vertex) xs.push(result.vertex.x);
  for (const r of result.roots ?? []) if (!r.im) xs.push(r.re);
  if (!xs.length) xs.push(0);
  const min = Math.min(...xs); const max = Math.max(...xs);
  const span = Math.max(max - min, 1) * 1.6;
  const mid = (min + max) / 2;
  const xMin = mid - span; const xMax = mid + span;
  const ys = parabolaPoints({ a, b, c }, xMin, xMax).map((p) => p.y);
  let yMin = Math.min(0, ...ys); let yMax = Math.max(0, ...ys);
  if (yMax - yMin < EPS) { yMin -= 1; yMax += 1; }
  const pad = (yMax - yMin) * 0.1;
  return { xMin, xMax, yMin: yMin - pad, yMax: yMax + pad };
}

/* --------------------------- Système linéaire 2×2 --------------------------- */

/**
 * `a x + b y = e` et `c x + d y = f`.
 *
 * `kind` vaut `unique`, `parallel` (aucune solution) ou `coincident`
 * (une infinité). Le déterminant nul ne rend jamais `NaN`.
 */
export function linear2x2({ a, b, e, c, d, f }) {
  if (![a, b, e, c, d, f].every((x) => typeof x === 'number' && Number.isFinite(x))) {
    return { ok: false, reason: 'missing' };
  }
  const det = a * d - b * c;
  const scale = Math.max(Math.abs(a * d), Math.abs(b * c), 1);
  if (Math.abs(det) > EPS * scale) {
    return {
      ok: true, kind: 'unique', determinant: round(det),
      x: round((e * d - b * f) / det),
      y: round((a * f - e * c) / det),
      detX: round(e * d - b * f), detY: round(a * f - e * c),
    };
  }
  // Déterminant nul : les deux droites sont parallèles. Reste à savoir si
  // elles sont confondues, ce que disent les déterminants de Cramer.
  const dx = e * d - b * f;
  const dy = a * f - e * c;
  const degenerate = [a, b, c, d].every((v) => Math.abs(v) < EPS);
  if (degenerate) {
    return Math.abs(e) < EPS && Math.abs(f) < EPS
      ? { ok: true, kind: 'coincident', determinant: 0, x: null, y: null, detX: 0, detY: 0, degenerate: true }
      : { ok: true, kind: 'parallel', determinant: 0, x: null, y: null, detX: round(dx), detY: round(dy), degenerate: true };
  }
  const same = Math.abs(dx) < EPS * scale && Math.abs(dy) < EPS * scale;
  return {
    ok: true,
    kind: same ? 'coincident' : 'parallel',
    determinant: 0, x: null, y: null,
    detX: round(dx), detY: round(dy),
  };
}
