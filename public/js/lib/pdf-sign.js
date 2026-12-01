/* Lecture des signatures d'un PDF, sans jamais rendre le document.

   Ce fichier ne connaît du PDF que ce qu'il faut pour trouver les
   dictionnaires de signature et l'étendue qu'ils couvrent. Il ne construit
   aucune page, ne déplie aucun flux, n'ouvre aucune pièce jointe et
   n'interprète aucun JavaScript embarqué : le fichier déposé est une suite
   d'octets qu'on parcourt, pas un document qu'on exécute. Ce que le PDF
   contient d'actif est signalé à l'interface, jamais suivi.

   L'entrée est réputée hostile, donc tout est borné :

   - la taille du fichier (`MAX_PDF`), refusée avant toute lecture ;
   - le nombre de signatures et de champs examinés (`MAX_SIGNATURES`) ;
   - la distance de recherche en arrière d'un `obj` (`MAX_LOOKBACK`) ;
   - le nombre de jetons et la profondeur d'imbrication du lecteur d'objets.

   Aucune boucle ne peut ne pas terminer : chacune avance d'au moins un octet,
   ou décrémente un budget.

   Ce fichier lit, il ne valide pas. Il n'établit aucune validité juridique :
   il n'y a pas de magasin de confiance ici, aucune signature n'est
   recalculée, aucune révocation n'est interrogée. Le vocabulaire s'y tient :
   « déclare », jamais « prouve ». */

import { sanitizeText } from './asn1.js';
import { buildChain, decodeSignedData, errorCode, findSignerCertificate } from './cms.js';

export class PdfError extends Error {
  constructor(code, params = null) {
    super(code);
    this.name = 'PdfError';
    this.code = code;
    this.params = params;
  }
}

const fail = (code, params) => { throw new PdfError(code, params); };

/** 32 Mio : au-delà, ce n'est plus un contrat, et l'onglet n'a pas à le
    porter en mémoire pour en lire l'en-tête. */
export const MAX_PDF = 32 * 1024 * 1024;
/** Un PDF réel porte une poignée de signatures. Cent, c'est une entrée
    forgée. */
export const MAX_SIGNATURES = 64;
/** La distance parcourue en arrière pour retrouver le `N G obj` qui ouvre
    l'objet. Un dictionnaire de signature ne fait jamais 256 Kio d'en-tête. */
export const MAX_LOOKBACK = 256 * 1024;
/** Les bornes du lecteur d'objets. */
export const MAX_TOKENS = 200000;
export const MAX_DEPTH = 32;
/** Une chaîne PDF plus longue que ça n'est pas un nom de signataire. */
export const MAX_STRING = 16 * 1024;

/* ------------------------------ Le parcours brut --------------------------- */

const ascii = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff);

/** Recherche naïve d'un motif ASCII. Le motif est court et connu à
    l'avance : la naïveté coûte moins cher que la mise en place d'un automate,
    et elle ne réserve rien. */
export function indexOfBytes(u8, pattern, from = 0) {
  const n = u8.length;
  const m = pattern.length;
  if (m === 0 || m > n) return -1;
  const first = pattern[0];
  for (let i = Math.max(0, from); i <= n - m; i++) {
    if (u8[i] !== first) continue;
    let k = 1;
    while (k < m && u8[i + k] === pattern[k]) k++;
    if (k === m) return i;
  }
  return -1;
}

/** Toutes les occurrences, plafonnées. Le plafond n'est pas une commodité :
    un fichier qui répète dix mille fois `/ByteRange` cherche à faire tourner
    la boucle qui suit. */
function allOccurrences(u8, text, limit) {
  const pattern = ascii(text);
  const out = [];
  let pos = 0;
  for (;;) {
    const at = indexOfBytes(u8, pattern, pos);
    if (at < 0) break;
    out.push(at);
    if (out.length >= limit) break;
    pos = at + 1;   // avance d'au moins un octet : la boucle termine
  }
  return out;
}

const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);
const isWs = (b) => WS.has(b);
const isDelim = (b) => DELIM.has(b);
const isRegular = (b) => b !== undefined && !isWs(b) && !isDelim(b);

