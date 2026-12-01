/* Ticket #83 : conversion d'une adresse IPv4 entre ses cinq écritures.

   Ce qui se vérifie ici : que chaque écriture se lit et s'écrit, que le
   passage de l'une à l'autre est fidèle, que les blocs réservés sont
   reconnus au préfixe le plus long — et que les formes ambiguës ou hostiles
   sont refusées par un message, jamais par un plantage ni par une boucle. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_INPUT, MAX_VALUE, FORMATS, KINDS,
  parseDotted, parseDecimal, parseHex, parseOctal, parseBinary,
  parseIpv4, formatIpv4, allForms, mapped, mappedHextets, arpa, classify, convert,
} from '../public/js/lib/ipv4.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS, byId, search } from '../public/js/registry.js';
import { setLang } from '../public/js/i18n.js';

// Les messages sont traduits : on épingle la langue plutôt que de dépendre
// de la locale de la machine.
setLang('fr');

/* ------------------------------- lecture ------------------------------- */

test('pointée décimale — les bornes et le milieu', () => {
  assert.equal(parseDotted('0.0.0.0'), 0);
  assert.equal(parseDotted('255.255.255.255'), 4294967295);
  assert.equal(parseDotted('192.168.1.1'), 3232235777);
  assert.equal(parseDotted('10.0.33.42'), 167780650);
  assert.equal(parseDotted('  192.168.1.1  '), 3232235777);
  // 128.0.0.0 : le bit de poids fort à 1, là où un décalage signé trahirait.
  assert.equal(parseDotted('128.0.0.0'), 2147483648);
  assert.equal(parseDotted('255.0.0.1'), 4278190081);
});

test('pointée décimale — ce qui n’en est pas une', () => {
  assert.throws(() => parseDotted('192.168.1'), /quatre octets/);
  assert.throws(() => parseDotted('192.168.1.1.1'), /quatre octets/);
  assert.throws(() => parseDotted('256.0.0.1'), /entre 0 et 255/);
  assert.throws(() => parseDotted('192.168.1.-1'), /quatre octets/);
  assert.throws(() => parseDotted('192.168.1.1/24'), /quatre octets/);
  assert.throws(() => parseDotted('a.b.c.d'), /quatre octets/);
  assert.throws(() => parseDotted(''), /Saisis une adresse/);
  assert.throws(() => parseDotted('   '), /Saisis une adresse/);
});

test('pointée décimale — le zéro non significatif est refusé, pas arbitré', () => {
  // `inet_aton` lirait 010 en octal : l'écriture se lit de deux façons.
  assert.throws(() => parseDotted('010.0.0.1'), /Zéro non significatif/);
  assert.throws(() => parseDotted('192.168.01.1'), /Zéro non significatif/);
  assert.throws(() => parseDotted('192.168.1.001'), /Zéro non significatif/);
  // Un zéro seul, lui, n'a rien d'ambigu.
  assert.equal(parseDotted('0.0.0.0'), 0);
  assert.equal(parseDotted('10.0.0.1'), 167772161);
});

test('entier 32 bits — lecture et bornes', () => {
  assert.equal(parseDecimal('0'), 0);
  assert.equal(parseDecimal('3232235777'), 3232235777);
  assert.equal(parseDecimal('4294967295'), MAX_VALUE);
  assert.throws(() => parseDecimal('4294967296'), /de 0 à 4294967295/);
  assert.throws(() => parseDecimal('99999999999'), /base dix/);   // borné avant conversion
  assert.throws(() => parseDecimal('-1'), /base dix/);
  assert.throws(() => parseDecimal('3 232 235 777'), /base dix/);
  assert.throws(() => parseDecimal('0123'), /Zéro non significatif/);
});

