/* Non-ASCII characters that are read as ASCII.

   The Unicode consortium publishes a `confusables.txt` of several thousand
   lines; embedding it whole would weigh more than the whole application. What
   is kept here is the part that actually matters for the attacks this tool
   exists to reveal: a character borrowed from another script, dropped into a
   word, a domain name or an identifier so that the eye reads `paypal` where
   the machine reads something else.

   Everything that folds down to ASCII on its own — fullwidth forms,
   mathematical alphabets, ligatures, circled letters — is *not* listed: the
   detector finds those by compatibility normalisation (NFKC), which is exact
   and costs nothing. This table is therefore only the residue NFKC leaves
   behind, namely the cross-script lookalikes.

   One row = one character, its ASCII reading, and its Unicode name. The names
   are the Unicode ones: they are identifiers, not prose, and stay in English
   in every language of the interface. */

export const CONFUSABLE_ROWS = [
  /* ------------------------------- Cyrillic ------------------------------ */
  ['а', 'a', 'CYRILLIC SMALL LETTER A'],
  ['е', 'e', 'CYRILLIC SMALL LETTER IE'],
  ['о', 'o', 'CYRILLIC SMALL LETTER O'],
  ['р', 'p', 'CYRILLIC SMALL LETTER ER'],
  ['с', 'c', 'CYRILLIC SMALL LETTER ES'],
  ['у', 'y', 'CYRILLIC SMALL LETTER U'],
  ['х', 'x', 'CYRILLIC SMALL LETTER HA'],
  ['ѕ', 's', 'CYRILLIC SMALL LETTER DZE'],
  ['і', 'i', 'CYRILLIC SMALL LETTER BYELORUSSIAN-UKRAINIAN I'],
  ['ј', 'j', 'CYRILLIC SMALL LETTER JE'],
  ['һ', 'h', 'CYRILLIC SMALL LETTER SHHA'],
  ['ԁ', 'd', 'CYRILLIC SMALL LETTER KOMI DE'],
  ['ԛ', 'q', 'CYRILLIC SMALL LETTER QA'],
  ['ԝ', 'w', 'CYRILLIC SMALL LETTER WE'],
  ['А', 'A', 'CYRILLIC CAPITAL LETTER A'],
  ['В', 'B', 'CYRILLIC CAPITAL LETTER VE'],
  ['Е', 'E', 'CYRILLIC CAPITAL LETTER IE'],
  ['К', 'K', 'CYRILLIC CAPITAL LETTER KA'],
  ['М', 'M', 'CYRILLIC CAPITAL LETTER EM'],
  ['Н', 'H', 'CYRILLIC CAPITAL LETTER EN'],
  ['О', 'O', 'CYRILLIC CAPITAL LETTER O'],
  ['Р', 'P', 'CYRILLIC CAPITAL LETTER ER'],
  ['С', 'C', 'CYRILLIC CAPITAL LETTER ES'],
  ['Т', 'T', 'CYRILLIC CAPITAL LETTER TE'],
  ['У', 'Y', 'CYRILLIC CAPITAL LETTER U'],
  ['Х', 'X', 'CYRILLIC CAPITAL LETTER HA'],
  ['Ѕ', 'S', 'CYRILLIC CAPITAL LETTER DZE'],
  ['І', 'I', 'CYRILLIC CAPITAL LETTER BYELORUSSIAN-UKRAINIAN I'],
  ['Ј', 'J', 'CYRILLIC CAPITAL LETTER JE'],
  ['Ү', 'Y', 'CYRILLIC CAPITAL LETTER STRAIGHT U'],
  ['Ԛ', 'Q', 'CYRILLIC CAPITAL LETTER QA'],
  ['Ԝ', 'W', 'CYRILLIC CAPITAL LETTER WE'],
  ['З', '3', 'CYRILLIC CAPITAL LETTER ZE'],
  ['Б', '6', 'CYRILLIC CAPITAL LETTER BE'],

  /* --------------------------------- Greek ------------------------------- */
  ['α', 'a', 'GREEK SMALL LETTER ALPHA'],
  ['ο', 'o', 'GREEK SMALL LETTER OMICRON'],
  ['ρ', 'p', 'GREEK SMALL LETTER RHO'],
  ['υ', 'u', 'GREEK SMALL LETTER UPSILON'],
  ['ν', 'v', 'GREEK SMALL LETTER NU'],
  ['χ', 'x', 'GREEK SMALL LETTER CHI'],
  ['ι', 'i', 'GREEK SMALL LETTER IOTA'],
  ['κ', 'k', 'GREEK SMALL LETTER KAPPA'],
  ['ε', 'e', 'GREEK SMALL LETTER EPSILON'],
  ['Α', 'A', 'GREEK CAPITAL LETTER ALPHA'],
  ['Β', 'B', 'GREEK CAPITAL LETTER BETA'],
  ['Ε', 'E', 'GREEK CAPITAL LETTER EPSILON'],
  ['Ζ', 'Z', 'GREEK CAPITAL LETTER ZETA'],
  ['Η', 'H', 'GREEK CAPITAL LETTER ETA'],
  ['Ι', 'I', 'GREEK CAPITAL LETTER IOTA'],
  ['Κ', 'K', 'GREEK CAPITAL LETTER KAPPA'],
  ['Μ', 'M', 'GREEK CAPITAL LETTER MU'],
  ['Ν', 'N', 'GREEK CAPITAL LETTER NU'],
  ['Ο', 'O', 'GREEK CAPITAL LETTER OMICRON'],
  ['Ρ', 'P', 'GREEK CAPITAL LETTER RHO'],
  ['Τ', 'T', 'GREEK CAPITAL LETTER TAU'],
  ['Υ', 'Y', 'GREEK CAPITAL LETTER UPSILON'],
  ['Χ', 'X', 'GREEK CAPITAL LETTER CHI'],
  ['ϳ', 'j', 'GREEK LETTER YOT'],
  ['ϝ', 'f', 'GREEK SMALL LETTER DIGAMMA'],

  /* ------------------------------- Armenian ------------------------------ */
  ['օ', 'o', 'ARMENIAN SMALL LETTER OH'],
  ['ո', 'n', 'ARMENIAN SMALL LETTER VO'],
  ['ս', 'u', 'ARMENIAN SMALL LETTER SEH'],
  ['հ', 'h', 'ARMENIAN SMALL LETTER HO'],
  ['ք', 'p', 'ARMENIAN SMALL LETTER KEH'],
  ['գ', 'q', 'ARMENIAN SMALL LETTER GHAT'],
  ['ջ', 'j', 'ARMENIAN SMALL LETTER JHEH'],
  ['ա', 'w', 'ARMENIAN SMALL LETTER AYB'],
  ['Օ', 'O', 'ARMENIAN CAPITAL LETTER OH'],
  ['Փ', 'P', 'ARMENIAN CAPITAL LETTER PIWR'],
  ['Տ', 'S', 'ARMENIAN CAPITAL LETTER TIWN'],
  ['Գ', 'F', 'ARMENIAN CAPITAL LETTER GIM'],

  /* ------------------------------- Cherokee ------------------------------ */
  ['Ꭺ', 'A', 'CHEROKEE LETTER GO'],
  ['Ꮋ', 'E', 'CHEROKEE LETTER GV'],
  ['Ꭱ', 'D', 'CHEROKEE LETTER A'],
  ['Ꮐ', 'G', 'CHEROKEE LETTER NAH'],
  ['Ꭲ', 'R', 'CHEROKEE LETTER E'],
  ['Ꮃ', 'W', 'CHEROKEE LETTER LA'],
  ['Ꮮ', 'L', 'CHEROKEE LETTER TLE'],
  ['Ꮩ', 'V', 'CHEROKEE LETTER DO'],
  ['Ꮟ', 'b', 'CHEROKEE LETTER SI'],
  ['Ꮢ', 'T', 'CHEROKEE LETTER DE'],


  /* -------------------------- Latin, but not ASCII ----------------------- */
  ['ı', 'i', 'LATIN SMALL LETTER DOTLESS I'],
  ['ɡ', 'g', 'LATIN SMALL LETTER SCRIPT G'],
  ['ł', 'l', 'LATIN SMALL LETTER L WITH STROKE'],
  ['ǀ', 'l', 'LATIN LETTER DENTAL CLICK'],
  ['ɩ', 'i', 'LATIN SMALL LETTER IOTA'],
  ['ɪ', 'i', 'LATIN LETTER SMALL CAPITAL I'],
  ['ʀ', 'R', 'LATIN LETTER SMALL CAPITAL R'],
  ['ᴏ', 'O', 'LATIN LETTER SMALL CAPITAL O'],
  ['Ɑ', 'A', 'LATIN CAPITAL LETTER ALPHA'],
  ['ꜱ', 's', 'LATIN LETTER SMALL CAPITAL S'],
  ['ẞ', 'B', 'LATIN CAPITAL LETTER SHARP S'],

  /* -------------------- Punctuation, dashes, quotation marks ------------- */
  ['‘', "'", 'LEFT SINGLE QUOTATION MARK'],
  ['’', "'", 'RIGHT SINGLE QUOTATION MARK'],
  ['‚', ',', 'SINGLE LOW-9 QUOTATION MARK'],
  ['‛', "'", 'SINGLE HIGH-REVERSED-9 QUOTATION MARK'],
  ['“', '"', 'LEFT DOUBLE QUOTATION MARK'],
  ['”', '"', 'RIGHT DOUBLE QUOTATION MARK'],
  ['„', '"', 'DOUBLE LOW-9 QUOTATION MARK'],
  ['′', "'", 'PRIME'],
  ['″', '"', 'DOUBLE PRIME'],
  ['´', "'", 'ACUTE ACCENT'],
  ['ʹ', "'", 'MODIFIER LETTER PRIME'],
  ['ʼ', "'", 'MODIFIER LETTER APOSTROPHE'],
  ['‐', '-', 'HYPHEN'],
  ['‑', '-', 'NON-BREAKING HYPHEN'],
  ['‒', '-', 'FIGURE DASH'],
  ['–', '-', 'EN DASH'],
  ['—', '-', 'EM DASH'], // em-dash-allow : le caractère est ici la donnée, pas la ponctuation
  ['―', '-', 'HORIZONTAL BAR'],
  ['−', '-', 'MINUS SIGN'],
  ['⁃', '-', 'HYPHEN BULLET'],
  ['﹘', '-', 'SMALL EM DASH'],
  ['․', '.', 'ONE DOT LEADER'],
  ['。', '.', 'IDEOGRAPHIC FULL STOP'],
  ['։', ':', 'ARMENIAN FULL STOP'],
  ['׃', ':', 'HEBREW PUNCTUATION SOF PASUQ'],
  ['∶', ':', 'RATIO'],
  [';', ';', 'GREEK QUESTION MARK'],
  ['⁄', '/', 'FRACTION SLASH'],
  ['∕', '/', 'DIVISION SLASH'],
  ['⧸', '/', 'BIG SOLIDUS'],
  ['∖', '\\', 'SET MINUS'],
  ['⧵', '\\', 'REVERSE SOLIDUS OPERATOR'],
  ['∣', '|', 'DIVIDES'],
  ['❘', '|', 'LIGHT VERTICAL BAR'],
  ['¦', '|', 'BROKEN BAR'],
  ['˜', '~', 'SMALL TILDE'],
  ['∼', '~', 'TILDE OPERATOR'],
  ['∗', '*', 'ASTERISK OPERATOR'],
  ['‹', '<', 'SINGLE LEFT-POINTING ANGLE QUOTATION MARK'],
  ['›', '>', 'SINGLE RIGHT-POINTING ANGLE QUOTATION MARK'],
  ['〈', '<', 'LEFT-POINTING ANGLE BRACKET'],
  ['〉', '>', 'RIGHT-POINTING ANGLE BRACKET'],
  ['〈', '<', 'LEFT ANGLE BRACKET'],
  ['〉', '>', 'RIGHT ANGLE BRACKET'],
  ['⸺', '-', 'TWO-EM DASH'],
  ['･', '.', 'HALFWIDTH KATAKANA MIDDLE DOT'],
  ['・', '.', 'KATAKANA MIDDLE DOT'],
  ['،', ',', 'ARABIC COMMA'],
  ['٫', ',', 'ARABIC DECIMAL SEPARATOR'],
  ['‟', '"', 'DOUBLE HIGH-REVERSED-9 QUOTATION MARK'],
  ['«', '"', 'LEFT-POINTING DOUBLE ANGLE QUOTATION MARK'],
  ['»', '"', 'RIGHT-POINTING DOUBLE ANGLE QUOTATION MARK'],

  /* -------------------------------- Digits ------------------------------- */
  ['۰', '0', 'EXTENDED ARABIC-INDIC DIGIT ZERO'],
  ['٠', '0', 'ARABIC-INDIC DIGIT ZERO'],
  ['〇', '0', 'IDEOGRAPHIC NUMBER ZERO'],
  ['٥', '0', 'ARABIC-INDIC DIGIT FIVE'],
  ['۱', '1', 'EXTENDED ARABIC-INDIC DIGIT ONE'],
  ['١', '1', 'ARABIC-INDIC DIGIT ONE'],
  ['⳽', '5', 'COPTIC FRACTION ONE HALF'],
];

/** char -> { ascii, name }. Built once, frozen, no prototype in the way. */
export const CONFUSABLES = (() => {
  const map = new Map();
  for (const [ch, ascii, name] of CONFUSABLE_ROWS) if (!map.has(ch)) map.set(ch, { ascii, name });
  return map;
})();
