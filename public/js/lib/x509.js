/* Lecture d'un certificat X.509 et d'une demande de signature (PKCS#10).

   Tout est construit au-dessus de `asn1.js`, qui pose les bornes. Ici, on ne
   fait que donner un sens aux nœuds : sujet, émetteur, validité, clé publique,
   extensions.

   Ce module **décode**, il ne valide rien. Il ne vérifie aucune signature, ne
   remonte aucune chaîne jusqu'à un magasin de confiance, n'interroge aucune
   CRL ni OCSP — il n'y a pas de réseau ici, et il n'y en aura pas. Le seul
   verdict qu'il rend est celui de la période de validité, et il est nommé
   comme tel : « dans sa période de validité », jamais « certificat valide ».

   Rien de ce qui sort d'ici n'est du HTML. Ce sont des chaînes, nettoyées par
   `sanitizeText`, destinées à un `textContent`. */

import {
  Asn1Error, CONTEXT, UNIVERSAL, bitFlags, isBitString, isContext, isInt, isOctetString,
  isOid, isSeq, isSet, parseOne, readBitString, readInteger, readOid, readString,
  readTime, sanitizeText, toHex,
} from './asn1.js';

export { Asn1Error, dump, parseDer, parseOne } from './asn1.js';

/** Une entrée collée : au-delà, ce n'est plus une chaîne de certificats. */
export const MAX_PEM = 1024 * 1024;
/** Un lot raisonnable de blocs PEM dans un même collage. */
export const MAX_BLOCKS = 64;

export class X509Error extends Error {
  constructor(code, params = null) {
    super(code);
    this.name = 'X509Error';
    this.code = code;
    this.params = params;
  }
}

const fail = (code, params) => { throw new X509Error(code, params); };

/* ------------------------------ Les tables OID ----------------------------- */

/* `__proto__: null` partout : ces tables sont interrogées avec une chaîne
   venue du fichier déposé. Un OID nommé `__proto__` ne doit rien trouver
   d'autre que `undefined`. */

/** Attributs d'un nom distinctif. La forme courte est celle de RFC 4514 quand
    elle existe. */
export const ATTR_OIDS = Object.freeze({
  __proto__: null,
  '2.5.4.3': 'CN',
  '2.5.4.4': 'SN',
  '2.5.4.5': 'serialNumber',
  '2.5.4.6': 'C',
  '2.5.4.7': 'L',
  '2.5.4.8': 'ST',
  '2.5.4.9': 'street',
  '2.5.4.10': 'O',
  '2.5.4.11': 'OU',
  '2.5.4.12': 'title',
  '2.5.4.15': 'businessCategory',
  '2.5.4.17': 'postalCode',
  '2.5.4.42': 'GN',
  '2.5.4.43': 'initials',
  '2.5.4.44': 'generationQualifier',
  '2.5.4.46': 'dnQualifier',
  '2.5.4.65': 'pseudonym',
  '2.5.4.97': 'organizationIdentifier',
  '0.9.2342.19200300.100.1.1': 'UID',
  '0.9.2342.19200300.100.1.25': 'DC',
  '1.2.840.113549.1.9.1': 'emailAddress',
  '1.3.6.1.4.1.311.60.2.1.1': 'jurisdictionL',
  '1.3.6.1.4.1.311.60.2.1.2': 'jurisdictionST',
  '1.3.6.1.4.1.311.60.2.1.3': 'jurisdictionC',
});

/** Algorithmes de signature. La valeur est le nom lisible ; l'OID reste
    affiché à côté, pour qu'un nom manquant ne cache jamais la donnée. */
export const SIG_OIDS = Object.freeze({
  __proto__: null,
  '1.2.840.113549.1.1.1': 'RSA',
  '1.2.840.113549.1.1.4': 'MD5 avec RSA',
  '1.2.840.113549.1.1.5': 'SHA-1 avec RSA',
  '1.2.840.113549.1.1.10': 'RSASSA-PSS',
  '1.2.840.113549.1.1.11': 'SHA-256 avec RSA',
  '1.2.840.113549.1.1.12': 'SHA-384 avec RSA',
  '1.2.840.113549.1.1.13': 'SHA-512 avec RSA',
  '1.2.840.113549.1.1.14': 'SHA-224 avec RSA',
  '1.2.840.10040.4.3': 'SHA-1 avec DSA',
  '2.16.840.1.101.3.4.3.2': 'SHA-256 avec DSA',
  '1.2.840.10045.4.1': 'SHA-1 avec ECDSA',
  '1.2.840.10045.4.3.1': 'SHA-224 avec ECDSA',
  '1.2.840.10045.4.3.2': 'SHA-256 avec ECDSA',
  '1.2.840.10045.4.3.3': 'SHA-384 avec ECDSA',
  '1.2.840.10045.4.3.4': 'SHA-512 avec ECDSA',
  '1.3.101.112': 'Ed25519',
  '1.3.101.113': 'Ed448',
  '2.16.840.1.101.3.4.3.14': 'SHA3-256 avec RSA',
  '2.16.840.1.101.3.4.3.15': 'SHA3-384 avec RSA',
  '2.16.840.1.101.3.4.3.16': 'SHA3-512 avec RSA',
});