/* ------------------------------ Le lecteur d'objets ------------------------ */

/** Un lecteur de la syntaxe d'objet PDF : dictionnaires, tableaux, noms,
    chaînes, chaînes hexadécimales, nombres, booléens, `null` et références
    indirectes. Il ne suit aucune référence et ne déplie aucun flux : un
    `stream` arrête la lecture de l'objet, son dictionnaire est déjà lu.

    Chaque valeur composite retient ses offsets `start` / `end` : l'étendue
    couverte par une signature se mesure en octets du fichier, donc il faut
    savoir où le `/Contents` commence et finit réellement. */
class ObjectReader {
  constructor(u8, pos, end) {
    this.u8 = u8;
    this.pos = pos;
    this.end = end;
    this.tokens = MAX_TOKENS;
  }

  budget() { if (--this.tokens < 0) fail('tooManyTokens'); }

  skip() {
    const { u8 } = this;
    for (;;) {
      while (this.pos < this.end && isWs(u8[this.pos])) this.pos++;
      if (this.pos < this.end && u8[this.pos] === 0x25) {          // % commentaire
        while (this.pos < this.end && u8[this.pos] !== 0x0a && u8[this.pos] !== 0x0d) this.pos++;
        continue;   // la position a avancé d'au moins un octet
      }
      return;
    }
  }

  /** Le mot brut à la position courante, sans interprétation. */
  keyword() {
    const start = this.pos;
    while (this.pos < this.end && isRegular(this.u8[this.pos])) this.pos++;
    let s = '';
    for (let i = start; i < this.pos; i++) s += String.fromCharCode(this.u8[i]);
    return s;
  }

