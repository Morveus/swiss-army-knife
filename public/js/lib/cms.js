/* Lecture d'une signature CMS / PKCS#7 (RFC 5652), telle qu'un PDF signé en
   porte une dans son champ `/Contents`.

   Ce fichier lit, il ne vérifie pas. Aucune signature n'est recalculée ici,
   aucune chaîne n'est remontée jusqu'à un magasin de confiance, aucune CRL ni
   OCSP n'est interrogée — il n'y a pas de réseau dans cette application. Ce
   qui en sort est donc, mot pour mot, *ce que le fichier déclare*.

   Le décodage des certificats n'est pas réécrit : il vient de `x509.js`, et
   le lecteur DER borné vient d'`asn1.js`. Les bornes de ce dernier (taille,
   profondeur, nombre de nœuds) valent donc aussi ici, ce qui est exactement
   la raison de ne pas avoir écrit un second lecteur.

   Aucune boucle de ce fichier ne dépend d'une longueur venue de l'entrée sans
   la borner : chacune parcourt une liste de nœuds déjà produite par le
   lecteur DER, elle-même plafonnée par `MAX_NODES`. */

import {
  Asn1Error, isContext, isOctetString, isSeq, isSet, parseOne,
  readInteger, readOid, readTime, toBytes, toHex,
} from './asn1.js';
import { X509Error, decodeCertificate, readName } from './x509.js';

export class CmsError extends Error {
  constructor(code) {
    super(code);
    this.name = 'CmsError';
    this.code = code;
  }
}

const fail = (code) => { throw new CmsError(code); };

/** Au-delà, ce n'est plus une signature, c'est une entrée forgée. Une
    signature PDF réelle transporte une poignée de certificats, jamais mille. */
export const MAX_CERTIFICATES = 64;
export const MAX_SIGNERS = 16;
export const MAX_ATTRIBUTES = 64;

/* ---------------------------------- Les OID -------------------------------- */

export const OID_SIGNED_DATA = '1.2.840.113549.1.7.2';
export const OID_DATA = '1.2.840.113549.1.7.1';
export const OID_TST_INFO = '1.2.840.113549.1.9.16.1.4';

/** Attributs signés et non signés rencontrés dans une signature PDF. Le nom
    sert de clé i18n côté interface. */
export const ATTR_OIDS = Object.freeze({
  __proto__: null,
  '1.2.840.113549.1.9.3': 'contentType',
  '1.2.840.113549.1.9.4': 'messageDigest',
  '1.2.840.113549.1.9.5': 'signingTime',
  '1.2.840.113549.1.9.15': 'smimeCapabilities',
  '1.2.840.113549.1.9.16.2.12': 'signingCertificate',
  '1.2.840.113549.1.9.16.2.47': 'signingCertificateV2',
  '1.2.840.113549.1.9.16.2.14': 'timeStampToken',
  '1.2.840.113549.1.9.16.2.20': 'contentTimeStamp',
  '1.2.840.113549.1.9.16.2.15': 'signaturePolicy',
  '1.2.840.113549.1.9.16.2.21': 'certificateRefs',
  '1.2.840.113549.1.9.16.2.22': 'revocationRefs',
  '1.2.840.113549.1.9.16.2.23': 'certificateValues',
  '1.2.840.113549.1.9.16.2.24': 'revocationValues',
  '1.2.840.113583.1.1.8': 'adobeRevocation',
});

/** Les fonctions d'empreinte, avec le nom que WebCrypto leur donne. `null`
    signale une fonction que la plateforme n'expose pas : on l'affiche, mais on
    ne recalcule rien avec. */
export const DIGEST_OIDS = Object.freeze({
  __proto__: null,
  '1.3.14.3.2.26': { name: 'SHA-1', webcrypto: 'SHA-1' },
  '2.16.840.1.101.3.4.2.1': { name: 'SHA-256', webcrypto: 'SHA-256' },
  '2.16.840.1.101.3.4.2.2': { name: 'SHA-384', webcrypto: 'SHA-384' },
  '2.16.840.1.101.3.4.2.3': { name: 'SHA-512', webcrypto: 'SHA-512' },
  '2.16.840.1.101.3.4.2.4': { name: 'SHA-224', webcrypto: null },
  '2.16.840.1.101.3.4.2.7': { name: 'SHA3-256', webcrypto: null },
  '2.16.840.1.101.3.4.2.8': { name: 'SHA3-384', webcrypto: null },
  '2.16.840.1.101.3.4.2.9': { name: 'SHA3-512', webcrypto: null },
  '1.2.840.113549.2.5': { name: 'MD5', webcrypto: null },
});

/** Les algorithmes qui peuvent apparaître en `signatureAlgorithm` d'un
    `SignerInfo`. Certains porteurs n'y mettent que l'algorithme de clé
    (`rsaEncryption`), d'autres l'algorithme complet. */
