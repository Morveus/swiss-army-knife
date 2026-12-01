/**
 * Catalogue d'emojis : chercher par nom, choisir un teint, obtenir les
 * écritures d'un caractère.
 *
 * Les données sont dans le dépôt (`emoji-data.js`, généré par
 * `scripts/update-emoji.mjs`) : un document JSON gzippé puis encodé en base64.
 * L'application ne contacte personne — ouvrir l'outil ne télécharge rien de
 * tiers, et la mise à jour du catalogue est un geste manuel, documenté dans le
 * script. Aucune image non plus : ce qui s'affiche est la police du système.
 *
 * Le module de données (~125 ko) n'est importé qu'au premier besoin réel ; sa
 * métadonnée, elle, tient en quelques lignes (`emoji-meta.js`) et est là dès
 * l'ouverture : origine, licence et versions s'affichent sans rien
 * décompresser.
 *
 * Tout ce qui est ici est pur et testé (`test/emoji.test.js`) : pas de DOM,
 * pas d'état global autre que le cache de chargement.
 */

import { EMOJI_META } from './emoji-meta.js';

export { EMOJI_META };

/** Les cinq teints d'Unicode, dans l'ordre de l'échelle de Fitzpatrick.
    L'index dans ce tableau est l'identifiant retenu par `emoji-data.js` ;
    l'interface les nomme dans sa langue (`emoji.tone.<id>`). */
export const TONE_IDS = ['light', 'mediumLight', 'medium', 'mediumDark', 'dark'];

/** Bornes de relecture. Le catalogue est le nôtre, mais un parseur sans borne
    est un parseur qu'on finira par nourrir avec autre chose : un fichier
    remplacé, un cache corrompu, un `localStorage` bricolé. */
export const MAX_EMOJIS = 20000;
export const MAX_GROUPS = 64;
export const MAX_TEXT = 400;
export const MAX_CODEPOINTS = 64;

/** Combien d'emojis récemment copiés sont gardés sur l'appareil. */
export const MAX_RECENT = 36;

/* Les clés qui empoisonnent `Object.prototype` si on les recopie. Rien ici ne
   construit d'objet par clé venue des données — tout passe par des `Map` et
   des champs nommés — mais la liste sert aux gardes explicites. */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const isString = (v) => typeof v === 'string';

/** Minuscules, sans accents ni diacritiques : « CŒUR » et « coeur » ne se
    cherchent pas différemment. La plage U+0300–U+036F couvre les marques
    combinantes que `NFD` fait apparaître. */
export function fold(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019]/g, "'")
    .toLowerCase()
    // Les ligatures n'ont pas de décomposition canonique : sans ces deux
    // lignes, « coeur » ne trouverait jamais « cœur rouge ».
    .replace(/\u0153/g, 'oe')
    .replace(/\u00e6/g, 'ae');
}

/**
 * Relit le document JSON du catalogue et en fait une base interrogeable.
 * Ce qui est illisible est compté et ignoré, jamais fatal : un catalogue
 * partiellement abîmé vaut mieux qu'un outil qui refuse de s'ouvrir.
 */
