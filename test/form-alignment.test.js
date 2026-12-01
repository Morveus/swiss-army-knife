/* Alignement vertical des champs mis côte à côte.

   Un champ est une colonne « étiquette, indication, contrôle ». Deux champs
   voisins n'ont donc pas la même hauteur dès que l'un porte une indication et
   pas l'autre : centrer la ligne décalait alors les contrôles les uns par
   rapport aux autres, et le défaut se voyait dans une bonne partie des
   outils. La réponse est dans `app.css` et nulle part ailleurs — aucun outil
   n'a à s'en occuper.

   Ces tests gèlent les deux moitiés de cette réponse : les règles de mise en
   page, et l'invariant de balisage dont elles dépendent — le contrôle est le
   dernier enfant du champ. Un test rouge ici veut dire que l'alignement est
   reparti de travers ; c'est le fichier fautif qu'il faut corriger. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../public/${p}`, import.meta.url), 'utf8');

const CSS = read('css/app.css');
const UI = read('js/ui.js');

/** Le corps d'une règle CSS dont le sélecteur contient `needle`. */
function rule(needle) {
  const re = new RegExp(`(^|\\})([^{}]*${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^{}]*)\\{([^}]*)\\}`, 'm');
  const m = re.exec(CSS);
  assert.ok(m, `aucune règle ne vise « ${needle} »`);
  return { selector: m[2].trim(), body: m[3] };
}

test('un champ s’étire sur la hauteur de sa ligne, dans une ligne comme dans une grille', () => {
  const { selector, body } = rule('.row > label.field');
  assert.match(body, /align-self:\s*stretch/, 'le champ ne s’étire pas : les contrôles se décaleront');
  for (const container of ['.grid2', '.grid3']) {
    assert.ok(selector.includes(`${container} > label.field`),
      `les champs de ${container} sont laissés de côté`);
  }
});

test('le contrôle est poussé en bas du champ, l’étiquette reste en haut', () => {
  const { body } = rule('label.field > :last-child');
  assert.match(body, /margin-top:\s*auto/,
    'sans marge automatique, le contrôle reste collé sous l’étiquette et rien ne s’aligne');
});

test('l’enveloppe qui ne porte qu’un champ s’étire elle aussi', () => {
  // Plusieurs outils enveloppent le champ dans une boîte qui porte sa largeur
  // (`flex: 1`) : c'est l'enveloppe qui est l'élément de la ligne, et c'est
  // donc elle qu'il faut étirer, sans quoi le champ ne reçoit aucune hauteur.
  const { selector, body } = rule(':has(> label.field:only-child)');
  assert.match(body, /align-self:\s*stretch/, 'l’enveloppe ne s’étire pas');
  assert.match(body, /display:\s*grid/,
    'sans grille, le champ n’occupe pas la hauteur reçue par son enveloppe');
  for (const container of ['.row', '.grid2', '.grid3']) {
    assert.ok(selector.includes(`${container} > :has(> label.field:only-child)`),
      `les enveloppes de ${container} sont laissées de côté`);
  }
});

test('une ligne qui contient un champ pose ses boutons sur la ligne de base des contrôles', () => {
  const { body } = rule('.row:has(> label.field)');
  assert.match(body, /align-items:\s*end/,
    'un bouton voisin d’un champ flotterait au milieu de l’étiquette');
});

test('une ligne sans champ garde son centrage', () => {
  // C'est le bon réglage pour une barre de boutons ou une suite de puces :
  // la correction ne doit pas déborder dessus.
  const m = /^\.row \{([^}]*)\}/m.exec(CSS);
  assert.ok(m, 'la règle `.row` est introuvable');
  assert.match(m[1], /align-items:\s*center/, '.row a perdu son centrage par défaut');
});

/* ------------------------- L'invariant de balisage ------------------------ */

test('field() place le contrôle en dernier', () => {
  // La règle `label.field > :last-child` vise le contrôle : si `field()`
  // rangeait l'indication après lui, c'est elle qui serait poussée en bas.
  const m = /export function field\([^)]*\)\s*\{\s*return ([^;]+);/.exec(UI);
  assert.ok(m, 'field() est introuvable ou n’a plus la même forme');
  const body = m[1];
  const hint = body.indexOf('hint ?');
  const control = body.lastIndexOf('control');
  assert.ok(hint > 0 && control > hint, 'l’indication doit précéder le contrôle, pas le suivre');
});

/** Les arguments de premier niveau d'un appel commençant à `start`. */
function callArgs(src, start) {
  let depth = 0; let quote = null; let arg = ''; const args = [];
  for (let i = start; i < src.length; i += 1) {
    const c = src[i];
    if (quote) {
      if (c === '\\') { arg += c + src[i + 1]; i += 1; continue; }
      if (c === quote) quote = null;
      arg += c;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; arg += c; continue; }
    if ('([{'.includes(c)) {
      depth += 1;
      if (depth === 1) continue;   // la parenthèse ouvrante de l'appel
    }
    if (')]}'.includes(c)) {
      depth -= 1;
      if (depth === 0) { args.push(arg); return args; }
    }
    if (c === ',' && depth === 1) { args.push(arg); arg = ''; continue; }
    arg += c;
  }
  return null;
}

test('les champs écrits à la main placent eux aussi le contrôle en dernier', () => {
  const dirs = ['js', 'js/tools'];
  let seen = 0;
  for (const dir of dirs) {
    for (const name of readdirSync(new URL(`../public/${dir}`, import.meta.url))) {
      if (!name.endsWith('.js')) continue;
      const src = read(`${dir}/${name}`);
      const marker = "h('label.field'";
      for (let i = src.indexOf(marker); i !== -1; i = src.indexOf(marker, i + 1)) {
        const args = callArgs(src, i + marker.length - "'label.field'".length - 2);
        if (!args) continue;
        const last = args[args.length - 1].trim();
        seen += 1;
        assert.ok(last, `${dir}/${name} : un label.field sans contrôle`);
        assert.ok(!/^h\('span\.hint'/.test(last),
          `${dir}/${name} : l’indication est le dernier enfant, elle serait poussée en bas`);
        assert.ok(!/^t\(|^['"`]/.test(last),
          `${dir}/${name} : le dernier enfant est un texte, pas un contrôle`);
      }
    }
  }
  assert.ok(seen >= 10, `trop peu de label.field relus (${seen}) : le balayage ne trouve plus rien`);
});
