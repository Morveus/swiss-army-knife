/* Validateurs d'identifiants normalisés : IBAN, Luhn et cartes, codes-barres
   et ISBN, SIREN/SIRET/TVA, NIR.

   Ce que fait ce module : recalculer une somme de contrôle et dire si elle
   tombe juste. Ce qu'il ne fait pas, et ne fera jamais : dire qu'un
   identifiant existe. Un IBAN de forme valide peut ne désigner aucun compte,
   un SIREN de forme valide aucune entreprise. Le vocabulaire des résultats
   (`ok`) porte donc sur la *forme*, jamais sur la réalité.

   Tout est pur et tourne hors navigateur : pas de DOM, pas de stockage, pas
   de réseau. L'entrée est réputée hostile, donc elle est bornée en taille,
   parcourue par des boucles à compteur (aucune récursion), et les tables
   indexées par une chaîne venue de l'utilisateur sont des `Map` — rien ne
   peut atteindre `Object.prototype` par `__proto__` ou `constructor`. */

import { checkDigitMod10 } from './barcode.js';

/** Plus longue entrée acceptée. Un identifiant normalisé tient très en deçà ;
    au-delà, ce n'en est pas un et la lecture s'arrête. */
export const MAX_INPUT = 512;

/** Séparateurs qu'on retire avant toute analyse (espaces, ponctuation d'usage). */
const SEPARATORS = /[\s.\-–—_/\\,;:'’"()[\]]/g;

/**
 * Forme normalisée d'une saisie : bornée, en majuscules, sans séparateurs.
 * Rend `{ value, truncated, junk }` — `junk` vaut vrai s'il reste autre chose
 * que des lettres et des chiffres, ce qui suffit à refuser proprement.
 */
export function normalize(raw) {
  const text = String(raw ?? '');
  const truncated = text.length > MAX_INPUT;
  const value = text.slice(0, MAX_INPUT).toUpperCase().replace(SEPARATORS, '');
  return { value, truncated, junk: /[^A-Z0-9]/.test(value) };
}

const isDigits = (s) => s.length > 0 && /^[0-9]+$/.test(s);
const digit = (s, i) => s.charCodeAt(i) - 48;

/** Groupe une chaîne par tranches, pour l'affichage seulement. */
export const group = (s, size = 4) => {
  const out = [];
  for (let i = 0; i < s.length; i += size) out.push(s.slice(i, i + size));
  return out.join(' ');
};

/* ============================== Modulo 97 ============================== */

/**
 * Reste modulo 97 d'un entier écrit en chiffres, calculé chiffre par chiffre :
 * aucun grand entier, aucun débordement, coût linéaire borné.
 * Rend `null` si la chaîne n'est pas faite que de chiffres.
 */
export function mod97(digits) {
  let rem = 0;
  for (let i = 0; i < digits.length; i += 1) {
    const d = digit(digits, i);
    if (d < 0 || d > 9) return null;
    rem = (rem * 10 + d) % 97;
  }
  return rem;
}

/* ================================ IBAN ================================ */

/* Longueur totale de l'IBAN par pays (ISO 13616, registre SWIFT). Un pays
   absent de la table reste vérifiable par le modulo 97 : seule la longueur
   attendue manque, et c'est dit comme tel. */
const IBAN_LENGTH = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BI: 27,
  BR: 29, BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DJ: 27, DK: 18, DO: 28,
  EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18,
  GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30,
  KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, LY: 25, MC: 27,
  MD: 24, ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15, PK: 24, PL: 28,
  PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, RU: 33, SA: 24, SC: 31, SD: 18, SE: 24,
  SI: 19, SK: 24, SM: 27, SO: 23, ST: 25, SV: 28, TL: 23, TN: 24, TR: 26, UA: 29,
  VA: 22, VG: 24, XK: 20,
};
const IBAN_LEN = new Map(Object.entries(IBAN_LENGTH));

/* Découpe du BBAN pour les pays où banque et guichet sont des positions
   figées : `[début, longueur]`, comptés dans le BBAN (après les quatre
   premiers caractères de l'IBAN). Un pays absent garde son BBAN entier. */
