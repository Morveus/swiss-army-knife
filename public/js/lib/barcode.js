/* Codes-barres linéaires : EAN-13, EAN-8, UPC-A, Code 128, Code 39, ITF-14.

   Ce module ne dessine rien. Il transforme une donnée en une suite de modules
   — un module par barre élémentaire, `1` encre, `0` blanc — et rend en plus de
   quoi placer le texte lisible sous le code : les groupes de chiffres et les
   barres de garde qui descendent plus bas que les autres.

   Le rendu SVG est laissé à l'appelant, pour deux raisons : les tests tournent
   sous Node, où il n'y a pas de DOM, et le SVG doit être construit par
   création de nœuds, jamais par concaténation de chaînes autour d'une donnée
   venue de l'utilisateur.

   L'entrée est réputée hostile : longueur bornée (`MAX_INPUT`), aucune
   récursion, aucune boucle dont le nombre de tours ne découle pas de la
   longueur déjà bornée, et un refus explicite — `{ ok: false, reason }` — au
   lieu d'une exception, pour tout ce qui ne rentre pas dans la symbologie.

   Les tables (motifs EAN, Code 39, Code 128) sont celles des normes ; les
   tests les vérifient contre des vecteurs connus et contre les relations
   internes qui les lient (l'ensemble C est le complément de l'ensemble A,
   l'ensemble B en est le miroir). */

import { t } from '../i18n.js';

/** Au-delà, on refuse sans même regarder : un code-barres lisible n'a jamais
    cette taille, et une donnée de mégaoctet n'a rien à faire ici. */
export const MAX_INPUT = 512;

/* ------------------------------- EAN / UPC ------------------------------- */

/* Ensemble A (gauche, parité impaire). L'ensemble C (droite) en est le
   complément bit à bit, l'ensemble B le miroir de C : c'est construit ici
   plutôt que recopié, ce qui retire deux occasions de se tromper. */
const EAN_A = [
  '0001101', '0011001', '0010011', '0111101', '0100011',
  '0110001', '0101111', '0111011', '0110111', '0001011',
];
const flip = (s) => [...s].map((c) => (c === '0' ? '1' : '0')).join('');
export const EAN_SETS = {
  A: EAN_A,
  C: EAN_A.map(flip),
  B: EAN_A.map(flip).map((s) => [...s].reverse().join('')),
};

/* Parité des six chiffres de gauche d'un EAN-13, choisie par le premier
   chiffre — qui n'est lui-même dessiné nulle part. */
const EAN13_PARITY = [
  'AAAAAA', 'AABABB', 'AABBAB', 'AABBBA', 'ABAABB',
  'ABBAAB', 'ABBBAA', 'ABABAB', 'ABABBA', 'ABBABA',
];

const GUARD_SIDE = '101';
const GUARD_MIDDLE = '01010';

/* --------------------------------- Code 39 -------------------------------- */

/* Neuf éléments par caractère — barre, blanc, barre… — dont trois larges.
   `n` étroit, `w` large. Le `*` sert de départ et d'arrêt. */
export const CODE39 = {
  0: 'nnnwwnwnn', 1: 'wnnwnnnnw', 2: 'nnwwnnnnw', 3: 'wnwwnnnnn', 4: 'nnnwwnnnw',
  5: 'wnnwwnnnn', 6: 'nnwwwnnnn', 7: 'nnnwnnwnw', 8: 'wnnwnnwnn', 9: 'nnwwnnwnn',
  A: 'wnnnnwnnw', B: 'nnwnnwnnw', C: 'wnwnnwnnn', D: 'nnnnwwnnw', E: 'wnnnwwnnn',
  F: 'nnwnwwnnn', G: 'nnnnnwwnw', H: 'wnnnnwwnn', I: 'nnwnnwwnn', J: 'nnnnwwwnn',
  K: 'wnnnnnnww', L: 'nnwnnnnww', M: 'wnwnnnnwn', N: 'nnnnwnnww', O: 'wnnnwnnwn',
  P: 'nnwnwnnwn', Q: 'nnnnnnwww', R: 'wnnnnnwwn', S: 'nnwnnnwwn', T: 'nnnnwnwwn',
  U: 'wwnnnnnnw', V: 'nwwnnnnnw', W: 'wwwnnnnnn', X: 'nwnnwnnnw', Y: 'wwnnwnnnn',
  Z: 'nwwnwnnnn', '-': 'nwnnnnwnw', '.': 'wwnnnnwnn', ' ': 'nwwnnnwnn',
  $: 'nwnwnwnnn', '/': 'nwnwnnnwn', '+': 'nwnnnwnwn', '%': 'nnnwnwnwn',
  '*': 'nwnnwnwnn',
};