export function parseCatalog(json) {
  const doc = typeof json === 'string' ? JSON.parse(json) : json;
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('catalogue illisible');

  const rawGroups = Array.isArray(doc.groups) ? doc.groups.slice(0, MAX_GROUPS) : [];
  const groups = [];
  for (const g of rawGroups) {
    const id = g && isString(g.id) ? g.id.slice(0, 64) : '';
    // Un identifiant de groupe sert de suffixe de clé i18n et d'état persisté :
    // on n'accepte que le vocabulaire qui l'a produit.
    if (!/^[a-z0-9-]+$/.test(id) || UNSAFE_KEYS.has(id)) continue;
    groups.push({ id, en: isString(g.en) ? g.en.slice(0, MAX_TEXT) : id });
  }

  const rawEmojis = Array.isArray(doc.emojis) ? doc.emojis.slice(0, MAX_EMOJIS) : [];
  const emojis = [];
  const byChar = new Map();
  let skipped = 0;
  for (const e of rawEmojis) {
    if (!e || typeof e !== 'object' || !isString(e.c) || !e.c || e.c.length > MAX_CODEPOINTS) { skipped++; continue; }
    const group = Number.isInteger(e.g) && e.g >= 0 && e.g < groups.length ? e.g : -1;
    if (group < 0) { skipped++; continue; }
    const names = { en: '', fr: '' };
    const keywords = { en: [], fr: [] };
    for (const lang of ['en', 'fr']) {
      names[lang] = isString(e.n?.[lang]) ? e.n[lang].slice(0, MAX_TEXT) : '';
      keywords[lang] = isString(e.k?.[lang])
        ? e.k[lang].slice(0, MAX_TEXT * 4).split('|').map((k) => k.trim()).filter(Boolean).slice(0, 32)
        : [];
    }
    if (!names.en && !names.fr) { skipped++; continue; }
    if (!names.fr) names.fr = names.en;
    if (!names.en) names.en = names.fr;

    const tones = Array.isArray(e.t) && e.t.length === TONE_IDS.length
      && e.t.every((v) => isString(v) && v && v.length <= MAX_CODEPOINTS)
      ? e.t.slice()
      : null;

    const entry = {
      char: e.c,
      group: groups[group].id,
      subgroup: isString(e.s) ? e.s.slice(0, 64) : '',
      since: isString(e.v) ? e.v.slice(0, 16) : '',
      names,
      keywords,
      tones,
      // Rangé une fois pour toutes : la recherche parcourt 1900 entrées à
      // chaque frappe, elle n'a pas à replier les accents à chaque fois.
      haystack: fold([names.en, names.fr, ...keywords.en, ...keywords.fr].join(' ')),
      foldedNames: [fold(names.en), fold(names.fr)],
      foldedKeywords: [...keywords.en, ...keywords.fr].map(fold),
    };
    if (byChar.has(entry.char)) { skipped++; continue; }
    byChar.set(entry.char, entry);
    emojis.push(entry);
  }

  return { groups, emojis, byChar, skipped, truncated: rawEmojis.length >= MAX_EMOJIS };
}

/**
 * Recherche par nom et mots-clés, dans les deux langues à la fois : quelqu'un
 * qui lit l'interface en anglais peut chercher « pouce », et l'inverse.
 * Les termes sont conjonctifs — « chat noir » ne rend que ce qui porte les
 * deux — et le classement privilégie le nom sur le mot-clé.
 */
export function searchEmojis(db, { query = '', group = '', limit = 300 } = {}) {
  if (!db || !Array.isArray(db.emojis)) return [];
  const max = Math.min(2000, Math.max(1, limit | 0));
  const inGroup = group ? db.emojis.filter((e) => e.group === group) : db.emojis;

  const q = fold(query).trim();
  if (!q) return inGroup.slice(0, max);

  // Un emoji collé dans le champ se cherche lui-même : c'est le geste de
  // « qu'est-ce que ce caractère ? ».
  const literal = String(query).trim();
  const direct = db.byChar.get(literal);

  const terms = q.split(/\s+/).filter(Boolean).slice(0, 8);
  const scored = [];
  for (const e of inGroup) {
    let sum = 0;
    let ok = true;
    for (const term of terms) {
      if (e.foldedNames.includes(term)) sum += 100;
      else if (e.foldedNames.some((n) => n.startsWith(term))) sum += 40;
      else if (e.foldedKeywords.includes(term)) sum += 20;
      else if (e.foldedNames.some((n) => n.includes(term))) sum += 10;
      else if (e.foldedKeywords.some((k) => k.startsWith(term))) sum += 6;
      else if (e.haystack.includes(term)) sum += 2;
      else { ok = false; break; }
    }
    if (!ok) continue;
    // Un nom court qui contient le terme est plus proche de ce qu'on cherche
    // qu'un nom long : « chat » avant « chat qui fait la grimace ».
    scored.push({ e, s: sum * 1000 - e.foldedNames[0].length });
  }
  scored.sort((a, b) => b.s - a.s);
  const out = scored.slice(0, max).map((x) => x.e);
  if (direct && !out.includes(direct)) out.unshift(direct);
  return out.slice(0, max);
}

