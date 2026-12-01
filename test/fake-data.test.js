/* Le générateur de données factices (ticket #44).

   Ce qui compte ici n'est pas le réalisme des noms, c'est que les sommes de
   contrôle tombent juste, que rien de produit ne désigne un tiers réel, et
   qu'une entrée hostile — options relues d'un stockage trafiqué, nom de table
   SQL bricolé, graine démesurée — soit refusée ou bornée plutôt que recopiée. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COLUMNS, DEFAULT_FIELDS, DEFAULT_TABLE, EMAIL_DOMAINS, FICTION_PHONES, FIELDS,
  MAX_RECORDS, MAX_SEED_LENGTH, TEST_CARDS,
  buildIban, cachedPools, clampCount, csvCell, eanCheckDigit, eanValid, emailLocalPart,
  generateRecords, ibanCheckDigits, ibanDigits, ibanValid, loadPools, luhnCheckDigit, luhnValid,
  makeBirthDate, makeEan13, makeIban, makePhone, makeRandom, makeSiren, makeSiret, mod97,
  normalizeLocale, normalizeOptions, ribKey, seededSource, serialize, sqlLiteral, toCsv, toJson,
  toRows, toSql,
} from '../public/js/lib/fakedata.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

const rnd = (seed = 'test') => makeRandom(seededSource(seed));

/* ---------------------------- Sommes de contrôle --------------------------- */

test('Luhn — vecteurs connus, clé calculée et relue', () => {
  assert.equal(luhnCheckDigit('7992739871'), '3');         // l'exemple de la norme
  assert.ok(luhnValid('79927398713'));
  assert.ok(!luhnValid('79927398710'));
  assert.ok(luhnValid('4111 1111 1111 1111'));             // espaces tolérés à la lecture
  assert.ok(!luhnValid(''));
  assert.ok(!luhnValid('abc'));
  assert.throws(() => luhnCheckDigit('12a'), TypeError);
});

test('les cartes de test publiées vérifient toutes Luhn, et aucune n’est fabriquée', () => {
  for (const card of TEST_CARDS) {
    assert.ok(/^[0-9]{15,16}$/.test(card.number), `${card.number} : longueur inattendue`);
    assert.ok(luhnValid(card.number), `${card.number} ne vérifie pas Luhn`);
    assert.ok(card.brand.length > 2);
  }
  // La table est figée : c'est ce qui garantit qu'aucun numéro n'est composé.
  assert.equal(new Set(TEST_CARDS.map((c) => c.number)).size, TEST_CARDS.length);
});

test('mod 97 et alphabet IBAN', () => {
  assert.equal(mod97('0'), 0);
  assert.equal(mod97('97'), 0);
  assert.equal(mod97('123456789012345678901234567890'), Number(123456789012345678901234567890n % 97n));
  assert.equal(ibanDigits('AB'), '1011');
  assert.throws(() => ibanDigits('A-B'), TypeError);
  assert.throws(() => mod97('12x'), TypeError);
});

test('IBAN — les exemples publiés de la norme sont reconnus', () => {
  assert.ok(ibanValid('GB82 WEST 1234 5698 7654 32'));
  assert.ok(ibanValid('FR1420041010050500013M02606'));
  assert.ok(ibanValid('DE89370400440532013000'));
  assert.ok(!ibanValid('GB82 WEST 1234 5698 7654 33'));    // un chiffre changé
  assert.ok(!ibanValid('FR14'));
  assert.ok(!ibanValid('nawak'));

  // Les clés recalculées sur ces mêmes exemples retombent sur celles publiées.
  assert.equal(ibanCheckDigits('GB', 'WEST12345698765432'), '82');
  assert.equal(ibanCheckDigits('DE', '370400440532013000'), '89');
  assert.equal(buildIban('DE', '370400440532013000'), 'DE89370400440532013000');
});

