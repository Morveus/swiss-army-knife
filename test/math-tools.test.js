/* La famille « Maths utiles », vue de l'extérieur.

   Les dix bibliothèques ont chacune leur fichier de tests ; celui-ci couvre ce
   qu'elles ne voient pas : le module d'outil s'exécute-t-il, produit-il
   quelque chose, et respecte-t-il les règles du dépôt — aucune sortie réseau,
   aucun `innerHTML`, aucun `Math.random`, aucune clé de traduction manquante.

   Le montage passe par le DOM minuscule de `fixtures/mini-dom.js` : ce n'est
   pas un navigateur, mais une faute franche dans `mount()` ne passe plus. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

import { installMiniDom, MiniNode, textOf } from './fixtures/mini-dom.js';
import { TOOLS, CATEGORIES } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => readFileSync(join(REPO, p), 'utf8');

/* Les commentaires du dépôt nomment volontiers ce qu'ils s'interdisent
   (« jamais d'innerHTML », « relu depuis le localStorage ») : on ne cherche
   les interdits que dans le code. */
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/* La famille est arrivée en deux fois : le premier cercle et le
   second. Les deux listes restent séparées ici pour qu'on voie
   d'où vient chaque outil, mais tout ce qui suit s'applique aux vingt. */

/** Le premier cercle : ce qu'on calcule souvent, de tête, et mal. */
const MATH_TOOLS_FIRST = [
  'right-triangle', 'area-volume', 'proportion', 'spacing', 'slope',
  'number-stats', 'fraction', 'interest-loan', 'ohm', 'collision',
  // Venu plus tard, mais du même cercle : le câble, à côté de la loi d'Ohm.
  'cable',
];
const MATH_LIBS_FIRST = [
  'mathcore', 'triangle', 'geometry', 'proportion', 'spacing', 'slope',
  'numstats', 'fraction', 'finance', 'electric', 'collision', 'cable',
];

/** Le second cercle. */
const MATH_TOOLS_SECOND = [
  'stairs', 'integers', 'equations', 'bayes', 'combinatorics',
  'sigfigs', 'ab-test', 'circle-arc', 'decibels', 'price-per-unit',
];
const MATH_LIBS_SECOND = [
  'numparse', 'stairs', 'integers', 'equations', 'bayes', 'combinatorics',
  'sigfigs', 'abtest', 'circle', 'decibels', 'priceunit',
];

const MATH_TOOLS = [...MATH_TOOLS_FIRST, ...MATH_TOOLS_SECOND];
const MATH_LIBS = [...MATH_LIBS_FIRST, ...MATH_LIBS_SECOND];

test('la famille est déclarée, et chaque outil y est rangé', () => {
  assert.ok(CATEGORIES.includes('math'), 'la famille math manque au registre');
  const inFamily = TOOLS.filter((x) => x.category === 'math').map((x) => x.id);
  assert.deepEqual(inFamily.sort(), [...MATH_TOOLS].sort());
  assert.equal(EN['cat.math'] && FR['cat.math'] ? true : false, true);
});

test('chaque outil se monte et produit quelque chose, dans les deux langues', async () => {
  for (const lang of ['fr', 'en']) {
    const dom = installMiniDom();
    setLang(lang);
    try {
      for (const id of MATH_TOOLS) {
        const mod = (await import(`../public/js/tools/${id}.js`)).default;
        assert.equal(mod.id, id, `identifiant du module ${id}`);
        const root = new MiniNode('div');
        mod.mount(root);
        const nodes = root.walk();
        assert.ok(nodes.length > 20, `${id} (${lang}) ne rend presque rien : ${nodes.length} nœuds`);
        const text = textOf(root);
        assert.ok(text.length > 40, `${id} (${lang}) ne rend pas de texte`);
        // Une clé de traduction manquante se voit : `t()` rend la clé elle-même.
        assert.doesNotMatch(text, /\b(stairs|int|eq|bayes|comb|sig|ab|circ|db|ppu|tri|geo|prop|sp|slope|nstat|frac|fin|ohm|cable|col|math)\.[a-zA-Z]+\.[a-zA-Z]/,
          `${id} (${lang}) affiche une clé de traduction non résolue : ${text.slice(0, 200)}`);
      }
    } finally {
      dom.uninstall();
    }
  }
  setLang('en');
});

