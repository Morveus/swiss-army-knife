/* TOTP et HOTP.

   Un générateur de codes à usage unique se juge sur une seule chose : il rend
   le même code que le serveur d'en face, ou il ne sert à rien. D'où les
   vecteurs publiés de la RFC 4226 (HOTP) et de la RFC 6238 (TOTP, les trois
   algorithmes) en tête de fichier : ce ne sont pas des tests à ajuster, c'est
   la définition.

   Le reste défend l'entrée : un secret Base32 tronqué doit être refusé plutôt
   que décodé à moitié — un octet manquant, et le code produit est faux sans
   que rien ne le dise. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  decodeBase32, encodeBase32, hotp, totp, counterFor, counterBytes, windowState,
  parseOtpauthUri, buildOtpauthUri, normalizeAlgo, shortAlgo, randomSecret,
  B32_ALPHABET, MAX_INPUT,
} from '../public/js/lib/totp.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const enc = new TextEncoder();
const SEED_SHA1 = enc.encode('12345678901234567890');
const SEED_SHA256 = enc.encode('12345678901234567890123456789012');
const SEED_SHA512 = enc.encode('1234567890123456789012345678901234567890123456789012345678901234');

const codeOf = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

/* ------------------------------ RFC 4226 --------------------------------- */

test('HOTP — les dix vecteurs de l’annexe D de la RFC 4226', async () => {
  const expected = ['755224', '287082', '359152', '969429', '338314',
                    '254676', '287922', '162583', '399871', '520489'];
  for (let c = 0; c < expected.length; c++) {
    assert.equal(await hotp(SEED_SHA1, c, { algo: 'SHA-1', digits: 6 }), expected[c], `compteur ${c}`);
  }
});