const IBAN_PARTS = new Map(Object.entries({
  AT: { bank: [0, 5] },
  BE: { bank: [0, 3] },
  CH: { bank: [0, 5] },
  DE: { bank: [0, 8] },
  DK: { bank: [0, 4] },
  ES: { bank: [0, 4], branch: [4, 4] },
  FI: { bank: [0, 6] },
  FR: { bank: [0, 5], branch: [5, 5] },
  GB: { bank: [0, 4], branch: [4, 6] },
  IE: { bank: [0, 4], branch: [4, 6] },
  IT: { bank: [1, 5], branch: [6, 5] },
  LU: { bank: [0, 3] },
  MC: { bank: [0, 5], branch: [5, 5] },
  NL: { bank: [0, 4] },
  PL: { bank: [0, 8] },
  PT: { bank: [0, 4], branch: [4, 4] },
  SE: { bank: [0, 3] },
  SM: { bank: [1, 5], branch: [6, 5] },
}));

/** Lettre → nombre de la conversion IBAN : A vaut 10, Z vaut 35. */
const ibanValue = (ch) => {
  const c = ch.charCodeAt(0);
  if (c >= 48 && c <= 57) return ch;
  return String(c - 55);
};

/** Chaîne numérique du contrôle IBAN : les quatre premiers caractères passent
    à la fin, puis chaque lettre devient sa valeur. */
function ibanNumeric(iban) {
  const moved = iban.slice(4) + iban.slice(0, 4);
  let out = '';
  for (let i = 0; i < moved.length; i += 1) out += ibanValue(moved[i]);
  return out;
}

/** Clé de contrôle attendue pour un IBAN : 98 − (BBAN + pays + 00) mod 97. */
export function ibanCheckDigits(country, bban) {
  const rem = mod97(ibanNumeric(`${country}00${bban}`));
  if (rem === null) return null;
  return String(98 - rem).padStart(2, '0');
}

/* ---- Clé RIB française, en plus du modulo 97 de l'IBAN ---- */

/* Les lettres d'un RIB se ramènent à un chiffre avant le calcul (table
   officielle : A=1 … I=9, J=1 … R=9, S=2 … Z=9). */
const RIB_LETTERS = new Map(Object.entries({
  A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, I: 9,
  J: 1, K: 2, L: 3, M: 4, N: 5, O: 6, P: 7, Q: 8, R: 9,
  S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9,
}));

const ribDigits = (s) => {
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch >= '0' && ch <= '9') out += ch;
    else if (RIB_LETTERS.has(ch)) out += String(RIB_LETTERS.get(ch));
    else return null;
  }
  return out;
};

/**
 * Clé RIB attendue : 97 − (banque‧guichet‧compte suivis de « 00 ») mod 97.
 * La forme concaténée est équivalente aux coefficients 89, 15 et 3 de la
 * formule usuelle, et n'exige aucune constante à croire sur parole.
 */
export function ribKey(bank, branch, account) {
  const acc = ribDigits(account);
  if (acc === null || !isDigits(bank) || !isDigits(branch)) return null;
  const rem = mod97(`${bank}${branch}${acc}00`);
  if (rem === null) return null;
  return String((97 - rem) % 97).padStart(2, '0');
}

/**
 * Vérifie un IBAN : longueur du pays, alphabet, modulo 97, et — quand le pays
 * le permet — extraction de la banque et du guichet. Pour la France, la clé
 * RIB nationale est recalculée en plus.
 */
export function checkIban(raw) {
  const { value } = normalize(raw);
  const out = { kind: 'iban', ok: false, value, formatted: group(value) };
  if (value.length < 5) return { ...out, reason: 'tooShort' };
  if (value.length > 34) return { ...out, reason: 'tooLong' };
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]+$/.test(value)) return { ...out, reason: 'ibanShape' };

  const country = value.slice(0, 2);
  const given = value.slice(2, 4);
  const bban = value.slice(4);
  out.country = country;
  out.bban = bban;

  const expectedLength = IBAN_LEN.get(country) ?? null;
  out.expectedLength = expectedLength;
  if (expectedLength !== null && value.length !== expectedLength) {
    return {
      ...out,
      reason: 'ibanLength',
      explain: { rule: 'ibanLength', expected: String(expectedLength), given: String(value.length) },
    };
  }
  if (expectedLength === null) out.note = 'unknownCountry';

  const parts = IBAN_PARTS.get(country);
  if (parts) {
    if (parts.bank) out.bank = bban.slice(parts.bank[0], parts.bank[0] + parts.bank[1]);
    if (parts.branch) out.branch = bban.slice(parts.branch[0], parts.branch[0] + parts.branch[1]);
    const consumed = parts.branch
      ? parts.branch[0] + parts.branch[1]
      : (parts.bank ? parts.bank[0] + parts.bank[1] : 0);
    out.account = bban.slice(consumed);
  }

  const expected = ibanCheckDigits(country, bban);
  out.expectedCheck = expected;
  out.givenCheck = given;
  if (expected === null) return { ...out, reason: 'ibanShape' };
  if (expected !== given) {
    return { ...out, reason: 'ibanKey', explain: { rule: 'mod97iban', expected, given } };
  }

  if (country === 'FR' && bban.length === 23) {
    const key = ribKey(bban.slice(0, 5), bban.slice(5, 10), bban.slice(10, 21));
    out.ribKey = bban.slice(21);
    out.expectedRibKey = key;
    if (key !== null && key !== out.ribKey) {
      return { ...out, reason: 'ribKey', explain: { rule: 'rib', expected: key, given: out.ribKey } };
    }
  }

  out.ok = true;
  return out;
}

