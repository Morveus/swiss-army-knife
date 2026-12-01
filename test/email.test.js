/* Normalisation d'adresses courriel : la forme canonique, les particularités
   de chaque fournisseur, la validation syntaxique — et l'entrée hostile, qui
   doit être refusée proprement plutôt que survécue. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeEmail, normalizeAll, parseAddress, providerFor, punyDecode,
  PROVIDERS, NEUTRAL, MAX_INPUT, MAX_LINES, MAX_LOCAL,
} from '../public/js/lib/email.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { ICON_NAMES } from '../public/js/icons.js';

const canon = (address, opts) => {
  const r = normalizeEmail(address, opts);
  assert.equal(r.ok, true, `refusée : ${address} (${r.reason})`);
  return r.canonical;
};
const reason = (address) => {
  const r = normalizeEmail(address);
  assert.equal(r.ok, false, `acceptée à tort : ${address}`);
  return r.reason;
};

/* ------------------------------- Punycode ------------------------------- */

test('punycode — les vecteurs de la RFC 3492', () => {
  assert.equal(punyDecode('egbpdaj6bu4bxfgehfvwxn'), 'ليهمابتكلموشعربي؟');
  assert.equal(punyDecode('ihqwcrb4cv8a8dqg056pqjye'), '他们为什么不说中文');
  assert.equal(punyDecode('ihqwctvzc91f659drss3x8bo0yb'), '他們爲什麽不說中文');
  assert.equal(punyDecode('Proprostnemluvesky-uyb24dma41a'), 'Pročprostěnemluvíčesky');
  assert.equal(punyDecode('4dbcagdahymbxekheh6e0a7fei0b'), 'למההםפשוטלאמדבריםעברית');
  assert.equal(punyDecode('i1baa7eci9glrd9b2ae1bj0hfcgg6iyaf8o0a1dig0cd'), 'यहलोगहिन्दीक्योंनहींबोलसकतेहैं');
  assert.equal(punyDecode('3B-ww4c5e180e575a65lsy2b'), '3年B組金八先生');
  assert.equal(punyDecode('-> $1.00 <--'), '-> $1.00 <-');
  assert.equal(punyDecode('bcher-kva'), 'bücher');
});

test('punycode — un encodage invalide rend null, jamais une exception', () => {
  for (const bad of ['', '!!!', 'a-‽', '99999999999999999999999999999999999999', 'x'.repeat(80), '-', 'zzzzzzzzzzzzzz']) {
    const out = punyDecode(bad);
    assert.ok(out === null || typeof out === 'string', `sortie inattendue pour ${bad}`);
  }
  assert.equal(punyDecode(null), null);
  assert.equal(punyDecode(undefined), null);
});

/* ------------------------------- Gmail ------------------------------- */

test('Gmail — points ignorés, sous-adressage retiré, googlemail replié', () => {
  assert.equal(canon('John.Doe+promo@gmail.com'), 'johndoe@gmail.com');
  assert.equal(canon('j.o.h.n.doe@GOOGLEMAIL.COM'), 'johndoe@gmail.com');
  assert.equal(canon('johndoe@gmail.com'), 'johndoe@gmail.com');
  const r = normalizeEmail('John.Doe+promo@gmail.com');
  assert.equal(r.tag, 'promo');
  assert.equal(r.provider, 'gmail');
  assert.deepEqual(r.rules, ['localLower', 'tag', 'dots']);
});

test('Gmail — un « + » en tête ne mange pas toute la partie locale', () => {
  const r = normalizeEmail('+tag@gmail.com');
  assert.equal(r.ok, true);
  assert.equal(r.canonical, '+tag@gmail.com');
  assert.equal(r.tag, '');
});

/* ------------------------ Les autres fournisseurs ------------------------ */

test('Outlook — casse et étiquette, mais ni points ni repli de domaine', () => {
  assert.equal(canon('John.Doe+news@Outlook.com'), 'john.doe@outlook.com');
  // hotmail.com et outlook.com sont deux boîtes : elles ne se rejoignent pas.
  assert.notEqual(canon('a@hotmail.com'), canon('a@outlook.com'));
});

test('Yahoo — le séparateur est le tiret, pas le plus', () => {
  assert.equal(canon('alice-jetable@yahoo.fr'), 'alice@yahoo.fr');
  assert.equal(canon('alice+jetable@yahoo.fr'), 'alice+jetable@yahoo.fr');
  assert.notEqual(canon('a@ymail.com'), canon('a@yahoo.com'));
});

