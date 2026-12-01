#!/usr/bin/env node
/* Mise à jour de la base emoji embarquée — un geste manuel, jamais un appel
   réseau de l'application.

   L'application ne contacte personne : le catalogue des emojis est donc *dans*
   le dépôt, sous `public/js/lib/emoji-data.js`. Ce script est le seul endroit
   qui parle à Unicode et à CLDR, et il ne tourne que lorsque quelqu'un le
   lance, à la main :

     node scripts/update-emoji.mjs                    télécharge les sources
     node scripts/update-emoji.mjs --from <dossier>   relit des fichiers déjà là

   Les sources, toutes publiques :

     emoji-test.txt   https://unicode.org/Public/emoji/latest/emoji-test.txt
                      la liste normative, ses groupes, ses sous-groupes et son
                      ordre d'affichage. C'est elle qui dit quelles séquences
                      existent, teints compris.
     CLDR annotations https://github.com/unicode-org/cldr
                      `common/annotations/<langue>.xml` et
                      `common/annotationsDerived/<langue>.xml` : le nom court
                      (`type="tts"`) et les mots-clés, en français comme en
                      anglais.

   Ce qui est écrit : deux modules ES.

     public/js/lib/emoji-meta.js   origine, licence, versions, comptes.
                                   Quelques lignes, lisibles en clair,
                                   chargées avec l'outil : c'est ce qui
                                   s'affiche.
     public/js/lib/emoji-data.js   le catalogue lui-même, un document JSON
                                   gzippé puis encodé en base64. Il n'est
                                   importé qu'à l'ouverture de l'outil, et
                                   décompressé par `DecompressionStream`.

   Le JSON reste du JSON : `emoji.js` le relit avec `JSON.parse`, sans
   `eval` ni construction d'objet par clé venue des données. */

import { gzipSync } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const OUT_DATA = join(REPO, 'public/js/lib/emoji-data.js');
const OUT_META = join(REPO, 'public/js/lib/emoji-meta.js');

/* Les deux langues de l'interface, et rien d'autre : une troisième doublerait
   le poids du catalogue pour personne. */
export const LANGS = ['en', 'fr'];

const SOURCES = [
  { file: 'emoji-test.txt', url: 'https://unicode.org/Public/emoji/latest/emoji-test.txt' },
  ...LANGS.flatMap((lang) => [
    { file: `annotations-${lang}.xml`, url: `https://raw.githubusercontent.com/unicode-org/cldr/main/common/annotations/${lang}.xml` },
    { file: `derived-${lang}.xml`, url: `https://raw.githubusercontent.com/unicode-org/cldr/main/common/annotationsDerived/${lang}.xml` },
  ]),
];

const SOURCE = 'Unicode emoji-test.txt (UTS #51) and CLDR emoji annotations (unicode-org/cldr)';
const LICENSE = 'Unicode License v3 (SPDX: Unicode-3.0) — © Unicode, Inc.';

/* Les cinq modificateurs de teint, dans l'ordre de l'échelle de Fitzpatrick
   retenue par Unicode. L'index dans ce tableau *est* l'identifiant du teint
   dans les données ; l'interface les nomme dans sa propre langue. */
export const TONES = [0x1F3FB, 0x1F3FC, 0x1F3FD, 0x1F3FE, 0x1F3FF];

/* Le groupe « Component » ne contient que des morceaux (teints, couleurs de
   cheveux) qui n'ont pas de sens seuls : on ne le propose pas. */
const SKIP_GROUPS = new Set(['Component']);

/** « Smileys & Emotion » → « smileys-emotion » : un identifiant stable, que
    les catalogues i18n traduisent (`emoji.group.<id>`). */
