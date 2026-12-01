/* La lecture des signatures d'un PDF.

   Les vecteurs sont de vrais PDF signés, fabriqués par OpenSSL sur une petite
   PKI de test (racine RSA auto-signée, feuille RSA signée par elle) : la
   signature CMS de `signed.pdf` porte réellement sur les octets que son
   `/ByteRange` désigne, et l'empreinte recalculée ici doit retomber sur celle
   que la signature déclare. Les trois autres fichiers sont les cas qui
   comptent : un document signé puis modifié par une révision incrémentale
   (donc partiellement couvert), une signature de certification dont la chaîne
   s'arrête au signataire, et un PDF sans la moindre signature.

   La dernière partie est le versant hostile : fichier vide, en-tête absent,
   PDF tronqué, `/ByteRange` qui déborde, qui recule ou qui laisse une zone
   libre ailleurs que sur la signature, dictionnaire sans fond, clé
   `__proto__` venue du fichier, CMS qui n'en est pas un. Aucun de ces cas ne
   doit lever autre chose qu'une erreur nommée, et surtout aucun ne doit
   tourner. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  ACTIVE_MARKERS, MAX_PDF, PdfError, analyzeByteRange, analyzePdf, analyzeSignedPdf,
  checkCoveredDigest, coveredBytes, indexOfBytes, pdfDate, pdfText,
} from '../public/js/lib/pdf-sign.js';
import {
  ATTR_OIDS, CmsError, DIGEST_OIDS, buildChain, decodeSignedData, digestName,
  findSignerCertificate, sigAlgName, trimDer,
} from '../public/js/lib/cms.js';
import { Asn1Error } from '../public/js/lib/asn1.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import tool from '../public/js/tools/pdf-sign.js';

const FIX = fileURLToPath(new URL('./fixtures/pdf-sign/', import.meta.url));
const pdf = (name) => new Uint8Array(readFileSync(FIX + name));

const enc = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff);
const dec = (u8) => [...u8].map((b) => String.fromCharCode(b)).join('');

/* ------------------------------ Les conversions ---------------------------- */

test('pdfText — PDFDocEncoding, UTF-16BE et neutralisation des contrôles', () => {
  assert.equal(pdfText(enc('Genève')), 'Genève');                       // latin-1
  assert.equal(pdfText(Uint8Array.from([0xfe, 0xff, 0x00, 0x41, 0x00, 0xe9])), 'Aé');
  assert.equal(pdfText(new Uint8Array(0)), '');
  // Un RLO glissé dans un nom retournerait l'affichage : il est remplacé.
  assert.equal(pdfText(Uint8Array.from([0xfe, 0xff, 0x20, 0x2e, 0x00, 0x41])), '�A');
  assert.equal(pdfText(enc('ab')), 'a�b');
});

test('pdfDate — la forme complète, les formes partielles, et ce qui n’en est pas une', () => {
  const full = pdfDate("D:20260214093000+01'00'");
  assert.equal(full.date.toISOString(), '2026-02-14T08:30:00.000Z');
  assert.equal(full.offsetMinutes, 60);

  assert.equal(pdfDate('D:20260214093000Z').date.toISOString(), '2026-02-14T09:30:00.000Z');
  assert.equal(pdfDate('D:2026').date.toISOString(), '2026-01-01T00:00:00.000Z');
  assert.equal(pdfDate("D:20260214093000-05'30'").date.toISOString(), '2026-02-14T15:00:00.000Z');

  // Une date que le calendrier ne porte pas est refusée, pas normalisée.
  assert.equal(pdfDate('D:20260230120000Z'), null);
  assert.equal(pdfDate('D:20261301000000Z'), null);
  assert.equal(pdfDate('pas une date'), null);
  assert.equal(pdfDate(''), null);
  assert.equal(pdfDate(null), null);
});

test('indexOfBytes — trouve, ne trouve pas, et ne déborde jamais', () => {
  const hay = enc('abcabcabd');
  assert.equal(indexOfBytes(hay, enc('abd')), 6);
  assert.equal(indexOfBytes(hay, enc('abc'), 1), 3);
  assert.equal(indexOfBytes(hay, enc('zzz')), -1);
  assert.equal(indexOfBytes(hay, new Uint8Array(0)), -1);
  assert.equal(indexOfBytes(enc('ab'), enc('abc')), -1);
});