  value(depth = 0) {
    if (depth > MAX_DEPTH) fail('tooDeep');
    this.budget();
    this.skip();
    if (this.pos >= this.end) fail('truncated');
    const b = this.u8[this.pos];

    if (b === 0x2f) return this.name();
    if (b === 0x28) return this.string();
    if (b === 0x5b) return this.array(depth);
    if (b === 0x3c) {
      return this.u8[this.pos + 1] === 0x3c ? this.dict(depth) : this.hexString();
    }
    if (b === 0x5d || b === 0x3e) fail('unexpected');

    const start = this.pos;
    const word = this.keyword();
    if (word === '') fail('unexpected');
    if (word === 'true') return { kind: 'bool', value: true };
    if (word === 'false') return { kind: 'bool', value: false };
    if (word === 'null') return { kind: 'null' };
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
      const num = Number(word);
      if (!Number.isFinite(num)) fail('badNumber');
      // Une référence indirecte s'écrit « N G R » : trois jetons qu'il faut
      // regarder avant de conclure à un simple nombre.
      if (/^\d+$/.test(word)) {
        const save = this.pos;
        this.skip();
        const gen = this.keyword();
        if (/^\d+$/.test(gen)) {
          this.skip();
          const r = this.pos;
          const kw = this.keyword();
          if (kw === 'R') return { kind: 'ref', num, gen: Number(gen) };
          this.pos = r;
        }
        this.pos = save;
      }
      return { kind: 'number', value: num, start, end: this.pos };
    }
    fail('unexpected');
    return null;
  }

  /** `/Nom`, avec les échappements `#XX`. */
  name() {
    this.pos++;                                   // le `/`
    let out = '';
    while (this.pos < this.end && isRegular(this.u8[this.pos])) {
      let c = this.u8[this.pos++];
      if (c === 0x23 && this.pos + 1 < this.end) {
        const hi = hexVal(this.u8[this.pos]);
        const lo = hexVal(this.u8[this.pos + 1]);
        if (hi >= 0 && lo >= 0) { c = hi * 16 + lo; this.pos += 2; }
      }
      out += String.fromCharCode(c);
      if (out.length > 512) fail('nameTooLong');
    }
    return { kind: 'name', value: out };
  }

  /** `(chaîne)`, parenthèses équilibrées et échappements `\`. */
  string() {
    const start = this.pos;
    this.pos++;
    const bytes = [];
    let depth = 1;
    while (this.pos < this.end) {
      const c = this.u8[this.pos++];
      if (c === 0x5c) {                            // \ échappement
        if (this.pos >= this.end) break;
        const e = this.u8[this.pos++];
        const simple = { 0x6e: 0x0a, 0x72: 0x0d, 0x74: 0x09, 0x62: 0x08, 0x66: 0x0c };
        if (Object.hasOwn(simple, e)) bytes.push(simple[e]);
        else if (e >= 0x30 && e <= 0x37) {         // \ooo octal, trois chiffres au plus
          let v = e - 0x30;
          for (let k = 0; k < 2 && this.pos < this.end; k++) {
            const d = this.u8[this.pos];
            if (d < 0x30 || d > 0x37) break;
            v = v * 8 + (d - 0x30);
            this.pos++;
          }
          bytes.push(v & 0xff);
        } else if (e === 0x0a) { /* continuation de ligne : rien */ }
        else if (e === 0x0d) { if (this.u8[this.pos] === 0x0a) this.pos++; }
        else bytes.push(e);
      } else if (c === 0x28) { depth++; bytes.push(c); }
      else if (c === 0x29) { if (--depth === 0) break; bytes.push(c); }
      else bytes.push(c);
      if (bytes.length > MAX_STRING) fail('stringTooLong');
    }
    if (depth !== 0) fail('unterminatedString');
    return { kind: 'string', bytes: Uint8Array.from(bytes), start, end: this.pos };
  }

  /** `<AABB…>`. C'est la forme que prend `/Contents`, et ses offsets comptent :
      l'intervalle laissé par le `ByteRange` doit tomber exactement dessus. */
  hexString() {
    const start = this.pos;
    this.pos++;
    const bytes = [];
    let hi = -1;
    while (this.pos < this.end) {
      const c = this.u8[this.pos++];
      if (c === 0x3e) {
        if (hi >= 0) bytes.push(hi * 16);          // chiffre impair : complété par 0
        return { kind: 'hex', bytes: Uint8Array.from(bytes), start, end: this.pos };
      }
      if (isWs(c)) continue;
      const v = hexVal(c);
      if (v < 0) fail('badHexString');
      if (hi < 0) hi = v; else { bytes.push(hi * 16 + v); hi = -1; }
      if (bytes.length > MAX_PDF) fail('badHexString');
    }
    fail('unterminatedHexString');
    return null;
  }

  array(depth) {
    const start = this.pos;
    this.pos++;
    const items = [];
    for (;;) {
      this.budget();
      this.skip();
      if (this.pos >= this.end) fail('unterminatedArray');
      if (this.u8[this.pos] === 0x5d) { this.pos++; break; }
      items.push(this.value(depth + 1));
      if (items.length > 4096) fail('arrayTooLong');
    }
    return { kind: 'array', items, start, end: this.pos };
  }

  dict(depth) {
    const start = this.pos;
    this.pos += 2;                                 // `<<`
    const map = new Map();
    for (;;) {
      this.budget();
      this.skip();
      if (this.pos + 1 < this.end && this.u8[this.pos] === 0x3e && this.u8[this.pos + 1] === 0x3e) {
        this.pos += 2;
        break;
      }
      if (this.pos >= this.end) fail('unterminatedDict');
      if (this.u8[this.pos] !== 0x2f) fail('badDictKey');
      const key = this.name().value;
      const value = this.value(depth + 1);
      // Une `Map` ne connaît ni `__proto__` ni `constructor` : la clé venue du
      // fichier ne peut pas atteindre la chaîne de prototypes.
      if (!map.has(key)) map.set(key, value);
      if (map.size > 1024) fail('dictTooLarge');
    }
    return { kind: 'dict', map, start, end: this.pos };
  }
}

function hexVal(c) {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x41 && c <= 0x46) return c - 0x37;
  if (c >= 0x61 && c <= 0x66) return c - 0x57;
  return -1;
}

/* ------------------------------ Les conversions ---------------------------- */

/** Une chaîne PDF en texte. Deux encodages possibles : UTF-16BE si le texte
    porte sa marque d'ordre, PDFDocEncoding (proche de latin-1) sinon. Ce qui
    en sort finit dans un `textContent`, et passe d'abord par `sanitizeText` :
    un `Location` forgé ne retournera pas l'affichage. */