export const SIGALG_OIDS = Object.freeze({
  __proto__: null,
  '1.2.840.113549.1.1.1': 'RSA',
  '1.2.840.113549.1.1.5': 'RSA-SHA1',
  '1.2.840.113549.1.1.10': 'RSASSA-PSS',
  '1.2.840.113549.1.1.11': 'RSA-SHA256',
  '1.2.840.113549.1.1.12': 'RSA-SHA384',
  '1.2.840.113549.1.1.13': 'RSA-SHA512',
  '1.2.840.10045.2.1': 'ECDSA',
  '1.2.840.10045.4.3.1': 'ECDSA-SHA224',
  '1.2.840.10045.4.3.2': 'ECDSA-SHA256',
  '1.2.840.10045.4.3.3': 'ECDSA-SHA384',
  '1.2.840.10045.4.3.4': 'ECDSA-SHA512',
  '1.3.101.112': 'Ed25519',
  '1.3.101.113': 'Ed448',
  '1.2.840.10040.4.1': 'DSA',
});

const named = (table, oid) => (Object.hasOwn(table, oid) ? table[oid] : null);

export const digestName = (oid) => named(DIGEST_OIDS, oid);
export const attrName = (oid) => named(ATTR_OIDS, oid);
export const sigAlgName = (oid) => named(SIGALG_OIDS, oid);

/* ------------------------------- Les briques ------------------------------- */

/** `AlgorithmIdentifier ::= SEQUENCE { algorithm OID, parameters ANY OPT }`. */
function readAlgorithm(node) {
  if (!isSeq(node) || !node.children.length) fail('badAlgorithm');
  return { oid: readOid(node.children[0]) };
}

/** Les attributs d'un `SET OF Attribute`, rendus par OID. Un attribut répété
    n'écrase pas le précédent : c'est un fait qu'on veut pouvoir signaler. */
function readAttributes(node) {
  const out = [];
  const kids = node.children || [];
  if (kids.length > MAX_ATTRIBUTES) fail('tooManyAttributes');
  for (const attr of kids) {
    if (!isSeq(attr) || attr.children.length < 2) fail('badAttribute');
    const oid = readOid(attr.children[0]);
    const values = attr.children[1];
    if (!isSet(values)) fail('badAttribute');
    out.push({ oid, name: named(ATTR_OIDS, oid), values: values.children || [] });
  }
  return out;
}

const findAttr = (list, oid) => list.find((a) => a.oid === oid) || null;

/** Un attribut dont on n'attend qu'une valeur. Deux valeurs pour
    `messageDigest` ou `signingTime`, c'est une entrée forgée. */
function singleValue(attr) {
  if (!attr) return null;
  if (attr.values.length !== 1) fail('badAttribute');
  return attr.values[0];
}

/* ------------------------------ Le jeton d'horodatage ---------------------- */

/** Le `TimeStampToken` d'un attribut non signé : c'est lui-même un CMS, dont
    le contenu encapsulé est un `TSTInfo`. On en lit la date et le numéro de
    série, plus les certificats de l'autorité d'horodatage.

    Une date d'horodatage vaut mieux qu'une date déclarée par le signataire —
    elle vient d'un tiers — mais tant qu'aucune chaîne n'est vérifiée, elle
    reste, elle aussi, une déclaration. L'interface le dit. */
export function decodeTimestamp(der) {
  const signed = decodeSignedData(der);
  const info = { certificates: signed.certificates, signers: signed.signers, genTime: null, serial: null, policy: null, accuracy: null };
  if (signed.encapContentType !== OID_TST_INFO || !signed.eContent) return info;

  const tst = parseOne(signed.eContent);
  if (!isSeq(tst) || tst.children.length < 5) fail('badTstInfo');
  const kids = tst.children;
  info.policy = readOid(kids[1]);
  info.serial = readInteger(kids[3]).hex;
  info.genTime = readTime(kids[4]).date;
  return info;
}

/* -------------------------------- Le SignerInfo ---------------------------- */

