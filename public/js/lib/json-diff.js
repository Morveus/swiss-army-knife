/**
 * Comparaison structurelle de deux documents JSON.
 *
 * L'outil de comparaison textuel du dépôt lit des lignes ; celui-ci lit un
 * arbre. Deux objets dont les clés ont seulement changé d'ordre sont donc
 * identiques ici, alors qu'ils sont « différents » là-bas.
 *
 * Tout ce fichier est pur : aucun DOM, aucune horloge, aucun réseau. Ce qui
 * entre est réputé hostile, d'où trois bornes qui refusent proprement au lieu
 * de figer l'onglet — taille du texte, profondeur de l'arbre, nombre de nœuds
 * visités — et une récursion qui ne peut pas dépasser `MAX_DEPTH`.
 *
 * Pollution de prototype : `JSON.parse` crée `__proto__` en propriété propre
 * (CreateDataProperty), il ne déclenche donc aucun accesseur. Le danger vient
 * de ce qu'on en fait ensuite ; ce module ne fait jamais de `Object.assign`
 * ni d'étalement sur une valeur analysée, ne lit les clés que par
 * `Object.keys` et n'indexe ses propres tables que par `Map`. Rien de ce qui
 * est lu ici ne peut atteindre `Object.prototype`.
 */

import { t, tn } from '../i18n.js';

/** Bornes de lecture. Au-delà, on refuse : un onglet figé n'est pas un résultat. */
export const MAX_INPUT = 2_000_000;   // caractères, par document
export const MAX_DEPTH = 64;          // profondeur d'imbrication
export const MAX_NODES = 200_000;     // nœuds visités par une comparaison

/** Marque « cette clé n'existe pas de ce côté ». Un symbole, jamais une valeur JSON. */
const ABSENT = Symbol('absent');

/** Ordre des éléments d'un tableau : par position, ou en sac (ordre indifférent). */
export const ARRAY_MODES = ['index', 'bag'];

export function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  const type = typeof v;
  return type === 'object' ? 'object' : type;
}

const isContainer = (v) => v !== null && typeof v === 'object';

/**
 * Analyse un document, avec les bornes du module.
 * Lève une erreur déjà traduite : l'appelant l'affiche telle quelle.
 */
export function parseJson(text) {
  const src = String(text ?? '');
  if (src.length > MAX_INPUT) throw new Error(t('jsondiff.errTooLarge', { max: MAX_INPUT }));
  if (!src.trim()) throw new Error(t('jsondiff.errEmpty'));
  const value = JSON.parse(src);
  checkDepth(value);
  return value;
}

/** Profondeur bornée, mesurée sans récursion : une pile explicite. */
function checkDepth(root) {
  const stack = [[root, 1]];
  let seen = 0;
  while (stack.length) {
    const [value, depth] = stack.pop();
    if (++seen > MAX_NODES) throw new Error(t('jsondiff.errTooBig', { max: MAX_NODES }));
    if (!isContainer(value)) continue;
    if (depth > MAX_DEPTH) throw new Error(t('jsondiff.errTooDeep', { max: MAX_DEPTH }));
    if (Array.isArray(value)) for (const item of value) stack.push([item, depth + 1]);
    else for (const k of Object.keys(value)) stack.push([value[k], depth + 1]);
  }
}

/* -------------------------------- Chemins -------------------------------- */