export const groupId = (name) => String(name)
  .toLowerCase().replace(/&/g, ' ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** U+FE0F ne distingue rien pour une recherche, et CLDR l'a retiré de ses
    clés : on normalise des deux côtés plutôt que d'espérer. */
export const annotationKey = (seq) => seq.replace(/️/g, '');

/**
 * Relit `emoji-test.txt`. Une ligne utile ressemble à :
 *
 *   1F600 ; fully-qualified  # 😀 E1.0 grinning face
 *
 * Seules les séquences `fully-qualified` sont retenues : ce sont celles qu'un
 * clavier doit produire. Les variantes `minimally-qualified` et
 * `unqualified` sont les mêmes emojis privés de leur U+FE0F.
 */
export function parseEmojiTest(text) {
  const out = [];
  let group = '', subgroup = '', version = '', date = '';
  for (const line of String(text ?? '').split('\n')) {
    if (line.startsWith('#')) {
      const g = /^#\s*group:\s*(.+?)\s*$/.exec(line);
      if (g) { group = g[1]; continue; }
      const s = /^#\s*subgroup:\s*(.+?)\s*$/.exec(line);
      if (s) { subgroup = s[1]; continue; }
      const v = /^#\s*Version:\s*(.+?)\s*$/.exec(line);
      if (v) { version = v[1]; continue; }
      const d = /^#\s*Date:\s*(\d{4}-\d{2}-\d{2})/.exec(line);
      if (d) { date = d[1]; }
      continue;
    }
    const m = /^([0-9A-F ]+);\s*([a-z-]+)\s*#\s*\S+\s+E(\S+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    if (m[2] !== 'fully-qualified') continue;
    if (SKIP_GROUPS.has(group)) continue;
    const points = m[1].trim().split(/\s+/).map((h) => parseInt(h, 16));
    if (points.some((p) => !Number.isInteger(p))) throw new Error(`point de code illisible : ${line}`);
    out.push({
      seq: String.fromCodePoint(...points),
      points,
      group,
      subgroup,
      since: m[3],
      name: m[4],
    });
  }
  if (!out.length) throw new Error('emoji-test.txt : aucune séquence lue');
  return { entries: out, version, date };
}

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Déséchappement XML minimal : c'est tout ce que CLDR utilise. */
export function unescapeXml(s) {
  return String(s ?? '').replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-z]+));/g, (all, hex, dec, name) => {
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    if (dec) return String.fromCodePoint(Number(dec));
    return Object.prototype.hasOwnProperty.call(XML_ENTITIES, name) ? XML_ENTITIES[name] : all;
  });
}

/**
 * Relit un fichier d'annotations CLDR. Deux formes par emoji :
 *
 *   <annotation cp="😀">visage | rire | sourire</annotation>
 *   <annotation cp="😀" type="tts">visage rieur</annotation>
 *
 * Le résultat est une `Map` : rien n'est construit par clé sur un objet, donc
 * ni `__proto__` ni `constructor` venus du fichier ne touchent
 * `Object.prototype`.
 */
export function parseAnnotations(xml, into = new Map()) {
  const re = /<annotation\s+cp="([^"]*)"(\s+type="tts")?\s*>([^<]*)<\/annotation>/g;
  for (const m of String(xml ?? '').matchAll(re)) {
    const cp = annotationKey(unescapeXml(m[1]));
    if (!cp) continue;
    const value = unescapeXml(m[3]).trim();
    if (!value) continue;
    const rec = into.get(cp) || { name: '', keywords: [] };
    if (m[2]) rec.name = value;
    else rec.keywords = value.split('|').map((k) => k.trim()).filter(Boolean);
    into.set(cp, rec);
  }
  return into;
}

/** Les modificateurs de teint d'une séquence, dans l'ordre. */
const tonesOf = (points) => points.filter((p) => TONES.includes(p));
/** La même séquence, teints retirés : deux variantes partagent ce squelette. */
const skeleton = (points) => String.fromCodePoint(...points.filter((p) => !TONES.includes(p)));

/**
 * Sépare les emojis de base de leurs variantes de teint, et rattache à chaque
 * base les cinq variantes *uniformes* (tous les personnages du même teint).
 * Les séquences bicolores — deux personnes de teints différents — existent
 * dans Unicode mais demanderaient une interface à deux sélecteurs pour un
 * usage marginal : elles ne sont pas reprises.
 */
export function splitTones(entries) {
  const variants = new Map();
  for (const e of entries) {
    const tones = tonesOf(e.points);
    if (!tones.length) continue;
    if (!tones.every((p) => p === tones[0])) continue;      // séquence bicolore
    const key = skeleton(e.points);
    const byTone = variants.get(key) || new Map();
    byTone.set(TONES.indexOf(tones[0]), e.seq);
    variants.set(key, byTone);
  }
  const bases = entries.filter((e) => !tonesOf(e.points).length);
  return { bases, variants };
}

async function grab(src, fromDir) {
  if (fromDir) return readFileSync(join(fromDir, src.file), 'utf8');
  process.stderr.write(`↓ ${src.url}\n`);
  const res = await fetch(src.url);
  if (!res.ok) throw new Error(`${src.url} → HTTP ${res.status}`);
  return res.text();
}

/**
 * Assemble le document JSON servi à l'outil.
 *
 * `groups` porte les identifiants, dans l'ordre d'Unicode ; `emojis` porte une
 * entrée par emoji de base, chacune avec son caractère, son groupe, ses noms
 * et mots-clés par langue, et, s'il en a, ses cinq variantes de teint.
 */
