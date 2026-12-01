/* Les validateurs d'identifiants.

   Ce qui compte ici est arithmétique et se vérifie hors navigateur : une clé
   de contrôle tombe juste ou non. Les vecteurs sont soit publiés (exemples de
   la documentation IBAN, numéros de carte de test des plateformes de
   paiement, codes-barres d'ouvrage), soit fabriqués pour ce fichier — aucun
   ne désigne un compte, une carte, une entreprise ou une personne.

   La dernière section traite l'entrée comme hostile : collage démesuré,
   balisage, pollution de prototype. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_INPUT, normalize, mod97, group,
  checkIban, ibanCheckDigits, ribKey,
  luhnSum, luhnKey, luhnValid, cardNetwork, checkCard, checkLuhn, TEST_CARDS, isTestCard,
  checkGtin, isbn10Key, checkIsbn10,
  checkSiren, checkSiret, vatFrKey, checkVat, VAT_CHECKED, VAT_FORMAT_ONLY,
  nirKey, checkNir,
  analyse, best, KINDS,
} from '../public/js/lib/idcheck.js';

/* ------------------------------ Normalisation ------------------------------ */

test('normalisation — séparateurs retirés, casse remontée, taille bornée', () => {
  assert.equal(normalize('fr14 2004-1010.0505').value, 'FR14200410100505');
  assert.equal(normalize(' 978-2-1234-5680-3 ').value, '9782123456803');
  assert.equal(normalize(null).value, '');
  assert.equal(normalize('a'.repeat(MAX_INPUT + 500)).value.length, MAX_INPUT);
  assert.equal(normalize('a'.repeat(MAX_INPUT + 500)).truncated, true);
  assert.equal(normalize('12€34').junk, true);
  assert.equal(group('123456789', 3), '123 456 789');
});

test('modulo 97 — chiffre à chiffre, sans grand entier', () => {
  assert.equal(mod97('0'), 0);
  assert.equal(mod97('97'), 0);
  assert.equal(mod97('98'), 1);
  assert.equal(mod97('123456789012345678901234567890'), Number(123456789012345678901234567890n % 97n));
  assert.equal(mod97('12A'), null);
});

/* ---------------------------------- IBAN ---------------------------------- */

const IBANS = [
  { iban: 'FR14 2004 1010 0505 0001 3M02 606', country: 'FR', bank: '20041', branch: '01005' },
  { iban: 'GB82 WEST 1234 5698 7654 32', country: 'GB', bank: 'WEST', branch: '123456' },
  { iban: 'DE89 3704 0044 0532 0130 00', country: 'DE', bank: '37040044' },
  { iban: 'BE68 5390 0754 7034', country: 'BE', bank: '539' },
  { iban: 'CH93 0076 2011 6238 5295 7', country: 'CH', bank: '00762' },
  { iban: 'NL91 ABNA 0417 1643 00', country: 'NL', bank: 'ABNA' },
  { iban: 'IT60 X054 2811 1010 0000 0123 456', country: 'IT', bank: '05428', branch: '11101' },
  { iban: 'ES91 2100 0418 4502 0005 1332', country: 'ES', bank: '2100', branch: '0418' },
];

test('IBAN — modulo 97, pays, banque et guichet', () => {
  for (const spec of IBANS) {
    const r = checkIban(spec.iban);
    assert.equal(r.ok, true, spec.iban);
    assert.equal(r.country, spec.country);
    assert.equal(r.bank, spec.bank);
    if (spec.branch) assert.equal(r.branch, spec.branch);
    assert.equal(r.bban, r.value.slice(4));
    // La clé recalculée est bien celle qui est écrite.
    assert.equal(ibanCheckDigits(r.country, r.bban), r.value.slice(2, 4));
  }
});

test('IBAN — une clé fausse est refusée, et le calcul est expliqué', () => {
  const r = checkIban('FR14 2004 1010 0505 0001 3M02 607');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'ibanKey');
  assert.equal(r.explain.rule, 'mod97iban');
  assert.equal(r.explain.given, '14');
  assert.notEqual(r.explain.expected, r.explain.given);
  assert.equal(r.explain.expected.length, 2);
});

test('IBAN — longueur imposée par le pays, forme, bornes', () => {
  const short = checkIban('FR14 2004 1010 0505');
  assert.equal(short.ok, false);
  assert.equal(short.reason, 'ibanLength');
  assert.equal(short.explain.expected, '27');

  assert.equal(checkIban('1234567890').reason, 'ibanShape');
  assert.equal(checkIban('FR').reason, 'tooShort');
  assert.equal(checkIban(`FR14${'0'.repeat(40)}`).reason, 'tooLong');
});