/* ------------------------------ L'étendue couverte ------------------------- */

const contentsAt = (start, end) => ({ kind: 'hex', start, end });

test('analyzeByteRange — la forme normale couvre tout le fichier', () => {
  const r = analyzeByteRange([0, 100, 620, 380], 1000, contentsAt(100, 620));
  assert.equal(r.valid, true);
  assert.deepEqual(r.problems, []);
  assert.equal(r.covered, 480);
  assert.equal(r.tail, 0);
  assert.equal(r.whole, true);
});

test('analyzeByteRange — ce qui suit la zone signée est nommé', () => {
  const r = analyzeByteRange([0, 100, 620, 380], 1200, contentsAt(100, 620));
  assert.equal(r.whole, false);
  assert.equal(r.tail, 200);
  assert.ok(r.problems.includes('tailNotCovered'));
});

test('analyzeByteRange — le début non couvert est nommé', () => {
  const r = analyzeByteRange([10, 90, 620, 380], 1000, contentsAt(90 + 10, 620));
  assert.ok(r.problems.includes('headNotCovered'));
  assert.equal(r.whole, false);
});

test('analyzeByteRange — un trou ailleurs que sur la signature est un constat', () => {
  // Le trou déclaré (100 → 620) ne tombe pas sur le /Contents (200 → 620).
  const r = analyzeByteRange([0, 100, 620, 380], 1000, contentsAt(200, 620));
  assert.ok(r.problems.includes('gapMismatch'));
  assert.equal(r.whole, false);
});

test('analyzeByteRange — plusieurs trous sont signalés', () => {
  const r = analyzeByteRange([0, 100, 200, 100, 620, 380], 1000, contentsAt(300, 620));
  assert.ok(r.problems.includes('extraGap'));
});

test('analyzeByteRange — les formes hostiles sont refusées, pas interprétées', () => {
  assert.equal(analyzeByteRange([0, 100, 620], 1000, null).valid, false);            // impair
  assert.equal(analyzeByteRange([], 1000, null).valid, false);
  assert.equal(analyzeByteRange('nope', 1000, null).valid, false);
  assert.deepEqual(analyzeByteRange([0, 5000], 1000, null).problems, ['rangeOutsideFile']);
  assert.deepEqual(analyzeByteRange([0, -1], 1000, null).problems, ['badByteRange']);
  assert.deepEqual(analyzeByteRange([0.5, 10], 1000, null).problems, ['badByteRange']);
  assert.deepEqual(analyzeByteRange([500, 100, 100, 50], 1000, null).problems, ['rangesOverlap']);
});

test('coveredBytes — recolle exactement les intervalles désignés', () => {
  const u8 = enc('0123456789');
  assert.equal(dec(coveredBytes(u8, [0, 3, 7, 3])), '012789');
  assert.equal(dec(coveredBytes(u8, [0, 10])), '0123456789');
  assert.equal(coveredBytes(u8, [0, 0]).length, 0);
});

/* -------------------------------- Un vrai PDF ------------------------------ */

test('signed.pdf — les champs déclarés sont lus tels quels', () => {
  const doc = analyzePdf(pdf('signed.pdf'));
  assert.equal(doc.header, '%PDF-1.7');
  assert.equal(doc.revisions, 1);
  assert.equal(doc.signatures.length, 1);

  const sig = doc.signatures[0];
  assert.equal(sig.fieldName, 'Signature1');
  assert.equal(sig.name, 'Alice Exemple');
  assert.equal(sig.reason, 'Accord de principe');
  assert.equal(sig.location, 'Genève');
  assert.equal(sig.contactInfo, 'alice@example.test');
  assert.equal(sig.filter, 'Adobe.PPKLite');
  assert.equal(sig.subFilter, 'adbe.pkcs7.detached');
  assert.equal(sig.declaredDate.date.toISOString(), '2026-02-14T08:30:00.000Z');
  assert.equal(sig.docMdp, null);
});

