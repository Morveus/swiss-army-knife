/* Découper, fusionner, réorganiser un PDF : tout ce qui décide quelles pages
   vont où, hors du DOM et hors des bibliothèques vendorisées, donc testable
   sous Node.

   Les trois outils (`pdf-split`, `pdf-merge`, `pdf-organize`) partagent une
   même idée : **un document de sortie est une liste de références de pages**
   — tel fichier, telle page, telle rotation ajoutée. pdf-lib copie ensuite ces
   pages telles quelles (`copyPages`) : le contenu n'est jamais redessiné ni
   rasterisé, le texte reste du texte, et une page sortie est octet pour octet
   le flux de contenu de la page entrée.

   La saisie des pages (« 1-3, 5, 8- ») est la seule entrée libre : elle est
   lue par une grammaire close, refusée avec un code que l'interface traduit,
   et bornée, parce qu'un « 1-999999999 » ne doit pas engendrer un milliard de
   références. */

import { checkPdf as checkPdfBytes, SignError } from './sign-pdf.js';

export class PdfPagesError extends Error {
  constructor(code, params = null) {
    super(code);
    this.name = 'PdfPagesError';
    this.code = code;
    this.params = params;
  }
}

const fail = (code, params) => { throw new PdfPagesError(code, params); };

/** Bornes explicites : l'entrée est un ou des fichiers déposés, donc hostiles. */
export const LIMITS = Object.freeze({
  /** Un fichier : la même borne que « Signer un PDF ». */
  fileBytes: 40 * 1024 * 1024,
  /** Une fusion : la somme des fichiers, tenus en mémoire en même temps. */
  totalBytes: 150 * 1024 * 1024,
  /** Fichiers dans une fusion. */
  files: 40,
  /** Pages d'un document de sortie. */
  pages: 3000,
  /** Fichiers produits par une découpe. */
  parts: 500,
  /** Longueur de la saisie d'une liste de pages. */
  rangeChars: 2000,
  /** Vignettes rendues par l'outil de réorganisation. */
  thumbs: 600,
});

/* ------------------------------ Le fichier ------------------------------ */

/**
 * Premier regard sur un fichier déposé : celui de « Signer un PDF », avec nos
 * propres codes d'erreur.
 * @param {Uint8Array} bytes
 * @returns {{ version: string, bytes: number }}
 */
export function checkPdf(bytes, { maxBytes = LIMITS.fileBytes } = {}) {
  try {
    return checkPdfBytes(bytes, { maxBytes });
  } catch (err) {
    if (err instanceof SignError) fail(err.code, err.params);
    throw err;
  }
}

/* -------------------------- La liste de pages -------------------------- */

/**
 * Lit une liste de pages : « 1-3, 5, 8- ». Les numéros commencent à 1.
 *
 * - `n` : une page ; `a-b` : de a à b, à rebours si a > b ;
 * - `-b` : du début à b ; `a-` : de a à la fin ;
 * - séparateurs : virgule, point-virgule ou espace ; le tiret peut être un
 *   tiret demi-cadratin ou un « .. », pour qui écrit comme dans un livre.
 *
 * Rend les plages dans l'ordre de saisie, sans les fusionner ni les trier :
 * l'ordre est une information (la découpe en fait un fichier par plage).
 * @param {string} text
 * @param {number} count nombre de pages du document
 * @returns {{ from: number, to: number }[]}
 */
export function parseRanges(text, count) {
  if (!Number.isInteger(count) || count < 1) fail('noPages');
  const src = String(text ?? '');
  if (src.length > LIMITS.rangeChars) fail('rangeTooLong', { n: LIMITS.rangeChars });
  const tokens = src
    .replace(/[–—−]|\.\./g, '-')
    .replace(/\s*-\s*/g, '-')
    .split(/[\s,;]+/)
    .filter(Boolean);
  if (!tokens.length) fail('rangeEmpty');

  const out = [];
  for (const token of tokens) {
    const m = /^(\d{1,7})?(-)?(\d{1,7})?$/.exec(token);
    if (!m || (!m[1] && !m[3]) || (!m[2] && m[3] && m[1])) fail('rangeSyntax', { token });
    let from;
    let to;
    if (!m[2]) {
      from = to = Number(m[1] ?? m[3]);
    } else {
      from = m[1] ? Number(m[1]) : 1;
      to = m[3] ? Number(m[3]) : count;
    }
    if (from < 1 || to < 1 || from > count || to > count) fail('rangeOut', { token, n: count });
    out.push({ from, to });
  }
  return out;
}

