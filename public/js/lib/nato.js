/* Alphabet radio OTAN : tables et conversion.

   Tout est pur et sans DOM : les tables sont figées, les deux sens de
   conversion travaillent sur des chaînes et rendent des jetons. Le module
   n'appelle `t()` que pour ses messages d'erreur, comme le reste de `lib/`.

   Deux règles y sont structurantes :

   - Rien n'est silencieusement ignoré. Un caractère hors table sort en jeton
     `unknown`, un accent sort à part de sa lettre de base : celui qui dicte
     doit voir ce que la table ne sait pas dire.
   - L'entrée est réputée hostile. La taille est bornée, les boucles aussi, il
     n'y a aucune récursion, et les tables de recherche sont construites sur
     `Object.create(null)` pour qu'un mot `__proto__` reste un mot. */

import { t } from '../i18n.js';

/** Au-delà, on refuse plutôt que de figer l'onglet. */
export const MAX_INPUT = 20000;
/** Nombre maximal de mots examinés dans le sens inverse. */
export const MAX_WORDS = 8000;

/* --------------------------------- Tables -------------------------------- */

/* Les 26 mots de l'alphabet radiotéléphonique de l'OTAN / OACI, avec la
   prononciation figurant à l'annexe 10 de la convention de Chicago. Les mots
   sont les mêmes dans les deux langues : c'est tout leur intérêt. */
export const LETTERS = Object.freeze([
  ['A', 'Alfa', 'AL-FAH'], ['B', 'Bravo', 'BRAH-VOH'], ['C', 'Charlie', 'CHAR-LEE'],
  ['D', 'Delta', 'DELL-TAH'], ['E', 'Echo', 'ECK-OH'], ['F', 'Foxtrot', 'FOKS-TROT'],
  ['G', 'Golf', 'GOLF'], ['H', 'Hotel', 'HOH-TELL'], ['I', 'India', 'IN-DEE-AH'],
  ['J', 'Juliett', 'JEW-LEE-ETT'], ['K', 'Kilo', 'KEY-LOH'], ['L', 'Lima', 'LEE-MAH'],
  ['M', 'Mike', 'MIKE'], ['N', 'November', 'NO-VEM-BER'], ['O', 'Oscar', 'OSS-CAH'],
  ['P', 'Papa', 'PAH-PAH'], ['Q', 'Quebec', 'KEH-BECK'], ['R', 'Romeo', 'ROW-ME-OH'],
  ['S', 'Sierra', 'SEE-AIR-RAH'], ['T', 'Tango', 'TANG-GO'], ['U', 'Uniform', 'YOU-NEE-FORM'],
  ['V', 'Victor', 'VIK-TAH'], ['W', 'Whiskey', 'WISS-KEY'], ['X', 'Xray', 'ECKS-RAY'],
  ['Y', 'Yankee', 'YANG-KEY'], ['Z', 'Zulu', 'ZOO-LOO'],
].map(([char, word, pron]) => Object.freeze({ char, word, pron })));

/* Graphies alternatives acceptées à la relecture : elles circulent autant que
   les officielles, refuser « Alpha » serait pédant. */
const LETTER_ALIASES = Object.freeze({
  alpha: 'A', juliet: 'J', xray: 'X', 'x ray': 'X', whisky: 'W',
});

/* Chiffres : les mots diffèrent d'une langue à l'autre, la prononciation OACI
   anglaise aussi (« tree », « fife », « niner » existent pour éviter les
   confusions en phonie). */
export const DIGITS = Object.freeze([
  ['0', 'Zero', 'ZE-RO', 'Zéro', 'ZÉ-RO'],
  ['1', 'One', 'WUN', 'Un', 'UN'],
  ['2', 'Two', 'TOO', 'Deux', 'DEU'],
  ['3', 'Three', 'TREE', 'Trois', 'TROI'],
  ['4', 'Four', 'FOW-ER', 'Quatre', 'KATR'],
  ['5', 'Five', 'FIFE', 'Cinq', 'SINK'],
  ['6', 'Six', 'SIX', 'Six', 'SISS'],
  ['7', 'Seven', 'SEV-EN', 'Sept', 'SÈTE'],
  ['8', 'Eight', 'AIT', 'Huit', 'OUITE'],
  ['9', 'Nine', 'NIN-ER', 'Neuf', 'NEUF'],
].map(([char, en, enPron, fr, frPron]) => Object.freeze({
  char,
  word: Object.freeze({ en, fr }),
  pron: Object.freeze({ en: enPron, fr: frPron }),
})));

