/* Lecteur ASN.1 DER, écrit à la main.

   C'est la surface d'attaque de l'outil de certificats : tout ce qui entre ici
   vient d'un presse-papiers ou d'un fichier déposé, donc est réputé hostile.
   Trois bornes tiennent la maison :

   - la taille de l'entrée (`MAX_INPUT`), refusée avant toute lecture ;
   - la profondeur d'imbrication (`MAX_DEPTH`), qui plafonne la récursion ;
   - le nombre de nœuds produits (`MAX_NODES`), qui plafonne le travail total.

   Toute longueur est vérifiée contre ce qui reste réellement du tampon avant
   d'être suivie, et la forme indéfinie (0x80) est refusée : elle n'existe pas
   en DER, et l'accepter ouvrirait une boucle dont la fin dépend de l'entrée.

   Aucune boucle de ce fichier ne peut ne pas terminer : chacune avance d'au
   moins un octet consommé, ou décrémente un budget. */

/** 4 Mio : bien au-delà d'une chaîne de certificats réelle, bien en deçà de ce
    qui figerait l'onglet. */
export const MAX_INPUT = 4 * 1024 * 1024;
/** Un certificat réel dépasse rarement 12 niveaux. */
export const MAX_DEPTH = 32;
/** Au-delà, ce n'est plus un certificat, c'est une entrée forgée. */
export const MAX_NODES = 50000;

export class Asn1Error extends Error {
  constructor(code, offset = -1) {
    super(code);
    this.name = 'Asn1Error';
    this.code = code;
    this.offset = offset;
  }
}

const fail = (code, offset) => { throw new Asn1Error(code, offset); };

/* ------------------------------- Les classes ------------------------------ */

export const UNIVERSAL = 0;
export const APPLICATION = 1;
export const CONTEXT = 2;
export const PRIVATE = 3;

/** Les balises universelles rencontrées dans X.509. Le reste est affiché par
    son numéro : mieux vaut « [UNIVERSAL 29] » qu'un nom inventé. */
export const TAG_NAMES = Object.freeze({
  __proto__: null,
  1: 'BOOLEAN',
  2: 'INTEGER',
  3: 'BIT STRING',
  4: 'OCTET STRING',
  5: 'NULL',
  6: 'OBJECT IDENTIFIER',
  10: 'ENUMERATED',
  12: 'UTF8String',
  16: 'SEQUENCE',
  17: 'SET',
  19: 'PrintableString',
  20: 'T61String',
  22: 'IA5String',
  23: 'UTCTime',
  24: 'GeneralizedTime',
  26: 'VisibleString',
  28: 'UniversalString',
  30: 'BMPString',
});

export const tagName = (cls, tag, constructed) => {
  if (cls !== UNIVERSAL) return `[${tag}]`;
  return TAG_NAMES[tag] || `[UNIVERSAL ${tag}${constructed ? ' constructed' : ''}]`;
};

/* -------------------------------- Le parcours ------------------------------ */

/** Lit l'en-tête d'une valeur TLV à `pos`. Rend `{ cls, tag, constructed,
    headerLen, len }`. Ne suit rien : c'est l'appelant qui décide. */
function readHeader(u8, pos, end) {
  if (pos >= end) fail('truncated', pos);
  const first = u8[pos];
  const cls = first >> 6;
  const constructed = (first & 0x20) !== 0;
  let tag = first & 0x1f;
  let p = pos + 1;

  if (tag === 0x1f) {
    // Balise sur plusieurs octets. Cinq octets suffisent très largement ;
    // au-delà, c'est une entrée qui cherche à faire tourner la boucle.
    tag = 0;
    let seen = 0;
    for (;;) {
      if (p >= end) fail('truncated', p);
      if (++seen > 5) fail('tagTooLong', pos);
      const b = u8[p++];
      tag = (tag << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) break;
    }
    if (tag < 0x1f) fail('tagNotMinimal', pos);
  }

  if (p >= end) fail('truncated', p);
  let len = u8[p++];
  if (len === 0x80) fail('indefiniteLength', pos);   // interdit en DER
  if (len & 0x80) {
    const count = len & 0x7f;
    if (count > 4) fail('lengthTooLarge', pos);       // > 4 Gio : hors sujet
    if (p + count > end) fail('truncated', p);
    len = 0;
    for (let i = 0; i < count; i++) len = len * 256 + u8[p++];
    if (len > MAX_INPUT) fail('lengthTooLarge', pos);
  }
  if (len > end - p) fail('lengthOverrun', pos);
  return { cls, tag, constructed, headerLen: p - pos, len };
}

/** Décode un tampon DER en arbre de nœuds.

    Un nœud : `{ cls, tag, constructed, name, start, end, headerLen, length,
    content (Uint8Array), children (tableau ou null) }`. `content` est une vue
    sur le tampon d'origine, jamais une copie : rien n'est dupliqué tant qu'on
    ne le demande pas. */
export function parseDer(input, { requireSingle = false } = {}) {
  const u8 = toBytes(input);
  if (u8.length === 0) fail('empty', 0);
  if (u8.length > MAX_INPUT) fail('tooLarge', 0);

  const budget = { nodes: MAX_NODES };
  const roots = parseRange(u8, 0, u8.length, 0, budget);
  if (requireSingle && roots.length !== 1) fail('trailingData', 0);
  return roots;
}

