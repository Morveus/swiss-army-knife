/* Décodeur protobuf « brut » : lit le format sur le fil sans schéma, comme
   `protoc --decode_raw`.

   Le format encode un numéro de champ et un type sur le fil, jamais un nom ni
   un type déclaré. On ne peut donc pas *savoir* qu'un varint était un `int32`
   signé, un `sint32` zigzag ou un booléen : on rend la valeur brute et la
   liste des lectures possibles, à l'utilisateur de trancher.

   Tout ici est pur : aucune dépendance au DOM, aucune sortie réseau. Le module
   tourne aussi bien sous Node (tests) que dans le navigateur.

   Entrée réputée hostile : les longueurs, la profondeur et le nombre de champs
   viennent de l'octet lu. Chacune est bornée, la récursion est plafonnée, et
   toute incohérence lève une `ProtobufError` au lieu de planter ou de boucler. */

export class ProtobufError extends Error {
  constructor(code, offset, params = {}) {
    super(code);
    this.name = 'ProtobufError';
    this.code = code;      // clé i18n, cf. `pb.err.*`
    this.offset = offset;  // position fautive dans le tampon, en octets
    this.params = params;
  }
}

/** Bornes par défaut. Elles ne protègent pas d'une entrée « grosse » mais
    d'une entrée *forgée* : quatre octets suffisent à déclarer un champ de 2 Go. */
export const LIMITS = {
  maxBytes: 8 * 1024 * 1024, // taille du tampon accepté
  maxDepth: 24,              // imbrication de sous-messages / groupes
  maxFields: 200000,         // champs décodés, toutes profondeurs confondues
};

export const WIRE_NAMES = {
  0: 'varint', 1: 'fixed64', 2: 'bytes', 3: 'startGroup', 4: 'endGroup', 5: 'fixed32',
};

/* ------------------------------- Entrée --------------------------------- */

const HEX_STRIP = /(?:^|\s)0x|\\x|[\s,:;_-]/gi;

/** Hexadécimal tolérant : espaces, `0x`, `\x`, `:` et `-` sont du bruit. */
export function fromHex(text) {
  const clean = String(text).replace(HEX_STRIP, '');
  if (clean.length === 0) return new Uint8Array(0);
  if (!/^[0-9a-fA-F]+$/.test(clean)) throw new ProtobufError('pb.err.hex', 0);
  if (clean.length % 2 !== 0) throw new ProtobufError('pb.err.hexOdd', 0);
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Base64 standard ou URL-safe, remplissage optionnel. */
export function fromBase64(text) {
  const clean = String(text).replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (clean.length === 0) return new Uint8Array(0);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) throw new ProtobufError('pb.err.base64', 0);
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  let binary;
  try { binary = atob(padded); } catch { throw new ProtobufError('pb.err.base64', 0); }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < out.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/** Devine le format d'un collage. L'hexadécimal l'emporte quand les deux
    lectures sont possibles : « deadbeef » est bien plus souvent de l'hexa. */
export function detectFormat(text) {
  const s = String(text).trim();
  if (!s) return 'empty';
  const hexish = s.replace(HEX_STRIP, '');
  if (hexish.length > 0 && hexish.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(hexish)) return 'hex';
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(s.replace(/\s+/g, ''))) return 'base64';
  return 'unknown';
}

export function parseInput(text, format = 'auto') {
  const mode = format === 'auto' ? detectFormat(text) : format;
  if (mode === 'empty') return new Uint8Array(0);
  if (mode === 'hex') return fromHex(text);
  if (mode === 'base64') return fromBase64(text);
  throw new ProtobufError('pb.err.format', 0);
}

export const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/* ------------------------------ Primitives ------------------------------- */

/** Lit un varint à partir de `pos`. Renvoie `{ value: BigInt, next }`.
    Dix octets au maximum : au-delà, la valeur ne tiendrait pas sur 64 bits et
    l'encodage est invalide — c'est aussi ce qui garantit la terminaison. */
function readVarint(buf, pos, end = buf.length) {
  let value = 0n;
  let shift = 0n;
  let i = pos;
  for (let count = 0; count < 10; count += 1) {
    if (i >= end) throw new ProtobufError('pb.err.truncatedVarint', pos);
    const byte = buf[i];
    i += 1;
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: BigInt.asUintN(64, value), next: i };
    shift += 7n;
  }
  throw new ProtobufError('pb.err.varintTooLong', pos);
}

