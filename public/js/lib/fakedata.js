/**
 * Générateur de données factices valides.
 *
 * L'objet : peupler une base de test avec des enregistrements crédibles et
 * formellement corrects — sommes de contrôle qui tombent juste — sans jamais
 * désigner une personne, une entreprise, un compte ou une carte réels.
 *
 * Trois règles tiennent tout le module, et elles priment sur le réalisme :
 *
 *   1. **Les cartes ne sont pas fabriquées.** Elles sont tirées d'une table
 *      figée de numéros de test publiés par les réseaux et les prestataires
 *      de paiement. L'outil ne doit pas devenir un générateur de numéros
 *      plausibles : on ne complète donc jamais un BIN au hasard.
 *   2. **Les adresses courriel et les téléphones sortent de plages
 *      réservées** — domaines de documentation de la RFC 2606, numéros
 *      réservés à la fiction par l'ARCEP en France et par l'Ofcom au
 *      Royaume-Uni. Un jeu de test ne fait sonner le téléphone de personne.
 *   3. **L'aléa par défaut est cryptographique** (`crypto.getRandomValues`).
 *      Le mode « graine » utilise un PRNG explicitement non cryptographique
 *      (sfc32) : il sert à rejouer un jeu de données, jamais à produire un
 *      secret, et l'interface le dit.
 *
 * Tout est pur et hors du DOM (`test/fake-data.test.js`) ; les listes de mots
 * vivent dans `fakedata/<langue>.js`, chargées à la demande comme les
 * dictionnaires BIP-0039.
 */

import { t } from '../i18n.js';

/* ------------------------------- Les bornes ------------------------------- */

/** Au-delà, ce n'est plus un jeu de test collé dans un éditeur. */
export const MAX_RECORDS = 1000;
export const DEFAULT_COUNT = 10;

/** Une graine est un aide-mémoire, pas une entrée à traiter : on la borne. */
export const MAX_SEED_LENGTH = 64;

/** Un nom de table SQL, et rien d'autre : jamais de fragment recopié tel quel. */
export const SQL_IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const DEFAULT_TABLE = 'people';

/* ------------------------------- Les champs ------------------------------- */

/** L'ordre est celui des colonnes produites, en JSON comme en CSV et en SQL. */
export const FIELDS = [
  'firstName', 'lastName', 'email', 'phone',
  'street', 'postalCode', 'city', 'country', 'birthDate',
  'iban', 'siren', 'siret', 'ean13', 'cardBrand', 'cardNumber',
];

/** Colonne SQL / en-tête CSV de chaque champ : figé, jamais dérivé de l'entrée. */
export const COLUMNS = {
  firstName: 'first_name',
  lastName: 'last_name',
  email: 'email',
  phone: 'phone',
  street: 'street',
  postalCode: 'postal_code',
  city: 'city',
  country: 'country',
  birthDate: 'birth_date',
  iban: 'iban',
  siren: 'siren',
  siret: 'siret',
  ean13: 'ean13',
  cardBrand: 'card_brand',
  cardNumber: 'card_number',
};

/** Les champs cochés par défaut : une fiche de personne, sans les identifiants. */
export const DEFAULT_FIELDS = ['firstName', 'lastName', 'email', 'phone', 'street', 'postalCode', 'city', 'birthDate'];

export const LOCALES = [
  { id: 'fr', label: 'Français (France)' },
  { id: 'en', label: 'English (United Kingdom)' },
];
export const DEFAULT_LOCALE = 'fr';

/** Une langue connue, ou celle par défaut : jamais un chemin d'import arbitraire. */
export const normalizeLocale = (id) => (LOCALES.some((l) => l.id === id) ? id : DEFAULT_LOCALE);

const poolCache = new Map();

/** Charge (une seule fois) les listes de mots d'une langue. */
export async function loadPools(locale) {
  const id = normalizeLocale(locale);
  if (!poolCache.has(id)) {
    const mod = await import(`./fakedata/${id}.js`);
    poolCache.set(id, mod.default);
  }
  return poolCache.get(id);
}

/** Les listes déjà chargées, ou `null`. Utile hors d'un `await`. */
export const cachedPools = (locale) => poolCache.get(normalizeLocale(locale)) || null;

/* --------------------------------- L'aléa --------------------------------- */

/** Source cryptographique : le défaut, et le seul mode sans avertissement. */
export function cryptoSource() {
  const buf = new Uint32Array(1);
  return () => { crypto.getRandomValues(buf); return buf[0]; };
}

