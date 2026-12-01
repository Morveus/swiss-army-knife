/* Sous-réseaux IPv6 : lecture stricte, écriture canonique, découpage,
   agrégation, EUI-64.

   En miroir de `test/iprange.test.js` et `test/ipv4.test.js`. Tout ce qui est
   éprouvé ici est pur : aucune de ces fonctions ne touche au DOM, au réseau
   ni au stockage, et le module tourne donc tel quel sous Node.

   Les cas limites tiennent en une phrase : une adresse IPv6 mal lue est un
   contournement de filtre, pas une faute de frappe. D'où la section « entrée
   hostile », qui vérifie qu'on refuse là où un analyseur laxiste accepterait. */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  BITS, MAX_ENTRIES, MAX_INPUT, MAX_SPLIT, MAX_VALUE,
  aggregate, classify, compress, contains, describePrefix, eui64Address, eui64ToMac,
  expand, format, formatMac, formatPrefix, fromGroups, interfaceIdOf, linkLocalOf,
  macToEui64, maskOf, offsetIn, parseAddress, parseList, parseMac, parsePrefix,
  splitPrefix, toGroups, totalOf,
} from '../public/js/lib/ipv6.js';
import { setLang } from '../public/js/i18n.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

/* Les messages d'erreur sont ceux du catalogue : on fixe la langue pour que
   les motifs éprouvés ici ne dépendent pas de l'ordre des fichiers de test. */
setLang('fr');

const addr = (text) => parseAddress(text);

/* ------------------------------------------------------------------ lecture */

test('lecture — les écritures usuelles donnent la même valeur', () => {
  const canonical = addr('2001:0db8:0000:0000:0000:0000:0000:0001');
  assert.equal(addr('2001:db8::1'), canonical);
  assert.equal(addr('2001:DB8:0:0:0:0:0:1'), canonical);
  assert.equal(addr('2001:db8:0::0:0:1'), canonical);
  assert.equal(addr('::'), 0n);
  assert.equal(addr('::1'), 1n);
  assert.equal(addr('ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'), MAX_VALUE);
});

test('lecture — la forme mixte IPv4 n’est admise qu’en queue', () => {
  assert.equal(addr('::ffff:192.0.2.1'), addr('::ffff:c000:201'));
  assert.equal(addr('64:ff9b::192.0.2.33'), addr('64:ff9b::c000:221'));
  assert.equal(addr('0:0:0:0:0:ffff:192.0.2.1'), addr('::ffff:192.0.2.1'));
  // Ailleurs qu'en dernière position, elle n'a aucun sens.
  assert.throws(() => addr('1.2.3.4::'), /fin d’adresse/);
  assert.throws(() => addr('::192.0.2.1:1'), /fin d’adresse/);
});

test('lecture — une seule abréviation, et elle doit servir', () => {
  assert.throws(() => addr('::1::2'), /seule abréviation/);
  // Huit groupes écrits plus un « :: » : ce n'est pas une abréviation.
  assert.throws(() => addr('1:2:3:4:5:6:7::8'), /au moins un groupe nul/);
  assert.throws(() => addr('1:2:3:4:5:6:7:8::'), /au moins un groupe nul/);
  assert.doesNotThrow(() => addr('1:2:3:4:5:6::8'));
});

test('lecture — le compte de groupes est vérifié dans les deux sens', () => {
  assert.throws(() => addr('1:2:3:4:5:6:7'), /Il manque des groupes/);
  assert.throws(() => addr('1:2:3:4:5:6:7:8:9'), /Trop de groupes/);
});

test('lecture — un groupe fait au plus quatre chiffres hexadécimaux', () => {
  assert.throws(() => addr('12345::'), /chiffres hexadécimaux/);
  assert.throws(() => addr('0x12::'), /Caractère inattendu/);
  assert.throws(() => addr('-1::'), /Caractère inattendu/);
  assert.throws(() => addr('gggg::'), /Caractère inattendu/);
  assert.equal(addr('0000:0000:0000:0000:0000:0000:0000:0000'), 0n);
});

test('lecture — la queue IPv4 est lue aussi strictement que lib/ipv4.js', () => {
  // « 010 » vaut huit pour inet_aton et dix pour qui lit vite : refusé.
  assert.throws(() => addr('::ffff:010.0.0.1'), /Zéro de tête/);
  assert.throws(() => addr('::ffff:256.0.0.1'), /0–255/);
  assert.throws(() => addr('::1.2.3'), /n’est pas une adresse IPv4/);
  assert.throws(() => addr('::1.2.3.4.5'), /n’est pas une adresse IPv4/);
});