const asInt64 = (v) => BigInt.asIntN(64, v);
const asInt32 = (v) => BigInt.asIntN(32, v);
/** ZigZag : les petits négatifs redeviennent de petits nombres. */
const zigzag = (v) => (v >> 1n) ^ -(v & 1n);

function readFixed(buf, pos, size, end = buf.length) {
  if (pos + size > end) throw new ProtobufError('pb.err.truncatedFixed', pos, { n: size });
  let value = 0n;
  for (let i = size - 1; i >= 0; i -= 1) value = (value << 8n) | BigInt(buf[pos + i]); // petit-boutiste
  return value;
}

const F64 = new DataView(new ArrayBuffer(8));

function bitsToDouble(bits) {
  F64.setBigUint64(0, BigInt.asUintN(64, bits), true);
  return F64.getFloat64(0, true);
}

function bitsToFloat(bits) {
  F64.setUint32(0, Number(BigInt.asUintN(32, bits)), true);
  return F64.getFloat32(0, true);
}

/* --------------------------- Interprétations ----------------------------- */

const UTF8 = new TextDecoder('utf-8', { fatal: true });

/* Caractères de contrôle, tabulation, saut de ligne et retour chariot exceptés. */
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

/** Une chaîne « présentable » : décodable en UTF-8 strict et sans caractère de
    contrôle. Un tampon binaire passe rarement ce filtre, ce qui évite de
    proposer du charabia comme lecture plausible. */
function asUtf8(bytes) {
  let text;
  try { text = UTF8.decode(bytes); } catch { return null; }
  if (CONTROL.test(text)) return null;
  return text;
}

/** Suite de varints couvrant exactement le tampon (champ répété « packed »).
    Borné par la taille du tampon : chaque tour consomme au moins un octet. */
function asPackedVarints(bytes) {
  if (bytes.length === 0 || bytes.length > 4096) return null;
  const values = [];
  let pos = 0;
  while (pos < bytes.length) {
    let read;
    try { read = readVarint(bytes, pos); } catch { return null; }
    values.push(read.value);
    pos = read.next;
  }
  return pos === bytes.length ? values : null;
}

function asPackedFixed(bytes, size) {
  if (bytes.length === 0 || bytes.length % size !== 0) return null;
  if (bytes.length / size > 1024) return null;
  const values = [];
  for (let pos = 0; pos < bytes.length; pos += size) values.push(readFixed(bytes, pos, size));
  return values;
}

/* ------------------------------- Décodage -------------------------------- */