/**
 * Empreinte 128 bits d'une graine textuelle (cyrb128). Ce n'est pas une
 * fonction de hachage cryptographique : elle n'a qu'à disperser quatre mots
 * d'état à partir d'une chaîne courte.
 */
export function seedState(seed) {
  const text = String(seed ?? '').slice(0, MAX_SEED_LENGTH);
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  return [
    (Math.imul(h3 ^ (h1 >>> 18), 597399067) >>> 0) || 1,
    (Math.imul(h4 ^ (h2 >>> 22), 2869860233) >>> 0) || 2,
    (Math.imul(h1 ^ (h3 >>> 17), 951274213) >>> 0) || 3,
    (Math.imul(h2 ^ (h4 >>> 19), 2716044179) >>> 0) || 4,
  ];
}

/**
 * Générateur pseudo-aléatoire sfc32, **non cryptographique**, déterministe
 * pour une graine donnée. Il n'existe que pour rejouer un jeu de données ;
 * aucun octet qu'il produit ne doit servir de secret.
 */
export function seededSource(seed) {
  let [a, b, c, d] = seedState(seed);
  return () => {
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
    let tt = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    tt = (tt + d) | 0;
    c = (c + tt) | 0;
    return tt >>> 0;
  };
}

/**
 * Les tirages dérivés d'une source de mots de 32 bits.
 * `int` élimine le biais modulo par rejet, dans les deux modes : le jeu rejoué
 * est donc exactement celui qu'on rejouerait avec l'autre source.
 */
export function makeRandom(source) {
  const int = (n) => {
    if (!Number.isInteger(n) || n < 1) throw new RangeError('int(n) attend un entier positif');
    if (n === 1) return 0;
    const max = Math.floor(0x100000000 / n) * n;
    let v;
    do { v = source(); } while (v >= max);
    return v % n;
  };
  const pick = (list) => list[int(list.length)];
  const digits = (n) => Array.from({ length: n }, () => String(int(10))).join('');
  return { int, pick, digits, between: (lo, hi) => lo + int(hi - lo + 1) };
}

/* --------------------------- Sommes de contrôle --------------------------- */

const isDigits = (s) => typeof s === 'string' && /^[0-9]+$/.test(s);

/** Chiffre de contrôle de Luhn du corps donné (le corps n'inclut pas la clé). */
export function luhnCheckDigit(body) {
  if (!isDigits(body)) throw new TypeError('luhn : chiffres attendus');
  let sum = 0;
  let double = true;                       // le rang qui précède la clé est doublé
  for (let i = body.length - 1; i >= 0; i--) {
    let d = body.charCodeAt(i) - 48;
    if (double) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    double = !double;
  }
  return String((10 - (sum % 10)) % 10);
}

/** Un numéro complet (corps + clé) vérifie-t-il Luhn ? */
export function luhnValid(number) {
  const s = String(number).replace(/[ -]/g, '');
  if (!isDigits(s) || s.length < 2) return false;
  return luhnCheckDigit(s.slice(0, -1)) === s.slice(-1);
}

/** Reste modulo 97 d'un nombre écrit en chiffres, lu par morceaux (pas de BigInt). */
export function mod97(digits) {
  if (!isDigits(digits)) throw new TypeError('mod97 : chiffres attendus');
  let rest = 0;
  for (let i = 0; i < digits.length; i++) rest = (rest * 10 + (digits.charCodeAt(i) - 48)) % 97;
  return rest;
}

/** Lettres → chiffres de la norme IBAN : A = 10, …, Z = 35. */
export function ibanDigits(text) {
  let out = '';
  for (const ch of String(text).toUpperCase()) {
    if (ch >= '0' && ch <= '9') out += ch;
    else if (ch >= 'A' && ch <= 'Z') out += String(ch.charCodeAt(0) - 55);
    else throw new TypeError('IBAN : caractère hors alphabet');
  }
  return out;
}

/** Les deux chiffres de contrôle d'un IBAN (ISO 13616, mod 97-10). */
export function ibanCheckDigits(country, bban) {
  const rest = mod97(ibanDigits(`${bban}${country}00`));
  return String(98 - rest).padStart(2, '0');
}

export function buildIban(country, bban) {
  return `${country}${ibanCheckDigits(country, bban)}${bban}`;
}

/** Un IBAN complet est-il valide ? (contrôle mod 97 uniquement) */
export function ibanValid(iban) {
  const s = String(iban).replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}$/.test(s)) return false;
  return mod97(ibanDigits(s.slice(4) + s.slice(0, 4))) === 1;
}