test('clé RIB française — le second contrôle, celui que le mod 97 ne voit pas', () => {
  // Vecteur repris de l'IBAN d'exemple FR14 2004 1010 0505 0001 3M02 606 :
  // banque 20041, guichet 01005, compte 0500013M026, clé 06.
  assert.equal(ribKey('20041', '01005', mod97Compte()), '06');
  assert.throws(() => ribKey('2004a', '01005', '12345678901'), TypeError);

  function mod97Compte() {
    // Le compte contient une lettre : la conversion RIB (A→1, B→2, …) est
    // faite ici, une fois, pour ne pas la refaire dans la bibliothèque —
    // les comptes qu'elle produit n'ont, eux, que des chiffres.
    const letters = { M: 4 };
    return '0500013M026'.replace(/[A-Z]/g, (c) => String(letters[c]));
  }
});

test('EAN — clé pondérée 1-3, vecteurs connus', () => {
  assert.equal(eanCheckDigit('400638133393'), '1');
  assert.ok(eanValid('4006381333931'));
  assert.ok(!eanValid('4006381333930'));
  assert.ok(eanValid('96385074'));                          // EAN-8
  assert.ok(!eanValid('12345'));
  assert.throws(() => eanCheckDigit('12x'), TypeError);
});

/* ------------------------------ Les tirages ------------------------------- */

test('les identifiants fabriqués portent des sommes de contrôle correctes', () => {
  const rand = rnd('identifiants');
  for (let i = 0; i < 200; i++) {
    const siren = makeSiren(rand);
    assert.match(siren, /^[0-9]{9}$/);
    assert.ok(luhnValid(siren), `SIREN ${siren}`);

    const siret = makeSiret(rand, siren);
    assert.match(siret, /^[0-9]{14}$/);
    assert.ok(siret.startsWith(siren));
    assert.ok(luhnValid(siret), `SIRET ${siret}`);

    const ean = makeEan13(rand);
    assert.match(ean, /^2[0-9]{12}$/, 'préfixe 2 : distribution restreinte');
    assert.ok(eanValid(ean), `EAN ${ean}`);

    const fr = makeIban(rand, 'fr');
    assert.match(fr, /^FR[0-9]{12}[0-9]{11}[0-9]{2}$/);
    assert.ok(ibanValid(fr), `IBAN ${fr}`);
    assert.ok(fr.slice(4, 6) === '99', 'code banque hors plages attribuées');
    assert.equal(ribKey(fr.slice(4, 9), fr.slice(9, 14), fr.slice(14, 25)), fr.slice(25, 27));

    const gb = makeIban(rand, 'en');
    assert.match(gb, /^GB[0-9]{2}TEST[0-9]{14}$/);
    assert.ok(ibanValid(gb), `IBAN ${gb}`);
  }
});

test('le tirage entier est uniforme et sans biais visible', () => {
  const rand = rnd('uniforme');
  const counts = new Array(6).fill(0);
  for (let i = 0; i < 60000; i++) counts[rand.int(6)]++;
  for (const c of counts) assert.ok(c > 9000 && c < 11000, `distribution suspecte : ${counts}`);
  assert.equal(rand.int(1), 0);
  assert.throws(() => rand.int(0), RangeError);
  assert.throws(() => rand.int(2.5), RangeError);
});

test('téléphones et adresses courriel restent dans les plages réservées', () => {
  const rand = rnd('coordonnées');
  for (let i = 0; i < 300; i++) {
    const fr = makePhone(rand, 'fr');
    assert.ok(FICTION_PHONES.fr.some((r) => fr.startsWith(r.prefix)), `téléphone hors fiction : ${fr}`);
    const en = makePhone(rand, 'en');
    assert.ok(FICTION_PHONES.en.some((r) => en.startsWith(r.prefix)), `téléphone hors fiction : ${en}`);
  }
  assert.deepEqual(EMAIL_DOMAINS, ['example.com', 'example.org', 'example.net']);
});

test('la partie locale d’une adresse est réduite à l’ASCII', () => {
  assert.equal(emailLocalPart('Amélie', 'Lévêque'), 'amelie.leveque');
  assert.equal(emailLocalPart('Jean-Éric', 'De la Tour'), 'jean-eric.de-la-tour');
  assert.equal(emailLocalPart('', ''), 'user');
  assert.equal(emailLocalPart('***', '***'), 'user');
  assert.equal(emailLocalPart('Zoé', ''), 'zoe');
});