/** Ponctuation, espaces et symboles nommés dans les deux langues. */
export const PUNCT = Object.freeze([
  [' ', 'Space', 'Espace'],
  ['\n', 'New line', 'Retour à la ligne'],
  ['\t', 'Tab', 'Tabulation'],
  ['.', 'Stop', 'Point'],
  [',', 'Comma', 'Virgule'],
  [';', 'Semicolon', 'Point-virgule'],
  [':', 'Colon', 'Deux-points'],
  ['-', 'Dash', 'Tiret'],
  ['_', 'Underscore', 'Tiret bas'],
  ['/', 'Slash', 'Barre oblique'],
  ['\\', 'Backslash', 'Barre oblique inversée'],
  ['|', 'Pipe', 'Barre verticale'],
  ['!', 'Exclamation mark', 'Point d’exclamation'],
  ['?', 'Question mark', 'Point d’interrogation'],
  ['\'', 'Apostrophe', 'Apostrophe'],
  ['"', 'Quote', 'Guillemet'],
  ['(', 'Open bracket', 'Parenthèse ouvrante'],
  [')', 'Close bracket', 'Parenthèse fermante'],
  ['[', 'Open square bracket', 'Crochet ouvrant'],
  [']', 'Close square bracket', 'Crochet fermant'],
  ['{', 'Open brace', 'Accolade ouvrante'],
  ['}', 'Close brace', 'Accolade fermante'],
  ['<', 'Less than', 'Inférieur'],
  ['>', 'Greater than', 'Supérieur'],
  ['@', 'At', 'Arobase'],
  ['#', 'Hash', 'Dièse'],
  ['&', 'Ampersand', 'Esperluette'],
  ['*', 'Asterisk', 'Astérisque'],
  ['+', 'Plus', 'Plus'],
  ['=', 'Equals', 'Égal'],
  ['%', 'Percent', 'Pourcent'],
  ['$', 'Dollar', 'Dollar'],
  ['€', 'Euro', 'Euro'],
  ['£', 'Pound', 'Livre'],
  ['~', 'Tilde', 'Tilde'],
  ['^', 'Caret', 'Accent circonflexe'],
  ['`', 'Backtick', 'Accent grave'],
].map(([char, en, fr]) => Object.freeze({ char, word: Object.freeze({ en, fr }) })));

/** Diacritiques combinants reconnus, nommés à part de leur lettre de base. */
export const ACCENTS = Object.freeze([
  ['̀', 'grave accent', 'accent grave'],
  ['́', 'acute accent', 'accent aigu'],
  ['̂', 'circumflex', 'accent circonflexe'],
  ['̃', 'tilde', 'tilde'],
  ['̈', 'diaeresis', 'tréma'],
  ['̧', 'cedilla', 'cédille'],
  ['̊', 'ring above', 'rond en chef'],
  ['̄', 'macron', 'macron'],
  ['̆', 'breve', 'brève'],
  ['̌', 'caron', 'caron'],
].map(([mark, en, fr]) => Object.freeze({ mark, word: Object.freeze({ en, fr }) })));

/** Ce qui se dit autour des mots : la casse, et le trou laissé par l'inconnu. */
export const SPOKEN = Object.freeze({
  en: Object.freeze({ upper: 'CAPITAL', lower: 'small', unknown: 'unsupported' }),
  fr: Object.freeze({ upper: 'MAJUSCULE', lower: 'minuscule', unknown: 'non couvert' }),
});

export const LANGS = Object.freeze(['en', 'fr']);
const pickLang = (lang) => (LANGS.includes(lang) ? lang : 'en');

/* --------------------------- Index de recherche --------------------------- */

/* `Object.create(null)` partout : une entrée nommée `__proto__` ou
   `constructor` est alors une clé comme une autre, et non un piège. */
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const index = (items, keyOf) => {
  const map = Object.create(null);
  for (const item of items) map[keyOf(item)] = item;
  return map;
};

const LETTER_BY_CHAR = index(LETTERS, (x) => x.char);
const DIGIT_BY_CHAR = index(DIGITS, (x) => x.char);
const PUNCT_BY_CHAR = index(PUNCT, (x) => x.char);
const ACCENT_BY_MARK = index(ACCENTS, (x) => x.mark);