/** Le seul appel récursif du fichier, plafonné par `MAX_DEPTH`. */
function parseRange(u8, from, to, depth, budget) {
  if (depth > MAX_DEPTH) fail('tooDeep', from);
  const out = [];
  let pos = from;
  while (pos < to) {
    if (--budget.nodes < 0) fail('tooManyNodes', pos);
    const head = readHeader(u8, pos, to);
    const contentStart = pos + head.headerLen;
    const contentEnd = contentStart + head.len;
    const node = {
      cls: head.cls,
      tag: head.tag,
      constructed: head.constructed,
      name: tagName(head.cls, head.tag, head.constructed),
      start: pos,
      end: contentEnd,
      headerLen: head.headerLen,
      length: head.len,
      content: u8.subarray(contentStart, contentEnd),
      children: null,
    };
    if (head.constructed) {
      node.children = parseRange(u8, contentStart, contentEnd, depth + 1, budget);
    }
    out.push(node);
    // `headerLen` vaut au moins 2 : la boucle avance toujours.
    pos = contentEnd;
  }
  return out;
}

/** Une seule valeur, et rien après elle. C'est ce qu'attend un certificat. */
export function parseOne(input) {
  return parseDer(input, { requireSingle: true })[0];
}

export function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  fail('notBytes', 0);
  return null;
}

/* ------------------------------ Les lectures ------------------------------ */

export const isSeq = (n) => !!n && n.cls === UNIVERSAL && n.tag === 16;
export const isSet = (n) => !!n && n.cls === UNIVERSAL && n.tag === 17;
export const isOid = (n) => !!n && n.cls === UNIVERSAL && n.tag === 6;
export const isInt = (n) => !!n && n.cls === UNIVERSAL && n.tag === 2;
export const isBitString = (n) => !!n && n.cls === UNIVERSAL && n.tag === 3;
export const isOctetString = (n) => !!n && n.cls === UNIVERSAL && n.tag === 4;
export const isContext = (n, tag) => !!n && n.cls === CONTEXT && n.tag === tag;

export const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

/** OID en notation pointée. Les arcs passent par BigInt : un arc forgé peut
    dépasser ce qu'un `number` représente exactement. */
export function readOid(node) {
  if (!isOid(node)) fail('notOid', node ? node.start : -1);
  const b = node.content;
  if (b.length === 0) fail('badOid', node.start);
  if (b[b.length - 1] & 0x80) fail('badOid', node.start);   // dernier octet non terminal
  const arcs = [];
  let acc = 0n;
  let started = false;
  for (let i = 0; i < b.length; i++) {
    if (!started && b[i] === 0x80) fail('badOid', node.start);   // arc non minimal
    started = true;
    acc = (acc << 7n) | BigInt(b[i] & 0x7f);
    if ((b[i] & 0x80) === 0) {
      if (arcs.length === 0) {
        const first = acc < 40n ? 0n : acc < 80n ? 1n : 2n;
        arcs.push(first.toString(), (acc - first * 40n).toString());
      } else {
        arcs.push(acc.toString());
      }
      acc = 0n;
      started = false;
    }
    if (arcs.length > 64) fail('badOid', node.start);
  }
  if (started) fail('badOid', node.start);
  return arcs.join('.');
}

/** Un entier DER, rendu en hexadécimal majuscule sans séparateur, plus sa
    valeur en BigInt. Le numéro de série d'un certificat ne tient pas dans un
    `number` : il fait jusqu'à 20 octets. */
export function readInteger(node) {
  if (!isInt(node)) fail('notInteger', node ? node.start : -1);
  const b = node.content;
  if (b.length === 0) fail('badInteger', node.start);
  if (b.length > 1 && b[0] === 0x00 && (b[1] & 0x80) === 0) fail('integerNotMinimal', node.start);
  if (b.length > 1 && b[0] === 0xff && (b[1] & 0x80) !== 0) fail('integerNotMinimal', node.start);
  const negative = (b[0] & 0x80) !== 0;
  let value = 0n;
  for (const byte of b) value = (value << 8n) | BigInt(byte);
  if (negative) value -= 1n << BigInt(8 * b.length);
  return { hex: toHex(b).toUpperCase(), value, bytes: b, negative };
}

/** Le contenu d'un BIT STRING, octets pleins. Rend aussi le nombre de bits
    inutilisés du dernier octet. */
export function readBitString(node) {
  if (!isBitString(node)) fail('notBitString', node ? node.start : -1);
  const b = node.content;
  if (b.length === 0) fail('badBitString', node.start);
  const unused = b[0];
  if (unused > 7) fail('badBitString', node.start);
  if (b.length === 1 && unused !== 0) fail('badBitString', node.start);
  return { unused, bytes: b.subarray(1), bits: (b.length - 1) * 8 - unused };
}

/** Les bits d'un BIT STRING, du plus significatif au moins, en tableau de
    booléens. C'est ce que demandent les usages de clé. */
