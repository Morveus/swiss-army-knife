/* La famille « Jeux de société », vue de l'extérieur.

   Chaque bibliothèque a son fichier de tests ; celui-ci couvre ce qu'elles ne
   voient pas : le module d'outil s'exécute-t-il, produit-il quelque chose dans
   les deux langues, et respecte-t-il les règles du dépôt — aucune sortie
   réseau, aucun `innerHTML`, aucun `eval`, aucun `Math.random`, aucune clé de
   traduction manquante, et aucun secret déposé dans le stockage local.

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

/* Les commentaires du dépôt nomment volontiers ce qu'ils s'interdisent : on ne
   cherche les interdits que dans le code. */
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** Les treize outils de la famille : le tirage au sort déplacé, et les douze neufs. */
const TOOL_IDS = [
  'draw', 'touch-draw', 'scorepad', 'turn-clock', 'secret-roles', 'party-words',
  'buzzer', 'card-deck', 'card-scoring', 'teams', 'bingo', 'secret-vote', 'game-picker',
];

/** Les bibliothèques pures de la famille, plus le socle de table. */
const PURE_LIBS = [
  'prng', 'dice', 'touchdraw', 'buzzer', 'turnclock', 'scorepad',
  'cardscore', 'teams', 'bingo', 'roles', 'partywords', 'vote', 'cards', 'gamepicker',
];

test('la famille est déclarée, et chaque outil y est rangé', () => {
  assert.ok(CATEGORIES.includes('boardgames'), 'la famille boardgames manque au registre');
  const inFamily = TOOLS.filter((x) => x.category === 'boardgames').map((x) => x.id);
  assert.deepEqual(inFamily.sort(), [...TOOL_IDS].sort());
  assert.equal(FR['cat.boardgames'], 'Jeux de société');
  assert.equal(EN['cat.boardgames'], 'Board games');
});

test('la famille est placée après « Outils » et avant « Maths utiles »', () => {
  const here = CATEGORIES.indexOf('boardgames');
  assert.ok(here > CATEGORIES.indexOf('tools'), 'la famille doit suivre Outils');
  assert.ok(here < CATEGORIES.indexOf('math'), 'la famille doit précéder Maths utiles');
  /* Les jeux de société n'ajoutent aucun raccourci : ⌥1–0 sert les dix premières
     familles, et la nouvelle arrive après. */
  assert.ok(here >= 10, 'la famille ne doit pas déplacer les raccourcis ⌥1–0');
});