/** Clé de comparaison d'un mot dicté : sans accent, sans casse, sans liaison. */
export function normalizeWord(word) {
  return String(word)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/* Index inverse : une clé normalisée -> ce qu'elle produit. `size` est le
   nombre de mots de la clé, ce qui permet la recherche gloutonne du plus long
   (« point virgule » gagne contre « point »). */
const REVERSE = (() => {
  const map = Object.create(null);
  const add = (label, entry) => {
    const key = normalizeWord(label);
    if (!key) return;
    // La première déclaration gagne : les tables sont rangées de la plus
    // spécifique à la plus générale, et l'anglais avant le français.
    if (!own(map, key)) map[key] = { ...entry, size: key.split(' ').length };
  };
  for (const item of LETTERS) {
    add(item.word, { kind: 'letter', char: item.char });
    add(item.pron, { kind: 'letter', char: item.char });
    add(item.char, { kind: 'letter', char: item.char });
  }
  for (const [alias, char] of Object.entries(LETTER_ALIASES)) add(alias, { kind: 'letter', char });
  for (const item of DIGITS) {
    for (const lang of LANGS) {
      add(item.word[lang], { kind: 'digit', char: item.char });
      add(item.pron[lang], { kind: 'digit', char: item.char });
    }
    add(item.char, { kind: 'digit', char: item.char });
  }
  for (const item of PUNCT) {
    for (const lang of LANGS) add(item.word[lang], { kind: 'punct', char: item.char });
  }
  for (const lang of LANGS) {
    add(SPOKEN[lang].upper, { kind: 'case', value: 'upper' });
    add(SPOKEN[lang].lower, { kind: 'case', value: 'lower' });
  }
  return map;
})();

/** Le plus long libellé de l'index, en nombre de mots : borne du glouton. */
const MAX_PHRASE = Object.values(REVERSE).reduce((n, e) => Math.max(n, e.size), 1);

/* ------------------------------ Texte -> OTAN ----------------------------- */

/** Marque combinante : un accent qui vit accroché au caractère précédent. */
const COMBINING = /^\p{M}$/u;

const guard = (text) => {
  const value = String(text ?? '');
  if (value.length > MAX_INPUT) throw new Error(t('nato.tooLong', { max: MAX_INPUT }));
  return value;
};

/** Vrai si le texte mêle majuscules et minuscules : la casse compte alors. */
export function caseMatters(text) {
  const value = String(text ?? '');
  let upper = false;
  let lower = false;
  for (const ch of value) {
    const base = ch.normalize('NFD')[0];
    if (base >= 'A' && base <= 'Z') upper = true;
    else if (base >= 'a' && base <= 'z') lower = true;
    if (upper && lower) return true;
  }
  return false;
}

/**
 * Épelle un texte. Rend un jeton par caractère, dans l'ordre :
 * `{ char, kind, word, pron, letterCase, accents, known }`.
 * `kind` vaut `letter`, `digit`, `punct` ou `unknown` ; un `unknown` n'est
 * jamais omis, c'est tout l'intérêt.
 */
export function toNato(text, { lang = 'en' } = {}) {
  const value = guard(text);
  const L = pickLang(lang);
  const tokens = [];
  for (const ch of value) {                       // itère par point de code
    // Un diacritique isolé se rattache à la lettre qui précède : « e » suivi
    // d'un accent aigu combinant doit dire la même chose que « é » précomposé.
    if (COMBINING.test(ch)) {
      const previous = tokens[tokens.length - 1];
      if (previous && previous.kind === 'letter') {
        previous.char += ch;
        if (own(ACCENT_BY_MARK, ch)) previous.accents.push(ACCENT_BY_MARK[ch].word[L]);
        else previous.known = false;              // diacritique hors table : signalé
        continue;
      }
      tokens.push({ char: ch, kind: 'unknown', word: null, pron: null, letterCase: null, accents: [], known: false });
      continue;
    }
    const decomposed = ch.normalize('NFD');
    const base = decomposed[0];
    const marks = [...decomposed.slice(1)];
    const upper = base.toUpperCase();

    if (/^[a-zA-Z]$/.test(base) && own(LETTER_BY_CHAR, upper)) {
      const entry = LETTER_BY_CHAR[upper];
      const accents = [];
      let known = true;
      for (const mark of marks) {
        if (own(ACCENT_BY_MARK, mark)) accents.push(ACCENT_BY_MARK[mark].word[L]);
        else known = false;                       // diacritique hors table : signalé
      }
      tokens.push({
        char: ch,
        kind: 'letter',
        word: entry.word,
        pron: entry.pron,
        letterCase: base === upper ? 'upper' : 'lower',
        accents,
        known,
      });
      continue;
    }
    if (own(DIGIT_BY_CHAR, ch)) {
      const entry = DIGIT_BY_CHAR[ch];
      tokens.push({ char: ch, kind: 'digit', word: entry.word[L], pron: entry.pron[L], letterCase: null, accents: [], known: true });
      continue;
    }
    if (own(PUNCT_BY_CHAR, ch)) {
      const entry = PUNCT_BY_CHAR[ch];
      tokens.push({ char: ch, kind: 'punct', word: entry.word[L], pron: null, letterCase: null, accents: [], known: true });
      continue;
    }
    tokens.push({ char: ch, kind: 'unknown', word: null, pron: null, letterCase: null, accents: [], known: false });
  }
  return tokens;
}

/** Combien de jetons la table ne sait pas dire complètement. */
export const countUnsupported = (tokens) => tokens.filter((x) => !x.known).length;

/**
 * Assemble les jetons en une ligne dictable.
 * `showCase` : `auto` (seulement si le texte mêle les casses), `always`, `never`.
 */
export function joinTokens(tokens, { sep = ' ', lang = 'en', showCase = 'auto' } = {}) {
  const L = pickLang(lang);
  const spoken = SPOKEN[L];
  const withCase = showCase === 'always'
    || (showCase === 'auto'
        && tokens.some((x) => x.letterCase === 'upper')
        && tokens.some((x) => x.letterCase === 'lower'));
  const parts = [];
  for (const token of tokens) {
    if (token.kind === 'unknown') { parts.push(`[${token.char} ${spoken.unknown}]`); continue; }
    let part = token.word;
    if (token.kind === 'letter') {
      part = token.letterCase === 'lower' ? token.word.toLowerCase() : token.word;
      if (withCase) part = `${token.letterCase === 'upper' ? spoken.upper : spoken.lower} ${part}`;
      if (token.accents.length) part = `${part} (${token.accents.join(', ')})`;
      if (!token.known) part = `${part} [${spoken.unknown}]`;
    }
    parts.push(part);
  }
  return parts.join(String(sep));
}

/** Raccourci : texte -> ligne dictable. */
export function spell(text, options = {}) {
  return joinTokens(toNato(text, options), options);
}

/* ------------------------------ OTAN -> texte ----------------------------- */

/**
 * Relit une suite de mots dictés. Glouton sur le plus long libellé, borné en
 * nombre de mots, sans récursion. Rend `{ text, tokens, unknown }` ; chaque
 * mot non reconnu sort en jeton `unknown` plutôt que d'être avalé.
 */
export function fromNato(text) {
  const value = guard(text);
  const words = value.split(/[\s,;/|·–—]+/).map(normalizeWord).filter(Boolean);
  if (words.length > MAX_WORDS) throw new Error(t('nato.tooManyWords', { max: MAX_WORDS }));

  const tokens = [];
  let pendingCase = null;
  let i = 0;
  while (i < words.length) {
    let matched = null;
    let width = 0;
    for (let n = Math.min(MAX_PHRASE, words.length - i); n >= 1; n--) {
      const key = words.slice(i, i + n).join(' ');
      if (own(REVERSE, key)) { matched = REVERSE[key]; width = n; break; }
    }
    if (!matched) {
      tokens.push({ words: words[i], char: null, kind: 'unknown' });
      pendingCase = null;
      i += 1;
      continue;
    }
    const label = words.slice(i, i + width).join(' ');
    i += width;
    if (matched.kind === 'case') { pendingCase = matched.value; continue; }
    let char = matched.char;
    if (matched.kind === 'letter' && pendingCase === 'lower') char = char.toLowerCase();
    pendingCase = null;
    tokens.push({ words: label, char, kind: matched.kind });
  }
  return {
    text: tokens.map((x) => x.char ?? '').join(''),
    tokens,
    unknown: tokens.filter((x) => x.kind === 'unknown').length,
  };
}
