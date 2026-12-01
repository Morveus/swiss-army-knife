/* Comparaison structurelle de deux JSON.

   Ce que ces tests tiennent : l'ordre des clés n'est pas une différence, les
   chemins sont exacts des deux notations, le JSON Patch exporté reconstruit
   bel et bien le document de droite — c'est vérifié en l'appliquant, pas en
   relisant sa forme —, et une entrée hostile (pollution de prototype, texte
   démesuré, imbrication sans fond) est refusée sans rien salir ni figer. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseJson, diffJson, toJsonPatch, toText, flatten, canonical, deepEqual,
  pointer, dotted, oneLine, typeOf,
  MAX_INPUT, MAX_DEPTH, MAX_NODES,
} from '../public/js/lib/json-diff.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

/* Un applicateur de JSON Patch minimal (add / remove / replace), écrit ici et
   pas dans `public/` : il ne sert qu'à prouver que le patch exporté fait ce
   qu'il annonce. L'écriture passe par `defineProperty`, faute de quoi un
   pointeur `/__proto__` du test lui-même polluerait `Object.prototype`. */
function applyPatch(doc, ops) {
  let root = structuredClone(doc);
  const set = (obj, key, value) => Object.defineProperty(obj, key,
    { value, writable: true, enumerable: true, configurable: true });

  for (const op of ops) {
    if (op.path === '') { root = structuredClone(op.value); continue; }
    const segs = op.path.split('/').slice(1).map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
    let parent = root;
    for (const s of segs.slice(0, -1)) parent = Array.isArray(parent) ? parent[Number(s)] : parent[s];
    const last = segs[segs.length - 1];
    if (Array.isArray(parent)) {
      const i = last === '-' ? parent.length : Number(last);
      if (op.op === 'add') parent.splice(i, 0, structuredClone(op.value));
      else if (op.op === 'remove') parent.splice(i, 1);
      else parent[i] = structuredClone(op.value);
    } else if (op.op === 'remove') delete parent[last];
    else set(parent, last, structuredClone(op.value));
  }
  return root;
}

/** Le contrat central : le patch transforme A en B, quel que soit le réglage. */
const roundTrip = (a, b, opts = {}) => {
  const { root } = diffJson(a, b, opts);
  const patched = applyPatch(a, toJsonPatch(root));
  assert.equal(canonical(patched), canonical(b),
    `le patch ne reconstruit pas B : ${JSON.stringify(toJsonPatch(root))}`);
};

/* ---------------------------- Chemins et formes ---------------------------- */

test('chemins — JSON Pointer et notation pointée, échappements compris', () => {
  assert.equal(pointer([]), '');
  assert.equal(dotted([]), '$');
  assert.equal(pointer(['a', 0, 'b']), '/a/0/b');
  assert.equal(dotted(['a', 0, 'b']), '$.a[0].b');
  // RFC 6901 : `~` devient `~0` et `/` devient `~1`, dans cet ordre.
  assert.equal(pointer(['a/b', 'c~d']), '/a~1b/c~0d');
  assert.equal(dotted(['a/b', 'clé-1']), '$["a/b"]["clé-1"]');
  assert.equal(typeOf(null), 'null');
  assert.equal(typeOf([]), 'array');
  assert.equal(typeOf({}), 'object');
  assert.equal(typeOf(1), 'number');
});

test('forme canonique — les clés triées, donc l’ordre indifférent', () => {
  assert.equal(canonical({ b: 1, a: 2 }), canonical({ a: 2, b: 1 }));
  assert.notEqual(canonical([1, 2]), canonical([2, 1]));
  assert.ok(deepEqual({ a: [{ x: 1, y: 2 }] }, { a: [{ y: 2, x: 1 }] }));
  assert.ok(!deepEqual(1, '1'));
  assert.ok(!deepEqual(null, 0));
});

test('oneLine — une valeur sur une ligne, tronquée', () => {
  assert.equal(oneLine({ a: 1 }), '{"a":1}');
  // `JSON.stringify` échappe déjà le saut de ligne : la ligne reste une ligne.
  assert.equal(oneLine('x\ny'), '"x\\ny"');
  const long = oneLine('a'.repeat(400));
  assert.equal(long.length, 160);
  assert.ok(long.endsWith('…'));
});

/* ------------------------------ Comparaison ------------------------------ */

test('l’ordre des clés n’est pas une différence', () => {
  const a = { nom: 'x', tags: [1, 2], nested: { p: 1, q: 2 } };
  const b = { nested: { q: 2, p: 1 }, tags: [1, 2], nom: 'x' };
  const d = diffJson(a, b);
  assert.equal(d.total, 0);
  assert.equal(d.root.status, 'same');
  assert.deepEqual(toJsonPatch(d.root), []);
  assert.match(toText(d.root, d.counts), /identiques/);
});