test('Proton — protonmail.com, protonmail.ch et pm.me sont le même compte', () => {
  assert.equal(canon('Bob+facture@protonmail.com'), 'bob@proton.me');
  assert.equal(canon('bob@protonmail.ch'), 'bob@proton.me');
  assert.equal(canon('bob@pm.me'), 'bob@proton.me');
  assert.equal(canon('bob.b@proton.me'), 'bob.b@proton.me');   // les points comptent
});

test('Fastmail — étiquette au plus, pas de repli entre ses domaines', () => {
  assert.equal(canon('Carol+listes@fastmail.com'), 'carol@fastmail.com');
  assert.notEqual(canon('carol@fastmail.fm'), canon('carol@fastmail.com'));
});

test('domaine inconnu — repli neutre : le domaine seul descend en minuscules', () => {
  assert.equal(canon('Marie.Curie+x@Exemple.FR'), 'Marie.Curie+x@exemple.fr');
  assert.equal(canon('Marie.Curie@Exemple.FR', { foldUnknownCase: true }), 'marie.curie@exemple.fr');
  assert.deepEqual(normalizeEmail('Marie@exemple.fr').rules, ['localCaseKept']);
  assert.equal(normalizeEmail('marie@exemple.fr').provider, 'unknown');
});

test('table des fournisseurs — cohérente, gelée, et sans domaine en double', () => {
  const seen = new Set();
  for (const p of PROVIDERS) {
    assert.ok(Object.isFrozen(p) && Object.isFrozen(p.domains));
    assert.ok(p.domains.length > 0);
    for (const d of p.domains) {
      assert.equal(d, d.toLowerCase());
      assert.equal(seen.has(d), false, `domaine en double : ${d}`);
      seen.add(d);
      assert.equal(providerFor(d), p);
      assert.equal(providerFor(d.toUpperCase()), p);
    }
    if (p.canonical) assert.ok(p.domains.includes(p.canonical), `${p.id} : canonical hors liste`);
  }
  assert.equal(providerFor('exemple.fr'), null);
  assert.equal(NEUTRAL.tag, null);
  assert.equal(NEUTRAL.foldCase, false);
});

/* --------------------------- Adresses citées --------------------------- */

test('partie locale entre guillemets — transportée telle quelle', () => {
  assert.equal(canon('"john..doe"@example.com'), '"john..doe"@example.com');
  assert.equal(canon('"john.doe+x"@gmail.com'), '"john.doe+x"@gmail.com');
  assert.equal(canon('"a b"@example.com'), '"a b"@example.com');
  assert.equal(canon('"a\\"b"@example.com'), '"a\\"b"@example.com');
  assert.equal(canon('"a@b"@example.com'), '"a@b"@example.com');
  assert.deepEqual(normalizeEmail('"John.Doe"@gmail.com').rules, ['quoted']);
  assert.equal(reason('"unterminated@example.com'), 'quoting');
  assert.equal(reason('a"b"c@example.com'), 'quoting');
});

/* ------------------------ Domaines internationalisés ------------------------ */

test('IDN — punycode et Unicode se rejoignent sur la même forme', () => {
  assert.equal(canon('a@xn--bcher-kva.de'), 'a@bücher.de');
  assert.equal(canon('a@bücher.de'), 'a@bücher.de');
  assert.equal(canon('a@BÜCHER.de'), 'a@bücher.de');
  assert.equal(canon('a@xn--BCHER-kva.DE'), 'a@bücher.de');
  assert.equal(normalizeEmail('a@bücher.de').idn, true);
  assert.equal(normalizeEmail('a@example.com').idn, false);
});

test('IDN — décomposé et composé donnent la même adresse', () => {
  const composed = 'a@café.fr';
  const decomposed = 'a@café.fr';
  assert.notEqual(composed, decomposed);
  assert.equal(canon(composed), canon(decomposed));
});

test('IDN — un label « xn-- » indécodable est refusé, pas deviné', () => {
  assert.equal(reason('a@xn--.de'), 'punycode');
  assert.equal(reason('a@xn--‽‽‽.de'), 'punycode');
  // `xn--kva` décode en un accent combinant seul : ce n'est pas un label.
  assert.equal(reason('a@xn--kva.de'), 'labelChar');
});

test('partie locale non ASCII — acceptée (SMTPUTF8)', () => {
  assert.equal(canon('rené@exemple.fr'), 'rené@exemple.fr');
  assert.equal(canon('Rene+x@gmail.com'), 'rene@gmail.com');
});

/* ----------------------------- Validation ----------------------------- */