test('hexadécimal — avec ou sans 0x, remplissage accepté', () => {
  assert.equal(parseHex('0xC0A80101'), 3232235777);
  assert.equal(parseHex('c0a80101'), 3232235777);
  assert.equal(parseHex('0X0A00212A'), 167780650);
  assert.equal(parseHex('0a00212a'), 167780650);
  assert.equal(parseHex('1'), 1);
  assert.equal(parseHex('0x00000000'), 0);
  assert.throws(() => parseHex('0xC0A801011'), /hexadécimaux/);    // neuf chiffres
  assert.throws(() => parseHex('0xGG'), /hexadécimaux/);
  assert.throws(() => parseHex('0x'), /hexadécimaux/);
});

test('octal — avec ou sans 0o', () => {
  assert.equal(parseOctal('0o30052000401'), 3232235777);
  assert.equal(parseOctal('30052000401'), 3232235777);
  assert.equal(parseOctal('0'), 0);
  assert.equal(parseOctal('0o0000000001'), 1);
  assert.throws(() => parseOctal('0o8'), /de 0 à 7/);
  assert.throws(() => parseOctal('0o40000000000'), /de 0 à 4294967295/);
});

test('binaire — par octet, ou trente-deux bits d’affilée', () => {
  assert.equal(parseBinary('11000000.10101000.00000001.00000001'), 3232235777);
  assert.equal(parseBinary('11000000101010000000000100000001'), 3232235777);
  assert.equal(parseBinary('11000000 10101000 00000001 00000001'), 3232235777);
  // Le remplissage n'est pas obligatoire quand les octets sont séparés.
  assert.equal(parseBinary('1010.0.0.1'), 167772161);
  assert.equal(parseBinary('00000000.00000000.00000000.00000000'), 0);
  assert.throws(() => parseBinary('11000000.10101000.00000001'), /quatre octets de bits/);
  assert.throws(() => parseBinary('111111111.0.0.0'), /quatre octets de bits/);   // neuf bits
  assert.throws(() => parseBinary('1100000010101000000000010000000'), /quatre octets de bits/);  // 31 bits
  assert.throws(() => parseBinary('11000000.10101000.00000001.00000002'), /quatre octets de bits/);
});

/* ------------------------------- écriture ------------------------------- */

test('écriture — la forme canonique de chaque écriture', () => {
  const f = allForms(3232235777);
  assert.deepEqual(f, {
    dotted: '192.168.1.1',
    decimal: '3232235777',
    hex: '0xC0A80101',
    octal: '0o30052000401',
    binary: '11000000.10101000.00000001.00000001',
  });
  assert.equal(formatIpv4(0, 'hex'), '0x00000000');
  assert.equal(formatIpv4(MAX_VALUE, 'binary'), '11111111.11111111.11111111.11111111');
  assert.equal(formatIpv4(2147483648, 'dotted'), '128.0.0.0');
});

test('écriture — une valeur hors de 32 bits est refusée', () => {
  assert.throws(() => formatIpv4(-1, 'dotted'), /de 0 à 4294967295/);
  assert.throws(() => formatIpv4(4294967296, 'dotted'), /de 0 à 4294967295/);
  assert.throws(() => formatIpv4(1.5, 'dotted'), /de 0 à 4294967295/);
  assert.throws(() => formatIpv4(NaN, 'dotted'), /de 0 à 4294967295/);
  assert.throws(() => formatIpv4(1, 'base64'), /Format inconnu/);
});

test('aller-retour — chaque écriture se relit à l’identique', () => {
  const samples = [0, 1, 255, 256, 16843009, 167780650, 2147483648, 3232235777, MAX_VALUE];
  for (const value of samples) {
    for (const format of FORMATS) {
      assert.equal(parseIpv4(formatIpv4(value, format), format), value,
        `${format} ne se relit pas pour ${value}`);
    }
  }
});

test('formes dérivées — IPv6 mappée et nom inverse', () => {
  assert.equal(mapped(3232235777), '::ffff:192.168.1.1');
  assert.equal(mappedHextets(3232235777), '::ffff:c0a8:0101');
  assert.equal(mapped(0), '::ffff:0.0.0.0');
  assert.equal(mappedHextets(0), '::ffff:0000:0000');
  assert.equal(mappedHextets(MAX_VALUE), '::ffff:ffff:ffff');
  assert.equal(arpa(3232235777), '1.1.168.192.in-addr.arpa');
  assert.equal(arpa(134744072), '8.8.8.8.in-addr.arpa');
});