/** IBAN par tranches de quatre, comme sur un relevé. */
export const formatIban = (iban) => String(iban).replace(/(.{4})(?=.)/g, '$1 ');

/**
 * Clé RIB française : 97 − (banque × 89 + guichet × 15 + compte × 3) mod 97.
 * Un IBAN français valide au sens du mod 97 mais dont la clé RIB est fausse
 * est refusé par les banques : les deux contrôles doivent tomber juste.
 */
export function ribKey(bank, branch, account) {
  if (!isDigits(bank) || !isDigits(branch) || !isDigits(account)) throw new TypeError('RIB : chiffres attendus');
  const rest = (mod97(bank) * 89 + mod97(branch) * 15 + mod97(account) * 3) % 97;
  return String(97 - rest).padStart(2, '0');
}

/** Clé EAN / GTIN : somme pondérée 1-3 modulo 10. */
export function eanCheckDigit(body) {
  if (!isDigits(body)) throw new TypeError('EAN : chiffres attendus');
  let sum = 0;
  // Le poids 3 s'applique au rang immédiatement à gauche de la clé, puis alterne.
  for (let i = body.length - 1, w = 3; i >= 0; i--, w = w === 3 ? 1 : 3) {
    sum += (body.charCodeAt(i) - 48) * w;
  }
  return String((10 - (sum % 10)) % 10);
}

export function eanValid(code) {
  const s = String(code).replace(/[ -]/g, '');
  if (!isDigits(s) || (s.length !== 8 && s.length !== 13)) return false;
  return eanCheckDigit(s.slice(0, -1)) === s.slice(-1);
}

/* ------------------------- Identifiants fabriqués ------------------------- */

/** SIREN : neuf chiffres dont le dernier est la clé de Luhn. */
export function makeSiren(rand) {
  const body = rand.digits(8);
  return body + luhnCheckDigit(body);
}

/**
 * SIRET : le SIREN, puis un NIC de cinq chiffres dont le dernier est choisi
 * pour que les quatorze chiffres vérifient Luhn à leur tour.
 */
export function makeSiret(rand, siren) {
  const body = siren + rand.digits(4);
  return body + luhnCheckDigit(body);
}

/**
 * EAN-13 dans le préfixe GS1 « 2 », réservé à la distribution restreinte
 * (usage interne d'un magasin) : le code est formellement valide et ne peut
 * pas correspondre au produit d'une entreprise enregistrée.
 */
export function makeEan13(rand) {
  const body = `2${rand.digits(11)}`;
  return body + eanCheckDigit(body);
}

/**
 * IBAN de test : structure et clés réelles, établissement fictif.
 * Le code banque français est pris dans la plage 99xxx, qui n'est attribuée à
 * aucun établissement ; côté britannique, le code banque est `TEST`.
 */
export function makeIban(rand, locale) {
  if (normalizeLocale(locale) === 'en') {
    const bban = `TEST${rand.digits(6)}${rand.digits(8)}`;      // banque + sort code + compte
    return buildIban('GB', bban);
  }
  const bank = `99${rand.digits(3)}`;
  const branch = rand.digits(5);
  const account = rand.digits(11);
  return buildIban('FR', `${bank}${branch}${account}${ribKey(bank, branch, account)}`);
}

/**
 * Numéros de carte de test publiés — repris tels quels, jamais recomposés.
 * Ils sont documentés publiquement par les réseaux et les prestataires de
 * paiement pour l'intégration ; ils ne correspondent à aucun compte.
 * Un tirage peut donc répéter un numéro sur un gros jeu : c'est voulu.
 */
export const TEST_CARDS = [
  { brand: 'Visa', number: '4111111111111111' },
  { brand: 'Visa', number: '4242424242424242' },
  { brand: 'Visa', number: '4012888888881881' },
  { brand: 'Visa debit', number: '4000056655665556' },
  { brand: 'Mastercard', number: '5555555555554444' },
  { brand: 'Mastercard', number: '5105105105105100' },
  { brand: 'Mastercard 2-series', number: '2223003122003222' },
  { brand: 'American Express', number: '378282246310005' },
  { brand: 'American Express', number: '371449635398431' },
  { brand: 'Discover', number: '6011111111111117' },
  { brand: 'Discover', number: '6011000990139424' },
  { brand: 'JCB', number: '3566002020360505' },
  { brand: 'Diners Club', number: '3056930009020004' },
  { brand: 'UnionPay', number: '6200000000000005' },
];

export const pickTestCard = (rand) => rand.pick(TEST_CARDS);

/* ----------------------------- Coordonnées ------------------------------- */