/** Algorithmes de clé publique. */
export const KEY_OIDS = Object.freeze({
  __proto__: null,
  '1.2.840.113549.1.1.1': 'RSA',
  '1.2.840.113549.1.1.10': 'RSASSA-PSS',
  '1.2.840.10040.4.1': 'DSA',
  '1.2.840.10045.2.1': 'EC',
  '1.2.840.10046.2.1': 'DH',
  '1.3.101.110': 'X25519',
  '1.3.101.111': 'X448',
  '1.3.101.112': 'Ed25519',
  '1.3.101.113': 'Ed448',
});

/** Courbes elliptiques nommées, avec la taille du corps en bits. */
export const CURVE_OIDS = Object.freeze({
  __proto__: null,
  '1.2.840.10045.3.1.1': { name: 'secp192r1 (P-192)', bits: 192 },
  '1.2.840.10045.3.1.7': { name: 'secp256r1 (P-256)', bits: 256 },
  '1.3.132.0.10': { name: 'secp256k1', bits: 256 },
  '1.3.132.0.33': { name: 'secp224r1 (P-224)', bits: 224 },
  '1.3.132.0.34': { name: 'secp384r1 (P-384)', bits: 384 },
  '1.3.132.0.35': { name: 'secp521r1 (P-521)', bits: 521 },
  '1.3.36.3.3.2.8.1.1.7': { name: 'brainpoolP256r1', bits: 256 },
  '1.3.36.3.3.2.8.1.1.11': { name: 'brainpoolP384r1', bits: 384 },
  '1.3.36.3.3.2.8.1.1.13': { name: 'brainpoolP512r1', bits: 512 },
});

/** Usages étendus de clé. */
export const EKU_OIDS = Object.freeze({
  __proto__: null,
  '2.5.29.37.0': 'anyExtendedKeyUsage',
  '1.3.6.1.5.5.7.3.1': 'serverAuth',
  '1.3.6.1.5.5.7.3.2': 'clientAuth',
  '1.3.6.1.5.5.7.3.3': 'codeSigning',
  '1.3.6.1.5.5.7.3.4': 'emailProtection',
  '1.3.6.1.5.5.7.3.5': 'ipsecEndSystem',
  '1.3.6.1.5.5.7.3.6': 'ipsecTunnel',
  '1.3.6.1.5.5.7.3.7': 'ipsecUser',
  '1.3.6.1.5.5.7.3.8': 'timeStamping',
  '1.3.6.1.5.5.7.3.9': 'OCSPSigning',
  '1.3.6.1.4.1.311.10.3.4': 'msEFS',
  '1.3.6.1.4.1.311.20.2.2': 'msSmartCardLogon',
});

/** Extensions connues. Le nom sert de clé i18n côté interface. */
export const EXT_OIDS = Object.freeze({
  __proto__: null,
  '2.5.29.14': 'subjectKeyIdentifier',
  '2.5.29.15': 'keyUsage',
  '2.5.29.17': 'subjectAltName',
  '2.5.29.18': 'issuerAltName',
  '2.5.29.19': 'basicConstraints',
  '2.5.29.30': 'nameConstraints',
  '2.5.29.31': 'cRLDistributionPoints',
  '2.5.29.32': 'certificatePolicies',
  '2.5.29.35': 'authorityKeyIdentifier',
  '2.5.29.37': 'extKeyUsage',
  '1.3.6.1.5.5.7.1.1': 'authorityInfoAccess',
  '1.3.6.1.5.5.7.1.24': 'tlsFeature',
  '1.3.6.1.4.1.11129.2.4.2': 'signedCertificateTimestamps',
  '2.5.29.9': 'subjectDirectoryAttributes',
  '2.5.29.36': 'policyConstraints',
  '2.5.29.54': 'inhibitAnyPolicy',
});

