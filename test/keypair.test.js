/* Paires de clés RSA et EC : ce que ces tests tiennent.

   La génération appartient à WebCrypto, il n'y a donc rien à prouver sur elle
   — sinon qu'aucun paramètre faible ne peut la traverser : 1024 bits, une
   courbe inventée ou un réglage relu d'un `localStorage` trafiqué sont
   refusés avant l'appel.

   Le reste est à nous, et c'est ce qui est éprouvé ici : l'habillage PEM et sa
   relecture, un lecteur DER borné qui refuse une structure tronquée au lieu de
   lire au-delà du tampon, la description d'un JWK, et l'empreinte RFC 7638
   confrontée au vecteur de la norme.

   Entrée hostile, enfin : pollution de prototype dans un JWK collé, texte
   démesuré, PEM d'un format qu'on ne sait pas lire, longueur DER qui déborde.
   Aucun de ces cas ne doit lever autre chose qu'une erreur traduite. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  RSA_SIZES, CURVES, RSA_ALGOS, EC_ALGOS, HASHES, MAX_INPUT,
  PUBLIC_LABEL, PRIVATE_LABEL, OID,
  generateParams, toPem, parsePem, looksLikePem, readTlv, decodeOid,
  readKeyInfo, importArgs, parseJwk, describeJwk, rsaBits,
  thumbprintInput, jwkThumbprint, bytesToB64Url, colonHex, fileName,
} from '../public/js/lib/keypair.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');

/* ----------------------------- Le catalogue ----------------------------- */

test('l’outil est au catalogue, dans les deux langues', () => {
  const tool = byId('keypair');
  assert.ok(tool, 'entrée absente du registre');
  assert.equal(tool.category, 'crypto');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
  for (const catalog of [EN, FR]) {
    for (const suffix of ['name', 'desc', 'keywords']) {
      assert.ok(catalog[`tool.keypair.${suffix}`], `clé tool.keypair.${suffix} manquante`);
    }
  }
});

/* ------------------------ Paramètres de génération ----------------------- */

test('les paramètres valides deviennent des arguments de generateKey', () => {
  const rsa = generateParams({ kind: 'RSA', algo: 'RSASSA-PKCS1-v1_5', bits: 3072, hash: 'SHA-384' });
  assert.equal(rsa.algorithm.name, 'RSASSA-PKCS1-v1_5');
  assert.equal(rsa.algorithm.modulusLength, 3072);
  assert.equal(rsa.algorithm.hash, 'SHA-384');
  assert.deepEqual([...rsa.algorithm.publicExponent], [1, 0, 1]);
  assert.deepEqual(rsa.usages, ['sign', 'verify']);

  const oaep = generateParams({ kind: 'RSA', algo: 'RSA-OAEP', bits: 2048, hash: 'SHA-256' });
  assert.deepEqual(oaep.usages, ['encrypt', 'decrypt']);

  const ec = generateParams({ kind: 'EC', algo: 'ECDH', curve: 'P-521' });
  assert.deepEqual(ec.algorithm, { name: 'ECDH', namedCurve: 'P-521' });
  assert.deepEqual(ec.usages, ['deriveKey', 'deriveBits']);
});

test('aucun paramètre faible ne passe', () => {
  // Le point du cahier des charges : ces refus sont la raison d'être de `generateParams`.
  assert.throws(() => generateParams({ kind: 'RSA', algo: 'RSASSA-PKCS1-v1_5', bits: 1024, hash: 'SHA-256' }), /1024/);
  assert.throws(() => generateParams({ kind: 'RSA', algo: 'RSASSA-PKCS1-v1_5', bits: 512, hash: 'SHA-256' }));
  assert.throws(() => generateParams({ kind: 'EC', algo: 'ECDSA', curve: 'P-192' }), /P-192/);
  assert.throws(() => generateParams({ kind: 'EC', algo: 'ECDSA', curve: 'secp256k1' }));
  assert.throws(() => generateParams({ kind: 'RSA', algo: 'MD5-RSA', bits: 2048, hash: 'SHA-256' }));
  assert.throws(() => generateParams({ kind: 'RSA', algo: 'RSASSA-PKCS1-v1_5', bits: 2048, hash: 'SHA-1' }), /SHA-1/);
  assert.throws(() => generateParams({ kind: 'DSA', algo: 'DSA' }), /DSA/);
  assert.throws(() => generateParams({}), /undefined/);
  assert.ok(RSA_SIZES.every((b) => b >= 2048), 'une taille sous 2048 bits est proposée');
  assert.deepEqual(CURVES, ['P-256', 'P-384', 'P-521']);
  assert.ok(!HASHES.includes('SHA-1'));
});