test('lecture — un identifiant de zone est refusé, pas ignoré', () => {
  // fe80::1%eth0 n'a de sens que sur la machine qui l'écrit : l'accepter en
  // le rognant reviendrait à calculer sur une adresse qu'on n'a pas lue.
  assert.throws(() => addr('fe80::1%eth0'), /identifiant de zone/);
});

test('lecture — les préfixes, et leur alignement', () => {
  const p = parsePrefix('2001:db8:abcd:12::9/64');
  assert.equal(p.prefix, 64);
  assert.equal(p.value, addr('2001:db8:abcd:12::'));
  assert.equal(p.given, addr('2001:db8:abcd:12::9'));
  assert.equal(p.aligned, false);

  const q = parsePrefix('2001:db8::/32');
  assert.equal(q.aligned, true);

  // Sans barre oblique, une adresse vaut pour elle seule.
  assert.equal(parsePrefix('2001:db8::1').prefix, 128);
  assert.equal(parsePrefix('2001:db8::1', { defaultPrefix: 64 }).prefix, 64);

  assert.throws(() => parsePrefix('2001:db8::/129'), /0 à 128/);
  assert.throws(() => parsePrefix('2001:db8::/064'), /longueur de préfixe/);
  assert.throws(() => parsePrefix('2001:db8::/'), /longueur de préfixe/);
  assert.throws(() => parsePrefix('2001:db8::/64/64'), /barre oblique/);
  assert.throws(() => parsePrefix('2001:db8::/1e2'), /longueur de préfixe/);
});

/* ----------------------------------------------------------------- écriture */