/** Les pages d'une plage, numérotées à partir de 1, dans son sens. */
export function rangePages({ from, to }) {
  const step = to >= from ? 1 : -1;
  const out = [];
  for (let p = from; p !== to + step; p += step) out.push(p);
  return out;
}

/**
 * Une liste de pages (à partir de 1) réécrite en plages : [1,2,3,5,9,8,7]
 * devient « 1-3, 5, 9-7 ». L'ordre est gardé : c'est une description fidèle,
 * pas un résumé.
 */
export function rangeLabel(pages, sep = ', ') {
  const parts = [];
  let i = 0;
  while (i < pages.length) {
    let j = i;
    const dir = pages[i + 1] - pages[i];
    if (dir === 1 || dir === -1) {
      while (j + 1 < pages.length && pages[j + 1] - pages[j] === dir) j++;
    }
    parts.push(j > i ? `${pages[i]}-${pages[j]}` : `${pages[i]}`);
    i = j + 1;
  }
  return parts.join(sep);
}

/* ------------------------------ La découpe ------------------------------ */

export const SPLIT_MODES = Object.freeze(['each', 'every', 'ranges', 'extract']);

/**
 * Le plan d'une découpe : une entrée par fichier produit, chacune avec ses
 * pages (numérotées à partir de 1).
 *
 * - `each` : une page par fichier ;
 * - `every` : des fichiers de `every` pages, le dernier éventuellement plus
 *   court ;
 * - `ranges` : un fichier par plage saisie (« 1-3, 4-10 » donne deux fichiers) ;
 * - `extract` : un seul fichier, fait des pages saisies dans l'ordre saisi.
 *
 * @param {{ mode: string, count: number, every?: number, text?: string }} o
 * @returns {{ pages: number[] }[]}
 */
export function splitPlan({ mode, count, every = 1, text = '' }) {
  if (!Number.isInteger(count) || count < 1) fail('noPages');
  if (count > LIMITS.pages) fail('tooManyPages', { n: LIMITS.pages });
  let parts;
  if (mode === 'each') {
    parts = Array.from({ length: count }, (_, i) => ({ pages: [i + 1] }));
  } else if (mode === 'every') {
    const n = Number(every);
    if (!Number.isInteger(n) || n < 1) fail('badEvery');
    parts = [];
    for (let p = 1; p <= count; p += n) {
      parts.push({ pages: rangePages({ from: p, to: Math.min(count, p + n - 1) }) });
    }
  } else if (mode === 'ranges') {
    parts = parseRanges(text, count).map((r) => ({ pages: rangePages(r) }));
  } else if (mode === 'extract') {
    const pages = parseRanges(text, count).flatMap(rangePages);
    if (pages.length > LIMITS.pages) fail('tooManyPages', { n: LIMITS.pages });
    parts = [{ pages }];
  } else {
    fail('badMode');
  }
  if (parts.length > LIMITS.parts) fail('tooManyParts', { n: LIMITS.parts });
  for (const part of parts) {
    if (part.pages.length > LIMITS.pages) fail('tooManyPages', { n: LIMITS.pages });
  }
  return parts;
}

/* ------------------------------ La fusion ------------------------------ */

/**
 * Le plan d'une fusion : la suite des pages à copier, fichier par fichier.
 * Chaque fichier peut ne donner qu'une partie de ses pages (`text`, vide pour
 * toutes).
 * @param {{ count: number, text?: string }[]} files
 * @returns {{ file: number, page: number }[]} page numérotée à partir de 1
 */