/**
 * Téléphone tiré dans une plage réservée à la fiction :
 *  - France : plages ouvertes par l'ARCEP pour les œuvres de fiction ;
 *  - Royaume-Uni : plages « drama » de l'Ofcom.
 * Aucun de ces numéros n'est attribuable à un abonné.
 */
export const FICTION_PHONES = {
  fr: [
    { prefix: '0199 00 ', tail: 4 }, { prefix: '0261 91 ', tail: 4 },
    { prefix: '0353 01 ', tail: 4 }, { prefix: '0465 71 ', tail: 4 },
    { prefix: '0536 49 ', tail: 4 }, { prefix: '0639 98 ', tail: 4 },
    { prefix: '0700 99 ', tail: 4 },
  ],
  en: [
    { prefix: '020 7946 0', tail: 3 }, { prefix: '0113 496 0', tail: 3 },
    { prefix: '0117 496 0', tail: 3 }, { prefix: '0118 496 0', tail: 3 },
    { prefix: '01632 960', tail: 3 }, { prefix: '07700 900', tail: 3 },
  ],
};

export function makePhone(rand, locale) {
  const range = rand.pick(FICTION_PHONES[normalizeLocale(locale)]);
  return `${range.prefix}${rand.digits(range.tail)}`;
}

/** Domaines réservés à la documentation par la RFC 2606 : aucun tiers désigné. */
export const EMAIL_DOMAINS = ['example.com', 'example.org', 'example.net'];

/** Un nom réduit à ce qu'une adresse accepte : ASCII, minuscules, sans accent. */
export function emailLocalPart(first, last) {
  const strip = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const a = strip(first);
  const b = strip(last);
  return (a && b) ? `${a}.${b}` : (a || b || 'user');
}