test('IBAN — pays hors table : la clé se vérifie quand même, et c’est dit', () => {
  // ZZ n'existe pas au registre : on fabrique un IBAN dont la clé est juste.
  const bban = '12345678901234';
  const iban = `ZZ${ibanCheckDigits('ZZ', bban)}${bban}`;
  const r = checkIban(iban);
  assert.equal(r.ok, true);
  assert.equal(r.note, 'unknownCountry');
  assert.equal(r.expectedLength, null);
});

test('clé RIB française — recalculée en plus du modulo 97', () => {
  const r = checkIban('FR14 2004 1010 0505 0001 3M02 606');
  assert.equal(r.ribKey, '06');
  assert.equal(r.expectedRibKey, '06');
  // Les lettres du numéro de compte comptent : elles se ramènent à un chiffre.
  assert.equal(ribKey('20041', '01005', '0500013M026'), '06');
  assert.equal(ribKey('20041', '01005', '0500013?026'), null);
});

/* ---------------------------------- Luhn ---------------------------------- */

test('Luhn — somme, clé et validation', () => {
  assert.equal(luhnSum('79927398713') % 10, 0);
  assert.equal(luhnKey('7992739871'), '3');
  assert.equal(luhnValid('79927398713'), true);
  assert.equal(luhnValid('79927398714'), false);
  assert.equal(luhnSum('12A4'), null);
  // La clé recalculée referme toujours la somme sur un multiple de 10.
  for (const body of ['0', '1', '12345', '999999999', '4242424242424']) {
    assert.equal(luhnValid(body + luhnKey(body)), true, body);
  }
});

test('cartes — les numéros de test publiés passent, réseau compris', () => {
  for (const c of TEST_CARDS) {
    const r = checkCard(c.number);
    assert.equal(r.ok, true, c.number);
    assert.equal(r.network, c.network, c.number);
    assert.equal(r.test, true);
    assert.equal(cardNetwork(c.number), c.network);
  }
  assert.equal(isTestCard('4242424242424242'), true);
  assert.equal(isTestCard('4111111111111129'), false);
});

test('cartes — clé fausse, longueur hors réseau, bornes', () => {
  const bad = checkCard('4242 4242 4242 4241');
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'luhn');
  assert.equal(bad.explain.expected, '2');
  assert.equal(bad.explain.given, '1');

  // Quatorze chiffres commençant par 4 : Luhn juste, mais Visa ne fait pas 14.
  const body = '4111111111111';
  const odd = checkCard(body + luhnKey(body));
  assert.equal(luhnValid(odd.value), true);
  assert.equal(odd.ok, false);
  assert.equal(odd.reason, 'cardNetworkLength');
  assert.deepEqual(odd.expectedLengths, [13, 16, 19]);

  assert.equal(checkCard('4242').reason, 'cardLength');
  assert.equal(checkCard('42424242424A').reason, 'digitsOnly');
  assert.equal(cardNetwork('9999999999999999'), null);
});

test('Luhn générique — ni réseau, ni longueur imposée', () => {
  assert.equal(checkLuhn('79927398713').ok, true);
  assert.equal(checkLuhn('1').reason, 'tooShort');
  const r = checkLuhn('79927398710');
  assert.equal(r.reason, 'luhn');
  assert.equal(r.expectedCheck, '3');
});

/* -------------------------- Codes-barres et ISBN -------------------------- */

test('EAN, UPC et GTIN — clé modulo 10 et famille déduite de la longueur', () => {
  const cases = [
    ['96385074', 'ean8'],
    ['036000291452', 'upca'],
    ['4006381333931', 'ean13'],
    ['9782123456803', 'ean13'],
    ['10614141000415', 'gtin14'],
  ];
  for (const [code, kind] of cases) {
    const r = checkGtin(code);
    assert.equal(r.ok, true, code);
    assert.equal(r.kind, kind, code);
  }
  assert.equal(checkGtin('9782123456803').isbn, true);
  assert.equal(checkGtin('4006381333931').isbn, undefined);
  assert.equal(checkGtin('9782123456803').prefix, '978');
});

test('EAN — clé fausse expliquée, longueur inconnue refusée', () => {
  const r = checkGtin('4006381333932');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'mod10');
  assert.equal(r.explain.expected, '1');
  assert.equal(r.explain.given, '2');
  assert.equal(checkGtin('123456789').reason, 'gtinLength');
  assert.equal(checkGtin('1234567A').reason, 'digitsOnly');
});

