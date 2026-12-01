/* Empreintes de clés publiques SSH.

   Les vecteurs sont des clés jetables engendrées par `ssh-keygen` pour ce
   fichier ; leurs moitiés privées ont été détruites et n'ont jamais servi à
   ouvrir quoi que ce soit. Les empreintes attendues sont celles qu'affiche
   `ssh-keygen -lf` (SHA-256) et `ssh-keygen -E md5 -lf` : c'est OpenSSH qui
   fait foi, pas cette implémentation.

   La dernière section traite l'entrée comme hostile : longueur annoncée plus
   grande que le tampon, champ démesuré, clé tronquée, collage énorme,
   pollution de prototype. */

import test from 'node:test';
import assert from 'node:assert/strict';

import { md5 } from '../public/js/lib/md5.js';
import {
  MAX_INPUT, MAX_FIELD, MAX_FIELDS,
  readWire, mpintBits, splitLine, parseKey, fingerprints,
  normalizeFingerprint, compareFingerprint, analyse,
  KEY_TYPES, isKnownType,
} from '../public/js/lib/sshkey.js';

/* ------------------------------ Vecteurs ------------------------------ */

const ED25519 = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDzG5bKogY444XNeEuUpHuqUvhM8eUP687vJBAIGZnVf ed25519@exemple';
const RSA2048 = 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQCwHKQIuz9+K7RHYAkuvsKhZQCj5Q0qOUKL8lnejja+xMDbZ3izzGdUoxLWM4zrcqMPULFZd6io3P698PqKTtObe6wNUp8e4kIWvCUKMw4rp3Hjd5cXm45yvk8lCZ9Y2Fcx+rJXDfZF6SPlYmmLFX1bUqoj3xQRMeFTnkMKFd9/pdQKy0S+UYyxbiOlMtJwFEWi+fxagIBFlrPVnQB5SkVmmk7IV6iFHdexYimeUb0gfWWJ2L0V0HdpRSHdg3QHn7DDFsGYkJCHbnqpcT5HmoGB72bfqXOQobNnBdnrvVQHrsDwrAN5/nPIOIKq0WraYVlViy+K021NqN0tBHAXm+SB rsa2048@exemple';
const ECDSA256 = 'ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBMpnp5fDn9WwHolbBRpwuynoUPwCGqtfRzm5xpOXEtoLTul3WuPzuvtdLnJc0r/Rg10KKX2LCyK2iG1LDPqHqiQ= ecdsa256@exemple';
const ECDSA521 = 'ecdsa-sha2-nistp521 AAAAE2VjZHNhLXNoYTItbmlzdHA1MjEAAAAIbmlzdHA1MjEAAACFBAFBiexDaQqg5r/ES9pyOYiIMH3CCYtsm+X19uqZoJFjqn/QVNw7h+oqV10+8lTUvQ7Y+KSAE7SCvRYgayUqBCkfbwFI+RVKTtLKXjVXRQNDNHDEUjjJEFcJ6eQuqwCdAlSBwwg9F6rIotAkA7IO6/0pnUKqbfgY6k5y6dA/NoIroPbv7Q== ecdsa521@exemple';

/** Ce que `ssh-keygen -lf` et `ssh-keygen -E md5 -lf` affichent pour chacune. */
const OPENSSH = [
  { name: 'ed25519', line: ED25519, type: 'ssh-ed25519', bits: 256, comment: 'ed25519@exemple',
    sha256: 'SHA256:WV70uBCOA0TEMdl2UMCai2TViECQNCaycFs4awAxUU4',
    md5: 'MD5:77:47:73:58:ae:ce:92:d8:73:39:b6:e7:64:87:8f:37' },
  { name: 'rsa 2048', line: RSA2048, type: 'ssh-rsa', bits: 2048, comment: 'rsa2048@exemple',
    sha256: 'SHA256:eWdyeZ1ckovMgmhsH7vD5eW4YB5uGepk2XEEOogiDZk',
    md5: 'MD5:85:05:ec:36:ec:d5:16:c0:d8:9f:74:6b:c5:32:29:4d' },
  { name: 'ecdsa nistp256', line: ECDSA256, type: 'ecdsa-sha2-nistp256', bits: 256, comment: 'ecdsa256@exemple',
    sha256: 'SHA256:neRjnJE40rpmfXm/yInLC5eroc5xJG+eLeRLLEMUkcI',
    md5: 'MD5:23:45:6b:86:50:22:2b:de:30:dd:18:47:35:61:83:6e' },
  { name: 'ecdsa nistp521', line: ECDSA521, type: 'ecdsa-sha2-nistp521', bits: 521, comment: 'ecdsa521@exemple',
    sha256: 'SHA256:WybQjYd5sGt3m5U/b4Chg+/0bM0vfMhFKYTnG2QReAQ',
    md5: 'MD5:04:6a:41:24:29:88:70:0f:8c:ae:70:ee:58:e1:ea:d6' },
];