export function pdfText(bytes) {
  if (!bytes || !bytes.length) return '';
  let raw;
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    raw = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) raw += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
  } else if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    raw = new TextDecoder('utf-8').decode(bytes.subarray(3));
  } else {
    raw = '';
    for (const b of bytes) raw += String.fromCharCode(b);
  }
  return sanitizeText(raw);
}

/** Une date PDF : `D:YYYYMMDDHHmmSSOHH'mm'`. Tout est facultatif après
    l'année, et le décalage peut manquer. Une date illisible est rendue
    `null` — jamais un `Invalid Date` propagé en silence. */
export function pdfDate(text) {
  if (typeof text !== 'string') return null;
  const m = /^D?:?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(?:Z|([+-])(\d{2})'?(?:(\d{2})'?)?)?$/.exec(text.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = m[2] ? Number(m[2]) : 1;
  const day = m[3] ? Number(m[3]) : 1;
  const hour = m[4] ? Number(m[4]) : 0;
  const minute = m[5] ? Number(m[5]) : 0;
  const second = m[6] ? Number(m[6]) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) return null;
  let ms = Date.UTC(year, month - 1, day, hour, minute, Math.min(second, 59));
  const probe = new Date(ms);
  // `Date.UTC` normalise le 31 février en 3 mars : on refuse plutôt que de
  // montrer une date que le fichier ne porte pas.
  if (probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  let offsetMinutes = 0;
  if (m[7]) {
    const sign = m[7] === '-' ? -1 : 1;
    offsetMinutes = sign * (Number(m[8]) * 60 + Number(m[9] || '0'));
    ms -= offsetMinutes * 60000;
  }
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return null;
  return { date, offsetMinutes, raw: text };
}

/* ------------------------------ Le repérage -------------------------------- */

const OBJ = ascii(' obj');

/** Remonte de `at` jusqu'au `N G obj` qui ouvre l'objet, et rend la position
    juste après le mot `obj`. `-1` quand il n'y en a pas dans la fenêtre : le
    dictionnaire est alors lu là où il se trouve, ce qui suffit. */
function objectStart(u8, at) {
  const floor = Math.max(0, at - MAX_LOOKBACK);
  for (let i = at; i >= floor; i--) {
    if (u8[i] !== 0x6f || u8[i + 1] !== 0x62 || u8[i + 2] !== 0x6a) continue;   // « obj »
    if (isRegular(u8[i + 3])) continue;
    if (!isWs(u8[i - 1])) continue;
    return i + 3;
  }
  return -1;
}