test('l’ordre des clés devient une différence si on le demande', () => {
  const a = { p: 1, q: 2 };
  const b = { q: 2, p: 1 };
  const d = diffJson(a, b, { keyOrder: true });
  assert.equal(d.counts.moved, 1);
  assert.equal(d.total, 1);
  assert.equal(d.root.status, 'branch');
  assert.ok(d.root.reordered);
  // Un réordonnancement ne change pas la valeur : rien à patcher.
  assert.deepEqual(toJsonPatch(d.root), []);
  assert.match(toText(d.root, d.counts), /ordre différent/);
});

test('ajouté, retiré, modifié : statuts, chemins et comptes', () => {
  const a = { keep: 1, gone: { deep: true }, changed: 'avant' };
  const b = { keep: 1, changed: 'après', fresh: [1] };
  const d = diffJson(a, b);
  assert.deepEqual(d.counts, { added: 1, removed: 1, changed: 1, moved: 0 });
  assert.equal(d.total, 3);

  const rows = flatten(d.root);
  const byPointer = new Map(rows.map((n) => [n.pointer, n]));
  assert.equal(byPointer.get('/gone').status, 'removed');
  assert.deepEqual(byPointer.get('/gone').left, { deep: true });
  assert.equal(byPointer.get('/fresh').status, 'added');
  assert.equal(byPointer.get('/changed').status, 'changed');
  assert.equal(byPointer.get('/changed').left, 'avant');
  assert.equal(byPointer.get('/changed').right, 'après');
  assert.equal(byPointer.get('/changed').dotted, '$.changed');
  // Un sous-arbre retiré compte pour un écart, pas pour un par feuille.
  assert.equal(rows.length, 3);
  roundTrip(a, b);
});