test('signed.pdf — la signature couvre tout le document', () => {
  const doc = analyzePdf(pdf('signed.pdf'));
  const cov = doc.signatures[0].coverage;
  assert.equal(cov.valid, true);
  assert.equal(cov.whole, true);
  assert.deepEqual(cov.problems, []);
  assert.equal(cov.coveredEnd, doc.fileLength);
  assert.equal(doc.signatures[0].problems.length, 0);
});

test('signed.pdf — le CMS livre le signataire, sa chaîne et ses algorithmes', () => {
  const doc = analyzeSignedPdf(pdf('signed.pdf'));
  const sig = doc.signatures[0];
  assert.equal(sig.cmsError, null);

  const { cms } = sig;
  assert.equal(cms.detached, true, 'une signature PDF est détachée du contenu');
  assert.ok(cms.padding > 0, 'le /Contents est complété par des zéros');
  assert.equal(cms.certificates.length, 2);
  assert.deepEqual(cms.certificateErrors, []);

  const signer = cms.signer;
  assert.equal(signer.digestAlgorithm.name, 'SHA-256');
  assert.equal(signer.hasSignedAttrs, true);
  assert.ok(signer.messageDigest && /^[0-9A-F]{64}$/.test(signer.messageDigest));
  assert.ok(signer.signingTime instanceof Date);
  assert.ok(signer.attributes.some((a) => a.name === 'messageDigest'));
  assert.ok(signer.attributes.some((a) => a.name === 'contentType'));

  assert.equal(cms.certificate.subject.text, 'CN=Alice Exemple, O=Swiss Army Knife Tests, C=CH');
  assert.equal(cms.certificate.issuer.text, 'CN=Swiss Army Knife Test Root, O=Swiss Army Knife Tests, C=CH');
  assert.equal(cms.chain.items.length, 2);
  assert.equal(cms.chain.complete, true);
  assert.equal(cms.chain.incomplete, false);
});

test('signed.pdf — l’empreinte recalculée retombe sur celle que la signature déclare', async () => {
  const bytes = pdf('signed.pdf');
  const doc = analyzeSignedPdf(bytes);
  const check = await checkCoveredDigest(bytes, doc.signatures[0]);
  assert.equal(check.algorithm, 'SHA-256');
  assert.equal(check.matches, true);
  assert.equal(check.computed, check.declared);
});

test('signed-then-modified.pdf — ce qui a été ajouté après coup est nommé', async () => {
  const bytes = pdf('signed-then-modified.pdf');
  const doc = analyzeSignedPdf(bytes);
  assert.equal(doc.revisions, 2, 'une révision incrémentale a été ajoutée');

  const sig = doc.signatures[0];
  assert.equal(sig.coverage.valid, true);
  assert.equal(sig.coverage.whole, false, 'la signature ne couvre plus tout le fichier');
  assert.ok(sig.coverage.problems.includes('tailNotCovered'));
  assert.ok(sig.coverage.tail > 0);
  assert.equal(sig.coverage.coveredEnd + sig.coverage.tail, doc.fileLength);

  // La zone couverte, elle, n'a pas bougé : l'empreinte y correspond toujours.
  const check = await checkCoveredDigest(bytes, sig);
  assert.equal(check.matches, true);
});

test('certified.pdf — le verrouillage DocMDP et la chaîne incomplète sont vus', () => {
  const doc = analyzeSignedPdf(pdf('certified.pdf'));
  const sig = doc.signatures[0];
  assert.deepEqual(sig.docMdp, { level: 1 });
  assert.equal(sig.reason, 'Certification du document');
  assert.equal(sig.cms.certificates.length, 1);
  assert.equal(sig.cms.chain.complete, false);
  assert.equal(sig.cms.chain.incomplete, true, 'la racine n’est pas dans le fichier');
});

test('unsigned.pdf — aucune signature n’est un constat, pas une erreur', () => {
  const doc = analyzeSignedPdf(pdf('unsigned.pdf'));
  assert.equal(doc.signatures.length, 0);
  assert.equal(doc.header, '%PDF-1.7');
  assert.deepEqual(doc.activeContent, []);
});

