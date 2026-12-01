/* Plages IPv4 et blocs CIDR.

   Le calcul est simple à décrire et facile à rater : le débordement d'entier
   signé sur 255.255.255.255, la plage d'une seule adresse, l'espace entier en
   un seul /0. D'où des bornes explicitement couvertes ici.

   La dernière partie prend l'entrée pour ce qu'elle est — hostile — et vérifie
   que le parseur refuse proprement, sans jeter à contretemps ni boucler. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  IP_SPACE, MAX_ENTRIES, MAX_IP, MAX_INPUT, cidrToRange, formatBlock, formatIp, maskOf,
  mergeRanges, parseCidrBlock, parseEntry, parseIp, parseList, pasteForms, prefixOfMask,
  rangeToCidrs, sizeOf, totalOf,
} from '../public/js/lib/iprange.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const blocks = (a, b) => rangeToCidrs(parseIp(a), parseIp(b)).map(formatBlock);

/* ------------------------------ Lecture ------------------------------ */

test('parseIp — aller-retour et bornes de l’espace', () => {
  assert.equal(parseIp('0.0.0.0'), 0);
  assert.equal(parseIp('255.255.255.255'), MAX_IP);
  assert.equal(parseIp('192.168.1.10'), 3232235786);
  assert.equal(formatIp(MAX_IP), '255.255.255.255');
  assert.equal(formatIp(0), '0.0.0.0');
  // Le piège classique : 255.255.255.255 en arithmétique de bits donne -1.
  assert.ok(parseIp('255.255.255.255') > 0);
  for (const n of [0, 1, 255, 256, 16777215, 3232235786, MAX_IP]) assert.equal(parseIp(formatIp(n)), n);
});

test('parseIp — refuse ce qui n’est pas canonique', () => {
  assert.throws(() => parseIp('256.0.0.1'), /0 et 255/);
  assert.throws(() => parseIp('10.0.0'), /illisible/);
  assert.throws(() => parseIp('10.0.0.1.2'), /illisible/);
  assert.throws(() => parseIp('010.0.0.1'), /Zéro de tête/);
  assert.throws(() => parseIp('10.0.0.-1'), /illisible/);
  assert.throws(() => parseIp('0x0a.0.0.1'), /illisible/);
  assert.throws(() => parseIp(''), /illisible/);
  assert.throws(() => formatIp(IP_SPACE), /espace IPv4/);
  assert.throws(() => formatIp(-1), /espace IPv4/);
  assert.throws(() => formatIp(1.5), /espace IPv4/);
});

test('masques — préfixe, taille et réciproque', () => {
  assert.equal(maskOf(0), 0);
  assert.equal(formatIp(maskOf(24)), '255.255.255.0');
  assert.equal(formatIp(maskOf(32)), '255.255.255.255');
  assert.equal(sizeOf(0), IP_SPACE);
  assert.equal(sizeOf(32), 1);
  assert.equal(prefixOfMask(parseIp('255.255.240.0')), 20);
  assert.equal(prefixOfMask(parseIp('255.0.255.0')), null, 'un masque troué n’est pas un préfixe');
});

/* --------------------------- Plage vers blocs --------------------------- */

test('rangeToCidrs — décomposition minimale', () => {
  assert.deepEqual(blocks('10.0.0.5', '10.0.0.9'), ['10.0.0.5/32', '10.0.0.6/31', '10.0.0.8/31']);
  assert.deepEqual(blocks('192.168.1.0', '192.168.1.255'), ['192.168.1.0/24']);
  assert.deepEqual(blocks('192.168.0.0', '192.168.3.255'), ['192.168.0.0/22']);
  assert.deepEqual(blocks('10.0.0.0', '10.0.2.255'), ['10.0.0.0/23', '10.0.2.0/24']);
});

