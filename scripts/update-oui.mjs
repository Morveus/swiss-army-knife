#!/usr/bin/env node
/* Mise à jour de la base OUI embarquée — un geste manuel, jamais un appel
   réseau de l'application.

   L'application ne contacte personne : la base des préfixes fabricants est
   donc *dans* le dépôt, compressée, sous `public/js/lib/oui-data.js`. Ce
   script est le seul endroit qui parle à l'IEEE, et il ne tourne que lorsque
   quelqu'un le lance, à la main :

     node scripts/update-oui.mjs                     télécharge les trois registres
     node scripts/update-oui.mjs --from <dossier>    relit des CSV déjà téléchargés

   Les trois registres publics de l'IEEE, dans l'ordre du plus large au plus
   fin (le préfixe attribué fait 24, 28 puis 36 bits) :

     MA-L  https://standards-oui.ieee.org/oui/oui.csv
     MA-M  https://standards-oui.ieee.org/oui28/mam.csv
     MA-S  https://standards-oui.ieee.org/oui36/oui36.csv

   Ce qui est écrit : deux modules ES.

     public/js/lib/oui-meta.js   origine, licence, date de version, comptes.
                                 Quelques lignes, lisibles en clair, chargées
                                 avec l'outil : c'est ce qui s'affiche.
     public/js/lib/oui-data.js   les attributions, gzippées puis encodées en
                                 base64. ~740 ko, importées seulement quand
                                 quelqu'un cherche un fabricant, et
                                 décompressées par `DecompressionStream`.

   L'adresse postale des organisations, présente dans les CSV, n'est pas
   reprise : l'outil répond « qui », pas « où », et c'est trois fois le poids. */

import { gzipSync } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const OUT_DATA = join(REPO, 'public/js/lib/oui-data.js');
const OUT_META = join(REPO, 'public/js/lib/oui-meta.js');

const REGISTRIES = [
  { type: 'MA-L', file: 'oui.csv', url: 'https://standards-oui.ieee.org/oui/oui.csv', nibbles: 6 },
  { type: 'MA-M', file: 'mam.csv', url: 'https://standards-oui.ieee.org/oui28/mam.csv', nibbles: 7 },
  { type: 'MA-S', file: 'oui36.csv', url: 'https://standards-oui.ieee.org/oui36/oui36.csv', nibbles: 9 },
];

/* Origine et licence sont écrites ici en identifiants stables : l'interface
   les affiche dans la langue de l'utilisateur (clés `mac.dbSource`,
   `mac.dbLicense`), et ces champs restent lisibles dans le dépôt. */
const SOURCE = 'IEEE Registration Authority — public MA-L, MA-M and MA-S registries (standards-oui.ieee.org)';
const LICENSE = 'IEEE public registries — factual assignment records, freely redistributable';

/** Lecteur CSV minimal (RFC 4180) : guillemets, doublage, retours chariot. */
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** Une paire [HEX, Nom] par attribution. */
export function packRegistry(csv, { type, nibbles }) {
  const rows = parseCsv(csv);
  const head = rows.shift();
  if (!head || head[0] !== 'Registry') throw new Error(`en-tête inattendu pour ${type} : ${head?.[0]}`);
  const lines = [];
  for (const row of rows) {
    const [registry, assignment, organization] = row;
    if (!assignment) continue;
    if (registry !== type) throw new Error(`registre inattendu dans ${type} : ${registry}`);
    const hex = assignment.trim().toUpperCase();
    if (hex.length !== nibbles || !/^[0-9A-F]+$/.test(hex)) throw new Error(`attribution illisible : ${assignment}`);
    const name = String(organization || '').replace(/\s+/g, ' ').trim();
    // `|` et retour à la ligne sont les deux séparateurs du format : un nom
    // qui en contiendrait casserait la relecture, on les neutralise ici.
    lines.push([hex, name.replace(/[|\n\r]/g, ' ') || 'Private']);
  }
  return lines;
}