const code = (fn) => { try { fn(); return null; } catch (e) { return e.code ?? e.message; } };

/* ------------------------------ Format sur le fil ------------------------------ */

const wire = (...parts) => {
  const total = parts.reduce((n, p) => n + 4 + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out[off] = (p.length >>> 24) & 0xff; out[off + 1] = (p.length >>> 16) & 0xff;
    out[off + 2] = (p.length >>> 8) & 0xff; out[off + 3] = p.length & 0xff;
    out.set(p, off + 4);
    off += 4 + p.length;
  }
  return out;
};
const ascii = (s) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));

test('format sur le fil — suite de chaînes préfixées de leur longueur', () => {
  const blob = wire(ascii('ssh-ed25519'), new Uint8Array(32));
  const fields = readWire(blob);
  assert.equal(fields.length, 2);
  assert.equal(String.fromCharCode(...fields[0]), 'ssh-ed25519');
  assert.equal(fields[1].length, 32);
  assert.deepEqual(readWire(new Uint8Array(0)), []);
  assert.deepEqual(readWire(wire(new Uint8Array(0))).map((f) => f.length), [0]);
});

test('format sur le fil — une longueur qui déborde du tampon est refusée', () => {
  // « 16 octets suivent », alors qu'il n'en reste que quatre.
  assert.equal(code(() => readWire(new Uint8Array([0, 0, 0, 16, 1, 2, 3, 4]))), 'truncated');
  // Préfixe de longueur lui-même incomplet.
  assert.equal(code(() => readWire(new Uint8Array([0, 0, 4]))), 'truncated');
  // Longueur maximale sur 32 bits : lue comme un entier non signé, pas comme -1.
  assert.equal(code(() => readWire(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0]))), 'fieldTooLarge');
});

test('format sur le fil — plafond par champ et nombre de champs bornés', () => {
  const big = new Uint8Array(4);
  const n = MAX_FIELD + 1;
  big[0] = (n >>> 24) & 0xff; big[1] = (n >>> 16) & 0xff; big[2] = (n >>> 8) & 0xff; big[3] = n & 0xff;
  assert.equal(code(() => readWire(big)), 'fieldTooLarge');

  const many = wire(...Array.from({ length: MAX_FIELDS + 1 }, () => new Uint8Array(1)));
  assert.equal(code(() => readWire(many)), 'tooManyFields');
  assert.equal(code(() => readWire('pas un tampon')), 'notBinary');
});

test('mpint — la taille en bits ignore l’octet nul de tête', () => {
  assert.equal(mpintBits(new Uint8Array([])), 0);
  assert.equal(mpintBits(new Uint8Array([0, 0, 0])), 0);
  assert.equal(mpintBits(new Uint8Array([0x01])), 1);
  assert.equal(mpintBits(new Uint8Array([0xff])), 8);
  assert.equal(mpintBits(new Uint8Array([0x00, 0x80])), 8);      // le zéro n'est qu'un signe
  assert.equal(mpintBits(new Uint8Array([0x80, 0x00])), 16);
});

/* ------------------------------ Découpage de la ligne ------------------------------ */

test('découpage — type, blob et commentaire d’un authorized_keys', () => {
  const s = splitLine(ED25519);
  assert.equal(s.type, 'ssh-ed25519');
  assert.equal(s.comment, 'ed25519@exemple');
  assert.ok(s.b64.startsWith('AAAAC3NzaC1lZDI1NTE5'));
  // Un commentaire à espaces reste entier.
  assert.equal(splitLine('ssh-ed25519 AAAA poste d’Alice').comment, 'poste d’Alice');
});

test('découpage — options en tête, blob nu, lignes vides et commentaires', () => {
  const opts = splitLine(`no-pty,command="/bin/false" ${ED25519}`);
  assert.equal(opts.type, 'ssh-ed25519');
  assert.equal(opts.comment, 'ed25519@exemple');

  const bare = splitLine('AAAAC3NzaC1lZDI1NTE5AAAAIDzG5bKogY444XNeEuUpHuqUvhM8eUP687vJBAIGZnVf');
  assert.equal(bare.type, null);

  assert.equal(splitLine(`\n# une note\n${ED25519}\n`).type, 'ssh-ed25519');
  assert.equal(code(() => splitLine('   ')), 'empty');
  assert.equal(code(() => splitLine(null)), 'empty');
  assert.equal(code(() => splitLine('ssh-ed25519')), 'noBlob');
});