/* ---------------------------------- PEM ---------------------------------- */

const bytesOf = (n) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) % 256);

test('PEM : replié à 64 colonnes, et relu à l’identique', () => {
  const raw = bytesOf(300);
  const pem = toPem(PUBLIC_LABEL, raw);
  const lines = pem.trim().split('\n');
  assert.equal(lines[0], '-----BEGIN PUBLIC KEY-----');
  assert.equal(lines[lines.length - 1], '-----END PUBLIC KEY-----');
  for (const line of lines.slice(1, -1)) assert.ok(line.length <= 64, `ligne de ${line.length} colonnes`);

  const back = parsePem(pem);
  assert.equal(back.label, PUBLIC_LABEL);
  assert.deepEqual([...back.bytes], [...raw]);

  // Fins de ligne Windows et bavardage autour du bloc : tolérés.
  const noisy = `clé de test\r\n${pem.replace(/\n/g, '\r\n')}\r\nfin\r\n`;
  assert.deepEqual([...parsePem(noisy).bytes], [...raw]);
  assert.equal(looksLikePem(noisy), true);
  assert.equal(looksLikePem('{"kty":"EC"}'), false);
});

test('PEM : les entrées hostiles sont refusées, pas subies', () => {
  assert.throws(() => toPem('OPENSSH PRIVATE KEY', bytesOf(4)), /OPENSSH/);
  assert.throws(() => parsePem(''), /PEM/);
  assert.throws(() => parsePem('bonjour'), /PEM/);
  // Une étiquette connue mais hors de portée doit le dire clairement.
  // Une en-tête PKCS#1 sans la moindre matière de clé : tout l'objet du test
  // est que ce format soit refusé.
  assert.throws(() => parsePem('-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----'), /PKCS#8/); // audit-allow : en-tête seule, aucune clé
  assert.throws(() => parsePem('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----'), /CERTIFICATE/);
  assert.throws(() => parsePem('-----BEGIN PUBLIC KEY-----\n\n-----END PUBLIC KEY-----'), /vide/);
  assert.throws(() => parsePem('-----BEGIN PUBLIC KEY-----\n!!!!\n-----END PUBLIC KEY-----'), /PEM/);
  // Un bloc dont l'ouverture et la fermeture ne concordent pas n'est pas un bloc.
  assert.throws(() => parsePem('-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PRIVATE KEY-----'), /PEM/);

  const huge = `-----BEGIN PUBLIC KEY-----\n${'A'.repeat(MAX_INPUT + 10)}\n-----END PUBLIC KEY-----`;
  assert.throws(() => parsePem(huge), /caractères/);
});

/* ---------------------------------- DER ---------------------------------- */

test('DER : un TLV qui déborde du tampon est refusé', () => {
  // SEQUENCE annonçant 200 octets dans un tampon qui n'en a que deux.
  assert.throws(() => readTlv(Uint8Array.from([0x30, 0xc8]), 0), /DER/);
  assert.throws(() => readTlv(Uint8Array.from([0x30]), 0), /DER/);
  // Longueur longue sur cinq octets : hors de tout tampon plausible.
  assert.throws(() => readTlv(Uint8Array.from([0x30, 0x85, 1, 1, 1, 1, 1]), 0), /DER/);
  // Forme longue tronquée : l'en-tête annonce trois octets de longueur, il en reste un.
  assert.throws(() => readTlv(Uint8Array.from([0x30, 0x83, 0x01]), 0), /DER/);

  const ok = readTlv(Uint8Array.from([0x02, 0x01, 0x00]), 0);
  assert.deepEqual({ tag: ok.tag, start: ok.start, end: ok.end }, { tag: 0x02, start: 2, end: 3 });
});

test('DER : les OID des algorithmes attendus se décodent', () => {
  const oid = (hex) => decodeOid(Uint8Array.from(hex.match(/../g).map((b) => parseInt(b, 16))));
  assert.equal(oid('2a864886f70d010101'), OID.rsaEncryption);
  assert.equal(oid('2a8648ce3d0201'), OID.ecPublicKey);
  assert.equal(oid('2a8648ce3d030107'), '1.2.840.10045.3.1.7');   // P-256
  assert.equal(oid('2b81040022'), '1.3.132.0.34');                 // P-384
  assert.equal(oid('2b81040023'), '1.3.132.0.35');                 // P-521
  assert.equal(oid('2b6570'), OID.ed25519);
  assert.throws(() => decodeOid(new Uint8Array(0)), /DER/);
  // Un arc dont les octets de continuation ne s'arrêtent jamais : borné, pas suivi.
  assert.throws(() => decodeOid(Uint8Array.from([0x2a, ...new Array(600).fill(0x80)])), /DER/);
});

test('DER : une clé publique tronquée ne fait pas lire au-delà du tampon', async () => {
  const { publicKey } = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', publicKey));
  assert.throws(() => readKeyInfo(PUBLIC_LABEL, spki.subarray(0, 8)), /DER/);
  assert.throws(() => readKeyInfo(PUBLIC_LABEL, Uint8Array.from([0x02, 0x01, 0x00])), /DER/);
  // Une clé Ed25519 est lisible en DER mais hors de portée de l'outil : le
  // refus doit nommer l'OID, pas planter.
  const ed = Uint8Array.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70,
    0x03, 0x21, 0x00, ...new Array(32).fill(0x11)]);
  assert.throws(() => readKeyInfo(PUBLIC_LABEL, ed), /1\.3\.101\.112/);
});