/* ================================ Luhn ================================ */

/** Somme de Luhn d'une suite de chiffres, clé comprise si elle y est. */
export function luhnSum(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let d = digit(digits, digits.length - 1 - i);
    if (d < 0 || d > 9) return null;
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum;
}

/** Clé de Luhn attendue pour un corps sans clé. */
export function luhnKey(body) {
  const sum = luhnSum(`${body}0`);
  if (sum === null) return null;
  return String((10 - (sum % 10)) % 10);
}

/** Vrai si la suite complète (clé comprise) satisfait Luhn. */
export const luhnValid = (digits) => {
  const sum = luhnSum(digits);
  return sum !== null && sum % 10 === 0;
};

/* Réseaux de cartes, par préfixe et longueur. L'ordre compte : le premier
   motif qui accroche gagne, du plus spécifique au plus large. */
const NETWORKS = [
  { id: 'amex', re: /^3[47]/, lengths: [15] },
  { id: 'diners', re: /^3(0[0-5]|095|6|8|9)/, lengths: [14, 16, 19] },
  { id: 'jcb', re: /^35(2[89]|[3-8][0-9])/, lengths: [16, 17, 18, 19] },
  { id: 'visa', re: /^4/, lengths: [13, 16, 19] },
  { id: 'maestro', re: /^(5018|5020|5038|5893|6304|6759|676[1-3])/, lengths: [12, 13, 14, 15, 16, 17, 18, 19] },
  { id: 'mastercard', re: /^(5[1-5]|2[2-7])/, lengths: [16] },
  { id: 'unionpay', re: /^62/, lengths: [16, 17, 18, 19] },
  { id: 'discover', re: /^(6011|64[4-9]|65)/, lengths: [16, 17, 18, 19] },
];

/** Réseau reconnu au préfixe, ou `null`. La longueur n'entre pas en compte. */
export function cardNetwork(digits) {
  for (const n of NETWORKS) if (n.re.test(digits)) return n.id;
  return null;
}

const networkSpec = (id) => NETWORKS.find((n) => n.id === id) || null;

/* Numéros de test publiés par les plateformes de paiement. Ils ne désignent
   aucune carte : c'est précisément leur intérêt, et la raison pour laquelle
   ils peuvent figurer ici. */
export const TEST_CARDS = [
  { number: '4242424242424242', network: 'visa' },
  { number: '4000056655665556', network: 'visa' },
  { number: '4111111111111111', network: 'visa' },
  { number: '5555555555554444', network: 'mastercard' },
  { number: '5105105105105100', network: 'mastercard' },
  { number: '2223003122003222', network: 'mastercard' },
  { number: '378282246310005', network: 'amex' },
  { number: '371449635398431', network: 'amex' },
  { number: '6011111111111117', network: 'discover' },
  { number: '3530111333300000', network: 'jcb' },
  { number: '30569309025904', network: 'diners' },
  { number: '6200000000000005', network: 'unionpay' },
];
const TEST_SET = new Set(TEST_CARDS.map((c) => c.number));

/** Vrai si le numéro fait partie des jeux d'essai publiés. */
export const isTestCard = (digits) => TEST_SET.has(digits);

/**
 * Vérifie un numéro de carte : Luhn, réseau déduit du préfixe, longueur
 * attendue de ce réseau, appartenance aux numéros de test.
 */