test('écriture — RFC 5952 : la plus longue suite de zéros, la première ex æquo', () => {
  assert.equal(compress(addr('2001:0db8:0000:0000:0000:0000:0000:0001')), '2001:db8::1');
  // Deux suites de même longueur : c'est la première qui est abrégée.
  assert.equal(compress(addr('2001:0:0:1:0:0:0:1')), '2001:0:0:1::1');
  // Un groupe nul isolé ne s'abrège pas.
  assert.equal(compress(addr('2001:db8:0:1:1:1:1:1')), '2001:db8:0:1:1:1:1:1');
  assert.equal(compress(0n), '::');
  assert.equal(compress(1n), '::1');
  assert.equal(compress(MAX_VALUE), 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff');
});

test('écriture — la forme longue ne raccourcit rien', () => {
  assert.equal(expand(addr('2001:db8::1')), '2001:0db8:0000:0000:0000:0000:0000:0001');
  assert.equal(expand(0n), '0000:0000:0000:0000:0000:0000:0000:0000');
});

test('écriture — la queue pointée n’apparaît que là où elle a un sens', () => {
  assert.equal(format(addr('::ffff:192.0.2.1')), '::ffff:192.0.2.1');
  assert.equal(format(addr('64:ff9b::192.0.2.33')), '64:ff9b::192.0.2.33');
  // Une adresse ordinaire reste en hexadécimal, elle ne porte pas d'IPv4.
  assert.equal(format(addr('2001:db8::c000:201')), '2001:db8::c000:201');
  // Le bloc « IPv4 compatible » est abandonné et contient surtout des adresses
  // basses : `::5` n'encode aucune IPv4, on ne lui en invente pas une.
  assert.equal(classify(addr('::5')).kind, 'ipv4-compatible');
  assert.equal(format(addr('::5')), '::5');
});

test('écriture — groupes et valeur font l’aller-retour', () => {
  const v = addr('2001:db8:abcd:12:3456:7890:abcd:ef01');
  assert.deepEqual(toGroups(v), [0x2001, 0x0db8, 0xabcd, 0x0012, 0x3456, 0x7890, 0xabcd, 0xef01]);
  assert.equal(fromGroups(toGroups(v)), v);
  assert.throws(() => fromGroups([1, 2, 3]), /Huit groupes/);
  assert.throws(() => fromGroups([0, 0, 0, 0, 0, 0, 0, 0x10000]), /0 à 65535/);
});

/* ---------------------------------------------------------------- typologie */

test('typologie — les types que le cahier des charges nomme, et quelques voisins', () => {
  const kind = (a) => classify(addr(a)).kind;
  assert.equal(kind('fe80::1'), 'link-local');
  assert.equal(kind('febf:ffff::'), 'link-local');
  assert.equal(kind('fd00:dead:beef::1'), 'unique-local');
  assert.equal(kind('fc00::1'), 'unique-local');
  assert.equal(kind('ff02::1'), 'multicast');
  assert.equal(kind('2001:db8::1'), 'documentation');
  assert.equal(kind('3fff::1'), 'documentation');
  assert.equal(kind('::ffff:192.0.2.1'), 'ipv4-mapped');
  assert.equal(kind('::'), 'unspecified');
  assert.equal(kind('::1'), 'loopback');
  assert.equal(kind('64:ff9b::1'), 'nat64');
  assert.equal(kind('2002::1'), '6to4');
  assert.equal(kind('2001::1'), 'teredo');
  assert.equal(kind('2606:4700::1'), 'global-unicast');
  assert.equal(kind('4000::1'), 'reserved');
});

test('typologie — la table est lue du plus précis au plus large', () => {
  // ::1 est la boucle locale, pas « IPv4 compatible » ni « non spécifiée ».
  assert.equal(classify(addr('::1')).kind, 'loopback');
  // 2001:db8::/32 est de la documentation avant d'être du Teredo (2001::/32
  // ne le couvre pas) ni de l'unicast global (2000::/3 le couvre).
  assert.equal(classify(addr('2001:db8:1::')).kind, 'documentation');
  assert.equal(classify(addr('2001:2::1')).kind, 'benchmarking');
});

test('typologie — portée d’une adresse multicast, et fc00::/8 inattribué', () => {
  const mc = classify(addr('ff02::1'));
  assert.equal(mc.scope, 'link-local');
  assert.equal(mc.transient, false);
  assert.equal(classify(addr('ff1e::1')).scope, 'global');
  assert.equal(classify(addr('ff1e::1')).transient, true);
  // fc00::/8 n'a jamais reçu d'autorité d'attribution : seul fd00::/8 s'utilise.
  assert.equal(classify(addr('fd12::1')).assignable, true);
  assert.equal(classify(addr('fc12::1')).assignable, false);
});

/* ------------------------------------------------------------------ analyse */

test('analyse — bornes, compte et sous-réseaux d’un préfixe', () => {
  const n = describePrefix(parsePrefix('2001:db8:abcd:12::9/64'));
  assert.equal(n.compressed, '2001:db8:abcd:12::/64');
  assert.equal(n.long, '2001:0db8:abcd:0012:0000:0000:0000:0000/64');
  assert.equal(n.firstText, '2001:db8:abcd:12::');
  assert.equal(n.lastText, '2001:db8:abcd:12:ffff:ffff:ffff:ffff');
  assert.equal(n.count, 1n << 64n);
  assert.equal(n.subnets64, 1n);
  assert.equal(n.aligned, false);
  assert.equal(n.kind, 'documentation');
  assert.equal(n.maskText, 'ffff:ffff:ffff:ffff:0000:0000:0000:0000');
});

test('analyse — les deux extrémités du domaine', () => {
  const all = describePrefix(parsePrefix('::/0'));
  assert.equal(all.first, 0n);
  assert.equal(all.last, MAX_VALUE);
  assert.equal(all.count, 1n << 128n);
  assert.equal(all.subnets64, 1n << 64n);

  const one = describePrefix(parsePrefix('2001:db8::1/128'));
  assert.equal(one.count, 1n);
  assert.equal(one.first, one.last);
  // Un /128 est plus long qu'un /64 : il n'y a pas de sous-réseau à compter.
  assert.equal(one.subnets64, 0n);
});

test('analyse — il n’y a pas d’adresse de diffusion à retrancher', () => {
  // En IPv4 on retire réseau et diffusion ; en IPv6 la première adresse est
  // l'anycast routeur, elle existe et se compte.
  const n = describePrefix(parsePrefix('2001:db8::/126'));
  assert.equal(n.count, 4n);
  assert.equal(n.first, addr('2001:db8::'));
  assert.equal(n.last, addr('2001:db8::3'));
});

test('appartenance — un préfixe contient ce qu’il doit, et rien de plus', () => {
  const net = parsePrefix('2001:db8:abcd::/48');
  assert.equal(contains(net, addr('2001:db8:abcd:ffff::1')), true);
  assert.equal(contains(net, addr('2001:db8:abcd::')), true);
  assert.equal(contains(net, addr('2001:db8:abce::')), false);
  assert.equal(contains(net, addr('::1')), false);
  assert.equal(offsetIn(net, addr('2001:db8:abcd::5')), 5n);
  // Le préfixe vide contient tout.
  assert.equal(contains({ value: 0n, prefix: 0 }, MAX_VALUE), true);
});

/* -------------------------------------------------- découpage, agrégation */

test('découpage — les sous-préfixes sont alignés et comptés', () => {
  const cut = splitPrefix(parsePrefix('2001:db8::/32'), 34, { limit: 10 });
  assert.equal(cut.total, 4n);
  assert.equal(cut.truncated, false);
  assert.deepEqual(cut.shown.map(formatPrefix), [
    '2001:db8::/34', '2001:db8:4000::/34', '2001:db8:8000::/34', '2001:db8:c000::/34',
  ]);
});

test('découpage — un total énorme s’annonce sans se construire', () => {
  const cut = splitPrefix(parsePrefix('2001:db8::/32'), 96, { limit: 4 });
  assert.equal(cut.total, 1n << 64n);
  assert.equal(cut.shown.length, 4);
  assert.equal(cut.truncated, true);
  // Le plafond tient même si l'appelant demande davantage.
  assert.equal(splitPrefix(parsePrefix('2001:db8::/32'), 96, { limit: 1e9 }).shown.length, MAX_SPLIT);
});

test('découpage — le rang de départ est borné des deux côtés', () => {
  const from = splitPrefix(parsePrefix('2001:db8::/32'), 34, { limit: 4, offset: 2n });
  assert.deepEqual(from.shown.map(formatPrefix), ['2001:db8:8000::/34', '2001:db8:c000::/34']);
  assert.equal(splitPrefix(parsePrefix('2001:db8::/32'), 34, { limit: 4, offset: -5 }).from, 0n);
  assert.equal(splitPrefix(parsePrefix('2001:db8::/32'), 34, { limit: 4, offset: 99n }).from, 3n);
});

test('découpage — on ne découpe pas en plus large que soi', () => {
  assert.throws(() => splitPrefix(parsePrefix('2001:db8::/48'), 32), /plus long que le préfixe/);
  assert.throws(() => splitPrefix(parsePrefix('2001:db8::/48'), 129), /0 à 128/);
  // Découper en sa propre longueur rend le préfixe lui-même, une fois.
  const same = splitPrefix(parsePrefix('2001:db8::/48'), 48, { limit: 4 });
  assert.equal(same.total, 1n);
  assert.deepEqual(same.shown.map(formatPrefix), ['2001:db8::/48']);
});

test('agrégation — deux moitiés font un tout, en cascade', () => {
  const merged = aggregate([
    { value: addr('2001:db8::'), prefix: 34 },
    { value: addr('2001:db8:4000::'), prefix: 34 },
    { value: addr('2001:db8:8000::'), prefix: 34 },
    { value: addr('2001:db8:c000::'), prefix: 34 },
  ]);
  assert.deepEqual(merged.map(formatPrefix), ['2001:db8::/32']);
});

test('agrégation — l’ordre d’entrée ne change rien, les doublons non plus', () => {
  const merged = aggregate([
    { value: addr('2001:db8:8000::'), prefix: 33 },
    { value: addr('2001:db8::'), prefix: 33 },
    { value: addr('2001:db8::'), prefix: 33 },
    { value: addr('2001:db8:1::'), prefix: 48 },
  ]);
  assert.deepEqual(merged.map(formatPrefix), ['2001:db8::/32']);
});

test('agrégation — adjacents mais pas frères : on ne fusionne pas', () => {
  // 2001:db8:4000::/34 et 2001:db8:8000::/34 se touchent, mais leur union
  // n'est pas un préfixe : la fusionner engloberait ce qui l'entoure.
  const merged = aggregate([
    { value: addr('2001:db8:4000::'), prefix: 34 },
    { value: addr('2001:db8:8000::'), prefix: 34 },
  ]);
  assert.deepEqual(merged.map(formatPrefix), ['2001:db8:4000::/34', '2001:db8:8000::/34']);
  // Et le total couvert ne bouge pas d'une adresse.
  assert.equal(totalOf(merged), 2n * (1n << 94n));
});

test('agrégation — un préfixe couvert par un plus court disparaît', () => {
  const merged = aggregate([
    { value: addr('2001:db8::'), prefix: 32 },
    { value: addr('2001:db8:beef::'), prefix: 64 },
    { value: addr('fd00::'), prefix: 8 },
  ]);
  assert.deepEqual(merged.map(formatPrefix), ['2001:db8::/32', 'fd00::/8']);
});

test('agrégation — l’adresse est ramenée sur son préfixe avant tout calcul', () => {
  const merged = aggregate([{ value: addr('2001:db8::1234'), prefix: 64 }]);
  assert.deepEqual(merged.map(formatPrefix), ['2001:db8::/64']);
});

test('agrégation — une liste collée, ses entrées et ses refus', () => {
  const { entries, errors } = parseList('2001:db8::/33\n2001:db8:8000::/33, pas-une-adresse\nfd00::/8');
  assert.equal(entries.length, 3);
  assert.equal(errors.length, 1);
  assert.match(errors[0].source, /pas-une-adresse/);
  assert.deepEqual(aggregate(entries).map(formatPrefix), ['2001:db8::/32', 'fd00::/8']);
});

/* ------------------------------------------------------------------ EUI-64 */

test('EUI-64 — le bit u/l est inversé, ff:fe est inséré', () => {
  const id = macToEui64('00:1a:2b:3c:4d:5e');
  assert.equal(id.value.toString(16), '21a2bfffe3c4d5e');
  assert.equal(id.universal, true);
  assert.equal(format(linkLocalOf('00:1a:2b:3c:4d:5e').value), 'fe80::21a:2bff:fe3c:4d5e');
  // Une MAC localement administrée a déjà le bit posé : il retombe à zéro.
  const local = macToEui64('02:1a:2b:3c:4d:5e');
  assert.equal(local.universal, false);
  assert.equal(local.bytes[0], 0x00);
});

test('EUI-64 — l’aller-retour rend la MAC de départ', () => {
  for (const mac of ['00:1a:2b:3c:4d:5e', '02:00:00:00:00:00', 'ff:ff:ff:ff:ff:ff', '00:00:00:00:00:00']) {
    const back = eui64ToMac(macToEui64(mac).value);
    assert.equal(formatMac(back.mac), mac);
  }
});

test('EUI-64 — un identifiant sans ff:fe ne rend pas de MAC inventée', () => {
  // RFC 8981 : un identifiant tiré au hasard n'encode aucune MAC.
  const random = interfaceIdOf(addr('fe80::dead:beef:cafe:1234'));
  assert.throws(() => eui64ToMac(random), /ne porte pas ff:fe/);
  assert.throws(() => eui64ToMac(-1n), /tient sur 64 bits/);
  assert.throws(() => eui64ToMac(1n << 64n), /tient sur 64 bits/);
});

test('EUI-64 — l’adresse dans un préfixe, et le refus au-delà du /64', () => {
  const a = eui64Address(parsePrefix('2001:db8:abcd:12::/64'), '00:1a:2b:3c:4d:5e');
  assert.equal(format(a.value), '2001:db8:abcd:12:21a:2bff:fe3c:4d5e');
  // Un préfixe plus long qu'un /64 ne laisse pas la place à l'identifiant.
  assert.throws(() => eui64Address(parsePrefix('2001:db8::/96'), '00:1a:2b:3c:4d:5e'), /\/64 au plus/);
});

test('EUI-64 — la MAC est lue sous ses écritures usuelles, et pas au-delà', () => {
  const expected = formatMac(parseMac('00:1a:2b:3c:4d:5e'));
  for (const form of ['00-1A-2B-3C-4D-5E', '001a.2b3c.4d5e', '001A2B3C4D5E', ' 00:1a:2b:3c:4d:5e ']) {
    assert.equal(formatMac(parseMac(form)), expected);
  }
  assert.throws(() => parseMac('00:1a:2b:3c:4d'), /adresse MAC de six octets/);
  assert.throws(() => parseMac('00:1a:2b:3c:4d:5e:6f'), /adresse MAC de six octets/);
  assert.throws(() => parseMac('zz:1a:2b:3c:4d:5e'), /adresse MAC de six octets/);
});

/* ----------------------------------------------------------- entrée hostile */

test('entrée hostile — la taille est bornée avant toute lecture', () => {
  const huge = `${'0:'.repeat(200000)}1`;
  const t0 = Date.now();
  assert.throws(() => parseAddress(huge), /Saisie trop longue/);
  assert.ok(Date.now() - t0 < 1000, 'le refus doit être immédiat, pas après lecture');
  assert.throws(() => parseAddress(':'.repeat(MAX_INPUT + 1)), /Saisie trop longue/);
  assert.throws(() => parseList('a'.repeat(70000)), /Texte trop long/);
  assert.throws(() => parseList('::1 '.repeat(MAX_ENTRIES + 1)), /Trop d’entrées/);
});

test('entrée hostile — rien de ce qui est collé ne devient une clé d’objet', () => {
  // Pollution de prototype : ces chaînes ne sont que des adresses illisibles,
  // et rien de ce qui est lu ne sert jamais de nom de propriété.
  for (const bad of ['__proto__', 'constructor', 'prototype', '__proto__::1', 'toString::1']) {
    assert.throws(() => parseAddress(bad));
  }
  assert.equal(Object.prototype.polluted, undefined);
  const { errors } = parseList('__proto__/64\nconstructor/48');
  assert.equal(errors.length, 2);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.getPrototypeOf({}), Object.prototype);
});