test('rangeToCidrs — les bornes de l’espace', () => {
  assert.deepEqual(blocks('0.0.0.0', '255.255.255.255'), ['0.0.0.0/0']);
  assert.equal(totalOf(rangeToCidrs(0, MAX_IP)), IP_SPACE);
  // Une seule adresse, aux deux extrémités et au milieu : toujours un /32.
  assert.deepEqual(blocks('0.0.0.0', '0.0.0.0'), ['0.0.0.0/32']);
  assert.deepEqual(blocks('255.255.255.255', '255.255.255.255'), ['255.255.255.255/32']);
  assert.deepEqual(blocks('172.16.0.1', '172.16.0.1'), ['172.16.0.1/32']);
  // La plage la plus coûteuse de l'espace : 62 blocs, jamais plus.
  const worst = rangeToCidrs(1, MAX_IP - 1);
  assert.equal(worst.length, 62);
  assert.equal(totalOf(worst), IP_SPACE - 2);
  assert.deepEqual(blocks('255.255.255.254', '255.255.255.255'), ['255.255.255.254/31']);
});

test('rangeToCidrs — le recouvrement est exact et sans trou', () => {
  const check = (a, b) => {
    const first = parseIp(a);
    const last = parseIp(b);
    const list = rangeToCidrs(first, last);
    let cursor = first;
    for (const blk of list) {
      assert.equal(blk.base, cursor, 'un bloc doit reprendre où le précédent s’arrête');
      assert.equal(blk.base % blk.count, 0, 'un bloc CIDR est aligné sur sa taille');
      assert.equal(blk.count, sizeOf(blk.prefix));
      cursor += blk.count;
    }
    assert.equal(cursor - 1, last);
    assert.equal(totalOf(list), last - first + 1);
  };
  check('10.0.0.5', '10.0.0.9');
  check('192.168.1.10', '192.168.3.200');
  check('1.2.3.4', '9.8.7.6');
  check('0.0.0.1', '255.255.255.254');
});

test('rangeToCidrs — refuse une plage inversée ou hors espace', () => {
  assert.throws(() => rangeToCidrs(10, 9), /précéder/);
  assert.throws(() => rangeToCidrs(-1, 10), /espace IPv4/);
  assert.throws(() => rangeToCidrs(0, IP_SPACE), /espace IPv4/);
  assert.throws(() => rangeToCidrs(1.5, 10), /espace IPv4/);
});

/* --------------------------- Blocs vers plage --------------------------- */

test('parseCidrBlock — préfixe, masque pointé, adresse nue', () => {
  assert.deepEqual(parseCidrBlock('10.0.0.0/8'), { base: parseIp('10.0.0.0'), prefix: 8, aligned: true });
  assert.deepEqual(parseCidrBlock('10.0.0.0/255.0.0.0'), { base: parseIp('10.0.0.0'), prefix: 8, aligned: true });
  assert.deepEqual(parseCidrBlock('198.51.100.42'), { base: parseIp('198.51.100.42'), prefix: 32, aligned: true });
  // Bits d'hôte posés : on réaligne, et on le dit.
  const loose = parseCidrBlock('192.168.1.130/26');
  assert.equal(loose.aligned, false);
  assert.equal(formatIp(loose.base), '192.168.1.128');
  assert.throws(() => parseCidrBlock('10.0.0.0/33'), /préfixe va de 0 à 32/);
  assert.throws(() => parseCidrBlock('10.0.0.0/255.0.255.0'), /non contigu/);
});