/** Le numéro d'objet qui précède un `obj`, quand il se lit. */
function objectNumber(u8, objAt) {
  let i = objAt - 4;
  const floor = Math.max(0, objAt - 64);
  while (i > floor && isWs(u8[i])) i--;
  while (i > floor && u8[i] >= 0x30 && u8[i] <= 0x39) i--;      // génération
  while (i > floor && isWs(u8[i])) i--;
  let end = i + 1;
  while (i >= floor && u8[i] >= 0x30 && u8[i] <= 0x39) i--;
  const start = i + 1;
  if (start >= end) return null;
  let s = '';
  for (let k = start; k < end; k++) s += String.fromCharCode(u8[k]);
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

/** Les dictionnaires portant `/ByteRange` et `/Contents`, cherchés dans une
    valeur déjà lue. Un dictionnaire de signature est parfois direct dans le
    champ (`/V << … >>`), parfois un objet à lui seul. */
function collectSigDicts(value, out, depth = 0) {
  if (!value || depth > MAX_DEPTH || out.length >= MAX_SIGNATURES) return;
  if (value.kind === 'dict') {
    if (value.map.has('ByteRange') && value.map.has('Contents')) out.push(value);
    for (const child of value.map.values()) collectSigDicts(child, out, depth + 1);
  } else if (value.kind === 'array') {
    for (const child of value.items) collectSigDicts(child, out, depth + 1);
  }
}

const nameOf = (v) => (v && v.kind === 'name' ? v.value : null);
const textOf = (v) => (v && v.kind === 'string' ? pdfText(v.bytes) : null);
const numOf = (v) => (v && v.kind === 'number' ? v.value : null);

/* ------------------------------ L'étendue couverte ------------------------- */

/** Ce qu'un `/ByteRange` couvre réellement, et ce qu'il laisse dehors.

    La forme attendue est `[0 a b c]` : les octets `0…a` puis `b…b+c`. Le trou
    entre les deux doit tomber exactement sur la chaîne hexadécimale du
    `/Contents`, sans quoi la signature laisse au fichier une zone libre dont
    elle ne répond pas. */
export function analyzeByteRange(pairs, fileLength, contents) {
  const problems = [];
  if (!Array.isArray(pairs) || pairs.length < 2 || pairs.length % 2 !== 0) {
    return { valid: false, problems: ['badByteRange'], covered: 0, whole: false, gaps: [] };
  }
  let covered = 0;
  let previousEnd = 0;
  const gaps = [];
  for (let i = 0; i < pairs.length; i += 2) {
    const from = pairs[i];
    const len = pairs[i + 1];
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(len) || from < 0 || len < 0) {
      return { valid: false, problems: ['badByteRange'], covered: 0, whole: false, gaps: [] };
    }
    if (from + len > fileLength) {
      return { valid: false, problems: ['rangeOutsideFile'], covered: 0, whole: false, gaps: [] };
    }
    if (from < previousEnd) {
      return { valid: false, problems: ['rangesOverlap'], covered: 0, whole: false, gaps: [] };
    }
    if (from > previousEnd) gaps.push({ start: previousEnd, end: from });
    covered += len;
    previousEnd = from + len;
  }

  if (pairs[0] !== 0) problems.push('headNotCovered');
  const tail = fileLength - previousEnd;
  if (tail > 0) problems.push('tailNotCovered');

  // Le trou légitime, et le seul : la chaîne hexadécimale du `/Contents`.
  if (contents) {
    const matching = gaps.filter((g) => g.start === contents.start && g.end === contents.end);
    if (matching.length !== 1) problems.push('gapMismatch');
    if (gaps.length > 1) problems.push('extraGap');
  }

  return {
    valid: true,
    problems,
    covered,
    tail,
    coveredEnd: previousEnd,
    whole: pairs[0] === 0 && tail === 0 && problems.length === 0,
    gaps,
  };
}

/** Les octets réellement couverts, mis bout à bout. C'est sur eux que se
    calcule l'empreinte à comparer avec celle que la signature déclare. */
export function coveredBytes(u8, pairs) {
  let total = 0;
  for (let i = 1; i < pairs.length; i += 2) total += pairs[i];
  if (total > MAX_PDF) fail('tooLarge');
  const out = new Uint8Array(total);
  let at = 0;
  for (let i = 0; i < pairs.length; i += 2) {
    out.set(u8.subarray(pairs[i], pairs[i] + pairs[i + 1]), at);
    at += pairs[i + 1];
  }
  return out;
}

/* ------------------------------ Le contenu actif --------------------------- */

/** Ce que le document porte d'actif ou d'exécutable. Rien n'est suivi : on se
    contente de dire ce qui est là, parce qu'un contrat signé qui embarque du
    JavaScript est un fait qui mérite d'être vu. */
export const ACTIVE_MARKERS = Object.freeze([
  { key: 'javascript', token: '/JavaScript' },
  { key: 'openAction', token: '/OpenAction' },
  { key: 'additionalActions', token: '/AA' },
  { key: 'launch', token: '/Launch' },
  { key: 'embeddedFile', token: '/EmbeddedFile' },
  { key: 'richMedia', token: '/RichMedia' },
  { key: 'xfa', token: '/XFA' },
  { key: 'encrypted', token: '/Encrypt' },
]);

function activeContent(u8) {
  const found = [];
  for (const marker of ACTIVE_MARKERS) {
    if (indexOfBytes(u8, ascii(marker.token)) >= 0) found.push(marker.key);
  }
  return found;
}

/* --------------------------------- L'analyse ------------------------------- */