/** Méthodes d'accès de l'AIA. */
export const AIA_OIDS = Object.freeze({
  __proto__: null,
  '1.3.6.1.5.5.7.48.1': 'OCSP',
  '1.3.6.1.5.5.7.48.2': 'caIssuers',
});

/** Les neuf bits de `KeyUsage`, dans l'ordre de RFC 5280. */
export const KEY_USAGE_BITS = Object.freeze([
  'digitalSignature', 'nonRepudiation', 'keyEncipherment', 'dataEncipherment',
  'keyAgreement', 'keyCertSign', 'cRLSign', 'encipherOnly', 'decipherOnly',
]);

const named = (table, oid) => (Object.hasOwn(table, oid) ? table[oid] : null);

export const sigName = (oid) => named(SIG_OIDS, oid);
export const keyName = (oid) => named(KEY_OIDS, oid);
export const extName = (oid) => named(EXT_OIDS, oid);

/* --------------------------------- Le PEM --------------------------------- */

const PEM_BLOCK = /-----BEGIN ([A-Z0-9 ]{0,64})-----([\s\S]*?)-----END \1-----/g;

/** Les étiquettes que l'outil sait lire. Une clé privée n'en fait pas partie,
    et c'est délibéré : il n'y a aucune raison d'en coller une ici. */
export const CERT_LABELS = Object.freeze(['CERTIFICATE', 'X509 CERTIFICATE', 'TRUSTED CERTIFICATE']);
export const CSR_LABELS = Object.freeze(['CERTIFICATE REQUEST', 'NEW CERTIFICATE REQUEST']);

const B64_ALPHABET = /^[A-Za-z0-9+/=\s]*$/;

/** Base64 → octets, sans passer par `atob` (absent de Node) ni par une
    dépendance. Refuse tout caractère hors alphabet plutôt que de l'ignorer. */
export function b64ToBytes(text) {
  if (!B64_ALPHABET.test(text)) fail('badBase64');
  const clean = text.replace(/\s+/g, '');
  const body = clean.replace(/=+$/, '');
  if (clean.length % 4 !== 0 || clean.length - body.length > 2) fail('badBase64');
  if (/=/.test(body)) fail('badBase64');
  const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const out = new Uint8Array(Math.floor((body.length * 6) / 8));
  let acc = 0;
  let bits = 0;
  let i = 0;
  for (const ch of body) {
    const v = CHARS.indexOf(ch);
    if (v < 0) fail('badBase64');
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[i++] = (acc >> bits) & 0xff;
    }
  }
  return out.subarray(0, i);
}

/** Une clé privée dans le collage. L'outil ne la décode pas, et surtout il ne
    la persiste pas : c'est la seule catégorie de contenu que cet outil peut
    voir passer et qui est un secret. */
export const hasPrivateKeyBlock = (text) => /-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----/.test(String(text));

/** Découpe un collage en blocs PEM. Rend `[{ label, bytes }]`. Un texte sans
    aucun `-----BEGIN` est refusé : on ne devine pas du DER dans du texte. */
export function parsePem(text) {
  if (typeof text !== 'string') fail('notText');
  if (text.length > MAX_PEM) fail('pemTooLarge');
  const out = [];
  PEM_BLOCK.lastIndex = 0;
  let m = PEM_BLOCK.exec(text);
  while (m) {
    if (out.length >= MAX_BLOCKS) fail('tooManyBlocks', { max: MAX_BLOCKS });
    out.push({ label: m[1].trim(), bytes: b64ToBytes(m[2]) });
    m = PEM_BLOCK.exec(text);
  }
  if (out.length === 0) fail('noPemBlock');
  return out;
}

/* ---------------------------------- Le nom --------------------------------- */

/** Échappement RFC 4514, pour que la forme « CN=…, O=… » reste sans ambiguïté
    quand une valeur contient une virgule ou un signe égal. */
