/* Le chiffrement AES-GCM avec phrase de passe (ticket #20).

   Trois choses sont en jeu, et elles ne se testent pas de la même façon :

   - l'aller-retour, qui doit rendre exactement ce qu'on lui a donné, texte
     comme binaire, sur une trame comme sur plusieurs ;
   - le format, qui se veut autodescriptif : il est donc lu octet par octet
     ici, pour qu'un changement silencieux d'entête casse un test plutôt qu'un
     fichier chiffré l'an dernier ;
   - la lecture d'un conteneur hostile. C'est le vrai sujet : un fichier
     déposé peut avoir été tronqué, réordonné, recollé sous un autre entête ou
     fabriqué pour faire boucler la lecture. Rien de tout cela ne doit rendre
     du clair, ni planter, ni tourner sans fin.

   Les itérations PBKDF2 sont volontairement basses ici (`FAST`) : ce qui est
   éprouvé, c'est le format et le refus, pas la patience de la machine. Le
   nombre réellement employé par l'outil est vérifié à part. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CHUNK, DEFAULT_ITERATIONS, HEADER_LEN, IV_LEN, MAGIC, MAX_ITERATIONS, SALT_LEN, TAG_LEN, VERSION,
  CryptError, decryptBytes, encryptBytes, looksLikeContainer, parseHeader,
  passphraseStrength,
} from '../public/js/lib/aes-crypt.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

const FAST = { iterations: 1000 };
const enc = new TextEncoder();
const dec = new TextDecoder();
const PASS = 'une phrase de passe qui vaut mieux qu’un mot';

/* `crypto.getRandomValues` refuse au-delà de 65 536 octets, et rien ici n'a
   besoin de vrai aléa : ce motif suffit à distinguer un octet de son voisin. */
const noise = (n) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) & 255);

/** Le code d'erreur d'une opération qui doit échouer. Une opération qui
    réussit là où on l'attendait en échec est une faille, pas un test raté :
    d'où l'assertion explicite. */
async function refusal(fn) {
  try {
    await fn();
  } catch (e) {
    assert.ok(e instanceof CryptError, `erreur inattendue : ${e}`);
    return e.code;
  }
  return assert.fail('l’opération a réussi alors qu’elle devait être refusée');
}

/* ------------------------------------------------------------ aller-retour */

test('aller-retour : le clair revient identique, texte comme binaire', async () => {
  for (const plain of ['', 'bonjour', 'accentué — « ça » 🔐', 'a'.repeat(10_000)]) {
    const box = await encryptBytes(enc.encode(plain), PASS, FAST);
    assert.equal(dec.decode(await decryptBytes(box, PASS)), plain);
  }

  const binary = noise(4096);
  const box = await encryptBytes(binary, PASS, FAST);
  assert.deepEqual(await decryptBytes(box, PASS), binary);
});

test('aller-retour sur plusieurs trames, y compris pile sur la frontière', async () => {
  for (const size of [CHUNK - 1, CHUNK, CHUNK + 1, CHUNK * 2]) {
    const plain = noise(size);
    const box = await encryptBytes(plain, PASS, FAST);
    assert.deepEqual(await decryptBytes(box, PASS), plain, `taille ${size}`);
  }
});

test('un Blob se chiffre et se déchiffre comme des octets', async () => {
  const { encryptBlob, decryptBlob } = await import('../public/js/lib/aes-crypt.js');
  const plain = noise(3000);
  const box = await encryptBlob(new Blob([plain]), PASS, FAST);
  const back = await decryptBlob(box, PASS, FAST);
  assert.deepEqual(new Uint8Array(await back.arrayBuffer()), plain);
});

test('la phrase de passe est normalisée : le même « é » des deux côtés', async () => {
  const nfc = 'clé de voûte';                    // é et û précomposés
  const nfd = nfc.normalize('NFD');              // é et û décomposés
  assert.notEqual(nfc, nfd);
  const box = await encryptBytes(enc.encode('secret'), nfc, FAST);
  assert.equal(dec.decode(await decryptBytes(box, nfd)), 'secret');
});

/* ------------------------------------------------------------------ format */

test('le format est celui qui est documenté, octet par octet', async () => {
  const plain = enc.encode('bonjour');
  const box = await encryptBytes(plain, PASS, { iterations: 1234 });

  assert.deepEqual([...box.slice(0, 4)], [...MAGIC]);
  assert.equal(box[4], VERSION);
  assert.equal(box[5], 1);                                   // PBKDF2-SHA256
  assert.equal((box[6] << 24) + (box[7] << 16) + (box[8] << 8) + box[9], 1234);
  assert.equal(HEADER_LEN, 4 + 1 + 1 + 4 + SALT_LEN);

  // entête + iv + longueur + (clair + marque) : rien de plus, rien de moins.
  assert.equal(box.length, HEADER_LEN + IV_LEN + 4 + plain.length + TAG_LEN);

  const head = parseHeader(box);
  assert.equal(head.iterations, 1234);
  assert.equal(head.salt.length, SALT_LEN);
  assert.equal(looksLikeContainer(box), true);
  assert.equal(looksLikeContainer(enc.encode('SAK')), false);
});