test('cidrToRange — plage, compte, masque et adresses utilisables', () => {
  const n = cidrToRange(parseCidrBlock('10.0.33.0/22'));
  assert.equal(formatIp(n.first), '10.0.32.0');
  assert.equal(formatIp(n.last), '10.0.35.255');
  assert.equal(n.count, 1024);
  assert.equal(n.usable, 1022);
  assert.equal(formatIp(n.mask), '255.255.252.0');
  assert.equal(formatIp(n.wildcard), '0.0.3.255');

  const all = cidrToRange(parseCidrBlock('0.0.0.0/0'));
  assert.equal(all.count, IP_SPACE);
  assert.equal(formatIp(all.last), '255.255.255.255');

  const host = cidrToRange(parseCidrBlock('255.255.255.255/32'));
  assert.equal(host.count, 1);
  assert.equal(host.usable, 1, 'un /32 n’a pas de diffusion à retrancher');
  assert.equal(host.usableFirst, host.usableLast);

  const p2p = cidrToRange(parseCidrBlock('203.0.113.6/31'));
  assert.equal(p2p.usable, 2, 'RFC 3021 : les deux adresses d’un /31 sont utilisables');
});

test('cidr et plage sont bien réciproques', () => {
  for (const block of ['0.0.0.0/0', '10.0.0.0/8', '192.168.1.0/24', '203.0.113.6/31', '255.255.255.255/32']) {
    const n = cidrToRange(parseCidrBlock(block));
    assert.deepEqual(rangeToCidrs(n.first, n.last).map(formatBlock), [block]);
  }
});

/* -------------------------------- Fusion -------------------------------- */

const ranges = (...items) => items.map((x) => parseEntry(x));

test('mergeRanges — adjacence, inclusion et chevauchement', () => {
  const adjacent = mergeRanges(ranges('10.0.1.0/24', '10.0.0.0/24'));
  assert.equal(adjacent.merged.length, 1);
  assert.equal(formatIp(adjacent.merged[0].first), '10.0.0.0');
  assert.equal(formatIp(adjacent.merged[0].last), '10.0.1.255');
  assert.deepEqual(adjacent.overlaps, [], 'coller n’est pas se recouvrir');
  assert.deepEqual(rangeToCidrs(adjacent.merged[0].first, adjacent.merged[0].last).map(formatBlock), ['10.0.0.0/23']);

  const contained = mergeRanges(ranges('10.0.0.0/8', '10.1.2.0/24'));
  assert.equal(contained.merged.length, 1);
  assert.equal(contained.merged[0].count, sizeOf(8));
  assert.equal(contained.overlaps.length, 1);

  const disjoint = mergeRanges(ranges('10.0.0.0/24', '10.0.2.0/24'));
  assert.equal(disjoint.merged.length, 2, 'un trou d’un bloc empêche la fusion');

  const crossing = mergeRanges(ranges('10.0.0.0 - 10.0.1.10', '10.0.1.0 - 10.0.2.0'));
  assert.equal(crossing.merged.length, 1);
  assert.equal(crossing.overlaps.length, 1);
  assert.equal(formatIp(crossing.merged[0].last), '10.0.2.0');
});

test('mergeRanges — les bornes de l’espace fusionnent aussi', () => {
  const whole = mergeRanges(ranges('0.0.0.0 - 127.255.255.255', '128.0.0.0 - 255.255.255.255'));
  assert.equal(whole.merged.length, 1);
  assert.equal(whole.merged[0].count, IP_SPACE);
  assert.deepEqual(rangeToCidrs(whole.merged[0].first, whole.merged[0].last).map(formatBlock), ['0.0.0.0/0']);
  assert.deepEqual(mergeRanges([]).merged, []);
  const one = mergeRanges(ranges('255.255.255.255'));
  assert.equal(one.merged[0].count, 1);
});

/* ---------------------------- Entrées et listes ---------------------------- */

test('parseEntry — les trois écritures acceptées', () => {
  assert.equal(parseEntry('10.0.0.0/24').last, parseIp('10.0.0.255'));
  assert.equal(parseEntry('10.0.0.1 - 10.0.0.9').last, parseIp('10.0.0.9'));
  assert.equal(parseEntry('10.0.0.1–10.0.0.9').last, parseIp('10.0.0.9'));
  assert.equal(parseEntry('10.0.0.1..10.0.0.9').last, parseIp('10.0.0.9'));
  assert.equal(parseEntry('  10.0.0.7  ').first, parseIp('10.0.0.7'));
  assert.equal(parseEntry('10.0.0.7').label, '10.0.0.7');
  assert.throws(() => parseEntry('10.0.0.9 - 10.0.0.1'), /précéder/);
  assert.throws(() => parseEntry(''), /Saisis/);
});