test('entrée hostile — ni valeur, ni texte, ni objet ne fait échouer autrement', () => {
  for (const bad of [null, undefined, '', '   ', 0, {}, [], NaN, Infinity]) {
    assert.throws(() => parseAddress(bad), Error, `accepté : ${String(bad)}`);
  }
  // Un objet forgé ne fait pas déborder les fonctions qui prennent un préfixe.
  assert.throws(() => describePrefix({ value: 0n, prefix: 300 }), /0 à 128/);
  assert.throws(() => describePrefix({ value: -1n, prefix: 0 }), /hors du domaine/);
  assert.throws(() => describePrefix({ value: MAX_VALUE + 1n, prefix: 0 }), /hors du domaine/);
  assert.throws(() => maskOf(-1), /0 à 128/);
  assert.throws(() => maskOf(1.5), /0 à 128/);
});

test('entrée hostile — le calcul reste en BigInt, jamais en flottant', () => {
  // 2^53 marque la limite d'un Number exact : au-delà, une adresse lue en
  // flottant devient une autre adresse. Le module ne s'y trompe pas.
  const a = addr('::20:0:0:1');
  const b = addr('::20:0:0:0');
  assert.equal(a - b, 1n);
  assert.equal(describePrefix({ value: MAX_VALUE, prefix: BITS }).count, 1n);
  assert.equal(maskOf(128), MAX_VALUE);
  assert.equal(maskOf(0), 0n);
  assert.equal(describePrefix({ value: 0n, prefix: 1 }).last, addr('7fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'));
});

