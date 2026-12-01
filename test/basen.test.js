/* Base32, Base58 et Base85 : les vecteurs officiels, l'aller-retour, et
   surtout ce que le décodeur refuse.

   La règle de lecture : un vecteur figé (RFC 4648, bitcoin, ZeroMQ) prouve la
   forme exacte de ce qui est écrit, un aller-retour prouve la cohérence des
   deux sens, et un refus prouve qu'une entrée hostile s'arrête ici plutôt que
   de donner des octets inventés. Les trois sont nécessaires : deux bugs qui se
   compensent passeraient l'aller-retour seul. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  base32Encode, base32Decode, base58Encode, base58Decode,
  base58CheckEncode, base58CheckDecode, ascii85Encode, ascii85Decode,
  z85Encode, z85Decode, encodeAs, decodeAs, FORMATS, LIMITS, B58_ALPHABET,
} from '../public/js/lib/basen.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const E = new TextEncoder();
const D = new TextDecoder();
const bytes = (...n) => new Uint8Array(n);
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

/** Le code d'erreur, sans dépendre du texte du message. */
function refusal(fn) {
  try { fn(); } catch (e) { return { code: e.code, message: e.message, pos: e.pos }; }
  return null;
}

async function refusalAsync(fn) {
  try { await fn(); } catch (e) { return { code: e.code, message: e.message }; }
  return null;
}

/* ---------------------------------- Base32 -------------------------------- */

// RFC 4648, §10 : la table de référence, dans les deux alphabets.
const RFC4648 = [
  ['', '', ''],
  ['f', 'MY======', 'CO======'],
  ['fo', 'MZXQ====', 'CPNG===='],
  ['foo', 'MZXW6===', 'CPNMU==='],
  ['foob', 'MZXW6YQ=', 'CPNMUOG='],
  ['fooba', 'MZXW6YTB', 'CPNMUOJ1'],
  ['foobar', 'MZXW6YTBOI======', 'CPNMUOJ1E8======'],
];

test('Base32 — les vecteurs de la RFC 4648, alphabet standard et hex', () => {
  for (const [plain, b32, b32hex] of RFC4648) {
    assert.equal(base32Encode(E.encode(plain)), b32, plain);
    assert.equal(base32Encode(E.encode(plain), { variant: 'hex' }), b32hex, plain);
    assert.equal(D.decode(base32Decode(b32)), plain);
    assert.equal(D.decode(base32Decode(b32hex, { variant: 'hex' })), plain);
  }
});

test('Base32 — sans remplissage, à l’encodage comme au décodage', () => {
  for (const [plain, b32] of RFC4648) {
    const bare = b32.replace(/=+$/, '');
    assert.equal(base32Encode(E.encode(plain), { pad: false }), bare);
    assert.equal(D.decode(base32Decode(bare)), plain);
  }
});

test('Base32 — les espaces et les sauts de ligne sont tolérés, la casse aussi', () => {
  assert.equal(D.decode(base32Decode('MZXW\n6YTB OI==\t====')), 'foobar');
  assert.equal(D.decode(base32Decode('mzxw6ytb')), 'fooba');
});

test('Base32 — aller-retour sur 512 octets pris au hasard', () => {
  const b = new Uint8Array(512);
  crypto.getRandomValues(b);
  for (const variant of ['rfc4648', 'hex']) {
    assert.deepEqual(base32Decode(base32Encode(b, { variant }), { variant }), b);
    assert.deepEqual(base32Decode(base32Encode(b, { variant, pad: false }), { variant }), b);
  }
});

test('Base32 — un caractère hors alphabet est refusé, avec sa position', () => {
  const r = refusal(() => base32Decode('MZXW6YT1'));
  assert.equal(r.code, 'badChar');
  assert.equal(r.pos, 8);
  assert.match(r.message, /1/);
  // 0, 1 et 8 n'existent pas en Base32 standard, mais 1 existe en base32hex.
  assert.equal(refusal(() => base32Decode('MZXW6YT0')).code, 'badChar');
  assert.equal(refusal(() => base32Decode('CPNMUOJ1', { variant: 'hex' })), null);
});