test('sel et IV sont neufs à chaque opération', async () => {
  const boxes = [];
  for (let i = 0; i < 8; i++) boxes.push(await encryptBytes(enc.encode('même clair'), PASS, FAST));

  const salts = new Set(boxes.map((b) => String(b.slice(10, 10 + SALT_LEN))));
  const ivs = new Set(boxes.map((b) => String(b.slice(HEADER_LEN, HEADER_LEN + IV_LEN))));
  assert.equal(salts.size, boxes.length, 'un sel se répète');
  assert.equal(ivs.size, boxes.length, 'un IV se répète');

  // Deux trames du même conteneur ont aussi deux IV différents.
  const twoFrames = await encryptBytes(noise(CHUNK + 10), PASS, FAST);
  const first = String(twoFrames.slice(HEADER_LEN, HEADER_LEN + IV_LEN));
  const secondAt = HEADER_LEN + IV_LEN + 4 + CHUNK + TAG_LEN;
  const second = String(twoFrames.slice(secondAt, secondAt + IV_LEN));
  assert.notEqual(first, second);
});

test('le nombre d’itérations par défaut est élevé, et affichable', () => {
  assert.ok(DEFAULT_ITERATIONS >= 600_000, 'PBKDF2 doit rester coûteux');
  for (const lang of [EN, FR]) assert.match(lang['aes.fmt.kdfValue'], /\{iterations\}/);
});

/* --------------------------------------------------- refus, et rien de plus */

test('mauvaise phrase de passe et données modifiées : le même refus', async () => {
  const box = await encryptBytes(enc.encode('secret'), PASS, FAST);

  const wrongPass = await refusal(() => decryptBytes(box, 'presque la bonne'));

  const tampered = box.slice();
  tampered[tampered.length - 1] ^= 0x01;
  const altered = await refusal(() => decryptBytes(tampered, PASS));

  assert.equal(wrongPass, 'auth');
  assert.equal(altered, 'auth', 'un octet changé doit être refusé');
  // Rien ne distingue les deux cas, ni le code, ni le message affiché.
  assert.equal(new CryptError(wrongPass).message, new CryptError(altered).message);

  // Y compris quand c'est le sel ou l'entête qu'on retouche.
  const movedSalt = box.slice();
  movedSalt[10] ^= 0xff;
  assert.equal(await refusal(() => decryptBytes(movedSalt, PASS)), 'auth');
});

test('phrase de passe vide : refus net, aucune dérivation', async () => {
  const box = await encryptBytes(enc.encode('x'), PASS, FAST);
  assert.equal(await refusal(() => encryptBytes(enc.encode('x'), '', FAST)), 'passphrase');
  assert.equal(await refusal(() => decryptBytes(box, '')), 'passphrase');
});

test('un arrêt demandé est un arrêt, pas un demi-résultat', async () => {
  const stopped = await refusal(() => encryptBytes(noise(CHUNK * 2), PASS, { ...FAST, shouldStop: () => true }));
  assert.equal(stopped, 'stopped');
});

/* ---------------------------------------------------------- entrée hostile */

test('entrée hostile : rien de tout cela ne rend du clair', async () => {
  const box = await encryptBytes(enc.encode('secret'), PASS, FAST);

  // Ce qui n'est pas un conteneur du tout.
  assert.equal(await refusal(() => decryptBytes(new Uint8Array(0), PASS)), 'notContainer');
  assert.equal(await refusal(() => decryptBytes(noise(200), PASS)), 'notContainer');
  assert.equal(await refusal(() => decryptBytes(enc.encode('SAKC'), PASS)), 'notContainer');

  // Une version, une dérivation que nous ne connaissons pas.
  const future = box.slice(); future[4] = VERSION + 1;
  assert.equal(await refusal(() => decryptBytes(future, PASS)), 'version');
  const otherKdf = box.slice(); otherKdf[5] = 9;
  assert.equal(await refusal(() => decryptBytes(otherKdf, PASS)), 'kdf');

  // Un nombre d'itérations fait pour immobiliser l'onglet, ou pour n'en faire
  // aucune : les deux sont hors bornes, donc refusés avant toute dérivation.
  const huge = box.slice();
  huge[6] = 0xff; huge[7] = 0xff; huge[8] = 0xff; huge[9] = 0xff;
  assert.equal(await refusal(() => decryptBytes(huge, PASS)), 'iterations');
  const none = box.slice();
  none[6] = 0; none[7] = 0; none[8] = 0; none[9] = 0;
  assert.equal(await refusal(() => decryptBytes(none, PASS)), 'iterations');
  assert.ok(MAX_ITERATIONS < 0xffffffff, 'la borne haute doit mordre');

  // Un entête seul, une trame coupée en deux, une longueur annoncée aberrante.
  assert.equal(await refusal(() => decryptBytes(box.slice(0, HEADER_LEN), PASS)), 'truncated');
  assert.equal(await refusal(() => decryptBytes(box.slice(0, box.length - 3), PASS)), 'truncated');
  const lying = box.slice();
  lying[HEADER_LEN + IV_LEN] = 0x7f;                  // longueur ≈ 2 Gio annoncés
  assert.equal(await refusal(() => decryptBytes(lying, PASS)), 'truncated');
  const tiny = box.slice();
  tiny[HEADER_LEN + IV_LEN + 3] = 1;                  // une trame plus courte que la marque
  assert.equal(await refusal(() => decryptBytes(tiny, PASS)), 'truncated');
});