export function escapeRdnValue(value) {
  let out = value
    .replace(/([\\+"<>;,=])/g, '\\$1')
    .replace(/\0/g, '\\00');
  if (out.startsWith('#') || out.startsWith(' ')) out = `\\${out}`;
  if (out.endsWith(' ')) out = `${out.slice(0, -1)}\\ `;
  return out;
}

/** Un `Name` X.501 : une suite de RDN, chacun un ensemble d'attributs.
    Rend `{ parts: [{ oid, short, value }], text }`. */
export function readName(node) {
  if (!isSeq(node)) fail('badName');
  const parts = [];
  for (const rdn of node.children) {
    if (!isSet(rdn)) fail('badName');
    for (const atv of rdn.children) {
      if (!isSeq(atv) || atv.children.length < 2) fail('badName');
      const oid = readOid(atv.children[0]);
      const valueNode = atv.children[1];
      const value = valueNode.constructed
        ? `#${toHex(valueNode.content).toUpperCase()}`
        : readString(valueNode);
      parts.push({ oid, short: named(ATTR_OIDS, oid) || oid, value });
    }
  }
  // L'ordre d'affichage suit celui du certificat : c'est ce que montre
  // `openssl x509 -subject`, et le comparer à une autre sortie doit marcher.
  const text = parts.map((p) => `${p.short}=${escapeRdnValue(p.value)}`).join(', ');
  return { parts, text };
}

/** Le CN, quand il existe : c'est ce qu'on lit en premier dans une liste. */
export const commonName = (name) => {
  const cn = name.parts.find((p) => p.oid === '2.5.4.3');
  return cn ? cn.value : (name.text || '');
};

/* ------------------------------ L'algorithme ------------------------------- */

function readAlgorithm(node) {
  if (!isSeq(node) || node.children.length === 0) fail('badAlgorithm');
  const oid = readOid(node.children[0]);
  const params = node.children[1] || null;
  return { oid, name: named(SIG_OIDS, oid) || named(KEY_OIDS, oid), params };
}

/* ----------------------------- La clé publique ----------------------------- */

/** La taille utile d'un module RSA : la longueur en bits de l'entier, sans les
    zéros de tête que le codage DER ajoute pour le signe. */
function bigIntBits(value) {
  let n = value < 0n ? -value : value;
  let bits = 0;
  while (n > 0n) { n >>= 1n; bits++; }
  return bits;
}

/** `SubjectPublicKeyInfo` : l'algorithme, ses paramètres, et ce qu'on peut
    dire de la taille de la clé. */
export function readPublicKey(node) {
  if (!isSeq(node) || node.children.length < 2) fail('badPublicKey');
  const algo = readAlgorithm(node.children[0]);
  const bitString = node.children[1];
  if (!isBitString(bitString)) fail('badPublicKey');
  const { bytes } = readBitString(bitString);

  const out = {
    oid: algo.oid,
    algorithm: named(KEY_OIDS, algo.oid) || algo.oid,
    bits: null,
    curve: null,
    exponent: null,
    bytes,
  };

  if (algo.oid === '1.2.840.113549.1.1.1' || algo.oid === '1.2.840.113549.1.1.10') {
    // RSAPublicKey ::= SEQUENCE { modulus INTEGER, publicExponent INTEGER }
    try {
      const key = parseOne(bytes);
      if (isSeq(key) && key.children.length >= 2) {
        const modulus = readInteger(key.children[0]);
        out.bits = bigIntBits(modulus.value);
        out.exponent = readInteger(key.children[1]).value.toString();
      }
    } catch { out.bits = null; }
  } else if (algo.oid === '1.2.840.10045.2.1') {
    if (isOid(algo.params)) {
      const oid = readOid(algo.params);
      const curve = named(CURVE_OIDS, oid);
      out.curve = curve ? curve.name : oid;
      out.bits = curve ? curve.bits : null;
    } else {
      out.curve = null;             // courbe explicite : on ne la nomme pas
    }
    if (out.bits === null && bytes.length > 1 && bytes[0] === 0x04) {
      out.bits = ((bytes.length - 1) / 2) * 8;     // point non compressé
    }
  } else if (algo.oid === '1.3.101.112' || algo.oid === '1.3.101.110') {
    out.bits = 256;
  } else if (algo.oid === '1.3.101.113') {
    out.bits = 456;
  } else if (algo.oid === '1.3.101.111') {
    out.bits = 448;
  } else if (algo.oid === '1.2.840.10040.4.1' && isSeq(algo.params)) {
    try { out.bits = bigIntBits(readInteger(algo.params.children[0]).value); } catch { out.bits = null; }
  }
  return out;
}

/* ------------------------------ Les extensions ----------------------------- */

/** GeneralName ::= CHOICE. On rend `{ kind, value }`, jamais un `href` :
    l'interface décide seule de ce qu'elle rend cliquable. */
function readGeneralName(node) {
  if (node.cls !== CONTEXT) return { kind: 'other', value: toHex(node.content) };
  switch (node.tag) {
    case 0: return { kind: 'othername', value: `OID ${otherNameOid(node)}` };
    case 1: return { kind: 'email', value: sanitizeText(utf8(node.content)) };
    case 2: return { kind: 'dns', value: sanitizeText(utf8(node.content)) };
    case 4: {
      try { return { kind: 'dirname', value: readName(node.children[0]).text }; }
      catch { return { kind: 'dirname', value: toHex(node.content) }; }
    }
    case 6: return { kind: 'uri', value: sanitizeText(utf8(node.content)) };
    case 7: return { kind: 'ip', value: formatIp(node.content) };
    case 8: {
      try { return { kind: 'rid', value: readOid({ ...node, cls: UNIVERSAL, tag: 6 }) }; }
      catch { return { kind: 'rid', value: toHex(node.content) }; }
    }
    default: return { kind: 'other', value: toHex(node.content) };
  }
}

const utf8 = (bytes) => new TextDecoder('utf-8').decode(bytes);

function otherNameOid(node) {
  try { return readOid(node.children[0]); } catch { return '?'; }
}

/** Une adresse IP telle qu'un SAN la porte : 4 octets en v4, 16 en v6. Les
    autres longueurs (8 et 32 octets pour un masque de contrainte) sont rendues
    en deux moitiés. */
export function formatIp(bytes) {
  if (bytes.length === 4) return [...bytes].join('.');
  if (bytes.length === 16) return formatIpv6(bytes);
  if (bytes.length === 8) return `${formatIp(bytes.subarray(0, 4))}/${formatIp(bytes.subarray(4))}`;
  if (bytes.length === 32) return `${formatIpv6(bytes.subarray(0, 16))}/${formatIpv6(bytes.subarray(16))}`;
  return toHex(bytes);
}

function formatIpv6(bytes) {
  const groups = [];
  for (let i = 0; i < 16; i += 2) groups.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));
  // Compression de la plus longue suite de zéros, comme le veut RFC 5952.
  let bestStart = -1;
  let bestLen = 0;
  let start = -1;
  for (let i = 0; i <= groups.length; i++) {
    if (i < groups.length && groups[i] === '0') {
      if (start < 0) start = i;
    } else if (start >= 0) {
      const len = i - start;
      if (len > bestLen) { bestLen = len; bestStart = start; }
      start = -1;
    }
  }
  if (bestLen < 2) return groups.join(':');
  return `${groups.slice(0, bestStart).join(':')}::${groups.slice(bestStart + bestLen).join(':')}`;
}

const hexColon = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':');

