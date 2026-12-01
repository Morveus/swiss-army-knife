/* Aucun tiret cadratin dans ce qui s'affiche.

   Le tiret cadratin « — » est la signature typographique des textes écrits par
   un modèle de langage ; l'application n'en veut nulle part sous les yeux de
   qui l'utilise. La règle porte sur le texte servi au
   navigateur, pas sur le code : un commentaire de source peut en contenir, il
   ne s'affiche pas.

   D'où l'extracteur ci-dessous, qui ne retient d'un fichier JavaScript que le
   contenu de ses littéraux de chaîne et de gabarit, en sautant commentaires et
   expressions régulières. Les expressions régulières sont sautées parce
   qu'elles *acceptent* parfois un tiret cadratin en entrée, ce qui est
   légitime : on nettoie ce que l'application écrit, on ne refuse pas ce que
   l'utilisateur colle.

   Une ligne portant `em-dash-allow` est exemptée, avec le commentaire qui dit
   pourquoi. On corrige le fichier, jamais la règle. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const EM_DASH = '—';
const ALLOW = 'em-dash-allow';

/** Tous les fichiers texte servis depuis `public/`, chemins relatifs à lui. */
const SOURCES = ['.html', '.js', '.css', '.json', '.webmanifest', '.svg', '.txt'];

function publicSources(dir = '') {
  const base = new URL(`../public/${dir}`, import.meta.url);
  return readdirSync(base, { withFileTypes: true }).flatMap((e) => {
    const rel = dir + e.name;
    /* Les bibliothèques vendorisées ne sont pas de notre plume : la règle
       porte sur ce que l'application écrit. La comparaison se fait sans barre
       oblique finale, `rel` étant construit à partir du nom de l'entrée : avec
       la barre, l'exclusion ne correspondait jamais, et c'est resté invisible
       tant qu'aucune dépendance vendorisée n'a porté le caractère. */
    if (e.isDirectory()) return rel === 'vendor' ? [] : publicSources(`${rel}/`);
    return SOURCES.some((ext) => rel.endsWith(ext)) ? [rel] : [];
  });
}

const read = (p) => readFileSync(new URL(`../public/${p}`, import.meta.url), 'utf8');

/**
 * Le contenu des littéraux de chaîne et de gabarit d'une source JavaScript,
 * sous forme de couples `[ligne, texte]`. Commentaires, expressions
 * régulières et parties calculées des gabarits sont écartés ; les chaînes
 * imbriquées dans un `${…}` sont, elles, bien rendues.
 */
export function jsStrings(src) {
  const out = [];
  let i = 0, line = 1, prev = '';
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') line++; i++; }
      i += 2;
      continue;
    }
    // Une barre oblique qui ne suit pas une valeur ouvre une expression régulière.
    if (c === '/' && !/[\w)\]$]/.test(prev)) {
      i++;
      let inClass = false;
      while (i < src.length) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        else if (src[i] === '/' && !inClass) { i++; break; }
        else if (src[i] === '\n') { line++; break; }
        i++;
      }
      prev = '/';
      continue;
    }
    if (c === '"' || c === "'") {
      const quote = c, start = line;
      let buf = '';
      i++;
      while (i < src.length && src[i] !== quote) {
        if (src[i] === '\\') { buf += src[i] + src[i + 1]; i += 2; continue; }
        if (src[i] === '\n') line++;
        buf += src[i];
        i++;
      }
      i++;
      out.push([start, buf]);
      prev = quote;
      continue;
    }
    if (c === '`') {
      let start = line, buf = '';
      i++;
      while (i < src.length) {
        if (src[i] === '\\') { buf += src[i] + src[i + 1]; i += 2; continue; }
        if (src[i] === '`') { i++; break; }
        if (src[i] === '$' && src[i + 1] === '{') {
          out.push([start, buf]);
          buf = '';
          i += 2;
          const from = i;
          let depth = 1;
          while (i < src.length && depth > 0) {
            const d = src[i];
            if (d === '{') depth++;
            else if (d === '}') depth--;
            else if (d === '\n') line++;
            else if (d === '"' || d === "'" || d === '`') {
              i++;
              while (i < src.length && src[i] !== d) {
                if (src[i] === '\\') i++;
                else if (src[i] === '\n') line++;
                i++;
              }
            }
            if (depth > 0) i++;
          }
          for (const [, nested] of jsStrings(src.slice(from, i))) out.push([line, nested]);
          i++;
          start = line;
          continue;
        }
        if (src[i] === '\n') line++;
        buf += src[i];
        i++;
      }
      out.push([start, buf]);
      prev = '`';
      continue;
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return out;
}

/** Les lignes affichables d'un fichier non JavaScript : tout sauf les commentaires. */
function markupLines(src, file) {
  const stripped = file.endsWith('.css')
    ? src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    : src.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
  return stripped.split('\n').map((text, i) => [i + 1, text]);
}

test(`public/ n'affiche aucun tiret cadratin`, () => {
  const files = publicSources();
  assert.ok(files.length > 30, `arborescence publique inattendue : ${files.length} fichiers`);

  const offenders = [];
  for (const file of files) {
    const src = read(file);
    if (!src.includes(EM_DASH)) continue;
    const lines = src.split('\n');
    const pieces = file.endsWith('.js') ? jsStrings(src) : markupLines(src, file);
    for (const [line, text] of pieces) {
      if (!text.includes(EM_DASH)) continue;
      if ((lines[line - 1] ?? '').includes(ALLOW)) continue;
      offenders.push(`${file}:${line} → ${text.trim().slice(0, 80)}`);
    }
  }
  assert.deepEqual(offenders, [],
    `tirets cadratins à remplacer :\n${offenders.join('\n')}`);
});

test(`l'extracteur ne retient que ce qui s'affiche`, () => {
  const src = [
    "const a = 'vu — ici';",
    '// commentaire — invisible',
    '/* bloc — invisible */',
    'const re = /[-—]/;',
    'const t = `gabarit — ${x + 1} suite`;',
    'const n = `${ "imbriqué — oui" }`;',
    'const q = a / 2; // division, pas une expression régulière',
  ].join('\n');
  const seen = jsStrings(src).filter(([, s]) => s.includes(EM_DASH));
  assert.deepEqual(seen.map(([l]) => l), [1, 5, 6]);
  assert.ok(seen.some(([, s]) => s.includes('imbriqué')), 'les chaînes dans ${} comptent');
});