/* -------------------------------- nature -------------------------------- */

test('nature — les blocs que le ticket nomme', () => {
  const kind = (dotted) => classify(parseDotted(dotted)).kind;
  assert.equal(kind('10.0.0.1'), 'private');
  assert.equal(kind('172.16.0.1'), 'private');
  assert.equal(kind('172.31.255.254'), 'private');
  assert.equal(kind('192.168.1.1'), 'private');
  assert.equal(kind('127.0.0.1'), 'loopback');
  assert.equal(kind('169.254.10.5'), 'link-local');
  assert.equal(kind('224.0.0.251'), 'multicast');
  assert.equal(kind('239.255.255.250'), 'multicast');
  assert.equal(kind('240.0.0.1'), 'reserved');
  assert.equal(kind('8.8.8.8'), 'public');
  assert.equal(kind('1.1.1.1'), 'public');
});

test('nature — les bords des blocs, dedans et juste dehors', () => {
  const kind = (dotted) => classify(parseDotted(dotted)).kind;
  assert.equal(kind('172.15.255.255'), 'public');     // juste avant 172.16/12
  assert.equal(kind('172.32.0.0'), 'public');         // juste après
  assert.equal(kind('169.253.255.255'), 'public');
  assert.equal(kind('169.255.0.0'), 'public');
  assert.equal(kind('223.255.255.255'), 'public');    // juste avant 224/4
  assert.equal(kind('100.64.0.0'), 'shared');
  assert.equal(kind('100.127.255.255'), 'shared');
  assert.equal(kind('100.128.0.0'), 'public');
  assert.equal(kind('198.18.0.0'), 'benchmark');
  assert.equal(kind('198.20.0.0'), 'public');
});

test('nature — le préfixe le plus long l’emporte sur celui qui le contient', () => {
  // 255.255.255.255/32 est dans 240.0.0.0/4 : c'est bien la diffusion limitée.
  assert.deepEqual(classify(MAX_VALUE), { kind: 'broadcast', block: '255.255.255.255/32', global: false });
  // 192.0.2.0/24 (documentation) est dans aucun autre, mais 192.0.0.0/24
  // (IETF) le jouxte : les deux doivent se distinguer.
  assert.equal(classify(parseDotted('192.0.0.8')).kind, 'ietf');
  assert.equal(classify(parseDotted('192.0.2.1')).kind, 'doc');
  assert.equal(classify(parseDotted('203.0.113.7')).kind, 'doc');
  assert.equal(classify(parseDotted('192.88.99.1')).kind, '6to4');
  assert.equal(classify(0).kind, 'current');
});

test('nature — routable veut dire publique, et rien d’autre', () => {
  assert.deepEqual(classify(parseDotted('8.8.8.8')), { kind: 'public', block: null, global: true });
  for (const dotted of ['10.0.0.1', '127.0.0.1', '224.0.0.1', '240.0.0.1', '169.254.1.1']) {
    const c = classify(parseDotted(dotted));
    assert.equal(c.global, false, `${dotted} ne doit pas être annoncée routable`);
    assert.match(c.block, /^\d+\.\d+\.\d+\.\d+\/\d+$/);
  }
});

test('nature — chaque identifiant rendu a un libellé dans les deux langues', () => {
  for (const kind of KINDS) {
    assert.ok(EN[`ipv4.kind.${kind}`], `ipv4.kind.${kind} manque en anglais`);
    assert.ok(FR[`ipv4.kind.${kind}`], `ipv4.kind.${kind} manque en français`);
  }
});

/* ------------------------------ entrée hostile ------------------------------ */