test('découpage — format RFC 4716, en-têtes et continuations ignorés', () => {
  const body = splitLine([
    '---- BEGIN SSH2 PUBLIC KEY ----',
    'Comment: "une clé dont le commentaire \\',
    'tient sur deux lignes"',
    'AAAAC3NzaC1lZDI1NTE5AAAAIDzG5bKogY444XNeEuUpHuqUvhM8eUP687vJBAIG',
    'ZnVf',
    '---- END SSH2 PUBLIC KEY ----',
  ].join('\n'));
  assert.equal(body.type, null);
  assert.equal(parseKey([
    '---- BEGIN SSH2 PUBLIC KEY ----',
    'AAAAC3NzaC1lZDI1NTE5AAAAIDzG5bKogY444XNeEuUpHuqUvhM8eUP687vJBAIGZnVf',
    '---- END SSH2 PUBLIC KEY ----',
  ].join('\n')).type, 'ssh-ed25519');

  assert.equal(code(() => splitLine('---- BEGIN SSH2 PUBLIC KEY ----\nAAAA')), 'unterminatedBlock');
});

/* ------------------------------ Lecture des clés ------------------------------ */

for (const v of OPENSSH) {
  test(`lecture — ${v.name} : type, taille et commentaire`, () => {
    const key = parseKey(v.line);
    assert.equal(key.type, v.type);
    assert.equal(key.bits, v.bits);
    assert.equal(key.comment, v.comment);
  });
}

test('lecture — le type annoncé doit être celui du blob', () => {
  // Une ligne qui se présente en RSA mais dont le blob dit ed25519.
  const menteuse = `ssh-rsa ${splitLine(ED25519).b64}`;
  assert.equal(code(() => parseKey(menteuse)), 'typeMismatch');
});

test('lecture — un blob nu retrouve son type tout seul', () => {
  const key = parseKey(splitLine(ECDSA256).b64);
  assert.equal(key.type, 'ecdsa-sha2-nistp256');
  assert.equal(key.curve, 'nistp256');
  assert.equal(key.comment, '');
});

test('lecture — types inconnus et courbe incohérente', () => {
  const inconnu = wire(ascii('ssh-inventee'), new Uint8Array(32));
  assert.equal(code(() => parseKey(Buffer.from(inconnu).toString('base64'))), 'unknownType');

  // Type nistp256 annoncé, courbe nistp384 dans le blob.
  const point = new Uint8Array(65); point[0] = 4;
  const tordue = wire(ascii('ecdsa-sha2-nistp256'), ascii('nistp384'), point);
  assert.equal(code(() => parseKey(Buffer.from(tordue).toString('base64'))), 'curveMismatch');

  // Point EC qui ne commence pas par 0x04 (forme non compressée).
  const plat = new Uint8Array(65); plat[0] = 9;
  const mauvais = wire(ascii('ecdsa-sha2-nistp256'), ascii('nistp256'), plat);
  assert.equal(code(() => parseKey(Buffer.from(mauvais).toString('base64'))), 'badEcPoint');
});

test('lecture — nombre de champs et taille de clé ed25519 vérifiés', () => {
  const courte = wire(ascii('ssh-ed25519'), new Uint8Array(31));
  assert.equal(code(() => parseKey(Buffer.from(courte).toString('base64'))), 'badEd25519');

  const trop = wire(ascii('ssh-ed25519'), new Uint8Array(32), ascii('en trop'));
  assert.equal(code(() => parseKey(Buffer.from(trop).toString('base64'))), 'badFieldCount');

  // RSA de 128 bits : refusée, ce n'est pas une clé.
  const naine = wire(ascii('ssh-rsa'), new Uint8Array([1, 0, 1]), new Uint8Array(16).fill(0xff));
  assert.equal(code(() => parseKey(Buffer.from(naine).toString('base64'))), 'rsaTooSmall');
});

test('lecture — catalogue des types reconnus', () => {
  assert.ok(isKnownType('ssh-ed25519'));
  assert.ok(isKnownType('ecdsa-sha2-nistp521'));
  assert.ok(!isKnownType('ssh-inventee'));
  assert.ok(!isKnownType('__proto__'));
  for (const name of ['ssh-rsa', 'ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521']) {
    assert.ok(KEY_TYPES.includes(name), `${name} absent du catalogue`);
  }
});

/* ------------------------------ Empreintes ------------------------------ */