test('chaque outil se monte et produit quelque chose, dans les deux langues', async () => {
  for (const lang of ['fr', 'en']) {
    const dom = installMiniDom();
    setLang(lang);
    try {
      for (const id of TOOL_IDS) {
        const mod = (await import(`../public/js/tools/${id}.js`)).default;
        assert.equal(mod.id, id, `identifiant du module ${id}`);
        const root = new MiniNode('div');
        mod.mount(root);
        const nodes = root.walk();
        /* Le tirage tactile est volontairement nu : une surface, deux
           réglages, et tout le reste dessiné au doigt image par image — ce
           que le DOM minuscule ne fait pas tourner. */
        const floor = id === 'touch-draw' ? 14 : 20;
        assert.ok(nodes.length > floor, `${id} (${lang}) ne rend presque rien : ${nodes.length} nœuds`);
        const text = textOf(root);
        assert.ok(text.length > 30, `${id} (${lang}) ne rend pas de texte`);
        // Une clé de traduction manquante se voit : `t()` rend la clé elle-même.
        assert.doesNotMatch(text, /\b(td|sp|tc|sr|pw|buz|cd|cs|tm|bg|sv|gp|dice|draw)\.[a-zA-Z]+(\.[a-zA-Z]+)?\b(?!\.[a-z]{2,4}\b)/,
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
    /* Ce qui sort du `localStorage` a pu être trafiqué : chaînes démesurées,
       types inattendus, identifiants de mode inconnus, clés de pollution. */
    const hostile = JSON.stringify({
      mode: 'constructor', game: '__proto__', template: 'prototype', preset: 'toString',
      kind: 'valueOf', beloteMode: '__proto__', groupMode: 'constructor',
      seed: 'x'.repeat(5000), list: '9'.repeat(5000), names: { evil: true },
      counts: { __proto__: 3, wolf: 'NaN', villager: 1e12 },
      games: [{ name: 'x'.repeat(5000), players: 'not-an-array', rows: 7 }, null, 42],
      cats: 'objects', levels: { evil: true }, custom: '<script>alert(1)</script>\n'.repeat(50),
      players: '1e999', minutes: '-', round: null, count: 1e12, max: 'Infinity',
      zones: 999, countdown: -5, order: 'yes', dice: 'x'.repeat(400),
      options: 42, voters: null, question: { evil: true },
      constraints: 'A + B\nA - B', teams: 'NaN', delay: 'x',
      budgetMin: 'Infinity', turnSec: null, tag: 42, rating: '__proto__',
    });
    for (const id of TOOL_IDS) {
      dom.storage.set(`sak.v1:tool.${id}`, hostile);
      const mod = (await import(`../public/js/tools/${id}.js`)).default;
      const root = new MiniNode('div');
      mod.mount(root);
      assert.ok(root.walk().length > 10, `${id} n’a rien rendu après une entrée hostile`);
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
    ...TOOL_IDS.map((id) => `public/js/tools/${id}.js`),
    ...PURE_LIBS.map((id) => `public/js/lib/${id}.js`),
    'public/js/lib/table.js',
  ];
  for (const file of files) {
    const src = strip(read(file));
    // Aucune sortie réseau, sous aucune forme.
    assert.doesNotMatch(src, /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|navigator\.sendBeacon/, file);
    assert.doesNotMatch(src, /https?:\/\/(?!www\.w3\.org\/2000\/svg)/, `${file} cite une origine externe`);
    // Aucune injection DOM, aucune évaluation.
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML/, file);
    assert.doesNotMatch(src, /\beval\s*\(|new\s+Function\s*\(/, file);
    // L'aléa arithmétique n'a rien à faire dans cette famille : l'aléa par
    // défaut est cryptographique, et le mode reproductible passe par lib/prng.js.
    assert.doesNotMatch(src, /Math\.random\s*\(/, file);
    assert.doesNotMatch(src, /console\.(log|debug|info)\s*\(/, file);
  }
});

test('chaque module pur est bien pur : aucun accès au DOM', () => {
  for (const id of PURE_LIBS) {
    const src = strip(read(`public/js/lib/${id}.js`));
    assert.doesNotMatch(src, /\bdocument\b|\bwindow\b|localStorage/, `lib/${id}.js touche au DOM`);
  }
});

test('ce qui doit rester secret ne touche jamais le stockage local', () => {
  /* Les rôles secrets et le vote secret sont les deux outils dont la donnée
     centrale est un secret. Un `store()` y est légitime — pour la composition
     du village, la question, les options — mais rien qui porte un rôle
     distribué ou un bulletin ne doit y entrer. */
  for (const [file, forbidden] of [
    ['public/js/tools/secret-roles.js', /s\.(dealt|roles|distribution)\s*=/],
    ['public/js/tools/secret-vote.js', /s\.(vote|ballots|tally)\s*=/],
  ]) {
    const src = strip(read(file));
    assert.doesNotMatch(src, forbidden, `${file} persiste un secret`);
    assert.equal((src.match(/\bstore\(/g) || []).length, 1, `${file} ne doit avoir qu’un seul store()`);
  }
  // Et la bibliothèque des rôles ne connaît pas de source d'aléa à graine.
  assert.doesNotMatch(strip(read('public/js/lib/roles.js')), /prng|seeded/i,
    'un rôle secret tiré d’une graine n’est plus secret');
});

test('le socle de table est là, et chaque outil de la famille le demande', () => {
  const table = read('public/js/lib/table.js');
  for (const symbol of ['keepAwake', 'holdToReveal', 'tone', 'big', 'clockText', 'ticker', 'COLORS']) {
    assert.match(table, new RegExp(`export (function|const) ${symbol}\\b`), `lib/table.js doit exporter ${symbol}`);
  }
  /* Le verrou d'écran est repris au retour d'onglet : sans cela il s'éteint au
     premier message reçu, et l'écran s'éteint avec lui. */
  assert.match(table, /visibilitychange/, 'le wake lock doit être repris sur visibilitychange');

  /* Tout outil de la famille qui reste affiché pendant une partie demande le
     verrou. Le calcul de tarot et la ludothèque aussi : on y reste longtemps. */
  for (const id of TOOL_IDS.filter((x) => x !== 'draw')) {
    assert.match(read(`public/js/tools/${id}.js`), /keepAwake\(root\)/,
      `${id} doit demander le verrou d’écran`);
  }
});

test('les catalogues portent toutes les clés des treize outils', () => {
  for (const id of TOOL_IDS) {
    for (const suffix of ['name', 'desc', 'keywords']) {
      assert.ok(EN[`tool.${id}.${suffix}`], `tool.${id}.${suffix} manque en anglais`);
      assert.ok(FR[`tool.${id}.${suffix}`], `tool.${id}.${suffix} manque en français`);
    }
  }
  for (const prefix of ['td.', 'sp.', 'tc.', 'sr.', 'pw.', 'buz.', 'cd.', 'cs.', 'tm.', 'bg.', 'sv.', 'gp.', 'dice.', 'draw.seed.']) {
    const en = Object.keys(EN).filter((k) => k.startsWith(prefix)).length;
    const fr = Object.keys(FR).filter((k) => k.startsWith(prefix)).length;
    assert.ok(en > 0, `aucune clé ${prefix} en anglais`);
    assert.equal(en, fr, `déséquilibre sur ${prefix}`);
  }
});

test('la feuille de style porte le socle de table, et une page imprimable', () => {
  const css = read('public/css/app.css');
  assert.match(css, /\.bg-big\s*\{/, 'l’affichage géant manque');
  assert.match(css, /@media print/, 'les grilles de bingo doivent s’imprimer proprement');
  /* Les cibles tactiles : rien en dessous de 48 px sur ce qu'on tapote. */
  for (const selector of ['.bg-cell', '.bg-key', '.bg-zone', '.bg-band', '.bg-choice']) {
    const block = new RegExp(`\\${selector}\\b[^{]*\\{[^}]*min-height:\\s*(?:max\\()?(\\d+)px`);
    const m = block.exec(css);
    assert.ok(m, `${selector} doit poser une hauteur minimale`);
    assert.ok(Number(m[1]) >= 48, `${selector} est en dessous de 48 px : ${m[1]}`);
  }
  // `touch-action: none` n'est posé que là où plusieurs doigts comptent.
  assert.match(css, /\.bg-surface\b[^{]*\{[^}]*touch-action:\s*none/);
});