/* ------------------- Aller-retour complet avec WebCrypto ------------------ */

const CASES = [
  { kind: 'RSA', algo: 'RSASSA-PKCS1-v1_5', bits: 2048, hash: 'SHA-256', kty: 'RSA' },
  { kind: 'RSA', algo: 'RSA-PSS', bits: 2048, hash: 'SHA-256', kty: 'RSA' },
  { kind: 'RSA', algo: 'RSA-OAEP', bits: 2048, hash: 'SHA-256', kty: 'RSA' },
  { kind: 'EC', algo: 'ECDSA', curve: 'P-256', kty: 'EC' },
  { kind: 'EC', algo: 'ECDSA', curve: 'P-384', kty: 'EC' },
  { kind: 'EC', algo: 'ECDH', curve: 'P-521', kty: 'EC' },
];

for (const c of CASES) {
  const title = c.kind === 'RSA' ? `${c.algo} ${c.bits}` : `${c.algo} ${c.curve}`;
  test(`aller-retour ${title} : PEM exporté, relu, réimporté`, async () => {
    const spec = generateParams(c);
    const pair = await crypto.subtle.generateKey(spec.algorithm, true, spec.usages);
    const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));

    for (const [label, der] of [[PUBLIC_LABEL, spki], [PRIVATE_LABEL, pkcs8]]) {
      const parsed = parsePem(toPem(label, der));
      assert.deepEqual([...parsed.bytes], [...der], 'le PEM ne rend pas les octets de départ');

      const info = readKeyInfo(parsed.label, parsed.bytes);
      assert.equal(info.kty, c.kty);
      assert.equal(info.isPrivate, label === PRIVATE_LABEL);
      if (c.kind === 'EC') assert.equal(info.curve, c.curve);
      // Un SPKI RSA porte le plus souvent l'OID générique `rsaEncryption` :
      // le DER ne dit donc pas toujours PSS ou OAEP, et il ne faut pas le lui
      // faire dire. Ce qui compte est que le nom déduit soit importable.
      else assert.ok(RSA_ALGOS.includes(info.algorithm), info.algorithm);

      // La preuve que la lecture DER ne raconte pas d'histoires : WebCrypto
      // accepte les arguments qu'elle en déduit.
      const args = importArgs(info);
      const key = await crypto.subtle.importKey(args.format, parsed.bytes, args.algorithm, true, args.usages);
      const jwk = await crypto.subtle.exportKey('jwk', key);
      const d = describeJwk(jwk);
      assert.equal(d.kty, c.kty);
      assert.equal(d.isPrivate, label === PRIVATE_LABEL);
      if (c.kind === 'RSA') assert.equal(d.bits, c.bits);
      else assert.equal(d.curve, c.curve);
    }

    // L'empreinte ne dépend pas de la moitié de la paire dont elle est tirée :
    // la clé privée porte les mêmes membres publics.
    const pubJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const prvJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const a = await jwkThumbprint(pubJwk);
    const b = await jwkThumbprint(prvJwk);
    assert.deepEqual([...a], [...b]);
    assert.equal(a.length, 32);
    assert.match(bytesToB64Url(a), /^[A-Za-z0-9_-]{43}$/);
  });
}