test('validation — chaque refus dit pourquoi', () => {
  assert.equal(reason(''), 'empty');
  assert.equal(reason('   '), 'empty');
  assert.equal(reason('sans arobase'), 'noAt');
  assert.equal(reason('@example.com'), 'localEmpty');
  assert.equal(reason('a@'), 'domainEmpty');
  assert.equal(reason('.a@example.com'), 'localDot');
  assert.equal(reason('a.@example.com'), 'localDot');
  assert.equal(reason('a..b@example.com'), 'localDot');
  assert.equal(reason('a b@example.com'), 'localChar');
  assert.equal(reason('a,b@example.com'), 'localChar');
  assert.equal(reason(`${'a'.repeat(MAX_LOCAL + 1)}@example.com`), 'localLong');
  assert.equal(reason('a@example'), 'noTld');
  assert.equal(reason('a@example..com'), 'domainDot');
  assert.equal(reason('a@-example.com'), 'labelChar');
  assert.equal(reason('a@example-.com'), 'labelChar');
  assert.equal(reason('a@exa_mple.com'), 'labelChar');
  assert.equal(reason('a@example.123'), 'numericTld');
  assert.equal(reason(`a@${'x'.repeat(64)}.com`), 'labelLong');
  // `domainLong` n’est atteignable que par un appel direct : les 254 caractères
  // d’une adresse transportable plafonnent le domaine bien avant ses 255 octets.
  assert.equal(reason(`a@${`${'x'.repeat(60)}.`.repeat(5)}com`), 'tooLong');
  assert.equal(reason(`${'a'.repeat(250)}@example.com`), 'tooLong');
  assert.equal(reason('a@exa mple.com'), 'domainChar');
  assert.equal(reason('a\tb@example.com'), 'control');
  assert.equal(reason('a@[999.0.0.1]'), 'literal');
  assert.equal(reason('a@[192.0.2.1'), 'literal');
});

test('validation — ce qui est valide et rare passe quand même', () => {
  assert.equal(canon('a@example.com.'), 'a@example.com');            // point final DNS
  assert.equal(canon("o'brien@example.com"), "o'brien@example.com");
  assert.equal(canon('a+b+c@gmail.com'), 'a@gmail.com');             // coupé au premier plus
  assert.equal(canon('user@[192.0.2.1]'), 'user@[192.0.2.1]');
  assert.equal(canon('user@[IPv6:2001:DB8::1]'), 'user@[IPv6:2001:db8::1]');
  assert.equal(normalizeEmail('user@[192.0.2.1]').literal, true);
  assert.equal(parseAddress('a@example.com').ok, true);
  assert.equal(parseAddress('  a@example.com  ').local, 'a');        // espaces autour rognés
});

/* ------------------------ Traitement par lot ------------------------ */

test('lot — deux colonnes, lignes vides et commentaires sautés', () => {
  const r = normalizeAll('john.doe@gmail.com\n\n# un commentaire\n  JohnDoe+x@googlemail.com  \npas une adresse\n');
  assert.equal(r.total, 3);
  assert.equal(r.valid, 2);
  assert.equal(r.rejected, 1);
  assert.equal(r.unique, 1);
  assert.equal(r.duplicates, 1);
  assert.equal(r.items[2].ok, false);
  assert.equal(r.items[2].reason, 'noAt');
  assert.equal(r.truncated, false);
  assert.equal(r.capped, false);
});

test('lot — les adresses qui visent la même boîte sont regroupées', () => {
  const r = normalizeAll([
    'a.b@gmail.com', 'ab+x@googlemail.com', 'AB@gmail.com',
    'seule@exemple.fr',
    'bob@proton.me', 'bob@pm.me',
  ].join('\n'));
  assert.equal(r.groups.length, 2);
  assert.equal(r.groups[0].canonical, 'ab@gmail.com');
  assert.equal(r.groups[0].members.length, 3);
  assert.deepEqual(r.groups[0].members.map((m) => m.input), ['a.b@gmail.com', 'ab+x@googlemail.com', 'AB@gmail.com']);
  assert.equal(r.groups[1].canonical, 'bob@proton.me');
  assert.equal(r.unique, 3);
  assert.equal(r.duplicates, 3);
});

test('lot — les séparateurs de ligne des trois plateformes', () => {
  const r = normalizeAll('a@exemple.fr\r\nb@exemple.fr\rc@exemple.fr\nd@exemple.fr');
  assert.equal(r.total, 4);
  assert.equal(r.valid, 4);
});

/* --------------------------- Entrée hostile --------------------------- */

test('hostile — une entrée énorme est coupée, pas avalée', () => {
  const huge = `${'a@exemple.fr\n'.repeat(30000)}`;
  const started = Date.now();
  const r = normalizeAll(huge);
  assert.equal(r.truncated, true);
  assert.equal(r.capped, true);
  assert.equal(r.total, MAX_LINES);
  assert.ok(Date.now() - started < 5000, 'la passe doit rester rapide');

  const oneLine = normalizeAll('x'.repeat(MAX_INPUT + 1000));
  assert.equal(oneLine.truncated, true);
  assert.equal(oneLine.items[0].ok, false);
});