function readSignerInfo(u8, node) {
  if (!isSeq(node) || node.children.length < 5) fail('badSignerInfo');
  const kids = node.children;
  let i = 0;

  const version = Number(readInteger(kids[i++]).value);

  // SignerIdentifier ::= CHOICE { issuerAndSerialNumber, [0] subjectKeyIdentifier }
  const sid = kids[i++];
  const identifier = { issuer: null, serial: null, keyId: null };
  if (isSeq(sid) && sid.children.length === 2) {
    identifier.issuer = readName(sid.children[0]);
    identifier.serial = readInteger(sid.children[1]).hex;
  } else if (isContext(sid, 0)) {
    identifier.keyId = toHex(sid.content).toUpperCase();
  } else {
    fail('badSignerId');
  }

  const digest = readAlgorithm(kids[i++]);

  let signedAttrs = null;
  if (isContext(kids[i], 0)) signedAttrs = readAttributes(kids[i++]);

  const signatureAlgorithm = readAlgorithm(kids[i++]);
  const signatureNode = kids[i++];
  if (!isOctetString(signatureNode)) fail('badSignerInfo');

  let unsignedAttrs = null;
  if (isContext(kids[i], 1)) unsignedAttrs = readAttributes(kids[i++]);

  const attrs = signedAttrs || [];
  const mdNode = singleValue(findAttr(attrs, '1.2.840.113549.1.9.4'));
  const ctNode = singleValue(findAttr(attrs, '1.2.840.113549.1.9.3'));
  const stNode = singleValue(findAttr(attrs, '1.2.840.113549.1.9.5'));

  const signer = {
    version,
    identifier,
    digestAlgorithm: { oid: digest.oid, ...(named(DIGEST_OIDS, digest.oid) || { name: null, webcrypto: null }) },
    signatureAlgorithm: { oid: signatureAlgorithm.oid, name: named(SIGALG_OIDS, signatureAlgorithm.oid) },
    signatureBytes: signatureNode.content.length,
    hasSignedAttrs: !!signedAttrs,
    messageDigest: mdNode && isOctetString(mdNode) ? toHex(mdNode.content).toUpperCase() : null,
    contentType: ctNode ? readOid(ctNode) : null,
    signingTime: null,
    attributes: attrs.map((a) => ({ oid: a.oid, name: a.name })),
    unsignedAttributes: (unsignedAttrs || []).map((a) => ({ oid: a.oid, name: a.name })),
    timestamp: null,
    timestampError: null,
  };

  if (stNode) {
    // Une date illisible ne fait pas tomber la lecture du reste : elle est
    // simplement absente, et l'interface montre ce qu'elle a.
    try { signer.signingTime = readTime(stNode).date; } catch { signer.signingTime = null; }
  }

  const tsNode = unsignedAttrs ? singleValue(findAttr(unsignedAttrs, '1.2.840.113549.1.9.16.2.14')) : null;
  if (tsNode) {
    // Un jeton d'horodatage est un CMS complet : c'est le TLV entier qu'on
    // reparse, pas seulement son contenu. Illisible, il est signalé et n'a
    // aucun effet sur le reste de la lecture.
    try { signer.timestamp = decodeTimestamp(sliceOf(u8, tsNode)); }
    catch (e) { signer.timestampError = errorCode(e); }
  }

  return signer;
}

export const errorCode = (e) => (
  e instanceof Asn1Error || e instanceof X509Error || e instanceof CmsError ? e.code : 'badCms'
);

/* -------------------------------- Le SignedData ---------------------------- */

/** La longueur exacte du premier TLV d'un tampon.

    Un `/Contents` de PDF est une chaîne hexadécimale de taille fixe, réservée
    avant de connaître la taille réelle de la signature : elle est donc
    complétée par des zéros. Ce remplissage n'est pas du DER, et le lecteur
    refuse à juste titre ce qui traîne après une valeur. On mesure donc la
    valeur avant de la lire, au lieu de rogner les zéros de fin — un DER
    légitime peut parfaitement se terminer par un octet nul. */
export function trimDer(input) {
  const u8 = toBytes(input);
  if (u8.length < 2) fail('badCms');
  let p = 1;
  if ((u8[0] & 0x1f) === 0x1f) {                       // balise sur plusieurs octets
    let seen = 0;
    while (p < u8.length && (u8[p] & 0x80) !== 0) { p++; if (++seen > 5) fail('badCms'); }
    p++;
  }
  if (p >= u8.length) fail('badCms');
  let len = u8[p++];
  if (len === 0x80) fail('badCms');                    // forme indéfinie : pas du DER
  if (len & 0x80) {
    const count = len & 0x7f;
    if (count > 4 || p + count > u8.length) fail('badCms');
    len = 0;
    for (let i = 0; i < count; i++) len = len * 256 + u8[p++];
  }
  const total = p + len;
  if (total > u8.length) fail('truncatedCms');
  return { der: u8.subarray(0, total), padding: u8.length - total };
}

/** Décode un `ContentInfo` portant un `SignedData`.

    Un certificat illisible n'est pas fatal : il est rangé à part, et les
    autres se lisent. C'est le même parti pris que l'outil de certificats — un
    fichier abîmé se regarde quand même. */