/* ---------------------------------- JWK ---------------------------------- */

/* Le vecteur de la RFC 7638, §3.1 : ce JWK a exactement cette empreinte. */
const RFC7638 = {
  kty: 'RSA',
  n: '0vx7agoebGcQSuuPiLJXZptN9nndrQmbXEps2aiAFbWhM78LhWx4cbbfAAtVT86zwu1RK7aPFFxuhDR1L6tSoc_BJECPebWKRXjBZCiFV4n3oknjhMstn64tZ_2W-5JsGY4Hc5n9yBXArwl93lqt7_RN5w6Cf0h4QyQ5v-65YGjQR0_FDW2QvzqY368QQMicAtaSqzs8KJZgnYb9c7d0zgdAZHzu6qMQvRL5hajrn1n91CbOpbISD08qNLyrdkt-bFTWhAI4vMQFh6WeZu0fM4lFd2NcRwr3XPksINHaQ-G_xBniIqbw0Ls1jF44-csFCur-kEgU8awapJzKnqDKgw',
  e: 'AQAB',
  alg: 'RS256',
  kid: '2011-04-29',
};
const RFC7638_THUMB = 'NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs';

test('empreinte RFC 7638 : le vecteur de la norme', async () => {
  assert.equal(
    thumbprintInput(RFC7638),
    `{"e":"AQAB","kty":"RSA","n":"${RFC7638.n}"}`,
    'la sérialisation canonique doit être triée et sans espace',
  );
  const thumb = await jwkThumbprint(RFC7638);
  assert.equal(bytesToB64Url(thumb), RFC7638_THUMB);
  assert.match(colonHex(thumb), /^[0-9a-f]{2}(:[0-9a-f]{2}){31}$/);

  // `kid` et `alg` ne comptent pas : deux descriptions de la même clé ont la
  // même empreinte.
  const bare = { kty: 'RSA', n: RFC7638.n, e: RFC7638.e };
  assert.equal(bytesToB64Url(await jwkThumbprint(bare)), RFC7638_THUMB);
  assert.throws(() => thumbprintInput({ kty: 'oct', k: 'AAAA' }), /oct/);
  await assert.rejects(() => jwkThumbprint(RFC7638, 'MD5'), /MD5/);
});

test('lecture d’un JWK : taille, courbe, part privée', () => {
  const d = describeJwk(parseJwk(JSON.stringify(RFC7638)));
  assert.equal(d.kty, 'RSA');
  assert.equal(d.bits, 2048);
  assert.equal(d.isPrivate, false);
  assert.equal(d.alg, 'RS256');

  assert.equal(rsaBits(RFC7638.n), 2048);
  assert.equal(rsaBits('AQAB'), 17);          // 0x010001
  assert.equal(rsaBits('AA'), 0);             // un octet nul n'a aucun bit significatif

  const ec = parseJwk('{"kty":"EC","crv":"P-384","x":"AAAA","y":"BBBB","d":"CCCC","key_ops":["sign"]}');
  const de = describeJwk(ec);
  assert.equal(de.curve, 'P-384');
  assert.equal(de.bits, 384);
  assert.equal(de.isPrivate, true);
  assert.deepEqual(de.keyOps, ['sign']);

  assert.throws(() => describeJwk(parseJwk('{"kty":"EC","crv":"P-192","x":"AA","y":"BB"}')), /P-192/);
  assert.throws(() => describeJwk(parseJwk('{"kty":"oct","k":"AAAA"}')), /oct/);
  assert.throws(() => describeJwk(parseJwk('{"kty":"RSA","e":"AQAB"}')), /n/);
  // Un membre qui n'est pas du base64url n'est pas un membre.
  assert.throws(() => describeJwk(parseJwk('{"kty":"RSA","n":"++++","e":"AQAB"}')), /n/);
});