/** Décode le contenu d'une extension connue. Rend `{ kind, ...détails }` ;
    `kind` vaut `'raw'` quand l'extension n'est pas reconnue ou que son contenu
    ne se laisse pas lire — un contenu illisible n'interrompt jamais la lecture
    du certificat. */
function decodeExtension(oid, bytes) {
  const value = parseOne(bytes);
  switch (oid) {
    case '2.5.29.15': {
      const flags = bitFlags(value);
      return {
        kind: 'keyUsage',
        usages: KEY_USAGE_BITS.filter((_, i) => flags[i]),
      };
    }
    case '2.5.29.37': {
      if (!isSeq(value)) fail('badExtension');
      return {
        kind: 'extKeyUsage',
        usages: value.children.map((c) => {
          const id = readOid(c);
          return { oid: id, name: named(EKU_OIDS, id) };
        }),
      };
    }
    case '2.5.29.19': {
      if (!isSeq(value)) fail('badExtension');
      let ca = false;
      let pathLen = null;
      for (const c of value.children) {
        if (c.cls === UNIVERSAL && c.tag === 1) ca = c.content.some((b) => b !== 0);
        else if (isInt(c)) pathLen = readInteger(c).value.toString();
      }
      return { kind: 'basicConstraints', ca, pathLen };
    }
    case '2.5.29.17':
    case '2.5.29.18': {
      if (!isSeq(value)) fail('badExtension');
      return { kind: 'generalNames', names: value.children.map(readGeneralName) };
    }
    case '2.5.29.14':
      if (!isOctetString(value)) fail('badExtension');
      return { kind: 'keyId', id: hexColon(value.content) };
    case '2.5.29.35': {
      if (!isSeq(value)) fail('badExtension');
      const out = { kind: 'authorityKeyId', id: null, serial: null, names: [] };
      for (const c of value.children) {
        if (isContext(c, 0)) out.id = hexColon(c.content);
        else if (isContext(c, 1) && c.children) out.names = c.children.map(readGeneralName);
        else if (isContext(c, 2)) out.serial = toHex(c.content).toUpperCase();
      }
      return out;
    }
    case '2.5.29.31': {
      if (!isSeq(value)) fail('badExtension');
      const points = [];
      for (const dp of value.children) {
        if (!isSeq(dp)) continue;
        for (const field of dp.children) {
          if (!isContext(field, 0) || !field.children) continue;
          for (const nameForm of field.children) {
            if (isContext(nameForm, 0) && nameForm.children) {
              for (const gn of nameForm.children) points.push(readGeneralName(gn));
            }
          }
        }
      }
      return { kind: 'crlDistribution', points };
    }
    case '1.3.6.1.5.5.7.1.1': {
      if (!isSeq(value)) fail('badExtension');
      const entries = [];
      for (const desc of value.children) {
        if (!isSeq(desc) || desc.children.length < 2) continue;
        const method = readOid(desc.children[0]);
        entries.push({
          method,
          methodName: named(AIA_OIDS, method),
          location: readGeneralName(desc.children[1]),
        });
      }
      return { kind: 'aia', entries };
    }
    case '2.5.29.32': {
      if (!isSeq(value)) fail('badExtension');
      return {
        kind: 'policies',
        policies: value.children
          .filter((p) => isSeq(p) && p.children.length)
          .map((p) => readOid(p.children[0])),
      };
    }
    default:
      return { kind: 'raw' };
  }
}