/** Alphabet du Code 39, dans l'ordre de la somme de contrôle modulo 43. */
export const CODE39_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%';

/* --------------------------------- ITF ----------------------------------- */

/* Cinq éléments par chiffre, deux larges. Les chiffres vont par paires : le
   premier dessine les barres, le second les blancs. */
export const ITF = [
  'nnwwn', 'wnnnw', 'nwnnw', 'wwnnn', 'nnwnw',
  'wnwnn', 'nwwnn', 'nnnww', 'wnnwn', 'nwnwn',
];

/* -------------------------------- Code 128 -------------------------------- */

/* Les 107 motifs, six éléments chacun (le dernier en a sept), exprimés en
   largeurs de modules. Onze modules par motif, treize pour l'arrêt. */
export const CODE128 = (
  '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 ' +
  '221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 ' +
  '221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 ' +
  '212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 ' +
  '231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 ' +
  '231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 ' +
  '314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 ' +
  '112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 ' +
  '111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 ' +
  '214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 ' +
  '114131 311141 411131 211412 211214 211232 2331112'
).split(' ');

export const C128 = {
  START_A: 103, START_B: 104, START_C: 105, STOP: 106,
  TO_A: 101, TO_B: 100, TO_C: 99,
};

/* -------------------------------- Outils --------------------------------- */

const isDigits = (s) => s.length > 0 && /^[0-9]+$/.test(s);

/** Clé de contrôle modulo 10 des symbologies EAN, UPC et ITF : le chiffre de
    données le plus à droite pèse 3, puis on alterne 1 et 3 vers la gauche. */
export function checkDigitMod10(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    const weight = (digits.length - 1 - i) % 2 === 0 ? 3 : 1;
    sum += weight * (digits.charCodeAt(i) - 48);
  }
  return (10 - (sum % 10)) % 10;
}

/** Somme de contrôle modulo 43 du Code 39, quand elle est demandée. */
export function checkCharMod43(text) {
  let sum = 0;
  for (const ch of text) sum += CODE39_ALPHABET.indexOf(ch);
  return CODE39_ALPHABET[sum % 43];
}

/** Motif de largeurs (`nwn…`) → modules, en commençant par une barre. */
function widthsToModules(pattern, narrow, wide) {
  let out = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const width = pattern[i] === 'w' ? wide : narrow;
    out += (i % 2 === 0 ? '1' : '0').repeat(width);
  }
  return out;
}

const fail = (reason) => ({ ok: false, reason });

/* ------------------------------ Symbologies ------------------------------ */

/* Ce qu'on rend à l'appelant, pour chaque symbologie :
   - `modules`  la suite de `0` et de `1`, zone de silence exclue ;
   - `quiet`    la zone de silence, en modules, de chaque côté ;
   - `value`    la donnée complète, clé de contrôle comprise ;
   - `check`    la clé calculée, ou `null` si la symbologie n'en a pas ;
   - `guards`   les intervalles `[début, fin[` de modules qui descendent sous
                la ligne de base (gardes EAN / UPC) ;
   - `hri`      les groupes de texte lisible, en coordonnées de modules. Une
                abscisse négative place le groupe dans la zone de silence. */