test('Base32 — le remplissage est vérifié, pas ignoré', () => {
  assert.equal(refusal(() => base32Decode('MZ==XW6Y')).code, 'padInside');
  assert.equal(refusal(() => base32Decode('MY=======')).code, 'padTooLong');
  assert.equal(refusal(() => base32Decode('MY=====')).code, 'padLength');
  assert.equal(refusal(() => base32Decode('MZXW6YTBOI=======')).code, 'padTooLong');
  // Un bloc final de 1, 3 ou 6 caractères n'existe pas.
  assert.equal(refusal(() => base32Decode('MZXW6YTBO')).code, 'b32Length');
  assert.equal(refusal(() => base32Decode('MZX')).code, 'b32Length');
});

test('Base32 — les bits de bourrage non nuls sont refusés (non canonique)', () => {
  // « MZ » décode « f » ; « M3 » a les mêmes 8 premiers bits utiles mais des
  // bits de bourrage à 1 : un décodeur laxiste rendrait « f » pour les deux.
  assert.equal(D.decode(base32Decode('MY')), 'f');
  assert.equal(refusal(() => base32Decode('MZ')).code, 'b32Residue');
  assert.equal(refusal(() => base32Decode('MZXW6YTBOJ')).code, 'b32Residue');
});

/* ---------------------------------- Base58 -------------------------------- */

test('Base58 — les vecteurs bitcoin', () => {
  assert.equal(base58Encode(E.encode('Hello World!')), '2NEpo7TZRRrLZSi2U');
  assert.equal(base58Encode(E.encode('The quick brown fox jumps over the lazy dog.')),
    'USm3fpXnKG5EUBx2ndxBDMPVciP5hGey2Jh4NDv6gmeo1LkMeiKrLJUUBk6Z');
  assert.equal(base58Encode(bytes(0x00, 0x00, 0x28, 0x7f, 0xb4, 0xcd)), '11233QC4');
  assert.equal(base58Encode(bytes()), '');
  assert.deepEqual(base58Decode(''), bytes());
});

test('Base58 — les octets nuls de tête deviennent des « 1 », et reviennent', () => {
  for (const zeros of [0, 1, 2, 5]) {
    const b = new Uint8Array(zeros + 4);
    b.set([1, 2, 3, 4], zeros);
    const s = base58Encode(b);
    assert.equal(s.slice(0, zeros), '1'.repeat(zeros));
    assert.deepEqual(base58Decode(s), b);
  }
});

test('Base58 — aller-retour sur 200 octets pris au hasard', () => {
  const b = new Uint8Array(200);
  crypto.getRandomValues(b);
  assert.deepEqual(base58Decode(base58Encode(b)), b);
});

test('Base58 — les caractères ambigus 0 O I l sont refusés', () => {
  for (const c of ['0', 'O', 'I', 'l']) {
    assert.ok(!B58_ALPHABET.includes(c));
    const r = refusal(() => base58Decode(`2NEpo7TZ${c}RrLZSi2U`));
    assert.equal(r.code, 'badChar');
    assert.equal(r.pos, 9);
  }
});

/* -------------------------------- Base58Check ----------------------------- */

// L'adresse de l'exemple canonique du wiki bitcoin : version 0x00 suivie du
// hash160, somme de contrôle comprise.
const HASH160 = bytes(
  0x00, 0x01, 0x09, 0x66, 0x77, 0x60, 0x06, 0x95, 0x3D, 0x55, 0x67,
  0x43, 0x9E, 0x5E, 0x39, 0xF8, 0x6A, 0x0D, 0x27, 0x3B, 0xEE);
const ADDRESS = '16UwLL9Risc3QfPqBUvKofHmBQ7wMtjvM';

test('Base58Check — l’encodage donne l’adresse attendue, le décodage la charge utile', async () => {
  assert.equal(await base58CheckEncode(HASH160), ADDRESS);
  assert.deepEqual(await base58CheckDecode(ADDRESS), HASH160);
});