function readExtensions(node) {
  if (!isSeq(node)) fail('badExtensions');
  const out = [];
  for (const ext of node.children) {
    if (!isSeq(ext) || ext.children.length < 2) fail('badExtensions');
    const oid = readOid(ext.children[0]);
    let critical = false;
    let valueNode = ext.children[1];
    if (valueNode.cls === UNIVERSAL && valueNode.tag === 1) {
      critical = valueNode.content.some((b) => b !== 0);
      valueNode = ext.children[2];
    }
    if (!isOctetString(valueNode)) fail('badExtensions');
    const entry = {
      oid,
      name: named(EXT_OIDS, oid),
      critical,
      raw: toHex(valueNode.content),
      decoded: null,
      error: null,
    };
    try {
      entry.decoded = decodeExtension(oid, valueNode.content);
    } catch (e) {
      // Une extension illisible est signalée, pas fatale : le reste du
      // certificat se lit très bien sans elle.
      entry.decoded = { kind: 'raw' };
      entry.error = e instanceof Asn1Error || e instanceof X509Error ? e.code : 'badExtension';
    }
    out.push(entry);
  }
  return out;
}

/* ------------------------------ Le certificat ------------------------------ */

/** Décode un certificat X.509 depuis son DER. */
export function decodeCertificate(der) {
  const root = parseOne(der);
  if (!isSeq(root) || root.children.length !== 3) fail('notCertificate');
  const [tbs, sigAlgNode, sigNode] = root.children;
  if (!isSeq(tbs) || !isBitString(sigNode)) fail('notCertificate');

  const kids = [...tbs.children];
  let i = 0;
  let version = 1;
  if (isContext(kids[0], 0)) {
    const v = kids[0].children && kids[0].children[0];
    version = isInt(v) ? Number(readInteger(v).value) + 1 : 1;
    if (version < 1 || version > 3) fail('badVersion');
    i = 1;
  }
  if (kids.length < i + 6) fail('notCertificate');

  const serialInt = readInteger(kids[i++]);
  // DER ajoute un 0x00 de tête aux entiers positifs dont le premier bit est à
  // 1. `openssl x509 -serial` ne le montre pas, et une empreinte de série se
  // compare : on affiche la magnitude, pas le codage.
  const serial = serialInt.negative
    ? serialInt.hex
    : (() => {
      const h = serialInt.value.toString(16).toUpperCase();
      return h.length % 2 ? `0${h}` : h;
    })();
  const innerAlgo = readAlgorithm(kids[i++]);
  const issuer = readName(kids[i++]);

  const validityNode = kids[i++];
  if (!isSeq(validityNode) || validityNode.children.length !== 2) fail('badValidity');
  const notBefore = readTime(validityNode.children[0]);
  const notAfter = readTime(validityNode.children[1]);

  const subject = readName(kids[i++]);
  const publicKey = readPublicKey(kids[i++]);

  let extensions = [];
  for (; i < kids.length; i++) {
    if (isContext(kids[i], 3) && kids[i].children && kids[i].children[0]) {
      extensions = readExtensions(kids[i].children[0]);
    }
  }

  const outerAlgo = readAlgorithm(sigAlgNode);
  // RFC 5280 §4.1.1.2 : les deux algorithmes doivent coïncider. Une différence
  // n'est pas une erreur de lecture, c'est un fait à montrer.
  const algoMismatch = outerAlgo.oid !== innerAlgo.oid;

  return {
    type: 'certificate',
    version,
    serial: { hex: serial, decimal: serialInt.value.toString() },
    signature: { oid: outerAlgo.oid, name: named(SIG_OIDS, outerAlgo.oid), algoMismatch },
    issuer,
    subject,
    validity: { notBefore: notBefore.date, notAfter: notAfter.date },
    publicKey,
    extensions,
    selfIssued: issuer.text === subject.text,
    bytes: der,
    tbsBytes: der.subarray(tbs.start, tbs.end),
    signatureBits: readBitString(sigNode).bytes.length * 8,
  };
}