function encodeEanUpc(kind, raw) {
  const dataLen = { ean13: 12, ean8: 7, upca: 11 }[kind];
  const digits = raw.replace(/[\s-]/g, '');
  if (!isDigits(digits)) return fail(t('bc.errDigits'));
  if (digits.length !== dataLen && digits.length !== dataLen + 1) {
    return fail(t('bc.errLength', { n: dataLen, m: dataLen + 1 }));
  }
  const body = digits.slice(0, dataLen);
  const check = checkDigitMod10(body);
  if (digits.length === dataLen + 1 && digits.charCodeAt(dataLen) - 48 !== check) {
    return fail(t('bc.errCheck', { given: digits[dataLen], expected: String(check) }));
  }
  const value = body + check;

  // UPC-A se dessine comme un EAN-13 dont le premier chiffre est zéro.
  const full = kind === 'upca' ? `0${value}` : value;
  const left = kind === 'ean8' ? full.slice(0, 4) : full.slice(1, 7);
  const right = kind === 'ean8' ? full.slice(4) : full.slice(7);
  const parity = kind === 'ean8' ? 'AAAA' : EAN13_PARITY[full.charCodeAt(0) - 48];

  let modules = GUARD_SIDE;
  for (let i = 0; i < left.length; i += 1) {
    const d = left.charCodeAt(i) - 48;
    modules += EAN_SETS[parity[i]][d];
  }
  const middleAt = modules.length;
  modules += GUARD_MIDDLE;
  for (let i = 0; i < right.length; i += 1) modules += EAN_SETS.C[right.charCodeAt(i) - 48];
  const endAt = modules.length;
  modules += GUARD_SIDE;

  const guards = [[0, 3], [middleAt, middleAt + 5], [endAt, endAt + 3]];
  const quiet = kind === 'ean8' ? 7 : 9;

  let hri;
  if (kind === 'ean13') {
    hri = [
      { text: full[0], from: -quiet, to: -1 },
      { text: full.slice(1, 7), from: 3, to: middleAt },
      { text: full.slice(7), from: middleAt + 5, to: endAt },
    ];
  } else if (kind === 'upca') {
    // Les deux chiffres extrêmes sortent du code, comme sur un ticket de caisse.
    hri = [
      { text: value[0], from: -quiet, to: -1 },
      { text: value.slice(1, 6), from: 10, to: middleAt },
      { text: value.slice(6, 11), from: middleAt + 5, to: endAt - 7 },
      { text: value[11], from: endAt + 4, to: endAt + 3 + quiet },
    ];
  } else {
    hri = [
      { text: value.slice(0, 4), from: 3, to: middleAt },
      { text: value.slice(4), from: middleAt + 5, to: endAt },
    ];
  }
  return { ok: true, symbology: kind, value, text: value, check, modules, quiet, guards, hri };
}

function encodeItf14(raw, { ratio = 2 } = {}) {
  const digits = raw.replace(/[\s-]/g, '');
  if (!isDigits(digits)) return fail(t('bc.errDigits'));
  if (digits.length !== 13 && digits.length !== 14) return fail(t('bc.errLength', { n: 13, m: 14 }));
  const body = digits.slice(0, 13);
  const check = checkDigitMod10(body);
  if (digits.length === 14 && digits.charCodeAt(13) - 48 !== check) {
    return fail(t('bc.errCheck', { given: digits[13], expected: String(check) }));
  }
  const value = body + check;
  const wide = ratio === 3 ? 3 : 2;

  let modules = widthsToModules('nnnn', 1, wide);   // départ : 1010
  for (let i = 0; i < value.length; i += 2) {
    const bars = ITF[value.charCodeAt(i) - 48];
    const spaces = ITF[value.charCodeAt(i + 1) - 48];
    for (let k = 0; k < 5; k += 1) {
      modules += '1'.repeat(bars[k] === 'w' ? wide : 1);
      modules += '0'.repeat(spaces[k] === 'w' ? wide : 1);
    }
  }
  modules += `${'1'.repeat(wide)}01`;               // arrêt : barre large, blanc, barre
  return {
    ok: true, symbology: 'itf14', value, text: value, check, modules, quiet: 10,
    guards: [], hri: [{ text: value, from: 0, to: modules.length }],
  };
}

function encodeCode39(raw, { checksum = false, ratio = 2 } = {}) {
  const text = raw.toUpperCase();
  if (text.length === 0) return fail(t('bc.errEmpty'));
  if (text.length > 80) return fail(t('bc.errTooLong', { n: 80 }));
  const bad = [...text].find((ch) => ch === '*' || !Object.hasOwn(CODE39, ch));
  if (bad !== undefined) return fail(t('bc.errChar39', { ch: bad === ' ' ? '␠' : bad }));
  const payload = checksum ? text + checkCharMod43(text) : text;
  const wide = ratio === 3 ? 3 : 2;

  let modules = '';
  const chars = `*${payload}*`;
  for (let i = 0; i < chars.length; i += 1) {
    if (i > 0) modules += '0';                      // blanc de séparation, étroit
    modules += widthsToModules(CODE39[chars[i]], 1, wide);
  }
  return {
    ok: true,
    symbology: 'code39',
    value: payload,
    text: `*${payload}*`,
    check: checksum ? payload.slice(-1) : null,
    modules,
    quiet: 10,
    guards: [],
    hri: [{ text: `*${payload}*`, from: 0, to: modules.length }],
  };
}

/** Nombre de chiffres consécutifs à partir de `i`. */
function digitRun(s, i) {
  let n = 0;
  while (i + n < s.length && s.charCodeAt(i + n) >= 48 && s.charCodeAt(i + n) <= 57) n += 1;
  return n;
}