export function checkCard(raw) {
  const { value } = normalize(raw);
  const out = { kind: 'card', ok: false, value, formatted: group(value) };
  if (!isDigits(value)) return { ...out, reason: 'digitsOnly' };
  if (value.length < 12 || value.length > 19) return { ...out, reason: 'cardLength' };

  const network = cardNetwork(value);
  out.network = network;
  out.test = isTestCard(value);
  const spec = network ? networkSpec(network) : null;
  if (spec && !spec.lengths.includes(value.length)) {
    out.lengthMismatch = true;
    out.expectedLengths = spec.lengths;
  }

  const expected = luhnKey(value.slice(0, -1));
  out.expectedCheck = expected;
  out.givenCheck = value.slice(-1);
  if (!luhnValid(value)) {
    return { ...out, reason: 'luhn', explain: { rule: 'luhn', expected, given: out.givenCheck } };
  }
  if (out.lengthMismatch) {
    return {
      ...out,
      reason: 'cardNetworkLength',
      explain: { rule: 'cardLength', expected: spec.lengths.join(', '), given: String(value.length) },
    };
  }
  out.ok = true;
  return out;
}

/** Luhn générique : ni réseau, ni longueur imposée. */
export function checkLuhn(raw) {
  const { value } = normalize(raw);
  const out = { kind: 'luhn', ok: false, value, formatted: group(value) };
  if (!isDigits(value)) return { ...out, reason: 'digitsOnly' };
  if (value.length < 2) return { ...out, reason: 'tooShort' };
  const expected = luhnKey(value.slice(0, -1));
  out.expectedCheck = expected;
  out.givenCheck = value.slice(-1);
  out.sum = luhnSum(value);
  if (!luhnValid(value)) {
    return { ...out, reason: 'luhn', explain: { rule: 'luhn', expected, given: out.givenCheck } };
  }
  out.ok = true;
  return out;
}

/* ===================== Codes-barres, ISBN et GTIN ====================== */

const GTIN_KINDS = new Map([[8, 'ean8'], [12, 'upca'], [13, 'ean13'], [14, 'gtin14']]);

/**
 * Vérifie un code à somme modulo 10 : EAN-8, UPC-A, EAN-13 (donc ISBN-13) et
 * GTIN-14. Le poids 3 part du chiffre de données le plus à droite, exactement
 * comme pour l'impression du symbole.
 */
export function checkGtin(raw) {
  const { value } = normalize(raw);
  const kind = GTIN_KINDS.get(value.length) || 'gtin';
  const out = { kind, ok: false, value, formatted: value };
  if (!isDigits(value)) return { ...out, reason: 'digitsOnly' };
  if (!GTIN_KINDS.has(value.length)) return { ...out, reason: 'gtinLength' };

  const expected = String(checkDigitMod10(value.slice(0, -1)));
  out.expectedCheck = expected;
  out.givenCheck = value.slice(-1);
  if (value.length === 13) {
    out.prefix = value.slice(0, 3);
    if (out.prefix === '978' || out.prefix === '979') out.isbn = true;
  }
  if (expected !== out.givenCheck) {
    return { ...out, reason: 'mod10', explain: { rule: 'mod10', expected, given: out.givenCheck } };
  }
  out.ok = true;
  return out;
}

/** Clé ISBN-10 attendue : somme pondérée 10…2, modulo 11, `X` pour 10. */
export function isbn10Key(body) {
  let sum = 0;
  for (let i = 0; i < 9; i += 1) {
    const d = digit(body, i);
    if (d < 0 || d > 9) return null;
    sum += (10 - i) * d;
  }
  const rest = (11 - (sum % 11)) % 11;
  return rest === 10 ? 'X' : String(rest);
}

/** Vérifie un ISBN-10 et donne l'ISBN-13 correspondant. */
export function checkIsbn10(raw) {
  const { value } = normalize(raw);
  const out = { kind: 'isbn10', ok: false, value, formatted: value };
  if (value.length !== 10) return { ...out, reason: 'isbn10Length' };
  if (!/^[0-9]{9}[0-9X]$/.test(value)) return { ...out, reason: 'isbn10Shape' };
  const expected = isbn10Key(value.slice(0, 9));
  out.expectedCheck = expected;
  out.givenCheck = value.slice(-1);
  if (expected !== out.givenCheck) {
    return { ...out, reason: 'mod11', explain: { rule: 'mod11isbn', expected, given: out.givenCheck } };
  }
  const body13 = `978${value.slice(0, 9)}`;
  out.isbn13 = body13 + String(checkDigitMod10(body13));
  out.ok = true;
  return out;
}

/* ==================== SIREN, SIRET et TVA européenne ==================== */

/* La Poste : ses identifiants échappent à Luhn par une règle propre, héritée
   d'une numérotation antérieure. Sans elle, un SIRET parfaitement valide est
   déclaré faux. */
const LA_POSTE_SIREN = '356000000';

const digitSum = (s) => {
  let sum = 0;
  for (let i = 0; i < s.length; i += 1) sum += digit(s, i);
  return sum;
};