for (const v of OPENSSH) {
  test(`empreintes — ${v.name} : celles d’OpenSSH, au caractère près`, async () => {
    const key = parseKey(v.line);
    const fp = await fingerprints(key.blob, md5);
    assert.equal(fp.sha256, v.sha256);
    assert.equal(fp.md5, v.md5);
    // Le SHA-256 d'OpenSSH est du base64 sans remplissage.
    assert.ok(!fp.sha256.includes('='));
  });
}

test('empreintes — le commentaire ne compte pas dans l’empreinte', async () => {
  const a = parseKey(ED25519);
  const b = parseKey(`${splitLine(ED25519).type} ${splitLine(ED25519).b64} tout-autre-commentaire`);
  const fa = await fingerprints(a.blob, md5);
  const fb = await fingerprints(b.blob, md5);
  assert.equal(fa.sha256, fb.sha256);
  assert.equal(fa.md5, fb.md5);
});

/* ------------------------------ Normalisation et verdict ------------------------------ */

test('normalisation — les formes acceptées d’une empreinte SHA-256', () => {
  const v = 'WV70uBCOA0TEMdl2UMCai2TViECQNCaycFs4awAxUU4';
  for (const form of [`SHA256:${v}`, `sha256:${v}`, `SHA-256:${v}`, v, ` SHA256:${v} `, `SHA256:${v}=`]) {
    assert.deepEqual(normalizeFingerprint(form), { algo: 'sha256', value: v }, form);
  }
  // Le base64 est sensible à la casse : on n'y touche pas.
  assert.notEqual(normalizeFingerprint(`SHA256:${v.toLowerCase()}`).value, v);
});

test('normalisation — les formes acceptées d’une empreinte MD5', () => {
  const hex = '774773 58aece92d87339b6e764878f37'.replace(/\s/g, '');
  for (const form of ['MD5:77:47:73:58:ae:ce:92:d8:73:39:b6:e7:64:87:8f:37',
    'md5:77:47:73:58:AE:CE:92:D8:73:39:B6:E7:64:87:8F:37',
    '77:47:73:58:ae:ce:92:d8:73:39:b6:e7:64:87:8f:37',
    '7747735 8aece92d87339b6e764878f37'.replace(/\s/g, '')]) {
    assert.deepEqual(normalizeFingerprint(form), { algo: 'md5', value: hex }, form);
  }
});

test('normalisation — ce qui n’est pas une empreinte n’en devient pas une', () => {
  for (const junk of ['', '   ', null, undefined, 'bonjour', 'SHA256:', 'MD5:zz:zz', '77:47:73',
    'SHA256:trop-court', 'x'.repeat(600), '<script>alert(1)</script>']) {
    assert.deepEqual(normalizeFingerprint(junk), { algo: null, value: '' }, String(junk));
  }
});

test('verdict — égal ou différent, jamais « probablement »', async () => {
  const key = parseKey(ED25519);
  const fp = await fingerprints(key.blob, md5);

  assert.deepEqual(compareFingerprint(OPENSSH[0].sha256, fp), { verdict: 'match', algo: 'sha256' });
  assert.deepEqual(compareFingerprint(OPENSSH[0].md5, fp), { verdict: 'match', algo: 'md5' });
  // Sans préfixe, et avec des espaces parasites : toujours la même clé.
  assert.equal(compareFingerprint(` ${OPENSSH[0].sha256.slice(7)} `, fp).verdict, 'match');
  // L'empreinte d'une autre clé.
  assert.equal(compareFingerprint(OPENSSH[1].sha256, fp).verdict, 'mismatch');
  assert.equal(compareFingerprint(OPENSSH[1].md5, fp).verdict, 'mismatch');
  // Un seul caractère de différence suffit.
  assert.equal(compareFingerprint(`${OPENSSH[0].sha256.slice(0, -1)}A`, fp).verdict, 'mismatch');
  // Illisible n'est pas « peut-être » : c'est un troisième état explicite.
  assert.deepEqual(compareFingerprint('pas une empreinte', fp), { verdict: 'unreadable', algo: null });
  for (const r of ['match', 'mismatch', 'unreadable']) assert.ok(typeof r === 'string');
});

test('analyse — clé, empreintes et verdict d’un coup', async () => {
  const res = await analyse(RSA2048, md5, OPENSSH[1].sha256);
  assert.equal(res.key.type, 'ssh-rsa');
  assert.equal(res.key.bits, 2048);
  assert.equal(res.fingerprints.sha256, OPENSSH[1].sha256);
  assert.equal(res.check.verdict, 'match');

  // Sans empreinte attendue, pas de verdict du tout.
  assert.equal((await analyse(RSA2048, md5)).check, null);
  assert.equal((await analyse(RSA2048, md5, '   ')).check, null);
});