/** Suite de valeurs Code 128, jeux choisis au fil de la chaîne : C dès qu'un
    groupe de chiffres le rentabilise, B par défaut, A pour les caractères de
    contrôle. Aucun retour en arrière, donc un nombre de tours borné par la
    longueur de l'entrée. La somme de contrôle et le motif d'arrêt closent la
    liste. */
export function code128Values(text) {
  if (text.length === 0) return fail(t('bc.errEmpty'));
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) > 127) return fail(t('bc.errChar128', { ch: text[i] }));
  }

  const values = [];
  let set = null;
  let i = 0;
  while (i < text.length) {
    const run = digitRun(text, i);
    const worthC = run >= 4 || (run >= 2 && run % 2 === 0 && (i === 0 || i + run === text.length));
    if (worthC) {
      const pairs = Math.floor(run / 2);
      if (set !== 'C') { values.push(set === null ? C128.START_C : C128.TO_C); set = 'C'; }
      for (let k = 0; k < pairs; k += 1) values.push(Number(text.slice(i + k * 2, i + k * 2 + 2)));
      i += pairs * 2;
      continue;
    }
    const code = text.charCodeAt(i);
    const fits = set === 'A' ? code < 96 : set === 'B' ? code >= 32 : false;
    if (!fits) {
      const target = code < 32 ? 'A' : 'B';
      values.push(set === null
        ? (target === 'A' ? C128.START_A : C128.START_B)
        : (target === 'A' ? C128.TO_A : C128.TO_B));
      set = target;
    }
    values.push(code < 32 ? code + 64 : code - 32);
    i += 1;
  }
  let sum = values[0];
  for (let k = 1; k < values.length; k += 1) sum += k * values[k];
  values.push(sum % 103, C128.STOP);
  return { ok: true, values };
}

function encodeCode128(raw) {
  if (raw.length > 120) return fail(t('bc.errTooLong', { n: 120 }));
  const res = code128Values(raw);
  if (!res.ok) return res;
  let modules = '';
  for (const v of res.values) {
    const pattern = CODE128[v];
    for (let i = 0; i < pattern.length; i += 1) {
      modules += (i % 2 === 0 ? '1' : '0').repeat(pattern.charCodeAt(i) - 48);
    }
  }
  return {
    ok: true, symbology: 'code128', value: raw, text: raw, check: null,
    modules, quiet: 10, guards: [], hri: [{ text: raw, from: 0, to: modules.length }],
  };
}

/* -------------------------------- Entrée --------------------------------- */

/** Les symbologies proposées, dans l'ordre d'affichage. */
export const SYMBOLOGIES = ['ean13', 'ean8', 'upca', 'code128', 'code39', 'itf14'];

const ENCODERS = {
  ean13: (d) => encodeEanUpc('ean13', d),
  ean8: (d) => encodeEanUpc('ean8', d),
  upca: (d) => encodeEanUpc('upca', d),
  code128: (d) => encodeCode128(d),
  code39: (d, o) => encodeCode39(d, o),
  itf14: (d, o) => encodeItf14(d, o),
};

/** Encode `data` dans `symbology`. Rend `{ ok: true, … }` ou
    `{ ok: false, reason }` : jamais d'exception sur une entrée mal formée.

    `symbology` est cherchée avec `Object.hasOwn` : `__proto__`, `constructor`
    et `toString` n'y désignent rien. */
export function encode(symbology, data, options = {}) {
  const id = typeof symbology === 'string' ? symbology : '';
  if (!Object.hasOwn(ENCODERS, id)) return fail(t('bc.errSymbology', { id: id || '?' }));
  const text = typeof data === 'string' ? data : '';
  if (text.length > MAX_INPUT) return fail(t('bc.errTooLong', { n: MAX_INPUT }));
  if (text.length === 0) return fail(t('bc.errEmpty'));
  const opts = options && typeof options === 'object' ? options : {};
  return ENCODERS[id](text, { ratio: opts.ratio === 3 ? 3 : 2, checksum: opts.checksum === true });
}

/** Les barres pleines d'un encodage, fusionnées : `[{ x, width }]` en
    coordonnées de modules, zone de silence exclue. C'est ce que le rendu
    dessine, un rectangle par entrée. */
export function bars(modules) {
  const out = [];
  let i = 0;
  while (i < modules.length) {
    if (modules[i] === '1') {
      let w = 1;
      while (modules[i + w] === '1') w += 1;
      out.push({ x: i, width: w });
      i += w;
    } else i += 1;
  }
  return out;
}

/** Un module appartient-il à une barre de garde (qui descend plus bas) ? */
export const inGuard = (guards, x) => guards.some(([a, b]) => x >= a && x < b);