/** Le niveau de certification déclaré par un `/DocMDP`, quand il y en a un.
    1 : aucune modification. 2 : remplissage de formulaire et signatures.
    3 : plus les annotations. */
function docMdp(dict) {
  const ref = dict.map.get('Reference');
  if (!ref || ref.kind !== 'array') return null;
  for (const entry of ref.items) {
    if (!entry || entry.kind !== 'dict') continue;
    const method = nameOf(entry.map.get('TransformMethod'));
    if (method !== 'DocMDP') continue;
    const params = entry.map.get('TransformParams');
    const level = params && params.kind === 'dict' ? numOf(params.map.get('P')) : null;
    return { level: level === 1 || level === 2 || level === 3 ? level : null };
  }
  return null;
}

/** Le nom du champ (`/T`) qui porte une signature, quand il se lit sans
    suivre de référence. Un champ rangé dans un flux d'objets compressé reste
    hors de portée : on rend `null` plutôt que d'inventer. */
function fieldNames(u8) {
  const names = new Map();
  for (const at of allOccurrences(u8, '/FT', MAX_SIGNATURES * 4)) {
    const start = objectStart(u8, at);
    if (start < 0) continue;
    let value;
    try { value = new ObjectReader(u8, start, u8.length).value(); }
    catch { continue; }
    if (!value || value.kind !== 'dict') continue;
    if (nameOf(value.map.get('FT')) !== 'Sig') continue;
    const title = textOf(value.map.get('T'));
    const v = value.map.get('V');
    if (!title) continue;
    if (v && v.kind === 'ref') names.set(`ref:${v.num}`, title);
    else if (v && v.kind === 'dict') names.set(`at:${v.start}`, title);
  }
  return names;
}

/** Le nombre de révisions du fichier : un PDF signé puis modifié porte une
    mise à jour incrémentale, donc un `%%EOF` de plus. */
function revisionOffsets(u8) {
  return allOccurrences(u8, '%%EOF', 1024);
}

/** Le point d'entrée : les octets d'un PDF, la liste de ses signatures.

    Un fichier sans signature n'est pas une erreur, c'est un constat. Une
    signature illisible n'empêche pas de lire les autres. */
export function analyzePdf(input) {
  const u8 = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (u8.length === 0) fail('empty');
  if (u8.length > MAX_PDF) fail('tooLarge', { max: MAX_PDF });

  const headerAt = indexOfBytes(u8, ascii('%PDF-'), 0);
  if (headerAt < 0 || headerAt > 1024) fail('notPdf');
  let header = '';
  for (let i = headerAt; i < Math.min(headerAt + 16, u8.length); i++) {
    const c = u8[i];
    if (c === 0x0a || c === 0x0d) break;
    header += String.fromCharCode(c);
  }

  const revisions = revisionOffsets(u8);
  const names = fieldNames(u8);

  const seen = new Set();
  const dicts = [];
  for (const at of allOccurrences(u8, '/ByteRange', MAX_SIGNATURES * 2)) {
    const start = objectStart(u8, at);
    const from = start < 0 ? at : start;
    if (seen.has(from)) continue;
    seen.add(from);
    let value;
    try { value = new ObjectReader(u8, from, u8.length).value(); }
    catch { continue; }
    const objNum = start >= 0 ? objectNumber(u8, start) : null;
    const found = [];
    collectSigDicts(value, found);
    for (const dict of found) {
      if (dicts.length >= MAX_SIGNATURES) break;
      if (dicts.some((d) => d.dict.start === dict.start)) continue;
      dicts.push({ dict, objNum, objStart: from });
    }
  }

  const signatures = dicts.map((entry, index) => readSignature(u8, entry, index, names));

  return {
    header,
    fileLength: u8.length,
    revisions: revisions.length,
    activeContent: activeContent(u8),
    signatures,
    bytes: u8,
  };
}