test('entrée hostile — bornée avant lecture, refusée sans figer l’onglet', () => {
  // Un mégaoctet de chiffres : la longueur est vue avant toute conversion.
  const huge = '9'.repeat(1_000_000);
  const started = Date.now();
  for (const format of FORMATS) {
    assert.throws(() => parseIpv4(huge, format), /Entrée trop longue/, format);
  }
  // Une pointée décimale de mille octets, et un binaire de mille groupes :
  // aucune de ces formes ne doit lancer un parcours proportionnel à l'entrée.
  assert.throws(() => parseDotted('1.'.repeat(500) + '1'), /Entrée trop longue/);
  assert.throws(() => parseBinary('0.'.repeat(500) + '0'), /Entrée trop longue/);
  assert.ok(Date.now() - started < 2000, 'la lecture d’une entrée hostile doit rester immédiate');
  // Juste sous la borne : c'est la forme qui est refusée, pas la longueur.
  assert.throws(() => parseDotted('1'.repeat(MAX_INPUT)), /quatre octets/);
});

test('entrée hostile — rien de ce qui vient de l’entrée n’indexe un objet', () => {
  // Un format nommé `__proto__` ou `constructor` ne doit pas retomber sur
  // l'héritage : la table de lecture est une Map, pas un objet littéral.
  for (const format of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty']) {
    assert.throws(() => parseIpv4('192.168.1.1', format), /Format inconnu/, format);
    assert.throws(() => formatIpv4(1, format), /Format inconnu/, format);
  }
  assert.throws(() => parseIpv4('192.168.1.1', null), /Format inconnu/);
  // Rien de ce qui précède n'a sali Object.prototype.
  assert.equal({}.polluted, undefined);
});

test('entrée hostile — valeurs non textuelles et caractères de contrôle', () => {
  for (const bad of [null, undefined, {}, [], 42, true]) {
    assert.throws(() => parseDotted(bad), /Saisis une adresse|quatre octets/);
  }
  assert.throws(() => parseDotted('192.168.1.1 '), /quatre octets/);
  assert.throws(() => parseDotted('<script>alert(1)</script>'), /quatre octets/);
  assert.throws(() => parseDotted('192.168.1.1\n10.0.0.1'), /quatre octets/);
  // Les chiffres arabo-indiens ne sont pas des chiffres ASCII : refusés.
  assert.throws(() => parseDotted('١٩٢.١٦٨.١.١'), /quatre octets/);
});

/* -------------------------------- le tout -------------------------------- */

test('convert — une écriture entre, toutes les autres sortent', () => {
  const out = convert('0xC0A80101', 'hex');
  assert.equal(out.value, 3232235777);
  assert.equal(out.forms.dotted, '192.168.1.1');
  assert.equal(out.forms.binary, '11000000.10101000.00000001.00000001');
  assert.equal(out.mapped, '::ffff:192.168.1.1');
  assert.equal(out.arpa, '1.1.168.192.in-addr.arpa');
  assert.equal(out.kind, 'private');
  assert.equal(out.block, '192.168.0.0/16');
  assert.equal(out.global, false);

  // Le même résultat, quelle que soit l'écriture d'entrée.
  const forms = allForms(3232235777);
  for (const format of FORMATS) {
    assert.deepEqual(convert(forms[format], format), out, `via ${format}`);
  }
});

/* ------------------------------ le catalogue ------------------------------ */

test('l’outil est au catalogue, traduit et trouvable dans les deux langues', () => {
  const tool = byId('ipv4-convert');
  assert.ok(tool, 'l’outil manque au registre');
  assert.equal(tool.category, 'system');
  assert.ok(TOOLS.filter((x) => x.id === 'ipv4-convert').length === 1);
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.ipv4-convert.${suffix}`], `tool.ipv4-convert.${suffix} manque en anglais`);
    assert.ok(FR[`tool.ipv4-convert.${suffix}`], `tool.ipv4-convert.${suffix} manque en français`);
  }
  for (const q of ['ipv4', 'hexadécimal', 'binary', 'inet_aton']) {
    assert.ok(search(q).some((x) => x.id === 'ipv4-convert'), `la recherche « ${q} » ne trouve pas l’outil`);
  }
});