test('la date de naissance est une date réelle, bornée en âge', () => {
  const today = new Date(Date.UTC(2026, 0, 15));
  const rand = rnd('naissance');
  for (let i = 0; i < 500; i++) {
    const iso = makeBirthDate(rand, { today });
    assert.match(iso, /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
    const [y, m, d] = iso.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    assert.equal(date.getUTCMonth() + 1, m, `${iso} : quantième hors du mois`);
    assert.equal(date.getUTCDate(), d);
    assert.ok(y >= 1946 && y <= 2008, `${iso} : hors des bornes d'âge`);
  }
  // Février d'une année bissextile reste possible, et jamais le 30.
  const feb = makeBirthDate(makeRandom(() => 0), { today: new Date(Date.UTC(2026, 0, 1)) });
  assert.equal(feb, '2008-01-01');
});

/* ------------------------- Le jeu de données produit ----------------------- */

test('les jeux de mots se chargent à la demande, et une langue inconnue retombe sur le défaut', async () => {
  assert.equal(normalizeLocale('fr'), 'fr');
  assert.equal(normalizeLocale('en'), 'en');
  assert.equal(normalizeLocale('../../etc/passwd'), 'fr');
  assert.equal(normalizeLocale(null), 'fr');

  const fr = await loadPools('fr');
  assert.ok(fr.givenNames.length > 100 && fr.surnames.length > 100);
  assert.equal(fr.country, 'France');
  assert.equal(cachedPools('fr'), fr, 'le second appel ne recharge pas');

  const en = await loadPools('en');
  assert.equal(en.country, 'United Kingdom');
  assert.equal(en.streetOrder, 'suffix');
  for (const pools of [fr, en]) {
    for (const place of pools.places) {
      assert.ok(place.city && place.postalCode, 'une commune sans code postal');
    }
  }
  // Une langue inconnue ne tente aucun import exotique : elle sert le défaut.
  assert.equal(await loadPools('zz'), fr);
});

test('un jeu complet : tous les champs, toutes les sommes de contrôle', async () => {
  const pools = await loadPools('fr');
  const { records, fields } = generateRecords({ count: 40, locale: 'fr', fields: FIELDS }, pools);
  assert.equal(records.length, 40);
  assert.deepEqual(fields, FIELDS);

  for (const r of records) {
    assert.deepEqual(Object.keys(r), FIELDS, 'ordre des champs figé');
    assert.ok(pools.givenNames.includes(r.firstName));
    assert.ok(pools.surnames.includes(r.lastName));
    assert.ok(EMAIL_DOMAINS.includes(r.email.split('@')[1]), r.email);
    assert.ok(FICTION_PHONES.fr.some((p) => r.phone.startsWith(p.prefix)), r.phone);
    assert.match(r.postalCode, /^[0-9]{5}$/);
    assert.equal(r.country, 'France');
    assert.match(r.street, /^[0-9]{1,3} /);
    assert.ok(ibanValid(r.iban));
    assert.ok(luhnValid(r.siren) && luhnValid(r.siret));
    assert.ok(eanValid(r.ean13));
    assert.ok(TEST_CARDS.some((c) => c.number === r.cardNumber && c.brand === r.cardBrand));
  }

  // Deux homonymes ne partagent pas la même adresse courriel.
  const many = generateRecords({ count: 300, locale: 'fr', fields: ['firstName', 'lastName', 'email'] }, pools);
  assert.equal(new Set(many.records.map((r) => r.email)).size, 300);
});

test('la graine rejoue le jeu à l’identique, et le dit', async () => {
  const pools = await loadPools('en');
  const opts = { count: 25, locale: 'en', fields: FIELDS, seed: 'ticket-44', today: new Date(Date.UTC(2026, 5, 1)) };

  const a = generateRecords(opts, pools);
  const b = generateRecords(opts, pools);
  assert.deepEqual(a.records, b.records);
  assert.ok(a.seeded, 'le mode graine doit être signalé');

  const other = generateRecords({ ...opts, seed: 'ticket-45' }, pools);
  assert.notDeepEqual(other.records, a.records);

  // Sans graine, c'est crypto.getRandomValues : deux jeux ne coïncident pas.
  const c1 = generateRecords({ ...opts, seed: '' }, pools);
  const c2 = generateRecords({ ...opts, seed: '' }, pools);
  assert.equal(c1.seeded, false);
  assert.notDeepEqual(c1.records, c2.records);

  // Une graine qui ne tient qu'à un espace n'est pas une graine.
  assert.equal(generateRecords({ ...opts, seed: '   ' }, pools).seeded, false);
});

/* ------------------------------ Les sorties ------------------------------- */

const sample = [
  { firstName: "O'Brien", lastName: '=1+1', email: 'a@example.com' },
  { firstName: 'Ligne\navec saut', lastName: 'guillemet "', email: 'b@example.org' },
];
const sampleFields = ['firstName', 'lastName', 'email'];

test('CSV — citation RFC 4180 et cellule qu’un tableur ne prendra pas pour une formule', () => {
  assert.equal(csvCell('simple'), 'simple');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('a;b', ';'), '"a;b"');
  assert.equal(csvCell('dit "bonjour"'), '"dit ""bonjour"""');
  assert.equal(csvCell('=1+1'), "'=1+1");
  assert.equal(csvCell('+33'), "'+33");
  assert.equal(csvCell('-2'), "'-2");
  assert.equal(csvCell('@here'), "'@here");
  assert.equal(csvCell(null), '');

  const csv = toCsv(sample, sampleFields);
  const lines = csv.split('\n');
  assert.equal(lines[0], 'first_name,last_name,email');
  assert.ok(lines[1].startsWith("O'Brien,'=1+1"));
  assert.ok(csv.includes('"Ligne\navec saut"'));
});