test('les types distincts sont une modification, jamais un parcours', () => {
  for (const [a, b] of [[1, '1'], [null, 0], [{}, []], [[], {}], [true, 1], [{ a: 1 }, 'x']]) {
    const d = diffJson(a, b);
    assert.equal(d.root.status, 'changed', `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
    assert.equal(d.total, 1);
    roundTrip(a, b);
  }
  // Le document entier remplacé : pointeur vide, comme le veut la RFC 6901.
  assert.deepEqual(toJsonPatch(diffJson(1, 2).root), [{ op: 'replace', path: '', value: 2 }]);
});

test('tableaux — la position compte par défaut', () => {
  const d = diffJson([1, 2, 3], [1, 3, 2]);
  assert.equal(d.counts.changed, 2);
  assert.equal(d.root.children[0].status, 'same');
  assert.equal(d.root.children[1].dotted, '$[1]');
  roundTrip([1, 2, 3], [1, 3, 2]);

  // Rallongement et raccourcissement : ajouts et retraits en queue.
  roundTrip([1, 2], [1, 2, 3, 4]);
  roundTrip([1, 2, 3, 4], [1]);
  const shorter = diffJson([1, 2, 3], [1]);
  assert.deepEqual(toJsonPatch(shorter.root), [{ op: 'remove', path: '/2' }, { op: 'remove', path: '/1' }]);
});

test('tableaux — ordre indifférent : appariement par valeur', () => {
  const a = { l: [3, 1, 2] };
  const b = { l: [1, 2, 3] };
  assert.equal(diffJson(a, b, { arrayMode: 'bag' }).total, 0);
  assert.equal(diffJson(a, b).total, 3);   // trois positions sur trois diffèrent

  const c = { l: [{ id: 2 }, { id: 1 }] };
  const e = { l: [{ id: 1 }, { id: 3 }] };
  const d = diffJson(c, e, { arrayMode: 'bag' });
  assert.deepEqual(d.counts, { added: 1, removed: 1, changed: 0, moved: 0 });
  // Le tableau part en bloc dans le patch : un patch s'applique par position.
  assert.deepEqual(toJsonPatch(d.root), [{ op: 'replace', path: '/l', value: [{ id: 1 }, { id: 3 }] }]);
  roundTrip(c, e, { arrayMode: 'bag' });

  // Un doublon reste un doublon : le sac compte les occurrences.
  const dup = diffJson([1, 1, 2], [1, 2], { arrayMode: 'bag' });
  assert.equal(dup.counts.removed, 1);
  assert.equal(dup.counts.added, 0);
  roundTrip([1, 1, 2], [1, 2], { arrayMode: 'bag' });
});

test('le patch reconstruit B — imbrications, retraits multiples, cas mêlés', () => {
  const cases = [
    [{}, {}],
    [{ a: 1 }, {}],
    [{}, { a: 1 }],
    [{ a: { b: { c: [1, 2, 3] } } }, { a: { b: { c: [1, 9] } } }],
    [{ l: [{ x: 1 }, { x: 2 }, { x: 3 }] }, { l: [{ x: 1 }] }],
    [{ l: [1] }, { l: [1, 2, 3] }],
    [{ 'a/b': 1, 'c~d': 2 }, { 'a/b': 2, 'c~d': 2, e: null }],
    [{ n: null, t: true }, { n: 0, t: false }],
    [[[1], [2]], [[1], [2, 3], [4]]],
    [{ deep: { keep: 1, drop: 2 }, arr: [1, 2, 3, 4] }, { deep: { keep: 1, add: 3 }, arr: [1] }],
  ];
  for (const [a, b] of cases) {
    roundTrip(a, b);
    roundTrip(b, a);
  }
});

test('rapport texte — un écart par ligne, les deux notations', () => {
  const d = diffJson({ 'a/b': 1 }, { 'a/b': 2 });
  const txt = toText(d.root, d.counts);
  assert.match(txt, /\$\["a\/b"\]/);
  assert.match(txt, /\/a~1b/);
  assert.match(txt, /1 → 2/);
  assert.match(txt, /0 ajout, 0 retrait, 1 modification/);
});

/* ------------------------------ Entrée hostile ------------------------------ */

test('hostile — `__proto__` ne pollue rien, et reste une clé comme une autre', () => {
  const hostile = '{"__proto__": {"polluted": true}, "constructor": {"prototype": {"x": 1}}}';
  const a = parseJson(hostile);
  const b = parseJson('{"__proto__": {"polluted": false}}');

  // Ni l'analyse, ni la comparaison, ni le patch ne touchent Object.prototype.
  const d = diffJson(a, b);
  const patch = toJsonPatch(d.root);
  toText(d.root, d.counts);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(({}).x, undefined);
  assert.equal(Object.getPrototypeOf(a), Object.prototype, 'aucun prototype détourné');

  // La clé est bel et bien vue, et située.
  const rows = flatten(d.root).map((n) => n.pointer);
  assert.ok(rows.includes('/__proto__/polluted'), `attendu /__proto__/polluted, vu ${rows.join(' ')}`);
  assert.ok(rows.includes('/constructor'));
  assert.ok(patch.some((op) => op.path === '/__proto__/polluted'));

  // Et l'appariement en sac, qui sérialise, n'en fait pas non plus un prototype.
  assert.equal(diffJson([a], [a], { arrayMode: 'bag' }).total, 0);
  assert.equal({}.polluted, undefined);
});

test('hostile — les bornes refusent au lieu de figer', () => {
  assert.throws(() => parseJson(''), /vide/);
  assert.throws(() => parseJson('   '), /vide/);
  assert.throws(() => parseJson('{"a":'), /JSON|Unexpected|Expected/i);
  assert.throws(() => parseJson('x'.repeat(MAX_INPUT + 1)), /trop long/);

  // Imbrication sans fond : refus, et surtout pas de débordement de pile.
  const deep = `${'['.repeat(MAX_DEPTH + 5)}1${']'.repeat(MAX_DEPTH + 5)}`;
  assert.throws(() => parseJson(deep), /trop imbriqué/);
  assert.doesNotThrow(() => parseJson(`${'['.repeat(MAX_DEPTH - 1)}1${']'.repeat(MAX_DEPTH - 1)}`));

  // Structure très large : refusée à l'analyse, avant toute comparaison.
  const wide = `[${'0,'.repeat(MAX_NODES + 1)}0]`;
  assert.throws(() => parseJson(wide), /trop vaste/);
});

test('hostile — une entrée d’un côté seulement reste comparable', () => {
  const d = diffJson(parseJson('{"a":1}'), parseJson('null'));
  assert.equal(d.root.status, 'changed');
  assert.equal(d.total, 1);
  roundTrip({ a: 1 }, null);
});

/* --------------------------- Catalogue et i18n --------------------------- */

test('l’outil est au catalogue et traduit des deux côtés', () => {
  assert.ok(byId('json-diff'), 'json-diff absent du registre');
  assert.equal(byId('json-diff').category, 'encoding');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
  for (const key of Object.keys(FR)) {
    if (!key.startsWith('jsondiff.')) continue;
    assert.ok(EN[key], `${key} manquante en anglais`);
  }
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.json-diff.${suffix}`] && FR[`tool.json-diff.${suffix}`]);
  }
});
