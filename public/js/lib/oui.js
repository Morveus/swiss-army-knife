/**
 * Base OUI : qui a reçu quel préfixe.
 *
 * Les données sont dans le dépôt (`oui-data.js`, généré par
 * `scripts/update-oui.mjs`), gzippées puis encodées en base64. L'application
 * ne contacte personne : ouvrir l'outil ne télécharge rien de tiers, et la
 * mise à jour de la base est un geste manuel, documenté dans le script.
 *
 * Le module de données (~740 ko) n'est importé qu'au premier besoin réel — la
 * page d'accueil et les autres outils ne le voient jamais passer. Sa
 * métadonnée, elle, tient en quelques lignes (`oui-meta.js`) et est là dès
 * l'ouverture : origine, licence et date de version s'affichent sans rien
 * décompresser.
 *
 * L'IEEE attribue trois tailles de blocs, et un bloc fin vit *à l'intérieur*
 * d'un bloc large : la recherche va donc du plus précis au plus large, sans
 * quoi tout MA-S répondrait « IEEE Registration Authority ».
 *
 *   MA-L  24 bits   6 chiffres   ~16,7 M adresses
 *   MA-M  28 bits   7 chiffres   ~1 M adresses
 *   MA-S  36 bits   9 chiffres   ~4 096 adresses
 */

import { t } from '../i18n.js';
import { OUI_META } from './oui-meta.js';

export { OUI_META };

/** Longueurs interrogées, du plus précis au plus large. */
export const PREFIX_NIBBLES = [9, 7, 6];

export const TYPE_BY_NIBBLES = { 6: 'MA-L', 7: 'MA-M', 9: 'MA-S' };

/** Bornes de relecture. La base est la nôtre, mais un parseur sans borne est
    un parseur qu'on finira par nourrir avec autre chose. */
export const MAX_LINES = 500000;
export const MAX_LINE = 512;

/** Le nom que porte un MA-L dont les sous-blocs sont revendus en MA-M/MA-S. */
const AUTHORITY = /^IEEE Registration Authority$/i;

/**
 * Relit le format compact : une ligne `HEX|Organisation` par attribution.
 * Rien n'est construit par clé sur un objet — trois `Map`, donc ni `__proto__`
 * ni `constructor` venus des données ne touchent `Object.prototype`.
 * Les lignes illisibles sont comptées et ignorées, jamais fatales.
 */
export function parseOuiDb(text) {
  const tables = new Map(PREFIX_NIBBLES.map((n) => [n, new Map()]));
  let skipped = 0;
  const lines = String(text ?? '').split('\n');
  const total = Math.min(lines.length, MAX_LINES);
  for (let i = 0; i < total; i++) {
    const line = lines[i];
    if (!line || line.length > MAX_LINE) { if (line) skipped++; continue; }
    const cut = line.indexOf('|');
    if (cut < 0) { skipped++; continue; }
    const hex = line.slice(0, cut).toUpperCase();
    const name = line.slice(cut + 1);
    const table = tables.get(hex.length);
    if (!table || !/^[0-9A-F]+$/.test(hex) || !name) { skipped++; continue; }
    table.set(hex, name);
  }
  // Le compte est celui des préfixes retenus : un préfixe répété deux fois
  // reste un préfixe, la seconde ligne écrase simplement la première.
  const entries = [...tables.values()].reduce((sum, table) => sum + table.size, 0);
  return { tables, entries, skipped, truncated: lines.length > MAX_LINES };
}

/**
 * Le fabricant d'un préfixe : le bloc le plus fin qui contienne l'adresse.
 * `hex` fait au moins six chiffres (cf. `parsePrefix`). Renvoie `null` quand
 * aucun registre ne revendique le préfixe.
 */
export function lookupOui(db, hex) {
  const digits = String(hex ?? '').toUpperCase();
  if (!db || !/^[0-9A-F]{6,}$/.test(digits)) return null;
  for (const n of PREFIX_NIBBLES) {
    if (digits.length < n) continue;
    const name = db.tables.get(n)?.get(digits.slice(0, n));
    if (name === undefined) continue;
    return {
      prefix: digits.slice(0, n),
      name,
      type: TYPE_BY_NIBBLES[n],
      bits: n * 4,
      // Un MA-L au nom de l'autorité veut dire : ce bloc est découpé en
      // MA-M/MA-S, et celui-ci n'est pas (encore) attribué.
      authority: n === 6 && AUTHORITY.test(name),
    };
  }
  return null;
}

/**
 * Recherche par nom d'organisation, pour choisir un préfixe de fabricant.
 * Balayage linéaire borné : la base tient en mémoire, et une correspondance
 * exacte en tête vaut mieux qu'un index qu'il faudrait maintenir.
 */
export function searchVendors(db, query, limit = 8) {
  const q = String(query ?? '').trim().toLowerCase();
  const max = Math.min(50, Math.max(1, limit | 0));
  if (!db || q.length < 2) return [];
  const starts = [], contains = [];
  for (const n of [6, 7, 9]) {
    for (const [prefix, name] of db.tables.get(n)) {
      const low = name.toLowerCase();
      const at = low.indexOf(q);
      if (at < 0) continue;
      const hit = { prefix, name, type: TYPE_BY_NIBBLES[n] };
      if (at === 0) { if (starts.length < max) starts.push(hit); }
      else if (contains.length < max) contains.push(hit);
      if (starts.length >= max) return starts.slice(0, max);
    }
  }
  return [...starts, ...contains].slice(0, max);
}

/** base64 → octets, sans passer par une chaîne intermédiaire de 700 ko. */
export function base64ToBytes(b64) {
  const bin = atob(String(b64 ?? ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Décompression gzip par la plateforme : rien de réimplémenté ici. */
export async function gunzip(bytes) {
  if (typeof DecompressionStream !== 'function') throw new Error(t('mac.err.noGunzip'));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

let pending = null;
let loaded = null;

/**
 * Charge la base, une fois par session. Les appels concurrents partagent la
 * même promesse : ouvrir deux fois l'outil ne décompresse pas deux fois.
 */
export function loadOui() {
  if (loaded) return Promise.resolve(loaded);
  if (!pending) {
    pending = import('./oui-data.js')
      .then(async (mod) => {
        const db = parseOuiDb(await gunzip(base64ToBytes(mod.OUI_GZIP_BASE64)));
        loaded = { ...db, meta: OUI_META };
        return loaded;
      })
      .catch((e) => { pending = null; throw e; });
  }
  return pending;
}

/** La base déjà chargée, ou `null` : utile hors d'un `await`. */
export const cachedOui = () => loaded;