/** JSON Pointer (RFC 6901). Le document entier est la chaîne vide. */
export function pointer(segments) {
  return segments.map((s) => `/${String(s).replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');
}

const PLAIN_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Notation pointée, à la JavaScript. La racine est `$`. */
export function dotted(segments) {
  let out = '$';
  for (const s of segments) {
    if (typeof s === 'number') out += `[${s}]`;
    else if (PLAIN_KEY.test(s)) out += `.${s}`;
    else out += `[${JSON.stringify(s)}]`;
  }
  return out;
}

/* ---------------------------- Forme canonique ---------------------------- */

/**
 * Sérialisation stable : clés triées, donc deux objets qui ne diffèrent que
 * par l'ordre des clés donnent la même chaîne. Sert à l'égalité profonde et à
 * l'appariement des tableaux en sac.
 */
export function canonical(value, depth = 0) {
  if (depth > MAX_DEPTH) throw new Error(t('jsondiff.errTooDeep', { max: MAX_DEPTH }));
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v, depth + 1)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k], depth + 1)}`).join(',')}}`;
}

export const deepEqual = (a, b) => canonical(a) === canonical(b);

/* ------------------------------ Comparaison ------------------------------ */

/**
 * Compare deux valeurs déjà analysées.
 *
 * Options :
 *   arrayMode : 'index' (la position compte) ou 'bag' (ordre indifférent) ;
 *   keyOrder  : true pour signaler aussi les objets dont les clés ont changé
 *               d'ordre — faux par défaut, c'est tout l'intérêt de l'outil.
 *
 * Rend `{ root, counts, total }`. Un nœud :
 *   { key, path, pointer, dotted, status, kind, left, right, children,
 *     reordered, whole }
 * où `status` vaut 'same' | 'added' | 'removed' | 'changed' | 'branch'.
 * 'branch' = conteneur inchangé en lui-même mais dont un descendant diffère.
 */
export function diffJson(left, right, { arrayMode = 'index', keyOrder = false } = {}) {
  const mode = ARRAY_MODES.includes(arrayMode) ? arrayMode : 'index';
  const ctx = { visited: 0, mode, keyOrder, counts: { added: 0, removed: 0, changed: 0, moved: 0 } };
  const root = compare(left, right, [], 0, ctx);
  const { added, removed, changed, moved } = ctx.counts;
  return { root, counts: ctx.counts, total: added + removed + changed + moved };
}

function node(key, path, fields) {
  return {
    key, path, pointer: pointer(path), dotted: dotted(path),
    children: [], reordered: false, whole: false, ...fields,
  };
}

function budget(ctx) {
  if (++ctx.visited > MAX_NODES) throw new Error(t('jsondiff.errTooBig', { max: MAX_NODES }));
}

const lastKey = (path) => (path.length ? path[path.length - 1] : null);

function compare(left, right, path, depth, ctx) {
  budget(ctx);
  if (depth > MAX_DEPTH) throw new Error(t('jsondiff.errTooDeep', { max: MAX_DEPTH }));
  const key = lastKey(path);

  if (left === ABSENT) {
    ctx.counts.added++;
    return node(key, path, { status: 'added', kind: typeOf(right), left: undefined, right });
  }
  if (right === ABSENT) {
    ctx.counts.removed++;
    return node(key, path, { status: 'removed', kind: typeOf(left), left, right: undefined });
  }

  const lt = typeOf(left), rt = typeOf(right);
  if (lt === 'object' && rt === 'object') return compareObject(left, right, path, depth, ctx);
  if (lt === 'array' && rt === 'array') {
    return ctx.mode === 'bag'
      ? compareBag(left, right, path, depth, ctx)
      : compareList(left, right, path, depth, ctx);
  }
  if (lt === rt && canonical(left) === canonical(right)) {
    return node(key, path, { status: 'same', kind: lt, left, right });
  }
  ctx.counts.changed++;
  return node(key, path, { status: 'changed', kind: rt, left, right });
}

function compareObject(left, right, path, depth, ctx) {
  const keysL = Object.keys(left);
  const keysR = Object.keys(right);
  const setL = new Set(keysL);
  const setR = new Set(keysR);
  const order = [...keysL, ...keysR.filter((k) => !setL.has(k))];

  const self = node(lastKey(path), path, { status: 'same', kind: 'object', left, right });

  for (const k of order) {
    self.children.push(compare(
      setL.has(k) ? left[k] : ABSENT,
      setR.has(k) ? right[k] : ABSENT,
      [...path, k], depth + 1, ctx,
    ));
  }

  const sameSet = keysL.length === keysR.length && keysL.every((k) => setR.has(k));
  if (ctx.keyOrder && sameSet && keysL.some((k, i) => k !== keysR[i])) {
    self.reordered = true;
    ctx.counts.moved++;
  }
  if (self.reordered || self.children.some((c) => c.status !== 'same')) self.status = 'branch';
  return self;
}

/** Tableaux, la position comptant : index par index. */
function compareList(left, right, path, depth, ctx) {
  const self = node(lastKey(path), path, { status: 'same', kind: 'array', left, right });
  const n = Math.max(left.length, right.length);
  for (let i = 0; i < n; i++) {
    self.children.push(compare(
      i < left.length ? left[i] : ABSENT,
      i < right.length ? right[i] : ABSENT,
      [...path, i], depth + 1, ctx,
    ));
  }
  if (self.children.some((c) => c.status !== 'same')) self.status = 'branch';
  return self;
}

/**
 * Tableaux en sac : chaque élément de gauche cherche un jumeau à droite, où
 * qu'il soit. L'appariement passe par la forme canonique et une `Map`, donc
 * une seule passe — pas de comparaison deux à deux, qui serait quadratique.
 *
 * Un tableau ainsi comparé est remplacé en bloc dans le JSON Patch (`whole`) :
 * un patch RFC 6902 s'applique par position, et il n'y a plus de position ici.
 */
function compareBag(left, right, path, depth, ctx) {
  const self = node(lastKey(path), path, { status: 'same', kind: 'array', left, right });

  const pool = new Map();                       // forme canonique → indices de droite
  right.forEach((v, i) => {
    budget(ctx);
    const k = canonical(v, depth + 1);
    const bucket = pool.get(k);
    if (bucket) bucket.push(i); else pool.set(k, [i]);
  });

  const takenR = new Set();
  const extraL = [];
  left.forEach((v, i) => {
    budget(ctx);
    const bucket = pool.get(canonical(v, depth + 1));
    if (bucket && bucket.length) {
      takenR.add(bucket.shift());
      self.children.push(node(i, [...path, i], { status: 'same', kind: typeOf(v), left: v, right: v }));
    } else extraL.push(i);
  });

  for (const i of extraL) {
    ctx.counts.removed++;
    self.children.push(node(i, [...path, i],
      { status: 'removed', kind: typeOf(left[i]), left: left[i], right: undefined }));
  }
  right.forEach((v, i) => {
    if (takenR.has(i)) return;
    ctx.counts.added++;
    self.children.push(node(i, [...path, i], { status: 'added', kind: typeOf(v), left: undefined, right: v }));
  });

  self.children.sort((a, b) => a.key - b.key);
  if (self.children.some((c) => c.status !== 'same')) { self.status = 'branch'; self.whole = true; }
  return self;
}

/* -------------------------------- Exports -------------------------------- */

/**
 * JSON Patch (RFC 6902) qui transforme le document de gauche en celui de droite.
 *
 * Les retraits d'un tableau sont émis par index décroissant : un `remove`
 * décale tous les suivants, et l'ordre inverse est le seul qui reste juste.
 */
export function toJsonPatch(root) {
  const ops = [];
  walkPatch(root, ops);
  return ops;
}

function walkPatch(n, ops) {
  if (n.status === 'same') return;
  if (n.status === 'added') { ops.push({ op: 'add', path: n.pointer, value: n.right }); return; }
  if (n.status === 'removed') { ops.push({ op: 'remove', path: n.pointer }); return; }
  if (n.status === 'changed' || n.whole || !n.children.length) {
    ops.push({ op: 'replace', path: n.pointer, value: n.right });
    return;
  }
  if (n.kind === 'array') {
    const removed = n.children.filter((c) => c.status === 'removed').sort((a, b) => b.key - a.key);
    for (const c of removed) walkPatch(c, ops);
    for (const c of n.children) if (c.status !== 'removed') walkPatch(c, ops);
    return;
  }
  for (const c of n.children) walkPatch(c, ops);
}

/** Les écarts, à plat : ce que l'export texte lit. */
export function flatten(root) {
  const out = [];
  const walk = (n) => {
    if (n.status === 'same') return;
    if (n.status === 'branch') {
      if (n.reordered) out.push(n);
      for (const c of n.children) walk(c);
      return;
    }
    out.push(n);
  };
  walk(root);
  return out;
}

const SIGN = { added: '+', removed: '-', changed: '~', branch: '≡' };

/** Rapport lisible : un écart par ligne, chemin pointé puis JSON Pointer. */
export function toText(root, counts = null) {
  const rows = flatten(root);
  const lines = rows.map((n) => {
    const head = `${SIGN[n.status] || '?'} ${n.dotted}  (${n.pointer || '/'})`;
    if (n.status === 'added') return `${head}: ${t('jsondiff.textAdded', { value: oneLine(n.right) })}`;
    if (n.status === 'removed') return `${head}: ${t('jsondiff.textRemoved', { value: oneLine(n.left) })}`;
    if (n.status === 'branch') return `${head}: ${t('jsondiff.textReordered')}`;
    return `${head}: ${oneLine(n.left)} → ${oneLine(n.right)}`;
  });
  const c = counts || { added: 0, removed: 0, changed: 0, moved: 0 };
  const head = t('jsondiff.textSummary', {
    added: tn('jsondiff.add', c.added),
    removed: tn('jsondiff.del', c.removed),
    changed: tn('jsondiff.mod', c.changed),
  });
  return lines.length ? `${head}\n\n${lines.join('\n')}\n` : `${t('jsondiff.textIdentical')}\n`;
}

/** Une valeur sur une ligne, tronquée : un rapport n'est pas un dépotoir. */
export function oneLine(value, max = 160) {
  let s;
  try { s = JSON.stringify(value); } catch { s = String(value); }
  if (s === undefined) s = 'undefined';
  s = s.replace(/\s+/g, ' ');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