test('les entrées persistées hostiles ne cassent pas le montage', async () => {
  const dom = installMiniDom();
  setLang('fr');
  try {
    // Ce qui sort du `localStorage` a pu être trafiqué : chaînes démesurées,
    // types inattendus, identifiants de mode inconnus, clés de pollution.
    const hostile = JSON.stringify({
      mode: 'constructor', operation: '__proto__',
      totalRise: 'x'.repeat(5000), run: 42, tremie: null,
      list: '9'.repeat(5000), number: { evil: true }, limit: [1, 2],
      a: '1e999', b: 'NaN', c: '-', prevalence: 'Infinity',
      unit: '__proto__', deal: 'toString',
      rows: [{ price: 'x'.repeat(5000), unit: 'constructor', deal: '__proto__', pack: 1e9 }, null, 7],
      levels: '60 '.repeat(5000),
      scaleFrom: 'dBZ', scaleTo: 'prototype',
      chord: 'javascript:alert(1)', sagitta: '<script>',
      // …et les clés du premier cercle.
      shape: 'constructor', frequency: '__proto__', material: 'prototype',
      spaceMode: 'toString', direction: 'valueOf', op: '__proto__', solve: 'constructor',
      text: '<script>alert(1)</script>\n'.repeat(200),
      A: '1e999', B: '-', square: { evil: true }, coats: [1, 2],
      single: 'x'.repeat(5000), denominator: '__proto__', target: 'Infinity',
      draws: '9'.repeat(400), bits: 'NaN', maxPitch: null, count: 1e12,
    });
    for (const id of MATH_TOOLS) {
      dom.storage.set(`sak.v1:tool.${id}`, hostile);
      const mod = (await import(`../public/js/tools/${id}.js`)).default;
      const root = new MiniNode('div');
      mod.mount(root);
      assert.ok(root.walk().length > 10, `${id} n’a rien rendu après une entrée hostile`);
      // Rien de ce qui est collé n'est jamais interprété comme du balisage :
      // le DOM minuscule n'a qu'un puits HTML, celui des icônes.
      assert.ok(!Object.prototype.hasOwnProperty.call(Object.prototype, 'evil'),
        'pollution de prototype depuis le stockage');
    }
  } finally {
    dom.uninstall();
  }
  setLang('en');
});

test('les sources respectent les règles du dépôt', () => {
  const files = [
    ...MATH_TOOLS.map((id) => `public/js/tools/${id}.js`),
    ...MATH_LIBS.map((id) => `public/js/lib/${id}.js`),
    // La grammaire d'affichage partagée du premier cercle : du DOM, donc pas
    // une bibliothèque pure, mais tenue aux mêmes interdits.
    'public/js/math-ui.js',
  ];
  for (const file of files) {
    const src = strip(read(file));
    // Aucune sortie réseau, sous aucune forme.
    assert.doesNotMatch(src, /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|navigator\.sendBeacon/, file);
    assert.doesNotMatch(src, /https?:\/\/(?!www\.w3\.org\/2000\/svg)/, `${file} cite une origine externe`);
    // Aucune injection DOM, aucune évaluation.
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML/, file);
    assert.doesNotMatch(src, /\beval\s*\(|new\s+Function\s*\(/, file);
    // L'aléa non cryptographique n'a rien à faire ici.
    assert.doesNotMatch(src, /Math\.random\s*\(/, file);
    // Aucun secret ne transite : ces outils n'en manipulent pas, et rien ne
    // part vers la console.
    assert.doesNotMatch(src, /console\.(log|debug|info)\s*\(/, file);
  }
});

test('chaque module pur est bien pur : aucun accès au DOM', () => {
  for (const id of MATH_LIBS) {
    const src = strip(read(`public/js/lib/${id}.js`));
    assert.doesNotMatch(src, /\bdocument\b|\bwindow\b|localStorage/, `lib/${id}.js touche au DOM`);
  }
});

test('les catalogues portent toutes les clés des vingt outils', () => {
  for (const id of MATH_TOOLS) {
    for (const suffix of ['name', 'desc', 'keywords']) {
      assert.ok(EN[`tool.${id}.${suffix}`], `tool.${id}.${suffix} manque en anglais`);
      assert.ok(FR[`tool.${id}.${suffix}`], `tool.${id}.${suffix} manque en français`);
    }
  }
  // Les préfixes de la famille existent dans les deux catalogues, en nombre égal.
  for (const prefix of [
    'stairs.', 'int.', 'eq.', 'bayes.', 'comb.', 'sig.', 'ab.', 'circ.', 'db.', 'ppu.',
    'tri.', 'geo.', 'prop.', 'sp.', 'slope.', 'nstat.', 'frac.', 'fin.', 'ohm.', 'col.', 'math.',
  ]) {
    const en = Object.keys(EN).filter((k) => k.startsWith(prefix)).length;
    const fr = Object.keys(FR).filter((k) => k.startsWith(prefix)).length;
    assert.ok(en > 0, `aucune clé ${prefix} en anglais`);
    assert.equal(en, fr, `déséquilibre sur ${prefix}`);
  }
});