test('SQL — apostrophes doublées, contrôles retirés, nom de table validé', () => {
  assert.equal(sqlLiteral("O'Brien"), "'O''Brien'");
  assert.equal(sqlLiteral("'); DROP TABLE people; --"), "'''); DROP TABLE people; --'");
  assert.equal(sqlLiteral('a bc'), "'abc'");
  assert.equal(sqlLiteral(undefined), "''");

  const sql = toSql(sample, sampleFields, { table: 'clients' });
  assert.ok(sql.startsWith('INSERT INTO clients (first_name, last_name, email) VALUES\n'));
  assert.ok(sql.endsWith(';'));
  assert.equal(sql.split('\n').length, 3);

  for (const bad of ['people; DROP TABLE x', '1table', 'ta ble', "p'", '', 'a'.repeat(65), '__proto__ ']) {
    assert.throws(() => toSql(sample, sampleFields, { table: bad }), /table/i, `nom accepté à tort : ${bad}`);
  }
  assert.throws(() => toSql(sample, [], {}), /champ|field/i);
  assert.equal(toSql([], sampleFields, {}), '');
});

test('JSON, tableau et aiguillage de format', () => {
  const parsed = JSON.parse(toJson(sample));
  assert.deepEqual(parsed, sample);

  const { columns, rows } = toRows(sample, [...sampleFields, 'nawak']);
  assert.deepEqual(columns, sampleFields);
  assert.equal(rows[0][0], "O'Brien");

  assert.equal(serialize('json', sample, sampleFields), toJson(sample));
  assert.equal(serialize('csv', sample, sampleFields), toCsv(sample, sampleFields));
  assert.equal(serialize('sql', sample, sampleFields, { table: 'people' }), toSql(sample, sampleFields, { table: 'people' }));
  assert.equal(serialize('inconnu', sample, sampleFields), toCsv(sample, sampleFields));
});

/* ----------------------------- Entrée hostile ------------------------------ */