function decodeInto(buf, start, end, depth, limits, budget, isGroup) {
  const fields = [];
  let pos = start;
  while (pos < end) {
    const tagOffset = pos;
    const tag = readVarint(buf, pos, end);
    pos = tag.next;
    const wireType = Number(tag.value & 7n);
    const number = Number(tag.value >> 3n);
    if (number === 0) throw new ProtobufError('pb.err.fieldZero', tagOffset);
    if (number > 536870911) throw new ProtobufError('pb.err.fieldRange', tagOffset, { n: number });

    if (wireType === 4) {
      if (!isGroup) throw new ProtobufError('pb.err.strayEnd', tagOffset, { n: number });
      return { fields, next: pos, endNumber: number };
    }

    // Compteur partagé par tout le décodage, tentatives de sous-messages
    // comprises : sans lui, une entrée profondément imbriquée coûterait un
    // temps exponentiel en essais.
    budget.fields += 1;
    if (budget.fields > budget.max) throw new ProtobufError('pb.err.tooManyFields', tagOffset, { n: budget.max });

    const field = { number, wireType, wireTypeName: WIRE_NAMES[wireType], offset: tagOffset };

    if (wireType === 0) {
      const v = readVarint(buf, pos, end);
      pos = v.next;
      field.raw = v.value;
      field.values = [
        { kind: 'uint64', value: v.value.toString() },
        { kind: 'int64', value: asInt64(v.value).toString() },
        { kind: 'sint64', value: zigzag(v.value).toString() },
      ];
      if (v.value <= 1n) field.values.push({ kind: 'bool', value: v.value === 1n ? 'true' : 'false' });
    } else if (wireType === 1) {
      field.raw = readFixed(buf, pos, 8, end);
      pos += 8;
      field.values = [
        { kind: 'fixed64', value: field.raw.toString() },
        { kind: 'sfixed64', value: asInt64(field.raw).toString() },
        { kind: 'double', value: String(bitsToDouble(field.raw)) },
      ];
    } else if (wireType === 5) {
      field.raw = readFixed(buf, pos, 4, end);
      pos += 4;
      field.values = [
        { kind: 'fixed32', value: field.raw.toString() },
        { kind: 'sfixed32', value: asInt32(field.raw).toString() },
        { kind: 'float', value: String(bitsToFloat(field.raw)) },
      ];
    } else if (wireType === 2) {
      const lenAt = pos;
      const len = readVarint(buf, pos, end);
      pos = len.next;
      // La longueur est *déclarée* par l'entrée : on la borne au tampon
      // restant avant de découper quoi que ce soit.
      if (len.value > BigInt(end - pos)) {
        throw new ProtobufError('pb.err.lengthOverflow', lenAt, { n: len.value.toString() });
      }
      const size = Number(len.value);
      const payload = buf.subarray(pos, pos + size);
      pos += size;
      field.bytes = payload;
      field.values = [];

      const text = asUtf8(payload);
      if (text !== null) field.values.push({ kind: 'string', value: text });

      if (size > 0 && depth < limits.maxDepth) {
        try {
          const sub = decodeInto(buf, pos - size, pos, depth + 1, limits, budget, false);
          if (sub.fields.length > 0) field.message = sub.fields;
        } catch { /* pas un sous-message : les autres lectures restent valables */ }
      }

      const packed = asPackedVarints(payload);
      if (packed && packed.length > 1) {
        field.values.push({ kind: 'packedVarint', value: packed.map((v) => v.toString()).join(', ') });
      }
      const p32 = asPackedFixed(payload, 4);
      if (p32 && p32.length > 1) {
        field.values.push({ kind: 'packedFixed32', value: p32.map((v) => String(bitsToFloat(v))).join(', ') });
      }
      const p64 = asPackedFixed(payload, 8);
      if (p64 && p64.length > 1) {
        field.values.push({ kind: 'packedFixed64', value: p64.map((v) => String(bitsToDouble(v))).join(', ') });
      }
      field.values.push({ kind: 'bytes', value: toHex(payload) });
    } else if (wireType === 3) {
      if (depth >= limits.maxDepth) throw new ProtobufError('pb.err.tooDeep', tagOffset, { n: limits.maxDepth });
      const sub = decodeInto(buf, pos, end, depth + 1, limits, budget, true);
      if (sub.endNumber !== number) throw new ProtobufError('pb.err.groupMismatch', tagOffset, { n: number });
      pos = sub.next;
      field.group = sub.fields;
      field.values = [];
    } else {
      throw new ProtobufError('pb.err.wireType', tagOffset, { n: wireType });
    }

    field.length = pos - tagOffset;
    fields.push(field);
  }
  if (isGroup) throw new ProtobufError('pb.err.groupUnclosed', start);
  return { fields, next: pos, endNumber: null };
}

/**
 * Décode un tampon protobuf sans schéma.
 * @param {Uint8Array} bytes tampon à lire
 * @param {{maxBytes?:number,maxDepth?:number,maxFields?:number}} [options] bornes
 * @returns {{fields:Array, size:number, count:number}}
 */
export function decode(bytes, options = {}) {
  const limits = { ...LIMITS, ...options };
  if (!(bytes instanceof Uint8Array)) throw new ProtobufError('pb.err.input', 0);
  if (bytes.length > limits.maxBytes) throw new ProtobufError('pb.err.tooBig', 0, { n: limits.maxBytes });
  const budget = { fields: 0, max: limits.maxFields };
  const { fields } = decodeInto(bytes, 0, bytes.length, 0, limits, budget, false);
  return { fields, size: bytes.length, count: budget.fields };
}

/** Rendu texte, à la `protoc --decode_raw`. */
export function toText(fields, indent = 0) {
  const out = [];
  const pad = '  '.repeat(indent);
  for (const f of fields) {
    const nested = f.message || f.group;
    if (nested) {
      out.push(`${pad}${f.number} {`);
      const inner = toText(nested, indent + 1);
      if (inner) out.push(inner);
      out.push(`${pad}}`);
    } else {
      const first = f.values[0];
      const shown = !first ? '' : (first.kind === 'string' ? JSON.stringify(first.value) : first.value);
      out.push(`${pad}${f.number}: ${shown}`);
    }
  }
  return out.join('\n');
}

/** Nombre total de champs et profondeur atteinte, pour l'affichage. */
export function stats(fields, depth = 1) {
  let count = 0;
  let max = fields.length === 0 ? depth - 1 : depth;
  for (const f of fields) {
    count += 1;
    const nested = f.message || f.group;
    if (nested) {
      const s = stats(nested, depth + 1);
      count += s.count;
      max = Math.max(max, s.depth);
    }
  }
  return { count, depth: max };
}