/** Le caractère d'un emoji au teint demandé, ou le caractère nu si l'emoji
    n'a pas de teint (ou si l'index n'en désigne aucun). */
export function withTone(entry, tone) {
  if (!entry || !isString(entry.char)) return '';
  const i = Number.isInteger(tone) ? tone : -1;
  if (!entry.tones || i < 0 || i >= entry.tones.length) return entry.char;
  return entry.tones[i] || entry.char;
}

/** Les points de code d'une chaîne, bornés : une entrée hostile ne fait pas
    boucler l'onglet. */
export function codePoints(text) {
  const out = [];
  for (const ch of String(text ?? '')) {
    if (out.length >= MAX_CODEPOINTS) break;
    out.push(ch.codePointAt(0));
  }
  return out;
}

const hex = (n) => n.toString(16).toUpperCase().padStart(4, '0');

/**
 * Les écritures d'un emoji, dans les formats qu'on recopie vraiment.
 *
 * La séquence CSS mérite un mot : un échappement hexadécimal CSS s'arrête au
 * premier caractère non hexadécimal, donc `\1F469\200D` serait relu comme un
 * seul point de code. Les échappements sont séparés par une espace, que CSS
 * consomme — c'est la forme sûre, et celle que produisent les générateurs.
 */
export function representations(text) {
  const points = codePoints(text);
  return {
    char: String(text ?? ''),
    codePoints: points.map((p) => `U+${hex(p)}`).join(' '),
    html: points.map((p) => `&#x${hex(p)};`).join(''),
    htmlDecimal: points.map((p) => `&#${p};`).join(''),
    css: points.map((p) => `\\${hex(p)}`).join(' '),
    js: points.map((p) => `\\u{${hex(p)}}`).join(''),
    // UTF-16 : ce que réclame encore un vieux moteur, ou un fichier `.strings`.
    utf16: points.flatMap((p) => (p > 0xFFFF
      ? [0xD800 + ((p - 0x10000) >> 10), 0xDC00 + ((p - 0x10000) & 0x3FF)]
      : [p])).map((u) => `\\u${hex(u)}`).join(''),
  };
}

/**
 * La liste des récents après une copie : le caractère passe en tête, sans
 * doublon, et la liste reste bornée. Ce qui vient du `localStorage` est
 * réputé quelconque, d'où le filtrage d'entrée.
 */
export function pushRecent(list, char, max = MAX_RECENT) {
  const cap = Math.min(MAX_RECENT, Math.max(1, max | 0));
  const clean = Array.isArray(list)
    ? list.filter((v) => isString(v) && v && v.length <= MAX_CODEPOINTS)
    : [];
  const value = isString(char) ? char : '';
  if (!value || value.length > MAX_CODEPOINTS) return clean.slice(0, cap);
  return [value, ...clean.filter((v) => v !== value)].slice(0, cap);
}

/** base64 → octets, sans passer par une chaîne intermédiaire de 125 ko. */
export function base64ToBytes(b64) {
  const bin = atob(String(b64 ?? ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Décompression gzip par la plateforme : rien de réimplémenté ici. */
export async function gunzip(bytes) {
  if (typeof DecompressionStream !== 'function') throw new Error('DecompressionStream');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

let pending = null;
let loaded = null;

/**
 * Charge le catalogue, une fois par session. Les appels concurrents partagent
 * la même promesse : ouvrir deux fois l'outil ne décompresse pas deux fois.
 */
export function loadEmoji() {
  if (loaded) return Promise.resolve(loaded);
  if (!pending) {
    pending = import('./emoji-data.js')
      .then(async (mod) => {
        const db = parseCatalog(await gunzip(base64ToBytes(mod.EMOJI_GZIP_BASE64)));
        loaded = { ...db, meta: EMOJI_META };
        return loaded;
      })
      .catch((e) => { pending = null; throw e; });
  }
  return pending;
}

/** Le catalogue déjà chargé, ou `null` : utile hors d'un `await`. */
export const cachedEmoji = () => loaded;