test('Base58Check — une somme de contrôle fausse est nommée, pas ignorée', async () => {
  // Un caractère changé dans la partie utile : la somme ne suit plus.
  const broken = `${ADDRESS.slice(0, -1)}${ADDRESS.at(-1) === 'M' ? 'N' : 'M'}`;
  const r = await refusalAsync(() => base58CheckDecode(broken));
  assert.equal(r.code, 'checkMismatch');
  assert.match(r.message, /[0-9a-f]{8}/);            // les deux sommes sont dans le message
  assert.equal((await refusalAsync(() => base58CheckDecode('2NEp'))).code, 'checkTooShort');
});

test('Base58Check — aller-retour sur une charge utile quelconque', async () => {
  const b = new Uint8Array(37);
  crypto.getRandomValues(b);
  assert.deepEqual(await base58CheckDecode(await base58CheckEncode(b)), b);
});

/* --------------------------------- ASCII85 -------------------------------- */

test('ASCII85 — les vecteurs classiques', () => {
  assert.equal(ascii85Encode(E.encode('Man ')), '9jqo^');
  assert.equal(ascii85Encode(E.encode('sure.')), 'F*2M7/c');
  assert.equal(ascii85Encode(bytes(0, 0, 0, 0)), 'z');
  assert.equal(ascii85Encode(bytes(0, 0, 0, 0), { zeroShortcut: false }), '!!!!!');
  assert.equal(ascii85Encode(E.encode('Man '), { delimiters: true }), '<~9jqo^~>');
  assert.equal(D.decode(ascii85Decode('9jqo^')), 'Man ');
  assert.equal(D.decode(ascii85Decode('<~9jqo^~>')), 'Man ');
  assert.equal(D.decode(ascii85Decode('F*2M7/c')), 'sure.');
  assert.deepEqual(ascii85Decode('z'), bytes(0, 0, 0, 0));
  assert.deepEqual(ascii85Decode('!!!!!'), bytes(0, 0, 0, 0));
  assert.deepEqual(ascii85Decode('s8W-!'), bytes(0xff, 0xff, 0xff, 0xff));
});

test('ASCII85 — aller-retour sur toutes les longueurs de bloc final', () => {
  for (let n = 0; n <= 12; n++) {
    const b = new Uint8Array(n);
    crypto.getRandomValues(b);
    assert.deepEqual(ascii85Decode(ascii85Encode(b)), b, `n=${n}`);
    assert.deepEqual(ascii85Decode(ascii85Encode(b, { delimiters: true })), b, `n=${n} encadré`);
  }
});

test('ASCII85 — refus : hors alphabet, « z » au milieu, bloc d’un caractère, débordement', () => {
  assert.equal(refusal(() => ascii85Decode('9jqo~')).code, 'badChar');   // '~' seul
  assert.equal(refusal(() => ascii85Decode('9jqé^')).code, 'badChar');
  assert.equal(refusal(() => ascii85Decode('9jz')).code, 'a85ZeroInside');
  assert.equal(refusal(() => ascii85Decode('9jqo^!')).code, 'a85Tail');
  // 'uuuuu' vaut 85^4 × 84 … bien au-delà de 2^32 - 1.
  assert.equal(refusal(() => ascii85Decode('uuuuu')).code, 'a85Overflow');
  assert.equal(refusal(() => ascii85Decode('<~9jqo^~>zz')).code, 'a85AfterEnd');
});

/* ----------------------------------- Z85 ---------------------------------- */

test('Z85 — le vecteur de la spécification ZeroMQ', () => {
  assert.equal(z85Encode(bytes(0x86, 0x4F, 0xD2, 0x6F, 0xB5, 0x59, 0xF7, 0x5B)), 'HelloWorld');
  assert.equal(hex(z85Decode('HelloWorld')), '864fd26fb559f75b');
  assert.equal(z85Encode(bytes()), '');
});