test('parseList — commentaires, séparateurs et erreurs isolées', () => {
  const { entries, errors } = parseList([
    '# un commentaire',
    '// un autre',
    '10.0.0.0/24, 10.0.1.0/24 ; 10.0.2.0/24',
    '',
    '10.0.3.0/24   # en fin de ligne',
    'pas une adresse',
    '999.1.2.3',
  ].join('\n'));
  assert.equal(entries.length, 4);
  assert.equal(errors.length, 2);
  assert.match(errors[0].message, /illisible/);
  assert.match(errors[1].message, /0 et 255/);
  // Une entrée fautive n'emporte pas les bonnes.
  assert.equal(mergeRanges(entries).merged.length, 1);
});

test('pasteForms — des chaînes, et rien d’autre', () => {
  const list = rangeToCidrs(parseIp('10.0.0.5'), parseIp('10.0.0.9'));
  const forms = pasteForms(list);
  assert.equal(forms.list, '10.0.0.5/32\n10.0.0.6/31\n10.0.0.8/31');
  assert.equal(forms.inline, '10.0.0.5/32, 10.0.0.6/31, 10.0.0.8/31');
  assert.equal(forms.nftables, '{ 10.0.0.5/32, 10.0.0.6/31, 10.0.0.8/31 }');
  assert.match(forms.iptables, /^iptables -A INPUT -s 10\.0\.0\.5\/32 -j ACCEPT$/m);
  assert.match(forms.masks, /^10\.0\.0\.8 255\.255\.255\.254$/m);
  for (const value of Object.values(forms)) assert.equal(typeof value, 'string');
});

/* ------------------------------ Entrée hostile ------------------------------ */

test('entrée hostile — bornée, refusée proprement, jamais bloquante', () => {
  // Volume : le texte est borné avant tout travail.
  assert.throws(() => parseList('1.2.3.4\n'.repeat(20000)), /Texte trop long/);
  assert.equal('1.2.3.4\n'.repeat(20000).length > MAX_INPUT, true);
  // Nombre d'entrées : borné même sous la limite de taille.
  assert.throws(() => parseList('1.2.3.4,'.repeat(MAX_ENTRIES + 10)), /Trop d’entrées/);

  // Pollution de prototype : ce ne sont que des chaînes, rien n'est indexé.
  const polluted = parseList('__proto__\nconstructor\nprototype\n__proto__/24');
  assert.equal(polluted.entries.length, 0);
  assert.equal(polluted.errors.length, 4);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);

  // Une ligne interminable ne part pas dans le parseur d'adresse.
  const long = parseList(`${'9'.repeat(5000)}.1.1.1`);
  assert.equal(long.entries.length, 0);
  assert.match(long.errors[0].message, /trop longue/);

  // Tirets en série, séparateurs multiples, unicode : refus, pas de plantage.
  for (const hostile of ['1-2-3-4', '10.0.0.1 - - 10.0.0.2', '10.0.0.1/-1', '10.0.0.1/1e1',
    '۱۰.0.0.1', '10.0.0.1/24/24', '10.0.0.1 /24']) {
    assert.throws(() => parseEntry(hostile), Error, `${hostile} aurait dû être refusé`);
  }

  // Un très gros paquet d'entrées valides reste borné en travail : la
  // décomposition d'une plage quelconque ne dépasse jamais 62 blocs.
  const big = parseList(Array.from({ length: 500 }, (_, i) => `10.${i % 250}.0.0/16`).join('\n'));
  assert.equal(big.errors.length, 0);
  for (const m of mergeRanges(big.entries).merged) assert.ok(rangeToCidrs(m.first, m.last).length <= 62);
});