export function decodeSignedData(der) {
  const { der: exact, padding } = trimDer(der);
  const u8 = exact;
  const root = parseOne(u8);
  if (!isSeq(root) || root.children.length < 2) fail('notContentInfo');
  const contentType = readOid(root.children[0]);
  if (contentType !== OID_SIGNED_DATA) fail('notSignedData');
  const wrapper = root.children[1];
  if (!isContext(wrapper, 0) || !wrapper.children || !wrapper.children.length) fail('notSignedData');

  const sd = wrapper.children[0];
  if (!isSeq(sd) || sd.children.length < 4) fail('badSignedData');
  const kids = sd.children;
  let i = 0;

  const version = Number(readInteger(kids[i++]).value);

  const digestAlgorithms = [];
  const daNode = kids[i++];
  if (!isSet(daNode)) fail('badSignedData');
  for (const alg of daNode.children || []) {
    const oid = readAlgorithm(alg).oid;
    digestAlgorithms.push({ oid, ...(named(DIGEST_OIDS, oid) || { name: null, webcrypto: null }) });
  }

  const encap = kids[i++];
  if (!isSeq(encap) || !encap.children.length) fail('badSignedData');
  const encapContentType = readOid(encap.children[0]);
  let eContent = null;
  if (encap.children[1] && isContext(encap.children[1], 0)) {
    const inner = encap.children[1].children && encap.children[1].children[0];
    if (inner && isOctetString(inner)) eContent = inner.content;
  }

  const certificates = [];
  const certificateErrors = [];
  let otherCertificates = 0;
  const crls = { count: 0 };

  for (; i < kids.length; i++) {
    const node = kids[i];
    if (isContext(node, 0)) {
      const list = node.children || [];
      if (list.length > MAX_CERTIFICATES) fail('tooManyCertificates');
      for (const entry of list) {
        // `CertificateChoices` accepte autre chose qu'un certificat X.509 :
        // on compte ce qu'on ne lit pas plutôt que de faire comme s'il
        // n'existait pas.
        if (!isSeq(entry)) { otherCertificates++; continue; }
        try {
          certificates.push(decodeCertificate(sliceOf(u8, entry)));
        } catch (e) {
          certificateErrors.push(errorCode(e));
        }
      }
    } else if (isContext(node, 1)) {
      crls.count = (node.children || []).length;
    } else if (isSet(node)) {
      const list = node.children || [];
      if (list.length > MAX_SIGNERS) fail('tooManySigners');
      const signers = list.map((entry) => readSignerInfo(u8, entry));
      return {
        version,
        padding,
        digestAlgorithms,
        encapContentType,
        eContent,
        detached: eContent === null,
        certificates,
        certificateErrors,
        otherCertificates,
        crls,
        signers,
      };
    }
  }
  fail('noSignerInfo');
  return null;
}

/** Le TLV complet d'un nœud : une vue sur le tampon d'origine, jamais une
    copie. `start` et `end` sont relatifs à ce même tampon. */
const sliceOf = (u8, node) => u8.subarray(node.start, node.end);

/* ------------------------------ Signataire et chaîne ----------------------- */

/** Le certificat qui correspond à un `SignerIdentifier`. Comparaison sur le
    texte du nom, tel que `readName` le rend : c'est la même normalisation des
    deux côtés, donc comparable. */
export function findSignerCertificate(signer, certificates) {
  const id = signer.identifier;
  for (const cert of certificates) {
    if (id.keyId) {
      const ski = (cert.extensions || []).find((e) => e.oid === '2.5.29.14');
      if (ski && ski.decoded && ski.decoded.kind === 'keyId'
        && ski.decoded.id.replace(/:/g, '') === id.keyId) return cert;
      continue;
    }
    if (id.issuer && cert.issuer.text === id.issuer.text && cert.serial.hex === normalizeSerial(id.serial)) return cert;
  }
  return null;
}

/** DER ajoute un 0x00 de tête aux entiers positifs dont le premier bit est à
    1 ; `decodeCertificate` affiche la magnitude. On compare la même chose des
    deux côtés. */
function normalizeSerial(hex) {
  if (!hex) return hex;
  let out = hex;
  while (out.length > 2 && out.startsWith('00')) out = out.slice(2);
  return out;
}

/** La chaîne, du signataire vers la racine, telle que le fichier la porte.
    Elle s'arrête à ce qui est dans le fichier : rien n'est complété depuis un
    magasin, et rien n'est vérifié. La boucle est plafonnée par le nombre de
    certificats, donc une chaîne circulaire forgée termine. */
export function buildChain(leaf, certificates) {
  const chain = [];
  const seen = new Set();
  let current = leaf;
  while (current && chain.length <= MAX_CERTIFICATES) {
    const key = `${current.issuer.text}|${current.subject.text}|${current.serial.hex}`;
    if (seen.has(key)) break;
    seen.add(key);
    chain.push(current);
    if (current.selfIssued) break;
    current = certificates.find((c) => c !== current && c.subject.text === current.issuer.text) || null;
  }
  return {
    items: chain,
    complete: chain.length > 0 && chain[chain.length - 1].selfIssued,
    incomplete: chain.length > 0 && !chain[chain.length - 1].selfIssued,
  };
}