test('HOTP — le compteur est lu sur huit octets gros-boutistes', () => {
  assert.deepEqual([...counterBytes(0)], [0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual([...counterBytes(1)], [0, 0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual([...counterBytes(0x0102030405060708n)], [1, 2, 3, 4, 5, 6, 7, 8]);
  // Au-delà de 2^53, le compteur reste exact : il passe par BigInt.
  assert.deepEqual([...counterBytes(0xffffffffffffffffn)], [255, 255, 255, 255, 255, 255, 255, 255]);
});

/* ------------------------------ RFC 6238 --------------------------------- */

const RFC6238 = [
  [59, '94287082', '46119246', '90693936'],
  [1111111109, '07081804', '68084774', '25091201'],
  [1111111111, '14050471', '67062674', '99943326'],
  [1234567890, '89005924', '91819424', '93441116'],
  [2000000000, '69279037', '90698825', '38618901'],
  [20000000000, '65353130', '77737706', '47863826'],
];

test('TOTP — les vecteurs de l’annexe B de la RFC 6238, huit chiffres, trois algorithmes', async () => {
  for (const [seconds, sha1, sha256, sha512] of RFC6238) {
    const opts = { period: 30, digits: 8 };
    assert.equal(await totp(SEED_SHA1, seconds, { ...opts, algo: 'SHA-1' }), sha1, `SHA-1 à ${seconds}`);
    assert.equal(await totp(SEED_SHA256, seconds, { ...opts, algo: 'SHA-256' }), sha256, `SHA-256 à ${seconds}`);
    assert.equal(await totp(SEED_SHA512, seconds, { ...opts, algo: 'SHA-512' }), sha512, `SHA-512 à ${seconds}`);
  }
});

test('TOTP — six chiffres, c’est la fin des huit du vecteur', async () => {
  for (const [seconds, sha1] of RFC6238) {
    assert.equal(await totp(SEED_SHA1, seconds, { period: 30, digits: 6 }), sha1.slice(2), `à ${seconds}`);
  }
});

test('TOTP — la fenêtre ne dépend que du quotient, décalage compris', async () => {
  // Toute la fenêtre [1111111080, 1111111109] rend le même code.
  const a = await totp(SEED_SHA1, 1111111080, { digits: 8 });
  const b = await totp(SEED_SHA1, 1111111109, { digits: 8 });
  assert.equal(a, b);
  // La suivante en rend un autre, et c’est celle qu’annonce `skew: 1`.
  const next = await totp(SEED_SHA1, 1111111111, { digits: 8 });
  assert.notEqual(a, next);
  assert.equal(await totp(SEED_SHA1, 1111111109, { digits: 8, skew: 1 }), next);
  assert.equal(await totp(SEED_SHA1, 1111111111, { digits: 8, skew: -1 }), a);
});

test('TOTP — une période autre que 30 déplace la fenêtre', async () => {
  assert.equal(counterFor(59, 30), 1);
  assert.equal(counterFor(59, 60), 0);
  assert.equal(counterFor(0, 30), 0);
  assert.notEqual(await totp(SEED_SHA1, 59, { period: 60, digits: 8 }), '94287082');
});

test('le compte à rebours suit la fenêtre courante', () => {
  assert.deepEqual(windowState(0, 30), { counter: 0, elapsed: 0, remaining: 30, progress: 0 });
  const w = windowState(1111111109, 30);
  assert.equal(w.counter, 37037036);
  assert.equal(w.elapsed, 29);
  assert.equal(w.remaining, 1);
  assert.ok(w.progress > 0.96 && w.progress < 1);
  // Une horloge décalée reste dans les clous : c’est le même calcul.
  assert.equal(windowState(1111111109 - 45, 30).remaining, 16);
});

/* -------------------------------- Base32 --------------------------------- */

test('Base32 — les vecteurs de la RFC 4648', () => {
  const dec = new TextDecoder();
  const vectors = [
    ['f', 'MY======'], ['fo', 'MZXQ===='], ['foo', 'MZXW6==='],
    ['foob', 'MZXW6YQ='], ['fooba', 'MZXW6YTB'], ['foobar', 'MZXW6YTBOI======'],
  ];
  for (const [text, b32] of vectors) {
    assert.equal(dec.decode(decodeBase32(b32)), text, b32);
    assert.equal(encodeBase32(enc.encode(text)), b32.replace(/=+$/, ''), text);
  }
});

test('Base32 — mise en forme tolérée, casse indifférente', () => {
  const ref = [...decodeBase32('MZXW6YTBOI')];
  assert.deepEqual([...decodeBase32('mzxw 6ytb-oi')], ref);
  assert.deepEqual([...decodeBase32('MZXW-6YTB-OI')], ref);
  assert.deepEqual([...decodeBase32('  MZXW6YTBOI  ')], ref);
});

test('Base32 — aucun octet partiel ne passe', async () => {
  // Une longueur de reste impossible : 1, 3 ou 6 caractères ne font pas
  // d’octet entier.
  for (const bad of ['M', 'MZX', 'MZXW6Y', 'MZXW6YTBOIM']) {
    assert.equal(await codeOf(() => decodeBase32(bad)), 'truncated', bad);
  }
  // Bits de bourrage non nuls : « MZXW6YTC » finit par des bits perdus.
  assert.equal(await codeOf(() => decodeBase32('MB')), 'truncated');
  // Hors alphabet : 0, 1, 8, 9 n’y sont pas, ni la ponctuation.
  for (const bad of ['MZXW6YT1', 'MZXW6YT0', 'MZXW6YT8', 'MZXW6YT!', 'MZXW6YT€']) {
    assert.equal(await codeOf(() => decodeBase32(bad)), 'alphabet', bad);
  }
  assert.equal(await codeOf(() => decodeBase32('')), 'empty');
  assert.equal(await codeOf(() => decodeBase32('   ')), 'empty');
  assert.equal(await codeOf(() => decodeBase32(null)), 'notText');
  assert.equal(await codeOf(() => decodeBase32(['MZXW6YTB'])), 'notText');
});

test('Base32 — le bourrage n’est admis qu’en fin de groupe complet', async () => {
  assert.equal(await codeOf(() => decodeBase32('MY=====')), 'badPadding');   // 7 caractères
  assert.equal(await codeOf(() => decodeBase32('M=======')), 'badPadding');  // 7 signes de bourrage
  assert.equal(await codeOf(() => decodeBase32('MZ=XW6YT')), 'alphabet');    // au milieu, ce n’est pas du bourrage
  assert.equal(decodeBase32('MZXW6YTB').length, 5);
});

test('Base32 — aller-retour sur tout l’alphabet et sur des longueurs quelconques', () => {
  for (let n = 1; n <= 64; n++) {
    const bytes = new Uint8Array(n);
    for (let i = 0; i < n; i++) bytes[i] = (i * 37 + n) & 0xff;
    assert.deepEqual([...decodeBase32(encodeBase32(bytes))], [...bytes], `longueur ${n}`);
  }
  assert.equal(new Set(B32_ALPHABET).size, 32);
});

/* ------------------------------ otpauth:// ------------------------------- */

test('otpauth — une URI complète est lue paramètre par paramètre', () => {
  const p = parseOtpauthUri('otpauth://totp/ACME%20Co:jean@example.com?secret=JBSWY3DPEHPK3PXP&issuer=ACME%20Co&algorithm=SHA256&digits=8&period=60');
  assert.equal(p.type, 'totp');
  assert.equal(p.secret, 'JBSWY3DPEHPK3PXP');
  assert.equal(p.issuer, 'ACME Co');
  assert.equal(p.account, 'jean@example.com');
  assert.equal(p.algo, 'SHA-256');
  assert.equal(p.digits, 8);
  assert.equal(p.period, 60);
});

test('otpauth — les valeurs absentes retombent sur les défauts de la RFC', () => {
  const p = parseOtpauthUri('otpauth://totp/Exemple?secret=JBSWY3DPEHPK3PXP');
  assert.equal(p.algo, 'SHA-1');
  assert.equal(p.digits, 6);
  assert.equal(p.period, 30);
  assert.equal(p.issuer, '');
  assert.equal(p.account, 'Exemple');
});

test('otpauth — l’émetteur du libellé sert de repli, le paramètre prime', () => {
  assert.equal(parseOtpauthUri('otpauth://totp/GitLab:moi?secret=JBSWY3DPEHPK3PXP').issuer, 'GitLab');
  assert.equal(parseOtpauthUri('otpauth://totp/GitLab:moi?secret=JBSWY3DPEHPK3PXP&issuer=Autre').issuer, 'Autre');
});

test('otpauth — refus nommés plutôt que valeurs de travers', async () => {
  const cases = [
    ['https://example.com/?secret=JBSWY3DPEHPK3PXP', 'notOtpauth'],
    ['javascript:alert(1)', 'notOtpauth'],
    ['otpauth://autre/x?secret=JBSWY3DPEHPK3PXP', 'otpType'],
    ['otpauth://totp/x', 'noSecret'],
    ['otpauth://totp/x?secret=', 'noSecret'],
    ['otpauth://totp/x?secret=NOT!BASE32', 'alphabet'],
    ['otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&algorithm=MD5', 'algo'],
    ['otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&digits=7', 'digits'],
    ['otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&digits=1e3', 'digits'],
    ['otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&period=0', 'period'],
    ['otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&period=99999', 'period'],
    ['otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&period=-30', 'period'],
    [42, 'notText'],
  ];
  for (const [uri, code] of cases) {
    assert.equal(await codeOf(() => parseOtpauthUri(uri)), code, String(uri));
  }
});

test('otpauth — entrée hostile : volume, pollution de prototype, libellé démesuré', async () => {
  assert.equal(await codeOf(() => parseOtpauthUri(`otpauth://totp/x?secret=${'A'.repeat(MAX_INPUT)}`)), 'tooLong');
  assert.equal(await codeOf(() => decodeBase32('A'.repeat(MAX_INPUT + 1))), 'tooLong');

  const p = parseOtpauthUri('otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&__proto__=pollué&constructor=pollué&prototype=pollué');
  assert.equal({}.pollué, undefined);
  assert.equal(Object.prototype.pollué, undefined);
  assert.deepEqual(Object.keys(p).sort(), ['account', 'algo', 'counter', 'digits', 'issuer', 'period', 'secret', 'type']);

  // Un libellé de plusieurs milliers de caractères est tronqué, pas recopié.
  const long = parseOtpauthUri(`otpauth://totp/${'x'.repeat(4000)}?secret=JBSWY3DPEHPK3PXP`);
  assert.equal(long.account.length, 128);
});

test('otpauth — le code produit est bien celui de l’URI lue', async () => {
  const p = parseOtpauthUri('otpauth://totp/Test?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=8');
  assert.equal(await totp(decodeBase32(p.secret), 59, p), '94287082');
});

test('otpauth — l’URI reconstruite se relit à l’identique', () => {
  // Le secret d'exemple des documentations otpauth : il code « Hello!\xDE\xAD\xBE\xEF »
  // et n'ouvre le compte de personne.
  const settings = { secret: 'JBSWY3DPEHPK3PXP', issuer: 'ACME Co', account: 'jean@example.com', algo: 'SHA-512', digits: 8, period: 45 }; // audit-allow : secret d'exemple public, pas un identifiant
  const back = parseOtpauthUri(buildOtpauthUri(settings));
  assert.equal(back.secret, settings.secret);
  assert.equal(back.issuer, settings.issuer);
  assert.equal(back.account, settings.account);
  assert.equal(back.algo, 'SHA-512');
  assert.equal(back.digits, 8);
  assert.equal(back.period, 45);
  assert.ok(buildOtpauthUri(settings).startsWith('otpauth://totp/'));
});

/* ------------------------------- Réglages -------------------------------- */

test('les noms d’algorithme des deux mondes se rejoignent', () => {
  for (const [given, want] of [['SHA1', 'SHA-1'], ['sha-1', 'SHA-1'], [' SHA256 ', 'SHA-256'], ['SHA512', 'SHA-512']]) {
    assert.equal(normalizeAlgo(given), want);
  }
  for (const bad of ['MD5', 'SHA-384', '', null, 3, {}]) assert.equal(normalizeAlgo(bad), null);
  assert.equal(shortAlgo('SHA-256'), 'SHA256');
});

test('refus nommés sur les réglages de calcul', async () => {
  assert.equal(await codeOf(() => hotp(SEED_SHA1, 0, { algo: 'MD5' })), 'algo');
  assert.equal(await codeOf(() => hotp(SEED_SHA1, 0, { digits: 4 })), 'digits');
  assert.equal(await codeOf(() => hotp('pas des octets', 0)), 'notBytes');
  assert.equal(await codeOf(() => hotp(new Uint8Array(0), 0)), 'empty');
  assert.equal(await codeOf(() => hotp(SEED_SHA1, -1)), 'counterRange');
  assert.equal(await codeOf(() => counterFor(Number.NaN, 30)), 'clock');
  assert.equal(await codeOf(() => counterFor(0, 0)), 'period');
  assert.equal(await codeOf(() => windowState(Infinity, 30)), 'clock');
});

test('le secret d’essai est tiré par crypto.getRandomValues', () => {
  const s = randomSecret(20);
  assert.equal(s.length, 32);
  assert.equal(decodeBase32(s).length, 20);
  assert.notEqual(randomSecret(20), randomSecret(20));
  // Aucun appel à Math.random dans le module.
  assert.ok(!/Math\.random/.test(String(randomSecret)));
});

test('l’outil est inscrit au catalogue, dans les deux langues', async () => {
  const { TOOLS } = await import('../public/js/registry.js');
  const { FR } = await import('../public/js/i18n/fr.js');
  const { EN } = await import('../public/js/i18n/en.js');
  const entry = TOOLS.find((x) => x.id === 'totp');
  assert.ok(entry, 'totp absent du registre');
  assert.equal(entry.category, 'crypto');
  for (const cat of [FR, EN]) {
    for (const suffix of ['name', 'desc', 'keywords']) {
      assert.ok(cat[`tool.totp.${suffix}`], `tool.totp.${suffix} manquant`);
    }
  }
});