test('le contenu actif est signalé, jamais suivi', () => {
  const base = dec(pdf('unsigned.pdf'));
  const hostile = base.replace('/Type /Catalog',
    '/Type /Catalog /OpenAction << /S /JavaScript /JS (app.alert\\(1\\)) >>');
  const doc = analyzePdf(enc(hostile));
  assert.ok(doc.activeContent.includes('openAction'));
  assert.ok(doc.activeContent.includes('javascript'));
  // Toutes les marques surveillées ont une clé, et une seule.
  assert.equal(new Set(ACTIVE_MARKERS.map((m) => m.key)).size, ACTIVE_MARKERS.length);
});

/* --------------------------------- Le CMS ---------------------------------- */

test('trimDer — mesure la valeur au lieu de rogner le remplissage', () => {
  const der = Uint8Array.from([0x30, 0x03, 0x02, 0x01, 0x07, 0x00, 0x00, 0x00]);
  const { der: exact, padding } = trimDer(der);
  assert.equal(exact.length, 5);
  assert.equal(padding, 3);
  // Une longueur qui déborde du tampon est refusée.
  assert.throws(() => trimDer(Uint8Array.from([0x30, 0x7f, 0x00])), (e) => e.code === 'truncatedCms');
  // La forme indéfinie n'existe pas en DER.
  assert.throws(() => trimDer(Uint8Array.from([0x30, 0x80, 0x00, 0x00])), (e) => e.code === 'badCms');
  assert.throws(() => trimDer(Uint8Array.from([0x30])), (e) => e.code === 'badCms');
});

test('les tables d’OID sont sans prototype et cohérentes', () => {
  for (const table of [ATTR_OIDS, DIGEST_OIDS]) {
    assert.equal(Object.getPrototypeOf(table), null);
    assert.ok(Object.isFrozen(table));
  }
  assert.equal(digestName('2.16.840.1.101.3.4.2.1').name, 'SHA-256');
  assert.equal(digestName('2.16.840.1.101.3.4.2.4').webcrypto, null, 'SHA-224 est absent de WebCrypto');
  assert.equal(digestName('1.2.3.4'), null);
  assert.equal(sigAlgName('1.2.840.113549.1.1.11'), 'RSA-SHA256');
  assert.equal(sigAlgName('1.2.3.4'), null);
  // `__proto__` ne doit jamais ressortir comme un nom connu.
  assert.equal(digestName('__proto__'), null);
  assert.equal(sigAlgName('constructor'), null);
});

test('findSignerCertificate et buildChain n’inventent rien', () => {
  const doc = analyzeSignedPdf(pdf('signed.pdf'));
  const { cms } = doc.signatures[0];
  assert.equal(findSignerCertificate(cms.signer, []), null);
  assert.equal(findSignerCertificate({ identifier: { keyId: 'AABB' } }, cms.certificates), null);

  // Une chaîne dont le maillon suivant manque s'arrête, elle ne boucle pas.
  const alone = buildChain(cms.certificate, [cms.certificate]);
  assert.equal(alone.items.length, 1);
  assert.equal(alone.complete, false);
  assert.equal(alone.incomplete, true);
});

test('un CMS qui n’en est pas un est refusé par son code', () => {
  assert.throws(() => decodeSignedData(Uint8Array.from([0x30, 0x03, 0x02, 0x01, 0x01])),
    (e) => e instanceof CmsError && e.code === 'notContentInfo');
  assert.throws(() => decodeSignedData(enc('pas du DER du tout')),
    (e) => e instanceof CmsError || e instanceof Asn1Error);
});

/* ------------------------------ Le versant hostile ------------------------- */

test('les entrées qui n’ont rien d’un PDF sont refusées avec leur raison', () => {
  assert.throws(() => analyzePdf(new Uint8Array(0)), (e) => e instanceof PdfError && e.code === 'empty');
  assert.throws(() => analyzePdf(enc('bonjour')), (e) => e.code === 'notPdf');
  // L'en-tête doit être au début : un %PDF- planqué en fin de fichier ne compte pas.
  assert.throws(() => analyzePdf(enc(`${'x'.repeat(2000)}%PDF-1.7`)), (e) => e.code === 'notPdf');
});