test('ISBN-10 — clé modulo 11, X pour 10, et conversion en ISBN-13', () => {
  assert.equal(checkIsbn10('0-8044-2957-X').ok, true);
  assert.equal(checkIsbn10('0-8044-2957-X').givenCheck, 'X');
  assert.equal(isbn10Key('212345680'), '2');
  const r = checkIsbn10('2-1234-5680-2');
  assert.equal(r.ok, true);
  assert.equal(r.isbn13, '9782123456803');
  assert.equal(checkGtin(r.isbn13).ok, true);

  const bad = checkIsbn10('2-1234-5680-3');
  assert.equal(bad.reason, 'mod11');
  assert.equal(bad.explain.expected, '2');
  assert.equal(checkIsbn10('212345680').reason, 'isbn10Length');
  assert.equal(checkIsbn10('21234568OX').reason, 'isbn10Shape');
});

/* ------------------------ SIREN, SIRET et TVA ------------------------ */

test('SIREN et SIRET — Luhn, et l’exception La Poste', () => {
  assert.equal(checkSiren('552 100 554').ok, true);
  assert.equal(checkSiren('552100555').ok, false);
  assert.equal(checkSiren('552100555').explain.expected, '4');
  assert.equal(checkSiren('55210055').reason, 'sirenLength');

  const siret = checkSiret('552 100 554 00013');
  assert.equal(siret.ok, true);
  assert.equal(siret.siren, '552100554');
  assert.equal(siret.nic, '00013');
  assert.equal(checkSiret('55210055400014').reason, 'luhn');
  assert.equal(checkSiret('5521005540001').reason, 'siretLength');

  // La Poste : SIREN admis par règle propre, SIRET jugé sur la somme des chiffres.
  assert.equal(checkSiren('356000000').ok, true);
  assert.equal(checkSiren('356000000').note, 'laPoste');
  const laposte = checkSiret('35600000000001');
  assert.equal(laposte.ok, true);
  assert.equal(laposte.note, 'laPoste');
  assert.equal(laposte.sum % 5, 0);
  const off = checkSiret('35600000000002');
  assert.equal(off.ok, false);
  assert.equal(off.reason, 'laPosteSum');
});

test('TVA — clé recalculée là où l’algorithme est public', () => {
  const valid = ['FR40303265045', 'BE0776091951', 'DE136695976', 'IT00743110157',
    'NL004495445B01', 'LU26375245', 'PT501964843', 'EL094259216', 'PL5260001246',
    'SI50223054', 'DK13585628', 'FI09853608', 'SK2020317068'];
  for (const v of valid) assert.equal(checkVat(v).ok, true, v);

  assert.equal(vatFrKey('303265045'), '40');
  const fr = checkVat('FR41303265045');
  assert.equal(fr.ok, false);
  assert.equal(fr.reason, 'vatKey');
  assert.equal(fr.explain.rule, 'vatFr');
  assert.equal(fr.explain.expected, '40');

  // Clé juste mais SIREN faux : le refus nomme le SIREN, pas la clé.
  const bogusSiren = '303265046';
  const forged = `FR${vatFrKey(bogusSiren)}${bogusSiren}`;
  assert.equal(checkVat(forged).reason, 'vatSiren');
});

test('TVA — forme du pays, pays inconnu, et ce qui n’est pas recalculé', () => {
  assert.equal(checkVat('ESA12345674').ok, true);
  assert.equal(checkVat('ESA12345674').note, 'vatFormatOnly');
  assert.equal(checkVat('XX123456789').reason, 'vatCountry');
  assert.equal(checkVat('FR4030326504').reason, 'vatFormat');
  assert.equal(checkVat('FR').reason, 'tooShort');
  assert.ok(VAT_CHECKED.includes('FR') && VAT_CHECKED.includes('BE'));
  assert.ok(VAT_FORMAT_ONLY.includes('ES'));
  assert.equal(VAT_CHECKED.some((c) => VAT_FORMAT_ONLY.includes(c)), false);

  // Ancienne clé alphabétique : non recalculable, mais le SIREN l'est.
  const old = checkVat('FRK7399859412');
  assert.equal(old.ok, true);
  assert.equal(old.note, 'vatOldKey');
});

/* ----------------------------------- NIR ----------------------------------- */

test('NIR — clé modulo 97, Corse comprise', () => {
  const r = checkNir('1 84 12 76 451 089 46');
  assert.equal(r.ok, true);
  assert.equal(r.sex, '1');
  assert.equal(r.year, '84');
  assert.equal(r.month, '12');
  assert.equal(r.dept, '76');
  assert.equal(r.commune, '451');
  assert.equal(r.order, '089');

  for (const body of ['1841276451089', '2851175012345', '199022A123456', '199022B123456']) {
    const full = body + nirKey(body);
    assert.equal(checkNir(full).ok, true, full);
  }
  // 2A et 2B ne valent pas la même chose : leurs clés diffèrent.
  assert.notEqual(nirKey('199022A123456'), nirKey('199022B123456'));
});