test('hostile — pollution de prototype : rien ne fuit vers Object.prototype', () => {
  const r = normalizeAll([
    '__proto__@gmail.com',
    'constructor@gmail.com',
    'prototype@gmail.com',
    'a@__proto__.com',
    'a@constructor.com',
    'toString@exemple.fr',
  ].join('\n'));
  // `__proto__.com` tombe sur la règle des labels DNS, pas sur une fuite de prototype.
  assert.equal(r.valid, 5);
  assert.equal(r.items[3].reason, 'labelChar');
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(providerFor('__proto__'), null);
  assert.equal(providerFor('constructor'), null);
  assert.equal(providerFor('toString'), null);
  // Le regroupement passe par une Map : une clé « __proto__ » y est une clé.
  const dup = normalizeAll('__proto__@gmail.com\n__pro.to__+x@gmail.com');
  assert.equal(dup.groups.length, 1);
  assert.equal(dup.groups[0].canonical, '__proto__@gmail.com');
});

test('hostile — rien ne fait lever, quoi qu’on donne', () => {
  const nasty = [
    null, undefined, 0, {}, [],
    '@@@@', 'a@@b', '"""@example.com', '\\@example.com', 'a@[[[]]]',
    'a@xn--xn--xn--.com', `a@${'xn--'.repeat(20)}.com`,
    'a@' + 'b.'.repeat(200) + 'com',
    '\u202Eevil@example.com',
    'a@example.com .evil.com',
    '<script>alert(1)</script>@example.com',
    'a+'.repeat(5000) + '@gmail.com',
  ];
  for (const value of nasty) {
    const r = normalizeEmail(value);
    assert.equal(typeof r.ok, 'boolean');
    if (!r.ok) assert.equal(typeof r.reason, 'string');
    assert.equal(typeof parseAddress(value).ok, 'boolean');
  }
});

test('hostile — la forme canonique ne réinvente jamais une adresse valide', () => {
  // Un refus reste un refus : rien ne doit sortir « réparé ».
  for (const bad of ['a b@example.com', 'a@@example.com', 'a@.com', '.@example.com']) {
    assert.equal(normalizeEmail(bad).ok, false, bad);
  }
});

/* ------------------------------- Catalogue ------------------------------- */

const REASONS = [
  'empty', 'tooLong', 'control', 'noAt', 'quoting', 'localEmpty', 'localLong',
  'localDot', 'localChar', 'domainEmpty', 'domainChar', 'domainLong',
  'domainDot', 'labelLong', 'labelChar', 'noTld', 'numericTld', 'punycode',
  'literal',
];
const RULES = ['idn', 'domainLower', 'domainAlias', 'localLower', 'localCaseKept', 'tag', 'dots', 'quoted'];

test('i18n — chaque raison, chaque règle et chaque fournisseur est traduit', () => {
  for (const key of REASONS.map((r) => `mail.bad.${r}`)) {
    assert.ok(EN[key], `${key} manque en anglais`);
    assert.ok(FR[key], `${key} manque en français`);
  }
  for (const key of RULES.map((r) => `mail.rule.${r}`)) {
    assert.ok(EN[key] && FR[key], `${key} manque`);
  }
  for (const p of [...PROVIDERS, NEUTRAL]) {
    assert.ok(EN[`mail.provider.${p.id}`] && FR[`mail.provider.${p.id}`], `nom de ${p.id}`);
    assert.ok(EN[`mail.pnote.${p.id}`] && FR[`mail.pnote.${p.id}`], `note de ${p.id}`);
  }
});

test('i18n — les raisons de la bibliothèque sont exactement celles du catalogue', () => {
  const declared = Object.keys(EN).filter((k) => k.startsWith('mail.bad.')).map((k) => k.slice('mail.bad.'.length));
  assert.deepEqual(declared.sort(), [...REASONS].sort());
});

test('registre — l’outil est déclaré, dans une famille connue, avec une icône qui existe', () => {
  const tool = byId('email-normalize');
  assert.ok(tool, 'outil absent du registre');
  assert.equal(tool.category, 'web');
  assert.ok(ICON_NAMES.includes(tool.icon), `icône inconnue : ${tool.icon}`);
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.email-normalize.${suffix}`] && FR[`tool.email-normalize.${suffix}`], suffix);
  }
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
});

test('l’exemple embarqué est une vraie démonstration, pas du décor', () => {
  for (const lang of [FR, EN]) {
    const r = normalizeAll(lang['mail.sample']);
    assert.ok(r.groups.length >= 3, 'l’exemple doit montrer des regroupements');
    assert.ok(r.rejected >= 1, 'l’exemple doit montrer un refus');
  }
});