/* ------------------------------------------------------------ intégration */

test('catalogue — l’outil est déclaré, traduit des deux côtés, et unique', () => {
  const tool = TOOLS.find((x) => x.id === 'ipv6');
  assert.ok(tool, 'ipv6 doit figurer dans le registre');
  assert.equal(tool.category, 'system');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.ipv6.${suffix}`], `tool.ipv6.${suffix} manquant en anglais`);
    assert.ok(FR[`tool.ipv6.${suffix}`], `tool.ipv6.${suffix} manquant en français`);
  }
});

test('catalogue — chaque type et chaque portée a son libellé', () => {
  const kinds = ['unspecified', 'loopback', 'ipv4-mapped', 'ipv4-compatible', 'nat64', 'discard',
    'documentation', 'benchmarking', 'orchid', 'teredo', '6to4', 'unique-local', 'link-local',
    'multicast', 'global-unicast', 'reserved'];
  for (const kind of kinds) {
    assert.ok(EN[`ipv6.kind.${kind}`], `ipv6.kind.${kind} manquant en anglais`);
    assert.ok(FR[`ipv6.kind.${kind}`], `ipv6.kind.${kind} manquant en français`);
  }
  for (const scope of ['interface-local', 'link-local', 'realm-local', 'admin-local',
    'site-local', 'organization-local', 'global']) {
    assert.ok(EN[`ipv6.scope.${scope}`] && FR[`ipv6.scope.${scope}`], `portée ${scope}`);
  }
});

test('module — la logique pure ne touche ni au DOM ni au réseau', () => {
  const src = fs.readFileSync(new URL('../public/js/lib/ipv6.js', import.meta.url), 'utf8');
  // « document » se cherche en mot entier : « documentation » est un type
  // d'adresse, pas un accès au DOM.
  for (const forbidden of ['document', 'window', 'globalThis', 'fetch', 'innerHTML', 'localStorage', 'sessionStorage', 'Math.random', 'eval', 'Function', 'setTimeout']) {
    assert.ok(!new RegExp(`\\b${forbidden}\\b`).test(src), `lib/ipv6.js ne doit pas mentionner ${forbidden}`);
  }
});