/**
 * Un préfixe, un nom — même quand le registre en donne plusieurs.
 * Ce n'est pas théorique : `080030` porte trois organisations depuis les
 * années 1980, et `0001C8` deux. Les écraser l'une avec l'autre choisirait au
 * hasard ; on les garde côte à côte, l'outil affichera les deux.
 */
export function dedupe(pairs) {
  const out = new Map();
  let merged = 0;
  for (const [hex, name] of pairs) {
    const seen = out.get(hex);
    if (seen === undefined) { out.set(hex, name); continue; }
    merged++;
    if (!seen.split(' / ').includes(name)) out.set(hex, `${seen} / ${name}`);
  }
  return { entries: out, merged };
}

async function grab(reg, fromDir) {
  if (fromDir) return readFileSync(join(fromDir, reg.file), 'utf8');
  process.stderr.write(`↓ ${reg.url}\n`);
  const res = await fetch(reg.url);
  if (!res.ok) throw new Error(`${reg.url} → HTTP ${res.status}`);
  return res.text();
}

const GENERATED = `/* FICHIER GÉNÉRÉ par \`node scripts/update-oui.mjs\` — ne pas modifier à la
   main. L'application ne contacte jamais le réseau : ce fichier *est* la base.`;

/** Métadonnée : quelques lignes, chargées avec l'outil, affichées telles quelles. */
export function renderMeta(meta) {
  return `${GENERATED}
   Ce qu'il porte : d'où viennent les données, sous quelle licence, et de quand
   elles datent. Les attributions elles-mêmes sont à côté, dans oui-data.js. */

export const OUI_META = ${JSON.stringify(meta, null, 2)};

export default OUI_META;
`;
}

/** Les attributions : gzip, base64, découpé en lignes pour rester lisible. */
export function renderData({ meta, gzip }) {
  const b64 = gzip.toString('base64');
  const chunks = (b64.match(/.{1,120}/g) || []).map((c) => `  '${c}',`).join('\n');
  return `${GENERATED}

   ${b64.length} caractères pour ${meta.entries} préfixes (${gzip.length} octets compressés),
   décompressés à la demande par oui.js — importer ce module est ce qui coûte,
   et rien ne l'importe avant qu'on cherche un fabricant.

   Une ligne par attribution, triée : \`HEX|Organisation\`. */

export const OUI_GZIP_BASE64 = [
${chunks}
].join('');

export default OUI_GZIP_BASE64;
`;
}

async function main() {
  const args = process.argv.slice(2);
  const i = args.indexOf('--from');
  const fromDir = i >= 0 ? args[i + 1] : null;

  const lines = [];
  const counts = {};
  let merged = 0;
  for (const reg of REGISTRIES) {
    const packed = dedupe(packRegistry(await grab(reg, fromDir), reg));
    counts[reg.type] = packed.entries.size;
    merged += packed.merged;
    for (const [hex, name] of packed.entries) lines.push(`${hex}|${name}`);
  }
  // Le tri rapproche les préfixes voisins, souvent attribués à la même
  // organisation : le gzip y gagne franchement.
  lines.sort();
  if (merged) process.stderr.write(`  ${merged} attribution(s) en double, fusionnée(s)\n`);

  const gzip = gzipSync(Buffer.from(lines.join('\n'), 'utf8'), { level: 9 });
  const meta = {
    source: SOURCE,
    license: LICENSE,
    // Date de la récupération : l'IEEE ne versionne pas ses registres.
    version: new Date().toISOString().slice(0, 10),
    entries: lines.length,
    counts,
  };
  writeFileSync(OUT_META, renderMeta(meta), 'utf8');
  writeFileSync(OUT_DATA, renderData({ meta, gzip }), 'utf8');
  process.stderr.write(`✓ ${OUT_META}\n✓ ${OUT_DATA}\n  ${meta.entries} préfixes, ${gzip.length} octets compressés\n`);
}

if (process.argv[1] && process.argv[1].endsWith('update-oui.mjs')) {
  main().catch((e) => { process.stderr.write(`✗ ${e.message}\n`); process.exit(1); });
}
