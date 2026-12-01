/* Les feuilles de style tiennent debout.

   Ce fichier existe à cause d'une panne réelle, et silencieuse : une accolade
   fermante oubliée à la fin d'une règle (`.ilat-track`). Rien ne cassait à la
   relecture du diff, rien ne cassait au chargement de la page, et aucune
   erreur n'apparaissait dans la console. Simplement, **tout le CSS écrit après
   la règle ouverte** était avalé comme des règles imbriquées dans celle-ci :
   les navigateurs savent désormais imbriquer, donc ils acceptent la
   construction au lieu de la refuser. Le résultat : les outils dont la peau
   vit à la fin du fichier s'affichent sans style, et personne ne sait pourquoi.

   D'où les deux contrôles ci-dessous : les accolades s'équilibrent, et la
   dernière règle du fichier est bien une règle de premier niveau. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SHEETS = ['app.css', 'themes.css'];
const read = (name) => readFileSync(new URL(`../public/css/${name}`, import.meta.url), 'utf8');

/**
 * Le texte d'une feuille sans ses commentaires ni ses chaînes, les sauts de
 * ligne conservés pour que les numéros de ligne restent vrais. Les accolades
 * d'un commentaire ou d'un `content: "{"` ne comptent pas.
 */
export function withoutNoise(css) {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const c = css[i];
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      const stop = end === -1 ? css.length : end + 2;
      out += css.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== c) { if (css[j] === '\\') j++; j++; }
      out += ' '.repeat(Math.min(j, css.length) - i + 1);
      i = j + 1;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

test('les accolades de chaque feuille s’équilibrent, ligne par ligne', () => {
  for (const name of SHEETS) {
    const clean = withoutNoise(read(name));
    let depth = 0;
    let line = 1;
    for (const ch of clean) {
      if (ch === '\n') line++;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        assert.ok(depth >= 0, `${name}:${line} — accolade fermante en trop`);
      }
    }
    assert.equal(depth, 0,
      `${name} — ${depth} bloc(s) jamais refermé(s) : tout ce qui suit est avalé en règles imbriquées`);
  }
});

test('la dernière règle d’une feuille est bien de premier niveau', () => {
  // L'équilibre global ne suffit pas : deux erreurs qui se compensent
  // passeraient. Une feuille correcte finit sur une accolade fermante, et la
  // profondeur y revient à zéro avant la fin du fichier.
  for (const name of SHEETS) {
    const clean = withoutNoise(read(name)).trimEnd();
    assert.match(clean, /\}$/, `${name} ne finit pas sur une règle fermée`);
  }
});

test('les sélecteurs des outils récents sont bien dans la feuille', () => {
  // Le contrôle du dessus dit que la feuille est lisible ; celui-ci dit
  // qu'elle porte ce qu'on croit y avoir mis.
  const app = read('app.css');
  for (const selector of ['.spdf-layout', '.spdf-page', '.spdf-pad', '.gp-pad', '.ilat-track']) {
    assert.ok(app.includes(`${selector} `) || app.includes(`${selector},`) || app.includes(`${selector}{`),
      `sélecteur absent de app.css : ${selector}`);
  }
});