test('options hostiles — bornées, filtrées, jamais recopiées telles quelles', () => {
  assert.equal(clampCount('abc'), 10);
  assert.equal(clampCount(0), 1);
  assert.equal(clampCount(-5), 1);
  assert.equal(clampCount(1e9), MAX_RECORDS);
  assert.equal(clampCount(12.9), 12);
  assert.equal(clampCount(Infinity), MAX_RECORDS);
  assert.equal(clampCount(NaN), 10);

  const o = normalizeOptions({
    count: '999999',
    locale: '../fakedata/../../secret',
    fields: ['__proto__', 'constructor', 'nawak', 'iban', 'firstName'],
    seed: 'x'.repeat(500),
    table: 'people; DROP TABLE users',
  });
  assert.equal(o.count, MAX_RECORDS);
  assert.equal(o.locale, 'fr');
  assert.deepEqual(o.fields, ['firstName', 'iban'], 'ordre du catalogue, champs inconnus écartés');
  assert.equal(o.seed.length, MAX_SEED_LENGTH);
  assert.equal(o.table, DEFAULT_TABLE, 'un nom de table refusé retombe sur le défaut');

  // Rien de tout cela n'a touché Object.prototype.
  assert.equal({}.iban, undefined);
  assert.equal(Object.prototype.polluted, undefined);

  // Une liste de champs vide, absente ou d'un autre type : le jeu par défaut.
  assert.deepEqual(normalizeOptions({ fields: [] }).fields, DEFAULT_FIELDS);
  assert.deepEqual(normalizeOptions({ fields: 'iban' }).fields, DEFAULT_FIELDS);
  assert.deepEqual(normalizeOptions({ fields: ['__proto__'] }).fields, DEFAULT_FIELDS);
  assert.deepEqual(normalizeOptions().fields, DEFAULT_FIELDS);
  assert.deepEqual(normalizeOptions(null).fields, DEFAULT_FIELDS);
  assert.deepEqual(normalizeOptions('nawak').fields, DEFAULT_FIELDS);
});

test('un jeu produit depuis des options hostiles reste propre', async () => {
  const pools = await loadPools('fr');
  const hostile = JSON.parse('{"count":"5","locale":"fr","fields":["__proto__","iban","email"],"__proto__":{"polluted":true},"seed":"h"}');
  const { records, fields } = generateRecords(hostile, pools);
  assert.deepEqual(fields, ['email', 'iban']);
  assert.equal(records.length, 5);
  for (const r of records) {
    assert.deepEqual(Object.keys(r), ['email', 'iban']);
    assert.ok(ibanValid(r.iban));
  }
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);

  // Un jeu de mots absent est refusé proprement, sans planter.
  assert.throws(() => generateRecords({ count: 1 }, null), /\S/);
  assert.throws(() => generateRecords({ count: 1 }, { givenNames: [] }), /\S/);
});

test('le volume maximal reste tenable, et les colonnes restent alignées', async () => {
  const pools = await loadPools('fr');
  const { records, fields } = generateRecords({ count: MAX_RECORDS, locale: 'fr', fields: FIELDS, seed: 'volume' }, pools);
  assert.equal(records.length, MAX_RECORDS);
  const csv = toCsv(records, fields);
  const lines = csv.split('\n');
  assert.equal(lines.length, MAX_RECORDS + 1);
  for (const line of lines) {
    // Aucune valeur produite ne contient de virgule ni de guillemet : le
    // découpage naïf d'un lecteur de CSV retombe donc sur le bon compte.
    assert.equal(line.split(',').length, fields.length, line);
  }
});

/* --------------------------- Inscription au catalogue ---------------------- */

test('l’outil est inscrit au catalogue et traduit des deux côtés', () => {
  const tool = byId('fake-data');
  assert.ok(tool, 'absent du registre');
  assert.equal(tool.category, 'generators');
  assert.equal(TOOLS.filter((x) => x.id === 'fake-data').length, 1);

  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.fake-data.${suffix}`], `tool.fake-data.${suffix} manquant en anglais`);
    assert.ok(FR[`tool.fake-data.${suffix}`], `tool.fake-data.${suffix} manquant en français`);
  }
  for (const f of FIELDS) {
    assert.ok(EN[`fd.field.${f}`] && FR[`fd.field.${f}`], `fd.field.${f}`);
    assert.ok(COLUMNS[f], `colonne SQL de ${f}`);
  }
  for (const key of ['fd.note', 'fd.seedWarn', 'fd.err.table', 'fd.err.pools', 'fd.err.noField']) {
    assert.ok(EN[key] && FR[key], key);
  }
  // L'avertissement sur la graine dit ce qu'il doit dire, dans les deux langues.
  assert.match(FR['fd.seedWarn'], /non cryptographique/);
  assert.match(EN['fd.seedWarn'], /non-cryptographic/);
});