test('un PDF tronqué en plein dictionnaire de signature ne fait pas tomber la lecture', () => {
  const whole = dec(pdf('signed.pdf'));
  const cut = whole.slice(0, whole.indexOf('/ByteRange') + 40);
  const doc = analyzePdf(enc(cut));
  // L'objet n'est pas lisible : il est écarté, et le reste du fichier se lit.
  assert.equal(doc.signatures.length, 0);
  assert.equal(doc.header, '%PDF-1.7');
});

test('un /ByteRange forgé est constaté, jamais suivi', () => {
  const whole = dec(pdf('signed.pdf'));
  const original = /\/ByteRange \[[^\]]*\]/.exec(whole)[0];

  const outside = analyzePdf(enc(whole.replace(original, '/ByteRange [0 0000000000 0000000000 9999999999]')));
  assert.equal(outside.signatures[0].coverage.valid, false);
  assert.deepEqual(outside.signatures[0].coverage.problems, ['rangeOutsideFile']);

  const backwards = analyzePdf(enc(whole.replace(original, '/ByteRange [0000009000 0000000100 0000000010 0000000010]')));
  assert.deepEqual(backwards.signatures[0].coverage.problems, ['rangesOverlap']);

  const notArray = analyzePdf(enc(whole.replace(original, '/ByteRange (nope)                                 ')));
  assert.equal(notArray.signatures.length, 1);
  assert.equal(notArray.signatures[0].byteRange, null);
  assert.deepEqual(notArray.signatures[0].coverage.problems, ['badByteRange']);
});

test('un /Contents vide est signalé au lieu de faire tomber l’outil', () => {
  const whole = dec(pdf('signed.pdf'));
  const at = whole.indexOf('/Contents <');
  const end = whole.indexOf('>', at);
  const emptied = `${whole.slice(0, at)}/Contents <>${' '.repeat(end - at - 11)}${whole.slice(end + 1)}`;
  const doc = analyzeSignedPdf(enc(emptied));
  assert.equal(doc.signatures.length, 1);
  assert.equal(doc.signatures[0].cmsError, 'noContents');
});

test('un CMS illisible n’empêche pas de lire ce que le PDF déclarait', () => {
  const whole = dec(pdf('signed.pdf'));
  const at = whole.indexOf('/Contents <') + '/Contents <'.length;
  const broken = `${whole.slice(0, at)}FFFF${whole.slice(at + 4)}`;
  const doc = analyzeSignedPdf(enc(broken));
  const sig = doc.signatures[0];
  assert.ok(sig.cmsError, 'la signature est illisible');
  assert.equal(sig.cms, null);
  assert.equal(sig.name, 'Alice Exemple', 'le dictionnaire PDF reste lu');
  assert.equal(sig.coverage.whole, true);
});

test('un dictionnaire sans fond est arrêté par la borne de profondeur', () => {
  const deep = `${'<< /A '.repeat(200)}1${' >>'.repeat(200)}`;
  const body = `%PDF-1.7\n1 0 obj\n<< /ByteRange [0 1 2 3] /Contents <00> /X ${deep} >>\nendobj\n%%EOF\n`;
  const doc = analyzePdf(enc(body));
  // La lecture de l'objet échoue proprement : aucune signature n'en sort.
  assert.equal(doc.signatures.length, 0);
});

test('une clé venue du fichier n’atteint jamais la chaîne de prototypes', () => {
  const body = '%PDF-1.7\n1 0 obj\n'
    + '<< /__proto__ << /polluted true >> /constructor << /prototype << /x 1 >> >> '
    + '/ByteRange [0 10 20 10] /Contents <00> /Name (Ok) >>\nendobj\n'
    + `${'.'.repeat(64)}\n%%EOF\n`;
  const doc = analyzePdf(enc(body));
  assert.equal(doc.signatures.length, 1);
  assert.equal(doc.signatures[0].name, 'Ok');
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal({}.x, undefined);
});

test('une chaîne PDF non terminée ou démesurée ne fige pas la lecture', () => {
  const unterminated = `%PDF-1.7\n1 0 obj\n<< /ByteRange [0 1 2 3] /Contents <00> /Name (jamais fermé\n%%EOF\n`;
  assert.equal(analyzePdf(enc(unterminated)).signatures.length, 0);

  const huge = `%PDF-1.7\n1 0 obj\n<< /ByteRange [0 1 2 3] /Contents <00> /Name (${'a'.repeat(20000)}) >>\nendobj\n%%EOF\n`;
  assert.equal(analyzePdf(enc(huge)).signatures.length, 0);
});