test('trames déplacées, dupliquées ou recollées ailleurs : refusées', async () => {
  const plain = noise(CHUNK + 1000);
  const box = await encryptBytes(plain, PASS, FAST);

  const frameLen = IV_LEN + 4 + CHUNK + TAG_LEN;
  const header = box.slice(0, HEADER_LEN);
  const one = box.slice(HEADER_LEN, HEADER_LEN + frameLen);
  const two = box.slice(HEADER_LEN + frameLen);

  const join = (...parts) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  };

  // La première trame répétée : l'index entre dans l'authentification.
  assert.equal(await refusal(() => decryptBytes(join(header, one, one), PASS)), 'auth');
  // La dernière retirée : celle qui reste n'est pas marquée « dernière ».
  assert.equal(await refusal(() => decryptBytes(join(header, one), PASS)), 'auth');
  // Des trames recollées sous l'entête d'un autre conteneur.
  const other = await encryptBytes(enc.encode('autre'), PASS, FAST);
  assert.equal(await refusal(() => decryptBytes(join(other.slice(0, HEADER_LEN), one, two), PASS)), 'auth');
  // Une queue ajoutée après la fin légitime.
  assert.equal(await refusal(() => decryptBytes(join(box, noise(64)), PASS)), 'auth');

  // Et, pour mémoire, le conteneur intact passe toujours.
  assert.deepEqual(await decryptBytes(join(header, one, two), PASS), plain);
});

test('rien de ce qui est lu n’atterrit sur Object.prototype', async () => {
  const box = await encryptBytes(enc.encode('{"__proto__":{"pollué":true}}'), PASS, FAST);
  const head = parseHeader(box);
  assert.equal(Object.getPrototypeOf(head), null);
  assert.equal(Object.getPrototypeOf(passphraseStrength('abc')), null);

  const plain = dec.decode(await decryptBytes(box, PASS));
  assert.equal(plain, '{"__proto__":{"pollué":true}}');
  assert.equal({}.pollué, undefined);
  assert.equal(Object.prototype.pollué, undefined);

  // Une phrase de passe qui ressemble à une clé de pollution reste une chaîne.
  const box2 = await encryptBytes(enc.encode('x'), '__proto__', FAST);
  assert.equal(dec.decode(await decryptBytes(box2, '__proto__')), 'x');
  assert.equal({}.constructor, Object);
});

/* ------------------------------------------------- force de la phrase */

test('la force de la phrase distingue le pire du raisonnable', () => {
  assert.equal(passphraseStrength('').level, 'empty');
  assert.equal(passphraseStrength('aaaaaaaaaaaa').level, 'weak');
  assert.equal(passphraseStrength('12345678').level, 'weak');
  assert.equal(passphraseStrength('password1').level, 'weak');
  assert.equal(passphraseStrength('Motdepasse!').level, 'weak', 'un mot évident reste faible');
  assert.equal(passphraseStrength('cheval agrafe batterie correcte !').level, 'strong');
  assert.ok(passphraseStrength('Tr0ub4dor&3').bits > passphraseStrength('abc').bits);
  for (const s of ['', 'a', 'é'.repeat(200), '  ']) {
    const r = passphraseStrength(s);
    assert.ok(Number.isFinite(r.bits) && r.bits >= 0, `bits invalides pour ${JSON.stringify(s)}`);
  }
  assert.equal(passphraseStrength(null).level, 'empty');
});

/* -------------------------------------------------------------- inscription */

test('l’outil est inscrit au catalogue, dans les deux langues', () => {
  const tool = TOOLS.find((x) => x.id === 'aes-crypt');
  assert.ok(tool, 'aes-crypt absent du registre');
  assert.equal(tool.category, 'crypto');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.aes-crypt.${suffix}`]);
    assert.ok(FR[`tool.aes-crypt.${suffix}`]);
  }
  for (const key of ['aes.e.auth', 'aes.e.notContainer', 'aes.lossWarning', 'aes.formatIntro']) {
    assert.ok(EN[key] && FR[key], `clé ${key} manquante`);
  }
  // L'avertissement doit dire la perte, pas la murmurer.
  assert.match(FR['aes.lossWarning'], /récupération|perd/i);
  assert.match(EN['aes.lossWarning'], /recovery|lose/i);
});