/** Vérifie un SIREN (9 chiffres, Luhn, exception La Poste). */
export function checkSiren(raw) {
  const { value } = normalize(raw);
  const out = { kind: 'siren', ok: false, value, formatted: group(value, 3) };
  if (!isDigits(value)) return { ...out, reason: 'digitsOnly' };
  if (value.length !== 9) return { ...out, reason: 'sirenLength' };
  if (value === LA_POSTE_SIREN) { out.ok = true; out.note = 'laPoste'; return out; }
  const expected = luhnKey(value.slice(0, 8));
  out.expectedCheck = expected;
  out.givenCheck = value.slice(-1);
  if (!luhnValid(value)) {
    return { ...out, reason: 'luhn', explain: { rule: 'luhn', expected, given: out.givenCheck } };
  }
  out.ok = true;
  return out;
}

/** Vérifie un SIRET (14 chiffres : SIREN + NIC, Luhn sur l'ensemble). */
export function checkSiret(raw) {
  const { value } = normalize(raw);
  const out = {
    kind: 'siret',
    ok: false,
    value,
    formatted: value.length === 14
      ? `${value.slice(0, 3)} ${value.slice(3, 6)} ${value.slice(6, 9)} ${value.slice(9)}`
      : value,
  };
  if (!isDigits(value)) return { ...out, reason: 'digitsOnly' };
  if (value.length !== 14) return { ...out, reason: 'siretLength' };
  out.siren = value.slice(0, 9);
  out.nic = value.slice(9);
  if (out.siren === LA_POSTE_SIREN) {
    out.note = 'laPoste';
    const sum = digitSum(value);
    out.sum = sum;
    if (sum % 5 !== 0) {
      return {
        ...out,
        reason: 'laPosteSum',
        explain: { rule: 'laPoste', expected: '0', given: String(sum % 5) },
      };
    }
    out.ok = true;
    return out;
  }
  const expected = luhnKey(value.slice(0, 13));
  out.expectedCheck = expected;
  out.givenCheck = value.slice(-1);
  if (!luhnValid(value)) {
    return { ...out, reason: 'luhn', explain: { rule: 'luhn', expected, given: out.givenCheck } };
  }
  out.ok = true;
  return out;
}

/** Clé TVA française attendue pour un SIREN : (12 + 3 × (SIREN mod 97)) mod 97. */
export function vatFrKey(siren) {
  const rem = mod97(siren);
  if (rem === null) return null;
  return String((12 + 3 * rem) % 97).padStart(2, '0');
}

/* Pays de l'Union (plus l'Irlande du Nord, XI) : forme du numéro, et clé
   recalculée là où l'algorithme est public. Ailleurs, la forme seule est
   vérifiée — et c'est dit, plutôt que laissé croire. */
const VAT_RULES = new Map(Object.entries({
  AT: { re: /^U[0-9]{8}$/ },
  BE: { re: /^[01][0-9]{9}$/, check: true },
  BG: { re: /^[0-9]{9,10}$/ },
  CY: { re: /^[0-9]{8}[A-Z]$/ },
  CZ: { re: /^[0-9]{8,10}$/ },
  DE: { re: /^[0-9]{9}$/, check: true },
  DK: { re: /^[0-9]{8}$/, check: true },
  EE: { re: /^[0-9]{9}$/ },
  EL: { re: /^[0-9]{9}$/, check: true },
  ES: { re: /^[0-9A-Z][0-9]{7}[0-9A-Z]$/ },
  FI: { re: /^[0-9]{8}$/, check: true },
  FR: { re: /^[0-9A-HJ-NP-Z]{2}[0-9]{9}$/, check: true },
  HR: { re: /^[0-9]{11}$/ },
  HU: { re: /^[0-9]{8}$/ },
  IE: { re: /^([0-9]{7}[A-W]|[0-9][A-Z*+][0-9]{5}[A-W]|[0-9]{7}[A-W][AH])$/ },
  IT: { re: /^[0-9]{11}$/, check: true },
  LT: { re: /^([0-9]{9}|[0-9]{12})$/ },
  LU: { re: /^[0-9]{8}$/, check: true },
  LV: { re: /^[0-9]{11}$/ },
  MT: { re: /^[0-9]{8}$/ },
  NL: { re: /^[0-9]{9}B[0-9]{2}$/, check: true },
  PL: { re: /^[0-9]{10}$/, check: true },
  PT: { re: /^[0-9]{9}$/, check: true },
  RO: { re: /^[0-9]{2,10}$/ },
  SE: { re: /^[0-9]{10}01$/ },
  SI: { re: /^[0-9]{8}$/, check: true },
  SK: { re: /^[0-9]{10}$/, check: true },
  XI: { re: /^([0-9]{9}|[0-9]{12})$/ },
}));