/** Date ISO d'un anniversaire tiré entre `minAge` et `maxAge` ans. */
export function makeBirthDate(rand, { minAge = 18, maxAge = 80, today = new Date() } = {}) {
  const year = today.getUTCFullYear() - rand.between(minAge, maxAge);
  const month = rand.between(1, 12);
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = rand.between(1, days);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/* ------------------------------ Les options ------------------------------ */

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function clampCount(value) {
  const n = Number(value);
  if (Number.isNaN(n)) return DEFAULT_COUNT;                 // « abc » : le défaut
  if (!Number.isFinite(n)) return n > 0 ? MAX_RECORDS : 1;   // ±Infinity : les bornes
  return Math.min(MAX_RECORDS, Math.max(1, Math.floor(n)));
}

/**
 * Options relues avec méfiance : ce qui vient du stockage ou d'un lien peut
 * être n'importe quoi. Les champs inconnus (`__proto__` compris) disparaissent,
 * le compte est borné, la graine tronquée, et l'ordre des champs est celui de
 * `FIELDS`, jamais celui de l'entrée.
 */
export function normalizeOptions(options = {}) {
  const raw = (options && typeof options === 'object') ? options : {};
  const asked = Array.isArray(raw.fields) ? raw.fields.filter((f) => typeof f === 'string' && !UNSAFE_KEYS.has(f)) : null;
  const wanted = new Set(asked && asked.length ? asked : DEFAULT_FIELDS);
  const fields = FIELDS.filter((f) => wanted.has(f));
  const seedText = raw.seed === undefined || raw.seed === null ? '' : String(raw.seed).slice(0, MAX_SEED_LENGTH);
  return {
    count: clampCount(raw.count),
    locale: normalizeLocale(raw.locale),
    fields: fields.length ? fields : [...DEFAULT_FIELDS],
    seed: seedText.trim(),
    table: SQL_IDENT.test(String(raw.table ?? '')) ? String(raw.table) : DEFAULT_TABLE,
  };
}

/* ---------------------------- La fabrication ----------------------------- */

/**
 * `count` enregistrements. `pools` vient de `loadPools()`.
 * Une graine non vide bascule sur le PRNG non cryptographique : le jeu est
 * alors rejouable à l'identique, ce que `seeded` signale à l'appelant pour
 * qu'il l'affiche.
 */
export function generateRecords(options, pools) {
  const opt = normalizeOptions(options);
  if (!pools || !Array.isArray(pools.givenNames) || !pools.givenNames.length) {
    throw new Error(t('fd.err.pools'));
  }
  const seeded = opt.seed !== '';
  const rand = makeRandom(seeded ? seededSource(opt.seed) : cryptoSource());
  const today = options?.today instanceof Date ? options.today : new Date();

  const seen = new Map();
  const records = [];
  for (let i = 0; i < opt.count; i++) {
    const firstName = rand.pick(pools.givenNames);
    const lastName = rand.pick(pools.surnames);
    const place = rand.pick(pools.places);
    const siren = makeSiren(rand);
    const card = pickTestCard(rand);

    // Deux homonymes ne partagent pas une adresse : le doublon prend un rang.
    const local = emailLocalPart(firstName, lastName);
    const nth = (seen.get(local) || 0) + 1;
    seen.set(local, nth);

    const full = {
      firstName,
      lastName,
      email: `${local}${nth > 1 ? nth : ''}@${rand.pick(EMAIL_DOMAINS)}`,
      phone: makePhone(rand, opt.locale),
      street: streetLine(rand, pools),
      postalCode: place.postalCode,
      city: place.city,
      country: pools.country,
      birthDate: makeBirthDate(rand, { today }),
      iban: makeIban(rand, opt.locale),
      siren,
      siret: makeSiret(rand, siren),
      ean13: makeEan13(rand),
      cardBrand: card.brand,
      cardNumber: card.number,
    };

    const record = {};
    for (const f of opt.fields) record[f] = full[f];
    records.push(record);
  }
  return { records, fields: opt.fields, seeded, options: opt };
}

/**
 * Une ligne d'adresse : numéro, puis la forme du pays.
 * En français, le type de voie précède le nom (« 12 rue des Lilas ») ; en
 * anglais, il le suit (« 12 Ash Lane »).
 */
export function streetLine(rand, pools) {
  const n = rand.between(1, 199);
  const type = rand.pick(pools.streetTypes);
  const name = rand.pick(pools.streetNames);
  return pools.streetOrder === 'suffix' ? `${n} ${name} ${type}` : `${n} ${type} ${name}`;
}

/* ----------------------------- Les sorties ------------------------------- */

export const toJson = (records) => JSON.stringify(records, null, 2);

/**
 * Une valeur CSV. Deux précautions distinctes :
 *  - la citation RFC 4180 (guillemet doublé) pour rester lisible ;
 *  - le préfixe apostrophe devant `= + - @` et les tabulations, pour qu'un
 *    tableur n'interprète pas une cellule comme une formule.
 */
export function csvCell(value, delimiter = ',') {
  let s = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return (s.includes('"') || s.includes('\n') || s.includes('\r') || s.includes(delimiter))
    ? `"${s.replace(/"/g, '""')}"`
    : s;
}

export function toCsv(records, fields, { delimiter = ',' } = {}) {
  const cols = fields.filter((f) => Object.hasOwn(COLUMNS, f));
  const head = cols.map((f) => csvCell(COLUMNS[f], delimiter)).join(delimiter);
  const rows = records.map((r) => cols.map((f) => csvCell(r[f], delimiter)).join(delimiter));
  return [head, ...rows].join('\n');
}

/** Littéral SQL : apostrophe doublée, et aucun caractère de contrôle laissé passer. */
export function sqlLiteral(value) {
  const s = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '');
  return `'${s.replace(/'/g, "''")}'`;
}

/**
 * Un `INSERT` multi-lignes. Le nom de table est validé contre `SQL_IDENT` :
 * un nom refusé lève, plutôt que de laisser un fragment arbitraire entrer
 * dans la requête produite.
 */
export function toSql(records, fields, { table = DEFAULT_TABLE } = {}) {
  if (!SQL_IDENT.test(String(table))) throw new Error(t('fd.err.table'));
  const cols = fields.filter((f) => Object.hasOwn(COLUMNS, f));
  if (!cols.length) throw new Error(t('fd.err.noField'));
  if (!records.length) return '';
  const head = `INSERT INTO ${table} (${cols.map((f) => COLUMNS[f]).join(', ')}) VALUES`;
  const rows = records.map((r) => `  (${cols.map((f) => sqlLiteral(r[f])).join(', ')})`);
  return `${head}\n${rows.join(',\n')};`;
}

/** Le tableau, en lignes de chaînes : le rendu DOM reste à l'appelant. */
export function toRows(records, fields) {
  const cols = fields.filter((f) => Object.hasOwn(COLUMNS, f));
  return { columns: cols, rows: records.map((r) => cols.map((f) => String(r[f] ?? ''))) };
}

export const FORMATS = ['table', 'json', 'csv', 'sql'];

export function serialize(format, records, fields, opts = {}) {
  if (format === 'json') return toJson(records);
  if (format === 'sql') return toSql(records, fields, opts);
  return toCsv(records, fields, opts);
}