function readSignature(u8, entry, index, names) {
  const { dict, objNum } = entry;
  const problems = [];

  const contents = dict.map.get('Contents');
  const contentBytes = contents && (contents.kind === 'hex' || contents.kind === 'string')
    ? contents.bytes
    : null;
  if (!contentBytes) problems.push('noContents');

  const rangeNode = dict.map.get('ByteRange');
  let pairs = null;
  if (rangeNode && rangeNode.kind === 'array') {
    pairs = rangeNode.items.map((x) => (x && x.kind === 'number' ? x.value : NaN));
    if (pairs.some((n) => !Number.isSafeInteger(n))) pairs = null;
  }
  const coverage = pairs
    ? analyzeByteRange(pairs, u8.length, contents && contents.kind === 'hex' ? contents : null)
    : { valid: false, problems: ['badByteRange'], covered: 0, whole: false, gaps: [] };

  // La signature couvre le fichier jusqu'à un certain point ; ce qui vient
  // après est une mise à jour incrémentale que la signature ne couvre pas.
  const coveredEnd = coverage.coveredEnd || 0;

  const declared = textOf(dict.map.get('M'));
  return {
    index,
    objNum,
    fieldName: names.get(`ref:${objNum}`) || names.get(`at:${dict.start}`) || null,
    filter: nameOf(dict.map.get('Filter')),
    subFilter: nameOf(dict.map.get('SubFilter')),
    name: textOf(dict.map.get('Name')),
    reason: textOf(dict.map.get('Reason')),
    location: textOf(dict.map.get('Location')),
    contactInfo: textOf(dict.map.get('ContactInfo')),
    declaredDate: pdfDate(declared || ''),
    declaredDateRaw: declared,
    byteRange: pairs,
    coverage: { ...coverage, coveredEnd },
    problems,
    contents: contentBytes,
    docMdp: docMdp(dict),
  };
}

/* ------------------------------ Le point d'entrée -------------------------- */

/** Le PDF *et* les signatures CMS qu'il porte, en une passe.

    C'est ce que l'interface appelle. Une signature dont le CMS est illisible
    n'empêche pas de lire les autres, ni de montrer ce que le dictionnaire PDF
    déclarait déjà : un fichier abîmé se regarde quand même.

    Rien ici n'établit la validité de quoi que ce soit. La chaîne rendue est
    celle que le fichier transporte, telle quelle, sans magasin de confiance
    et sans vérification de signature. */
export function analyzeSignedPdf(input) {
  const doc = analyzePdf(input);
  const signatures = doc.signatures.map((sig) => {
    if (!sig.contents || !sig.contents.length) return { ...sig, cms: null, cmsError: 'noContents' };
    try {
      const cms = decodeSignedData(sig.contents);
      const signer = cms.signers[0] || null;
      const certificate = signer ? findSignerCertificate(signer, cms.certificates) : null;
      return {
        ...sig,
        cms: {
          ...cms,
          signer,
          certificate,
          chain: certificate ? buildChain(certificate, cms.certificates) : { items: [], complete: false, incomplete: false },
        },
        cmsError: null,
      };
    } catch (e) {
      return { ...sig, cms: null, cmsError: errorCode(e) };
    }
  });
  return { ...doc, signatures };
}

/** L'empreinte des octets couverts, comparée à celle que la signature
    déclare dans son attribut `messageDigest`.

    C'est la seule vérification que cet outil peut faire honnêtement : elle ne
    dit pas qui a signé, elle dit que les octets couverts sont bien ceux sur
    lesquels l'empreinte signée a été calculée. Une signature sans attributs
    signés ne s'y prête pas, et une fonction d'empreinte que la plateforme
    n'expose pas non plus : on rend alors `null`, pas un verdict. */
export async function checkCoveredDigest(u8, signature, subtle = globalThis.crypto && globalThis.crypto.subtle) {
  const signer = signature.cms && signature.cms.signer;
  if (!subtle || !signer || !signer.messageDigest || !signer.digestAlgorithm.webcrypto) return null;
  if (!signature.byteRange || !signature.coverage.valid) return null;
  const digest = await subtle.digest(signer.digestAlgorithm.webcrypto, coveredBytes(u8, signature.byteRange));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  return { algorithm: signer.digestAlgorithm.name, computed: hex, declared: signer.messageDigest, matches: hex === signer.messageDigest };
}