/** Pays dont la clé de TVA est recalculée ici, dans l'ordre alphabétique. */
export const VAT_CHECKED = [...VAT_RULES.entries()].filter(([, r]) => r.check).map(([c]) => c);
/** Pays dont seule la forme est vérifiée. */
export const VAT_FORMAT_ONLY = [...VAT_RULES.entries()].filter(([, r]) => !r.check).map(([c]) => c);

/** Somme pondérée modulo `mod`, les poids donnés du premier chiffre au dernier. */
function weighted(digits, weights, mod) {
  let sum = 0;
  for (let i = 0; i < weights.length; i += 1) sum += weights[i] * digit(digits, i);
  return sum % mod;
}

/* Chaque contrôle rend `{ rule, expected, given }`. Un `expected` nul veut
   dire « algorithme connu, mais ce numéro-là n'est pas vérifiable » : c'est
   dit à l'utilisateur, jamais présenté comme une validation. */
function vatCheck(country, body) {
  if (country === 'FR') {
    if (!/^[0-9]{2}/.test(body)) return { rule: 'vatFrOld', expected: null, given: body.slice(0, 2) };
    return { rule: 'vatFr', expected: vatFrKey(body.slice(2)), given: body.slice(0, 2) };
  }
  if (country === 'BE') {
    const rem = mod97(body.slice(0, 8));
    return { rule: 'vatMod97', expected: String(97 - rem).padStart(2, '0'), given: body.slice(8) };
  }
  if (country === 'LU') {
    const rem = Number(body.slice(0, 6)) % 89;
    return { rule: 'vatMod89', expected: String(rem).padStart(2, '0'), given: body.slice(6) };
  }
  if (country === 'PT') {
    const rest = weighted(body, [9, 8, 7, 6, 5, 4, 3, 2], 11);
    return { rule: 'vatMod11', expected: String(rest <= 1 ? 0 : 11 - rest), given: body.slice(8) };
  }
  if (country === 'NL') {
    const rest = weighted(body, [9, 8, 7, 6, 5, 4, 3, 2], 11);
    return { rule: 'vatMod11', expected: rest === 10 ? null : String(rest), given: body.slice(8, 9) };
  }
  if (country === 'IT') {
    // Modulo 10 avec doublement d'une position sur deux, à partir de la seconde.
    let sum = 0;
    for (let i = 0; i < 10; i += 1) {
      const d = digit(body, i);
      if (i % 2 === 0) sum += d;
      else { const x = d * 2; sum += x > 9 ? x - 9 : x; }
    }
    return { rule: 'vatMod10', expected: String((10 - (sum % 10)) % 10), given: body.slice(10) };
  }
  if (country === 'DE') {
    // ISO 7064 MOD 11,10 : chaînage produit/somme sur les huit premiers chiffres.
    let p = 10;
    for (let i = 0; i < 8; i += 1) {
      let s = (digit(body, i) + p) % 10;
      if (s === 0) s = 10;
      p = (2 * s) % 11;
    }
    return { rule: 'vatMod1110', expected: String((11 - p) % 10), given: body.slice(8) };
  }
  if (country === 'DK') {
    const sum = weighted(body, [2, 7, 6, 5, 4, 3, 2, 1], 11);
    return { rule: 'vatMod11sum', expected: sum === 0 ? body.slice(7) : null, given: body.slice(7) };
  }
  if (country === 'FI') {
    const rest = weighted(body, [7, 9, 10, 5, 8, 4, 2], 11);
    if (rest === 1) return { rule: 'vatMod11', expected: null, given: body.slice(7) };
    return { rule: 'vatMod11', expected: String(rest === 0 ? 0 : 11 - rest), given: body.slice(7) };
  }
  if (country === 'EL') {
    let sum = 0;
    for (let i = 0; i < 8; i += 1) sum += digit(body, i) * (2 ** (8 - i));
    return { rule: 'vatMod11', expected: String((sum % 11) % 10), given: body.slice(8) };
  }
  if (country === 'PL') {
    const rest = weighted(body, [6, 5, 7, 2, 3, 4, 5, 6, 7], 11);
    return { rule: 'vatMod11', expected: rest === 10 ? null : String(rest), given: body.slice(9) };
  }
  if (country === 'SI') {
    const key = 11 - weighted(body, [8, 7, 6, 5, 4, 3, 2], 11);
    if (key === 11) return { rule: 'vatMod11', expected: null, given: body.slice(7) };
    return { rule: 'vatMod11', expected: String(key === 10 ? 0 : key), given: body.slice(7) };
  }
  if (country === 'SK') {
    // Le contrôle slovaque est un modulo 11 sur le numéro entier ; il se
    // calcule chiffre à chiffre, comme le modulo 97 : pas de grand entier.
    let r = 0;
    for (let i = 0; i < body.length; i += 1) r = (r * 10 + digit(body, i)) % 11;
    return { rule: 'vatMod11zero', expected: r === 0 ? body.slice(9) : null, given: body.slice(9) };
  }
  return null;
}

