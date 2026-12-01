/* Préfixes IPv6 uniques locaux (RFC 4193), logique pure.

   Deux choses sont vérifiées ici et nulle part ailleurs : la forme des
   adresses produites, qui doit tenir devant la RFC 5952 comme devant un
   `ip -6 route add`, et le refus des saisies. Le champ « premier
   sous-réseau » est un champ texte : ce qu'on y colle est hostile jusqu'à
   preuve du contraire. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GLOBAL_ID_BYTES, MAX_EXAMPLES, MAX_INPUT, MAX_PREFIXES, MAX_SUBNET_INDEX, SUBNET_COUNT,
  clampCount, compress, expand, generate, globalIdHex, groupsOf,
  parseGlobalId, parseSubnetIndex, prefixOf, randomGlobalId, subnetOf, subnetsOf,
} from '../public/js/lib/ula.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const ID = new Uint8Array([0x0a, 0x1b, 0x2c, 0x3d, 0x4e]);

test('préfixe — les deux formes, à partir d’un identifiant connu', () => {
  const p = prefixOf(ID);
  assert.equal(p.globalId, '0a1b2c3d4e');
  assert.equal(p.compressed, 'fd0a:1b2c:3d4e::/48');
  assert.equal(p.long, 'fd0a:1b2c:3d4e:0000:0000:0000:0000:0000/48');
  assert.equal(p.prefix, 48);
  assert.equal(p.subnets, SUBNET_COUNT);
  // Le fd est en dur et ne dépend d'aucun bit tiré : jamais de fc.
  assert.ok(p.compressed.startsWith('fd'));
});

test('préfixe — le premier octet tiré ne déborde pas sur le fd', () => {
  for (const first of [0x00, 0x01, 0xff, 0x80]) {
    const p = prefixOf(new Uint8Array([first, 0, 0, 0, 0]));
    assert.equal(p.compressed.slice(0, 2), 'fd');
    assert.equal(p.long.slice(0, 4), `fd${first.toString(16).padStart(2, '0')}`);
  }
  assert.equal(prefixOf(new Uint8Array([0, 0, 0, 0, 0])).compressed, 'fd00::/48');
  assert.equal(prefixOf(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff])).compressed, 'fdff:ffff:ffff::/48');
});

test('compression — RFC 5952 : la plus longue suite, la première à égalité', () => {
  assert.equal(compress([0xfd0a, 0x1b2c, 0x3d4e, 0, 0, 0, 0, 0]), 'fd0a:1b2c:3d4e::');
  assert.equal(compress([0xfd0a, 0, 0, 0x2a, 0, 0, 0, 0]), 'fd0a:0:0:2a::');
  // Deux suites de même longueur : c'est la première qui l'emporte.
  assert.equal(compress([1, 0, 0, 2, 0, 0, 3, 4]), '1::2:0:0:3:4');
  // Un groupe nul isolé ne se compresse pas.
  assert.equal(compress([1, 2, 3, 0, 4, 5, 6, 7]), '1:2:3:0:4:5:6:7');
  assert.equal(compress([0, 0, 0, 0, 0, 0, 0, 0]), '::');
  assert.equal(expand([1, 0, 0xffff, 0, 0, 0, 0, 0]), '0001:0000:ffff:0000:0000:0000:0000:0000');
});

test('sous-réseaux — numérotation, forme et bornes', () => {
  assert.equal(subnetOf(ID, 0).compressed, 'fd0a:1b2c:3d4e::/64');
  assert.equal(subnetOf(ID, 0x2a).compressed, 'fd0a:1b2c:3d4e:2a::/64');
  assert.equal(subnetOf(ID, 0x2a).label, '002a');
  assert.equal(subnetOf(ID, MAX_SUBNET_INDEX).compressed, 'fd0a:1b2c:3d4e:ffff::/64');
  assert.equal(subnetOf(ID, MAX_SUBNET_INDEX).long, 'fd0a:1b2c:3d4e:ffff:0000:0000:0000:0000/64');

  const list = subnetsOf(ID, 0, 4);
  assert.deepEqual(list.map((x) => x.index), [0, 1, 2, 3]);

  // La tranche s'arrête au dernier sous-réseau : elle ne boucle pas.
  const tail = subnetsOf(ID, MAX_SUBNET_INDEX - 1, 8);
  assert.equal(tail.length, 2);
  assert.equal(tail.at(-1).index, MAX_SUBNET_INDEX);

  // Et elle reste bornée quoi qu'on demande.
  assert.equal(subnetsOf(ID, 0, 10000).length, MAX_EXAMPLES);
  assert.equal(subnetsOf(ID, -50, 3)[0].index, 0);
  assert.equal(subnetsOf(ID, 1e9, 3)[0].index, MAX_SUBNET_INDEX);
  assert.equal(subnetsOf(ID, Number.NaN, 3)[0].index, 0);
  assert.equal(subnetsOf(ID, 0, Number.NaN).length, 1);

  assert.throws(() => groupsOf(ID, SUBNET_COUNT), /hexadécimal/);
  assert.throws(() => groupsOf(ID, -1), /hexadécimal/);
  assert.throws(() => groupsOf(ID, 1.5), /hexadécimal/);
});

test('identifiant global — lecture, écriture et refus', () => {
  assert.equal(globalIdHex(parseGlobalId('0a:1b:2c:3d:4e')), '0a1b2c3d4e');
  assert.equal(globalIdHex(parseGlobalId(' 0A1B2C3D4E ')), '0a1b2c3d4e');
  assert.equal(globalIdHex(parseGlobalId('0a1b-2c3d-4e')), '0a1b2c3d4e');
  assert.throws(() => parseGlobalId('0a1b2c3d'), /dix chiffres/);
  assert.throws(() => parseGlobalId('0a1b2c3d4g'), /dix chiffres/);
  assert.throws(() => parseGlobalId(''), /dix chiffres/);
  assert.throws(() => globalIdHex([1, 2, 3, 4, 5]), /dix chiffres/);
  assert.throws(() => globalIdHex(new Uint8Array(4)), /dix chiffres/);
});

test('entrée hostile — le champ « premier sous-réseau » refuse au lieu de deviner', () => {
  assert.equal(parseSubnetIndex('0'), 0);
  assert.equal(parseSubnetIndex('2a'), 42);
  assert.equal(parseSubnetIndex(' 0xFFFF '), 65535);

  // Ce que `Number()` et `parseInt()` avaleraient sans broncher.
  for (const bad of ['1e9999', 'Infinity', '12abcxyz', '-1', '10000', '0o11', '１２', '٤٢', '1.5', ' ', '', 'null']) {
    assert.throws(() => parseSubnetIndex(bad), /hexadécimal/, `accepté à tort : ${JSON.stringify(bad)}`);
  }

  // Une saisie collée est bornée avant toute lecture, pas après.
  const huge = 'a'.repeat(5_000_000);
  assert.throws(() => parseSubnetIndex(huge), /trop longue/);
  assert.throws(() => parseGlobalId(huge), /trop longue/);
  assert.throws(() => parseSubnetIndex('0'.repeat(MAX_INPUT + 1)), /trop longue/);

  // Rien de ce qui est saisi ne devient une clé d'objet : pas de pollution.
  for (const bad of ['__proto__', 'constructor', 'prototype', 'toString']) {
    assert.throws(() => parseSubnetIndex(bad), /hexadécimal/);
    assert.throws(() => parseGlobalId(bad), /dix chiffres/);
  }
  assert.equal({}.polluted, undefined);

  // `null` et `undefined` ne font pas planter : ils sont refusés.
  assert.throws(() => parseSubnetIndex(null), /hexadécimal/);
  assert.throws(() => parseSubnetIndex(undefined), /hexadécimal/);
});

test('clampCount — borne les champs numériques, sans jamais échouer', () => {
  assert.equal(clampCount('8', MAX_EXAMPLES, 8), 8);
  assert.equal(clampCount('0', MAX_EXAMPLES, 8), 1);
  assert.equal(clampCount('999', MAX_EXAMPLES, 8), MAX_EXAMPLES);
  assert.equal(clampCount('', MAX_EXAMPLES, 8), 8);
  assert.equal(clampCount('-3', MAX_EXAMPLES, 8), 8);
  assert.equal(clampCount('1e9999', MAX_EXAMPLES, 8), 8);
  assert.equal(clampCount('__proto__', MAX_EXAMPLES, 8), 8);
  assert.equal(clampCount(null, MAX_EXAMPLES, 8), 8);
  assert.equal(clampCount('9'.repeat(50), MAX_EXAMPLES, 8), 8);
});

test('tirage — cryptographique, borné, et sans deux fois le même préfixe', () => {
  assert.equal(randomGlobalId().length, GLOBAL_ID_BYTES);
  assert.ok(randomGlobalId() instanceof Uint8Array);

  const many = generate(MAX_PREFIXES);
  assert.equal(many.length, MAX_PREFIXES);
  assert.equal(generate(0).length, 1);
  assert.equal(generate(10_000).length, MAX_PREFIXES);
  assert.equal(generate('sept').length, 1);

  for (const p of many) {
    // Les groupes nuls disparaissent dans le `::` : un identifiant tiré peut
    // en produire, la forme reste valide.
    assert.match(p.compressed, /^fd[0-9a-f]{2}(:[0-9a-f]{1,4})*::\/48$/);
    assert.match(p.globalId, /^[0-9a-f]{10}$/);
  }
  // 40 bits tirés : une collision sur 50 tirages serait un aléa cassé.
  assert.equal(new Set(many.map((p) => p.globalId)).size, MAX_PREFIXES);

  // Un tirage figé sur une constante se verrait ici.
  const bits = new Set();
  for (const p of generate(MAX_PREFIXES)) for (const c of p.globalId) bits.add(c);
  assert.ok(bits.size > 8, 'les identifiants tirés ne varient pas assez');
});

test('le code source n’utilise pas Math.random', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../public/js/lib/ula.js', import.meta.url), 'utf8');
  assert.ok(!/Math\.random\s*\(/.test(src));
  assert.ok(/crypto\.getRandomValues/.test(src));
});