export function buildCatalog({ entries, annotations }) {
  const { bases, variants } = splitTones(entries);
  const groups = [];
  const groupIndex = new Map();
  const emojis = [];
  let missing = 0;

  for (const e of bases) {
    if (!groupIndex.has(e.group)) {
      groupIndex.set(e.group, groups.length);
      groups.push({ id: groupId(e.group), en: e.group });
    }
    const key = annotationKey(e.seq);
    const names = {};
    const keywords = {};
    for (const lang of LANGS) {
      const rec = annotations[lang].get(key);
      // Sans annotation CLDR — un emoji trop récent pour la version en cours —
      // le nom anglais d'emoji-test.txt fait office de repli, dans les deux
      // langues : mieux vaut un nom anglais qu'une case vide.
      if (!rec?.name && lang === 'fr') missing++;
      names[lang] = rec?.name || e.name;
      keywords[lang] = (rec?.keywords || []).join('|');
    }
    const tones = variants.get(key);
    const row = {
      c: e.seq,
      g: groupIndex.get(e.group),
      s: e.subgroup,
      v: e.since,
      n: names,
      k: keywords,
    };
    if (tones && tones.size === TONES.length) {
      row.t = TONES.map((_, i) => tones.get(i));
    }
    emojis.push(row);
  }
  return { groups, emojis, missing };
}

const GENERATED = `/* FICHIER GÉNÉRÉ par \`node scripts/update-emoji.mjs\` — ne pas modifier à la
   main. L'application ne contacte jamais le réseau : ce fichier *est* la base.`;

export function renderMeta(meta) {
  return `${GENERATED}
   Ce qu'il porte : d'où viennent les données, sous quelle licence, et de
   quelles versions. Le catalogue lui-même est à côté, dans emoji-data.js. */

export const EMOJI_META = ${JSON.stringify(meta, null, 2)};

export default EMOJI_META;
`;
}

export function renderData({ meta, gzip }) {
  const b64 = gzip.toString('base64');
  const chunks = (b64.match(/.{1,120}/g) || []).map((c) => `  '${c}',`).join('\n');
  return `${GENERATED}

   ${b64.length} caractères pour ${meta.entries} emojis (${gzip.length} octets
   compressés). Une fois décompressé, c'est un document JSON, relu par
   \`JSON.parse\` dans emoji.js — importer ce module est ce qui coûte, et rien
   ne l'importe avant l'ouverture de l'outil. */

export const EMOJI_GZIP_BASE64 = [
${chunks}
].join('');

export default EMOJI_GZIP_BASE64;
`;
}

async function main() {
  const args = process.argv.slice(2);
  const i = args.indexOf('--from');
  const fromDir = i >= 0 ? args[i + 1] : null;

  const texts = new Map();
  for (const src of SOURCES) texts.set(src.file, await grab(src, fromDir));

  const { entries, version, date } = parseEmojiTest(texts.get('emoji-test.txt'));
  const annotations = {};
  for (const lang of LANGS) {
    annotations[lang] = parseAnnotations(texts.get(`annotations-${lang}.xml`));
    parseAnnotations(texts.get(`derived-${lang}.xml`), annotations[lang]);
  }

  const { groups, emojis, missing } = buildCatalog({ entries, annotations });
  if (missing) process.stderr.write(`  ${missing} emoji(s) sans nom français : repli sur l'anglais\n`);

  const meta = {
    source: SOURCE,
    license: LICENSE,
    emojiVersion: version,
    emojiDate: date,
    // CLDR ne versionne pas ses fichiers d'annotations dans le fichier
    // lui-même : on note la date de récupération.
    cldrFetched: new Date().toISOString().slice(0, 10),
    entries: emojis.length,
    groups: groups.length,
    tones: emojis.filter((e) => e.t).length,
  };

  const json = JSON.stringify({ groups, emojis });
  const gzip = gzipSync(Buffer.from(json, 'utf8'), { level: 9 });
  writeFileSync(OUT_META, renderMeta(meta), 'utf8');
  writeFileSync(OUT_DATA, renderData({ meta, gzip }), 'utf8');
  process.stderr.write(`✓ ${OUT_META}\n✓ ${OUT_DATA}\n  ${meta.entries} emojis, ${json.length} octets de JSON, ${gzip.length} compressés\n`);
}

if (process.argv[1] && process.argv[1].endsWith('update-emoji.mjs')) {
  main().catch((e) => { process.stderr.write(`✗ ${e.message}\n`); process.exit(1); });
}