/* -------------------------------- La demande ------------------------------- */

/** Décode une demande de signature PKCS#10. */
export function decodeCsr(der) {
  const root = parseOne(der);
  if (!isSeq(root) || root.children.length !== 3) fail('notCsr');
  const [info, sigAlgNode, sigNode] = root.children;
  if (!isSeq(info) || info.children.length < 3 || !isBitString(sigNode)) fail('notCsr');

  const version = Number(readInteger(info.children[0]).value);
  const subject = readName(info.children[1]);
  const publicKey = readPublicKey(info.children[2]);

  // Les extensions demandées voyagent dans l'attribut extensionRequest.
  let extensions = [];
  const attributes = [];
  const attrNode = info.children[3];
  if (isContext(attrNode, 0) && attrNode.children) {
    for (const attr of attrNode.children) {
      if (!isSeq(attr) || attr.children.length < 2) continue;
      const oid = readOid(attr.children[0]);
      attributes.push(oid);
      if (oid === '1.2.840.113549.1.9.14' && isSet(attr.children[1]) && attr.children[1].children[0]) {
        try { extensions = readExtensions(attr.children[1].children[0]); } catch { extensions = []; }
      }
    }
  }

  const algo = readAlgorithm(sigAlgNode);
  return {
    type: 'csr',
    version: version + 1,
    subject,
    publicKey,
    attributes,
    extensions,
    signature: { oid: algo.oid, name: named(SIG_OIDS, algo.oid), algoMismatch: false },
    bytes: der,
    signatureBits: readBitString(sigNode).bytes.length * 8,
  };
}

/** Reconnaît un certificat d'une demande sans se fier à l'étiquette PEM : le
    DER dit lui-même ce qu'il est. Un certificat a trois éléments dont le
    premier est un TBS commençant par une version ou un entier de série ; une
    demande commence par un entier de version nu. */
export function decodeAny(der, hint = null) {
  if (hint === 'csr') return decodeCsr(der);
  if (hint === 'certificate') return decodeCertificate(der);
  try { return decodeCertificate(der); } catch { /* on tente l'autre forme */ }
  return decodeCsr(der);
}

/* -------------------------------- L'état ---------------------------------- */

export const VALIDITY = Object.freeze({ VALID: 'valid', EXPIRED: 'expired', FUTURE: 'future' });

/** L'état de la **période de validité**, et rien d'autre. Aucune signature
    n'est vérifiée, aucune chaîne remontée, aucune révocation consultée. */
export function validityState(cert, now = new Date()) {
  const t = now.getTime();
  const from = cert.validity.notBefore.getTime();
  const to = cert.validity.notAfter.getTime();
  if (t < from) return VALIDITY.FUTURE;
  if (t > to) return VALIDITY.EXPIRED;
  return VALIDITY.VALID;
}

/** Le nombre de jours entiers restants (négatif une fois expiré). */
export function daysLeft(cert, now = new Date()) {
  const ms = cert.validity.notAfter.getTime() - now.getTime();
  return Math.trunc(ms / 86400000);
}

/* -------------------------------- La chaîne -------------------------------- */

/** Un identifiant de clé, quand l'extension est là : c'est ce qui permet de
    dire mieux qu'un nom si deux certificats se répondent. */