test('Z85 — aller-retour sur 256 octets, et les longueurs impossibles refusées', () => {
  const b = new Uint8Array(256);
  crypto.getRandomValues(b);
  assert.deepEqual(z85Decode(z85Encode(b)), b);
  assert.equal(refusal(() => z85Encode(bytes(1, 2, 3))).code, 'z85Length');
  assert.equal(refusal(() => z85Decode('Hello')), null);
  assert.equal(refusal(() => z85Decode('Hell')).code, 'z85TextLength');
  assert.equal(refusal(() => z85Decode('Hello Worl')).code, 'z85TextLength');
});

test('Z85 — hors alphabet et débordement', () => {
  const r = refusal(() => z85Decode('Hellé'));
  assert.equal(r.code, 'badChar');
  assert.equal(r.pos, 5);
  assert.equal(refusal(() => z85Decode('"""""')).code, 'badChar');   // '"' n'est pas du Z85
  assert.equal(refusal(() => z85Decode('#####')).code, 'z85Overflow');
});

/* ------------------------- Entrée hostile et bornes ----------------------- */

test('entrée hostile — rien ne plante, tout refuse proprement', async () => {
  const nasty = [
    '__proto__', 'constructor', '{"__proto__":{"polluted":true}}',
    '<script>alert(1)</script>', '  ', '='.repeat(64),
    '~>', '<~', 'z'.repeat(9), '💩', '1'.repeat(1000),
  ];
  for (const s of nasty) {
    for (const f of FORMATS) {
      try {
        const r = await decodeAs(f.id, s);
        assert.ok(r instanceof Uint8Array, `${f.id} sur ${JSON.stringify(s)}`);
      } catch (e) {
        assert.ok(e.code, `${f.id} sur ${JSON.stringify(s)} : erreur sans code`);
        assert.ok(e.message && !e.message.startsWith('basen.'), `${f.id} : message non traduit`);
      }
    }
  }
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

test('bornes — une entrée démesurée est refusée avant tout calcul', () => {
  assert.equal(refusal(() => base58Encode(new Uint8Array(LIMITS.b58Bytes + 1))).code, 'tooManyBytes');
  assert.equal(refusal(() => base58Decode('1'.repeat(LIMITS.b58Text + 1))).code, 'tooLong');
  assert.equal(refusal(() => base32Encode('pas des octets')).code, 'notBytes');
  assert.equal(refusal(() => base32Decode(new Uint8Array(4))).code, 'notText');
  assert.equal(refusal(() => base32Encode(bytes(1), { variant: 'nawak' })).code, 'badVariant');
});

test('base58 sur une entrée longue reste dans un temps raisonnable', () => {
  const b = new Uint8Array(8 * 1024);
  crypto.getRandomValues(b);
  const t0 = Date.now();
  assert.deepEqual(base58Decode(base58Encode(b)), b);
  assert.ok(Date.now() - t0 < 5000, 'aller-retour base58 trop lent sur 8 Ko');
});

/* ------------------------ Le catalogue et l'outil ------------------------- */

test('encodeAs / decodeAs — les six formats font l’aller-retour', async () => {
  const sample = { base32: 7, base32hex: 7, base58: 7, base58check: 7, ascii85: 7, z85: 8 };
  for (const f of FORMATS) {
    const b = new Uint8Array(sample[f.id]);
    crypto.getRandomValues(b);
    const text = await encodeAs(f.id, b, {});
    assert.equal(typeof text, 'string', f.id);
    assert.deepEqual(await decodeAs(f.id, text, {}), b, f.id);
  }
  assert.equal((await refusalAsync(() => encodeAs('base404', bytes(1)))).code, 'badFormat');
});

test('l’outil est au catalogue, traduit des deux côtés', () => {
  const tool = TOOLS.find((x) => x.id === 'basen');
  assert.ok(tool, 'basen absent du registre');
  assert.equal(tool.category, 'encoding');
  const keys = ['basen.encode', 'basen.decode', 'basen.strict', 'basen.checkMismatch',
    ...FORMATS.map((f) => `basen.fmt.${f.id}`), ...FORMATS.map((f) => `basen.hint.${f.id}`)];
  for (const k of keys) {
    assert.ok(EN[k], `${k} manque en anglais`);
    assert.ok(FR[k], `${k} manque en français`);
  }
});