/* ------------------------------ Entrée hostile ------------------------------ */

test('entrée hostile — collage démesuré refusé avant tout travail', () => {
  assert.equal(code(() => splitLine('A'.repeat(MAX_INPUT + 1))), 'tooLong');
  assert.equal(code(() => parseKey(`ssh-ed25519 ${'A'.repeat(MAX_INPUT)}`)), 'tooLong');
});

test('entrée hostile — base64 malformé, clé tronquée, blob vide', () => {
  assert.equal(code(() => parseKey('ssh-ed25519 pas-du-base64!!')), 'badBase64');
  assert.equal(code(() => parseKey('ssh-ed25519 AAA')), 'badBase64');          // longueur non multiple de 4
  assert.equal(code(() => parseKey('ssh-ed25519 AAAA')), 'truncated');         // préfixe de longueur seul
  // Une clé coupée au milieu : la longueur annoncée dépasse ce qui reste.
  const entiere = splitLine(ED25519).b64;
  const coupee = Buffer.from(entiere, 'base64').subarray(0, 20);
  assert.equal(code(() => parseKey(Buffer.from(coupee).toString('base64'))), 'truncated');
});

test('entrée hostile — un champ qui annonce quatre gigaoctets ne réserve rien', () => {
  // 0xffffffff octets annoncés : refusé sur le plafond, sans allocation.
  const bombe = new Uint8Array([0xff, 0xff, 0xff, 0xff]);
  const before = Date.now();
  assert.equal(code(() => parseKey(Buffer.from(bombe).toString('base64'))), 'fieldTooLarge');
  assert.ok(Date.now() - before < 1000, 'le refus doit être immédiat');
});

test('entrée hostile — pollution de prototype', () => {
  const avant = Object.prototype.polluted;
  // `__proto__` en guise de type : aucun type connu, le jeton retombe donc sur
  // la lecture d'un blob nu, qui le refuse. À aucun moment il ne sert de clé.
  assert.equal(code(() => parseKey('__proto__ AAAAC3NzaC1lZDI1NTE5AAAAIDzG5bKogY444XNeEuUpHuqUvhM8eUP687vJBAIGZnVf')), 'badBase64');
  // Un type qui s'appelle `__proto__` dans le blob : refusé, pas résolu.
  const proto = wire(ascii('__proto__'), new Uint8Array(32));
  assert.equal(code(() => parseKey(Buffer.from(proto).toString('base64'))), 'unknownType');
  const ctor = wire(ascii('constructor'), new Uint8Array(32));
  assert.equal(code(() => parseKey(Buffer.from(ctor).toString('base64'))), 'unknownType');
  assert.equal(Object.prototype.polluted, avant);
  assert.equal(({}).polluted, undefined);
});

test('entrée hostile — un type non imprimable ne remonte pas tel quel', () => {
  const brut = wire(new Uint8Array([0, 1, 2, 27, 91, 51, 49, 109]), new Uint8Array(32));
  assert.equal(code(() => parseKey(Buffer.from(brut).toString('base64'))), 'noType');
});

/* ------------------------------ Traductions ------------------------------ */

test('messages — tout code de refus est traduit des deux côtés', async () => {
  const { readFileSync } = await import('node:fs');
  const { EN } = await import('../public/js/i18n/en.js');
  const { FR } = await import('../public/js/i18n/fr.js');
  const source = readFileSync(new URL('../public/js/lib/sshkey.js', import.meta.url), 'utf8');
  const codes = [...source.matchAll(/fail\('([a-zA-Z0-9]+)'/g)].map((m) => m[1]);
  assert.ok(codes.length >= 15, 'les codes de refus n’ont pas été retrouvés dans la source');
  for (const c of new Set(codes)) {
    assert.ok(FR[`sshk.${c}`], `sshk.${c} manque au catalogue français`);
    assert.ok(EN[`sshk.${c}`], `sshk.${c} manque au catalogue anglais`);
  }
});

test('entrée hostile — une clé énorme mais valide reste bornée', () => {
  // RSA 16384 bits : la plus grosse clé qu'engendre OpenSSH, sous le plafond.
  const n = new Uint8Array(2048).fill(0xff);
  const grosse = wire(ascii('ssh-rsa'), new Uint8Array([1, 0, 1]), n);
  const key = parseKey(Buffer.from(grosse).toString('base64'));
  assert.equal(key.bits, 16384);
});