const findExt = (item, oid) => (item.extensions || []).find((e) => e.oid === oid) || null;

export const subjectKeyId = (item) => {
  const e = findExt(item, '2.5.29.14');
  return e && e.decoded && e.decoded.kind === 'keyId' ? e.decoded.id : null;
};

export const authorityKeyId = (item) => {
  const e = findExt(item, '2.5.29.35');
  return e && e.decoded && e.decoded.kind === 'authorityKeyId' ? e.decoded.id : null;
};

export const basicConstraints = (item) => {
  const e = findExt(item, '2.5.29.19');
  return e && e.decoded && e.decoded.kind === 'basicConstraints' ? e.decoded : null;
};

/** L'ordre d'une chaîne, tel que TLS l'attend : la feuille d'abord, puis
    chaque émetteur. On ne vérifie aucune signature — seulement que le nom (et
    l'identifiant de clé, quand les deux extensions sont présentes) du maillon
    suivant est bien celui qui a émis le précédent. */
export function checkChainOrder(items) {
  const certs = items.filter((x) => x.type === 'certificate');
  const links = [];
  for (let i = 0; i + 1 < certs.length; i++) {
    const child = certs[i];
    const parent = certs[i + 1];
    const nameMatch = child.issuer.text === parent.subject.text;
    const akid = authorityKeyId(child);
    const skid = subjectKeyId(parent);
    const keyMatch = akid && skid ? akid === skid : null;
    links.push({ index: i, nameMatch, keyMatch, ok: nameMatch && keyMatch !== false });
  }
  const last = certs[certs.length - 1] || null;
  return {
    count: certs.length,
    links,
    ordered: links.every((l) => l.ok),
    endsWithSelfIssued: !!last && last.selfIssued,
  };
}

/* ------------------------------ Les empreintes ----------------------------- */

/** SHA-1 et SHA-256 du DER complet, par WebCrypto — aucune primitive maison.
    C'est ce que montrent les navigateurs, et c'est ce qu'on compare. */
export async function fingerprints(bytes, subtle = globalThis.crypto && globalThis.crypto.subtle) {
  if (!subtle) fail('noWebCrypto');
  // Une vue peut ne couvrir qu'une partie de son tampon : `digest` prendrait
  // le tampon entier. D'où la copie, ici et seulement ici.
  const data = bytes.slice();
  const [sha1, sha256] = await Promise.all([
    subtle.digest('SHA-1', data),
    subtle.digest('SHA-256', data),
  ]);
  return {
    sha1: hexColon(new Uint8Array(sha1)),
    sha256: hexColon(new Uint8Array(sha256)),
  };
}

/* -------------------------------- L'analyse -------------------------------- */

const labelHint = (label) => {
  if (CERT_LABELS.includes(label)) return 'certificate';
  if (CSR_LABELS.includes(label)) return 'csr';
  return null;
};

/** Le point d'entrée de l'outil : un collage PEM (un bloc ou plusieurs) en
    entrée, une liste d'éléments décodés en sortie, plus le constat sur
    l'ordre. Un bloc illisible n'empêche pas de lire les autres. */
export function analyzePem(text, { now = new Date() } = {}) {
  const blocks = parsePem(text);
  return analyzeBlocks(blocks, { now });
}

/** Même chose depuis des blocs déjà décodés : c'est par là que passe un
    fichier DER déposé, qui n'a pas d'étiquette. */
export function analyzeBlocks(blocks, { now = new Date() } = {}) {
  const items = [];
  for (const block of blocks) {
    const hint = labelHint(block.label);
    // Une clé privée est annoncée telle quelle, et son contenu n'est jamais
    // touché : il n'y a aucune raison d'en coller une ici.
    if (!hint && /PRIVATE KEY/.test(block.label || '')) {
      items.push({ type: 'skipped', label: block.label, reason: 'privateKey' });
      continue;
    }
    try {
      const item = decodeAny(block.bytes, hint);
      item.label = block.label || null;
      item.state = item.type === 'certificate' ? validityState(item, now) : null;
      item.daysLeft = item.type === 'certificate' ? daysLeft(item, now) : null;
      items.push(item);
    } catch (e) {
      items.push({
        type: 'error',
        label: block.label || null,
        code: e instanceof Asn1Error || e instanceof X509Error ? e.code : 'badInput',
        params: e instanceof X509Error ? e.params : null,
      });
    }
  }
  return { items, chain: checkChainOrder(items) };
}