/** Vérifie un numéro de TVA intracommunautaire : forme du pays, puis clé. */
export function checkVat(raw) {
  const { value } = normalize(raw);
  const out = { kind: 'vat', ok: false, value, formatted: value };
  if (value.length < 4) return { ...out, reason: 'tooShort' };
  if (!/^[A-Z]{2}[A-Z0-9]+$/.test(value)) return { ...out, reason: 'vatShape' };
  const country = value.slice(0, 2);
  const body = value.slice(2);
  out.country = country;
  out.body = body;

  const rule = VAT_RULES.get(country);
  if (!rule) return { ...out, reason: 'vatCountry' };
  if (!rule.re.test(body)) return { ...out, reason: 'vatFormat' };

  if (country === 'FR') out.siren = body.slice(2);

  const checked = rule.check ? vatCheck(country, body) : null;
  if (!checked) { out.ok = true; out.note = 'vatFormatOnly'; return out; }
  if (checked.expected === null) {
    out.ok = true;
    out.note = checked.rule === 'vatFrOld' ? 'vatOldKey' : 'vatKeyUncheckable';
    if (country === 'FR' && out.siren) {
      const siren = checkSiren(out.siren);
      out.sirenOk = siren.ok;
      if (!siren.ok) {
        out.ok = false;
        return { ...out, reason: 'vatSiren', explain: siren.explain || null };
      }
    }
    return out;
  }
  out.expectedCheck = checked.expected;
  out.givenCheck = checked.given;
  if (checked.expected !== checked.given) {
    return { ...out, reason: 'vatKey', explain: { rule: checked.rule, expected: checked.expected, given: checked.given } };
  }
  if (country === 'FR' && out.siren) {
    const siren = checkSiren(out.siren);
    out.sirenOk = siren.ok;
    if (!siren.ok) return { ...out, reason: 'vatSiren', explain: siren.explain || null };
  }
  out.ok = true;
  return out;
}

/* ================================= NIR ================================= */

const NIR_SEX = new Set(['1', '2', '3', '4', '7', '8']);

/** Clé NIR attendue : 97 − (les 13 premiers caractères mod 97), la Corse
    substituée (2A → 19, 2B → 18). */
export function nirKey(body13) {
  const dept = body13.slice(5, 7);
  let numeric = body13;
  if (dept === '2A') numeric = `${body13.slice(0, 5)}19${body13.slice(7)}`;
  else if (dept === '2B') numeric = `${body13.slice(0, 5)}18${body13.slice(7)}`;
  const rem = mod97(numeric);
  if (rem === null) return null;
  return String(97 - rem).padStart(2, '0');
}

/** Vérifie un NIR français (13 caractères + clé sur 2). */
export function checkNir(raw) {
  const { value } = normalize(raw);
  const out = {
    kind: 'nir',
    ok: false,
    value,
    formatted: value.length === 15
      ? `${value.slice(0, 1)} ${value.slice(1, 3)} ${value.slice(3, 5)} ${value.slice(5, 7)} ${value.slice(7, 10)} ${value.slice(10, 13)} ${value.slice(13)}`
      : value,
  };
  if (value.length !== 15) return { ...out, reason: 'nirLength' };
  if (!/^[0-9]{5}(2[AB]|[0-9]{2})[0-9]{8}$/.test(value)) return { ...out, reason: 'nirShape' };

  out.sex = value.slice(0, 1);
  out.year = value.slice(1, 3);
  out.month = value.slice(3, 5);
  out.dept = value.slice(5, 7);
  out.commune = value.slice(7, 10);
  out.order = value.slice(10, 13);
  out.givenCheck = value.slice(13);

  if (!NIR_SEX.has(out.sex)) return { ...out, reason: 'nirSex' };
  const month = Number(out.month);
  // 01-12 pour un état civil complet ; 20, 30, 40 et 42-99 existent pour les
  // personnes nées à l'étranger ou dont la date de naissance est incomplète.
  const monthOk = (month >= 1 && month <= 12) || month === 20 || month === 30
    || month === 40 || (month >= 42 && month <= 99);
  if (!monthOk) return { ...out, reason: 'nirMonth' };

  const expected = nirKey(value.slice(0, 13));
  out.expectedCheck = expected;
  if (expected === null) return { ...out, reason: 'nirShape' };
  if (expected !== out.givenCheck) {
    return { ...out, reason: 'nirKey', explain: { rule: 'mod97nir', expected, given: out.givenCheck } };
  }
  out.ok = true;
  return out;
}