test('un fichier qui répète /ByteRange à l’infini reste borné', () => {
  const noise = '/ByteRange '.repeat(5000);
  const doc = analyzePdf(enc(`%PDF-1.7\n${noise}\n%%EOF\n`));
  assert.equal(doc.signatures.length, 0);
});

test('la borne de taille est déclarée et refusée avant toute lecture', () => {
  assert.equal(MAX_PDF, 32 * 1024 * 1024);
  const big = { length: MAX_PDF + 1, BYTES_PER_ELEMENT: 1 };
  Object.setPrototypeOf(big, Uint8Array.prototype);
  assert.throws(() => analyzePdf(big), (e) => e.code === 'tooLarge');
});

/* ---------------------------- Le registre et l'i18n ------------------------ */

test('l’outil est déclaré, dans les deux langues, sous son identifiant', () => {
  assert.equal(tool.id, 'pdf-sign');
  assert.equal(typeof tool.mount, 'function');
  const entry = TOOLS.find((x) => x.id === 'pdf-sign');
  assert.ok(entry, 'entrée présente au registre');
  assert.equal(entry.category, 'crypto');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.pdf-sign.${suffix}`], `tool.pdf-sign.${suffix} en anglais`);
    assert.ok(FR[`tool.pdf-sign.${suffix}`], `tool.pdf-sign.${suffix} en français`);
  }
});

test('toutes les clés d’interface de l’outil existent des deux côtés', () => {
  // Les clés littérales sont relevées dans la source : une clé ajoutée à
  // l'interface et oubliée dans un catalogue échoue ici, sans liste à tenir.
  const source = readFileSync(new URL('../public/js/tools/pdf-sign.js', import.meta.url), 'utf8');
  const literal = [...source.matchAll(/'(pdfsign\.[a-zA-Z0-9.]+)'/g)].map((m) => m[1]);
  assert.ok(literal.length > 40, 'les clés littérales sont bien relevées');

  // Les familles construites à l'exécution, qu'aucun relevé statique ne voit.
  const dynamic = [
    ...ACTIVE_MARKERS.map((m) => `pdfsign.active.${m.key}`),
    ...Object.values(ATTR_OIDS).map((n) => `pdfsign.attr.${n}`),
    ...['signer', 'issuer', 'other'].map((r) => `pdfsign.role.${r}`),
    ...['1', '2', '3', 'unknown'].map((l) => `pdfsign.mdp.${l}`),
    ...['badByteRange', 'rangeOutsideFile', 'rangesOverlap', 'headNotCovered',
      'tailNotCovered', 'gapMismatch', 'extraGap', 'noContents'].map((p) => `pdfsign.problem.${p}`),
    ...['unknown', 'badInput', 'empty', 'tooLarge', 'notPdf', 'noContents', 'badCms',
      'truncatedCms', 'notSignedData', 'noSignerInfo'].map((c) => `pdfsign.err.${c}`),
    'pdfsign.signatureCount.one', 'pdfsign.signatureCount.other',
    'pdfsign.revisionCount.one', 'pdfsign.revisionCount.other',
    'pdfsign.partialCount.one', 'pdfsign.partialCount.other',
    'pdfsign.certCount.one', 'pdfsign.certCount.other',
    'pdfsign.certErrors.one', 'pdfsign.certErrors.other',
  ];

  for (const key of new Set([...literal, ...dynamic])) {
    // Les clés de pluriel et les préfixes construits ne sont pas des clés.
    if (['pdfsign.err.', 'pdfsign.problem.', 'pdfsign.active.', 'pdfsign.attr.',
      'pdfsign.role.', 'pdfsign.mdp.'].includes(key)) continue;
    if (['pdfsign.signatureCount', 'pdfsign.revisionCount', 'pdfsign.partialCount',
      'pdfsign.certCount', 'pdfsign.certErrors'].includes(key)) continue;
    assert.ok(EN[key], `${key} manque en anglais`);
    assert.ok(FR[key], `${key} manque en français`);
  }
});