export function mergePlan(files) {
  if (!Array.isArray(files) || files.length === 0) fail('noFiles');
  if (files.length > LIMITS.files) fail('tooManyFiles', { n: LIMITS.files });
  const out = [];
  files.forEach((f, file) => {
    const text = String(f.text ?? '').trim();
    const pages = text
      ? parseRanges(text, f.count).flatMap(rangePages)
      : rangePages({ from: 1, to: f.count });
    if (out.length + pages.length > LIMITS.pages) fail('tooManyPages', { n: LIMITS.pages });
    for (const page of pages) out.push({ file, page });
  });
  return out;
}

/* --------------------------- La réorganisation --------------------------- */

/** Un angle ramené dans {0, 90, 180, 270}. Ce qui n'est pas un multiple de 90 vaut 0. */
export function normalizeAngle(angle) {
  const a = Number(angle);
  if (!Number.isFinite(a) || Math.round(a) % 90 !== 0) return 0;
  return ((Math.round(a) % 360) + 360) % 360;
}

/** La disposition de départ : chaque page à sa place, sans rotation ajoutée. */
export const initialLayout = (count) =>
  Array.from({ length: count }, (_, i) => ({ page: i + 1, rotate: 0 }));

/** Déplace un élément ; rend une nouvelle liste, l'ancienne est intacte. */
export function moveItem(list, from, to) {
  const n = list.length;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= n) return list.slice();
  const target = Math.max(0, Math.min(n - 1, to));
  const out = list.slice();
  const [item] = out.splice(from, 1);
  out.splice(target, 0, item);
  return out;
}

/** Déplace un ensemble d'éléments (indices) vers une position, en gardant leur ordre relatif. */
export function moveMany(list, indices, to) {
  const chosen = new Set(indices.filter((i) => Number.isInteger(i) && i >= 0 && i < list.length));
  if (!chosen.size) return list.slice();
  const picked = list.filter((_, i) => chosen.has(i));
  const rest = list.filter((_, i) => !chosen.has(i));
  // La position visée est comptée dans la liste d'origine : on la ramène
  // dans la liste sans les éléments déplacés.
  let at = 0;
  for (let i = 0; i < Math.min(to, list.length); i++) if (!chosen.has(i)) at++;
  rest.splice(at, 0, ...picked);
  return rest;
}

/** Ajoute une rotation à des éléments choisis. */
export function rotateItems(list, indices, delta) {
  const chosen = new Set(indices);
  return list.map((item, i) => (chosen.has(i)
    ? { ...item, rotate: normalizeAngle(item.rotate + delta) }
    : item));
}

/** Vrai si la disposition rend le document tel quel. */
export function isIdentity(list, count) {
  return list.length === count && list.every((item, i) => item.page === i + 1 && normalizeAngle(item.rotate) === 0);
}

/** Relit une disposition venue d'ailleurs : seules des pages existantes, des angles valides. */
export function normalizeLayout(list, count) {
  if (!Array.isArray(list)) return initialLayout(count);
  const out = [];
  for (const item of list) {
    const page = Number(item?.page);
    if (!Number.isInteger(page) || page < 1 || page > count) continue;
    out.push({ page, rotate: normalizeAngle(item?.rotate) });
    if (out.length >= LIMITS.pages) break;
  }
  return out;
}

/* ------------------------------ Les noms ------------------------------ */

const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff/\\:*?"<>|]/g;

/** Le nom d'un fichier sans `.pdf`, débarrassé de ce qu'un système de fichiers refuse. */
export function baseName(name, fallback = 'document') {
  const base = String(name ?? '')
    .replace(/\.pdf$/i, '')
    .replace(UNSAFE, '_')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, 120);
  return base || fallback;
}

/** `rapport.pdf`, pages 4 à 6 : `rapport-p4-6.pdf`. */
export function partName(name, pages) {
  return `${baseName(name)}-p${rangeLabel(pages, '_')}.pdf`;
}

/** `rapport.pdf` + un mot : `rapport-<mot>.pdf` (ou `.zip`). */
export function suffixedName(name, word, ext = 'pdf') {
  const w = baseName(word, '');
  return `${baseName(name)}${w ? `-${w}` : ''}.${ext}`;
}

/** Des noms en double dans une archive s'écraseraient à l'extraction : on numérote. */
export function uniqueNames(names) {
  const used = new Set();
  return names.map((name) => {
    let candidate = name;
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${stem}-${n}${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}