test('NIR — refus nommés et clé expliquée', () => {
  const bad = checkNir('184127645108900');
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'nirKey');
  assert.equal(bad.explain.rule, 'mod97nir');
  assert.equal(bad.explain.expected, '46');
  assert.equal(bad.explain.given, '00');

  assert.equal(checkNir('18412764510894').reason, 'nirLength');
  assert.equal(checkNir('1841276451089X6').reason, 'nirShape');
  assert.equal(checkNir(`5841276451089${nirKey('5841276451089')}`).reason, 'nirSex');
  assert.equal(checkNir(`1841676451089${nirKey('1841676451089')}`).reason, 'nirMonth');
});

/* -------------------------------- Détection -------------------------------- */

test('détection — la lecture valide passe devant, les autres restent visibles', () => {
  const nir = analyse('1 84 12 76 451 089 46');
  assert.equal(best(nir).kind, 'nir');
  assert.equal(best(nir).ok, true);
  // Quinze chiffres se lisent aussi comme une carte : la lecture reste offerte.
  assert.ok(nir.results.some((r) => r.kind === 'card'));

  assert.equal(best(analyse('FR14 2004 1010 0505 0001 3M02 606')).kind, 'iban');
  assert.equal(best(analyse('FR40303265045')).kind, 'vat');
  assert.equal(best(analyse('4242 4242 4242 4242')).kind, 'card');
  assert.equal(best(analyse('552 100 554 00013')).kind, 'siret');
  assert.equal(best(analyse('552100554')).kind, 'siren');
  assert.equal(best(analyse('0-8044-2957-X')).kind, 'isbn10');
  assert.equal(best(analyse('4006381333931')).kind, 'ean13');

  // Un validateur imposé n'essaie que celui-là.
  const forced = analyse('4006381333931', 'luhn');
  assert.equal(forced.results.length, 1);
  assert.equal(forced.results[0].kind, 'luhn');
  // Un identifiant de validateur forgé retombe sur la détection automatique.
  assert.ok(analyse('552100554', 'constructor').results.length > 0);
  assert.equal(KINDS[0], 'auto');
});

test('détection — rien à dire sur ce qui n’est pas un identifiant', () => {
  assert.equal(analyse('').empty, true);
  assert.equal(analyse('   ').empty, true);
  assert.equal(analyse('bonjour').results.length, 0);
  assert.equal(analyse('12€').reason, 'charset');
});

/* ------------------------------ Entrée hostile ------------------------------ */

test('entrée hostile — collage démesuré : borné, et rendu en un instant', () => {
  const huge = '4'.repeat(1_000_000);
  const started = Date.now();
  const report = analyse(huge);
  assert.equal(report.truncated, true);
  assert.equal(report.value.length, MAX_INPUT);
  assert.equal(report.results.length, 1);          // seul Luhn peut s'appliquer
  assert.ok(Date.now() - started < 1000, 'la lecture doit rester instantanée');

  // Un IBAN démesuré est refusé sur la longueur, pas sur une boucle qui traîne.
  assert.equal(checkIban(`FR14${'0'.repeat(5000)}`).reason, 'tooLong');
});

test('entrée hostile — balisage et adresses : rien n’est interprété', () => {
  for (const payload of ['<img src=x onerror=alert(1)>', 'javascript:alert(1)', 'data:text/html,<b>',
    'FR14"><script>alert(1)</script>']) {
    const r = analyse(payload);
    // Soit la saisie porte des caractères hors alphabet et elle est refusée
    // d'emblée, soit il n'en reste rien qui ressemble à un identifiant : dans
    // les deux cas, aucune lecture valide n'en sort.
    assert.equal(r.results.some((x) => x.ok), false, payload);
    assert.ok(r.reason === 'charset' || r.results.length === 0, payload);
  }
});

test('entrée hostile — pollution de prototype : les tables sont des Map', () => {
  for (const payload of ['__proto__', 'CONSTRUCTOR', 'PROTOTYPE', '__PROTO__1234567890']) {
    const r = analyse(payload);
    assert.ok(Array.isArray(r.results));
  }
  // Les tables indexées par l'entrée (pays IBAN, pays TVA) ne rendent rien
  // qui vienne d'`Object.prototype`.
  assert.equal(checkVat('CONSTRUCTOR12').reason, 'vatCountry');
  const forged = checkIban(`__14${'0'.repeat(20)}`);
  assert.equal(forged.ok, false);
  assert.equal({}.polluted, undefined);
  assert.equal({}.re, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'bank'), false);
});

test('entrée hostile — un résultat n’expose jamais de clé attendue sur une forme refusée d’office', () => {
  // Une saisie hors alphabet ne doit produire aucun calcul, donc aucune fuite
  // d'information sur ce qu'« il aurait fallu » écrire.
  const r = analyse('12€34');
  assert.equal(r.results.length, 0);
  assert.equal(r.value.includes('€'), true);
});