test('JWK hostile : ni pollution de prototype, ni onglet figé', () => {
  const attack = '{"kty":"RSA","n":"AQAB","e":"AQAB","__proto__":{"pollué":true},'
    + '"constructor":{"prototype":{"aussi":true}},"prototype":{"encore":true}}';
  const jwk = parseJwk(attack);
  assert.equal({}.pollué, undefined, 'Object.prototype a été pollué');
  assert.equal({}.aussi, undefined);
  assert.equal({}.encore, undefined);
  assert.equal(Object.getPrototypeOf(jwk), null, 'le JWK analysé doit être à prototype nul');
  assert.deepEqual(Object.keys(jwk).sort(), ['e', 'kty', 'n']);

  // Une valeur imbriquée n'a rien à faire dans un JWK : elle est écartée.
  const nested = parseJwk('{"kty":"EC","crv":"P-256","x":"AA","y":"BB","piège":{"a":[1,2,3]}}');
  assert.equal(nested.piège, undefined);
  // `key_ops` est le seul tableau conservé, et il est borné.
  const ops = parseJwk(`{"kty":"EC","crv":"P-256","x":"AA","y":"BB","key_ops":${JSON.stringify(new Array(50).fill('sign'))}}`);
  assert.equal(ops.key_ops.length, 16);

  assert.throws(() => parseJwk(''), /lire/);
  assert.throws(() => parseJwk('   '), /lire/);
  assert.throws(() => parseJwk('['), /JSON/);
  assert.throws(() => parseJwk('[1,2,3]'), /JWK/);
  assert.throws(() => parseJwk('"chaîne"'), /JWK/);
  assert.throws(() => parseJwk('{"n":"AQAB"}'), /kty/);
  assert.throws(() => parseJwk(`{"kty":"RSA","n":"${'A'.repeat(MAX_INPUT)}"}`), /caractères/);

  // Une imbrication sans fond : refusée par `JSON.parse` ou écartée, jamais
  // suivie par une récursion de ce module.
  const deep = `{"kty":"RSA","x":${'['.repeat(2000)}${']'.repeat(2000)}}`;
  const parsed = (() => { try { return parseJwk(deep); } catch { return null; } })();
  if (parsed) assert.equal(parsed.x, undefined);
});

test('nom de fichier : ni chemin, ni caractère à surprise', () => {
  assert.equal(fileName('rsa-3072-private', 'pem'), 'rsa-3072-private.pem');
  assert.equal(fileName('../../etc/passwd', 'pem'), 'etc-passwd.pem');
  assert.equal(fileName('P-256-public', 'jwk.json'), 'p-256-public.jwk.json');
  assert.equal(fileName('...', 'pem'), 'key.pem');
  assert.equal(fileName('«clé»', 'pem'), 'cl.pem');
});

/* ------------------------ Les règles du cahier des charges, tenues ------------------- */

test('rien de sensible ne peut être persisté ni journalisé', () => {
  // Les commentaires nomment ce que le code ne fait pas (« jamais dans le
  // localStorage ») : c'est le code seul qui est passé au crible.
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const tool = strip(read('../public/js/tools/keypair.js'));
  const lib = strip(read('../public/js/lib/keypair.js'));
  for (const [name, src] of [['tools/keypair.js', tool], ['lib/keypair.js', lib]]) {
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML\s*\(\s*['"`](?!beforeend)/, `${name} : sink HTML`);
    assert.doesNotMatch(src, /\beval\s*\(|new Function|Math\.random/, `${name} : primitive interdite`);
    assert.doesNotMatch(src, /console\.(log|debug|info)/, `${name} : journalisation`);
    assert.doesNotMatch(src, /localStorage|sessionStorage/, `${name} : stockage direct`);
    assert.doesNotMatch(src, /\bfetch\s*\(|XMLHttpRequest|WebSocket|https?:\/\/(?!\S*rfc)/, `${name} : sortie réseau`);
  }
  // La forme de la demande est persistée, jamais la matière de la clé.
  const persisted = /const PERSISTED = \{([^}]*)\}/.exec(tool);
  assert.ok(persisted, 'aucun objet PERSISTED lisible');
  for (const forbidden of ['jwk', 'pem', 'private', 'secret', 'thumb']) {
    assert.ok(!persisted[1].toLowerCase().includes(forbidden), `PERSISTED contient « ${forbidden} »`);
  }
  // Le téléchargement et la copie d'une clé privée passent par une confirmation.
  assert.match(tool, /confirm\(t\('keypair\.confirmDownload'\)\)/);
  assert.match(tool, /confirm\(t\('keypair\.confirmCopy'\)\)/);
  // La génération est celle de la plateforme, jamais une primitive maison.
  assert.match(tool, /crypto\.subtle\.generateKey/);
  assert.ok(RSA_ALGOS.length && EC_ALGOS.length);
});