/* ============================== Détection ============================== */

/* Ce qui décide qu'un validateur *peut* s'appliquer à une saisie : on
   n'essaie que ce qui a une chance, un IBAN ne se cherche pas dans quinze
   chiffres. `rank` départage les lectures également valides — le plus
   spécifique d'abord, parce que quinze chiffres sont bien plus souvent un NIR
   qu'une suite de Luhn quelconque. */
const CANDIDATES = [
  { kind: 'iban', rank: 1, run: checkIban, when: (v) => /^[A-Z]{2}[0-9]{2}[A-Z0-9]{6,30}$/.test(v) },
  { kind: 'vat', rank: 2, run: checkVat, when: (v) => /^[A-Z]{2}[A-Z0-9]{2,13}$/.test(v) && VAT_RULES.has(v.slice(0, 2)) },
  { kind: 'nir', rank: 3, run: checkNir, when: (v) => /^[0-9]{5}(2[AB]|[0-9]{2})[0-9]{8}$/.test(v) },
  { kind: 'siret', rank: 4, run: checkSiret, when: (v) => /^[0-9]{14}$/.test(v) },
  { kind: 'siren', rank: 5, run: checkSiren, when: (v) => /^[0-9]{9}$/.test(v) },
  { kind: 'isbn10', rank: 6, run: checkIsbn10, when: (v) => /^[0-9]{9}[0-9X]$/.test(v) },
  { kind: 'gtin', rank: 7, run: checkGtin, when: (v) => /^[0-9]{8}$|^[0-9]{12,14}$/.test(v) },
  { kind: 'card', rank: 8, run: checkCard, when: (v) => /^[0-9]{12,19}$/.test(v) },
  { kind: 'luhn', rank: 9, run: checkLuhn, when: (v) => /^[0-9]{2,}$/.test(v) },
];

/** Identifiants de validateurs, pour le choix manuel dans l'interface. */
export const KINDS = ['auto', 'iban', 'card', 'luhn', 'gtin', 'isbn10', 'siren', 'siret', 'vat', 'nir'];

const RUNNERS = new Map([
  ['iban', checkIban], ['card', checkCard], ['luhn', checkLuhn], ['gtin', checkGtin],
  ['isbn10', checkIsbn10], ['siren', checkSiren], ['siret', checkSiret],
  ['vat', checkVat], ['nir', checkNir],
]);

/**
 * Analyse une saisie.
 *
 * En automatique, tout validateur dont la forme peut correspondre est essayé,
 * et les résultats sont classés : les formes valides d'abord, puis le plus
 * spécifique. Rien n'est deviné en silence — les autres lectures possibles
 * restent dans la liste, parce qu'une suite de quinze chiffres est un NIR *ou*
 * une carte American Express, et que l'outil n'a pas à trancher seul.
 *
 * Avec un `kind` explicite, ce validateur-là, et lui seul.
 */
export function analyse(raw, kind = 'auto') {
  const { value, truncated, junk } = normalize(raw);
  const base = { input: String(raw ?? '').slice(0, MAX_INPUT), value, truncated, junk, results: [] };
  if (!value) return { ...base, empty: true };
  if (junk) return { ...base, reason: 'charset' };

  if (kind !== 'auto' && RUNNERS.has(kind)) {
    return { ...base, results: [{ ...RUNNERS.get(kind)(value), rank: 0 }] };
  }

  const results = [];
  for (const c of CANDIDATES) {
    if (!c.when(value)) continue;
    results.push({ ...c.run(value), rank: c.rank });
  }
  results.sort((a, b) => (Number(b.ok) - Number(a.ok)) || (a.rank - b.rank));
  return { ...base, results };
}

/** Meilleure lecture d'une saisie, ou `null` si rien ne s'applique. */
export const best = (report) => (report.results.length ? report.results[0] : null);