export function bitFlags(node) {
  const { bytes, bits } = readBitString(node);
  const out = [];
  for (let i = 0; i < bits; i++) out.push(((bytes[i >> 3] >> (7 - (i & 7))) & 1) === 1);
  return out;
}

const LATIN1 = (b) => { let s = ''; for (const c of b) s += String.fromCharCode(c); return s; };

/** Une chaîne ASN.1, quelle que soit sa balise. Ce qui en sort est du texte,
    et ce texte n'est jamais interprété par l'appelant : il finit dans un
    `textContent`. Les caractères de contrôle sont neutralisés ici, pour qu'un
    sujet forgé ne puisse pas retourner un affichage. */
export function readString(node) {
  if (!node) fail('notString', -1);
  const b = node.content;
  if (b.length > 1 << 16) fail('stringTooLong', node.start);
  let text;
  if (node.cls === UNIVERSAL && node.tag === 30) {                 // BMPString : UTF-16BE
    if (b.length % 2) fail('badString', node.start);
    let s = '';
    for (let i = 0; i < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]);
    text = s;
  } else if (node.cls === UNIVERSAL && node.tag === 28) {          // UniversalString : UTF-32BE
    if (b.length % 4) fail('badString', node.start);
    let s = '';
    for (let i = 0; i < b.length; i += 4) {
      const cp = ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
      if (cp > 0x10ffff) fail('badString', node.start);
      s += String.fromCodePoint(cp);
    }
    text = s;
  } else if (node.cls === UNIVERSAL && node.tag === 20) {          // T61 : lu en latin-1, faute de mieux
    text = LATIN1(b);
  } else {
    text = new TextDecoder('utf-8').decode(b);
  }
  return sanitizeText(text);
}

/** Remplace tout caractère de contrôle, espace de largeur nulle ou marque
    bidirectionnelle par U+FFFD. Un `textContent` ne peut pas devenir du
    balisage, mais il peut devenir trompeur : un RLO glissé dans un CN retourne
    l'affichage d'un nom de domaine. */
export function sanitizeText(text) {
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    const bad = cp < 0x20 || cp === 0x7f
      || (cp >= 0x80 && cp <= 0x9f)
      || (cp >= 0x200b && cp <= 0x200f)
      || (cp >= 0x202a && cp <= 0x202e)
      || (cp >= 0x2066 && cp <= 0x2069)
      || cp === 0xfeff;
    out += bad ? '�' : ch;
  }
  return out;
}

/** UTCTime et GeneralizedTime. Rend un `Date` et le texte d'origine. Une date
    illisible est une erreur, jamais un `Invalid Date` propagé en silence. */
export function readTime(node) {
  if (!node) fail('notTime', -1);
  const utc = node.cls === UNIVERSAL && node.tag === 23;
  const gen = node.cls === UNIVERSAL && node.tag === 24;
  if (!utc && !gen) fail('notTime', node.start);
  if (node.content.length > 32) fail('badTime', node.start);
  const raw = LATIN1(node.content);

  const m = utc
    ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(Z|[+-]\d{4})$/.exec(raw)
    : /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\.\d{1,3})?(Z|[+-]\d{4})$/.exec(raw);
  if (!m) fail('badTime', node.start);

  let year = Number(m[1]);
  // RFC 5280 : en UTCTime, YY >= 50 est du XXe siècle, sinon du XXIe.
  if (utc) year += year >= 50 ? 1900 : 2000;
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6] || '0');
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) {
    fail('badTime', node.start);
  }
  let ms = Date.UTC(year, month - 1, day, hour, minute, Math.min(second, 59));
  // `Date.UTC` normalise le 31 février en 3 mars : on refuse plutôt que de
  // montrer une date que le certificat ne porte pas. Le contrôle vient avant
  // le décalage de fuseau, qui change légitimement le jour.
  const local = new Date(ms);
  if (local.getUTCMonth() !== month - 1 || local.getUTCDate() !== day) fail('badTime', node.start);

  const zone = m[7];
  if (zone !== 'Z') {
    const sign = zone[0] === '-' ? 1 : -1;
    ms += sign * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3, 5))) * 60000;
  }
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) fail('badTime', node.start);
  return { date, raw };
}

/** Une représentation textuelle de l'arbre, une ligne par nœud, indentée.
    Utile pour regarder ce qu'on vient de décoder — et testable. */
export function dump(nodes, { maxLines = 500 } = {}) {
  const lines = [];
  const walk = (list, depth) => {
    for (const n of list) {
      if (lines.length >= maxLines) return;
      let detail = '';
      try {
        if (isOid(n)) detail = ` ${readOid(n)}`;
        else if (isInt(n)) detail = ` 0x${readInteger(n).hex}`;
        else if (!n.constructed && n.content.length <= 16) detail = ` ${toHex(n.content)}`;
        else if (!n.constructed) detail = ` (${n.length} o)`;
      } catch { detail = ' ?'; }
      lines.push(`${'  '.repeat(depth)}${n.name}${detail}`);
      if (n.children) walk(n.children, depth + 1);
    }
  };
  walk(nodes, 0);
  return lines.join('\n');
}
