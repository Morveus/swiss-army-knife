/* Aide-mémoire des expressions régulières (syntaxe JavaScript), français.
   Données pures : seulement du JSON derrière un `export default`.

   Chaque ligne porte un exemple minimal — motif, sujet, ce qui est trouvé —
   et `test/cheatsheet.test.js` compile ce motif puis vérifie qu'il trouve
   bien ça : un exemple faux fait rougir la suite. Pour essayer un motif à
   soi, l'outil « Expressions régulières » est à côté ; rien n'est compilé
   ici. */

export default {
  "sheet": "regex",
  "lang": "fr",
  "groups": [
    {
      "id": "classes",
      "entries": [
        { "id": "dot", "token": ".", "what": "N'importe quel caractère, sauf un saut de ligne (voir le drapeau s).", "pattern": "a.c", "subject": "abc", "match": "abc" },
        { "id": "digit", "token": "\\d", "what": "Un chiffre ASCII, de 0 à 9.", "pattern": "\\d+", "subject": "lot 42", "match": "42" },
        { "id": "non-digit", "token": "\\D", "what": "Tout sauf un chiffre.", "pattern": "\\D+", "subject": "42kg", "match": "kg" },
        { "id": "word", "token": "\\w", "what": "Lettre ASCII, chiffre ou souligné. Ni accent, ni tiret.", "pattern": "\\w+", "subject": "user_1!", "match": "user_1" },
        { "id": "non-word", "token": "\\W", "what": "Tout ce que \\w ne prend pas.", "pattern": "\\W", "subject": "a+b", "match": "+" },
        { "id": "space", "token": "\\s", "what": "Une espace, une tabulation, un saut de ligne.", "pattern": "a\\sb", "subject": "a b", "match": "a b" },
        { "id": "non-space", "token": "\\S", "what": "Tout ce qui n'est pas une espace.", "pattern": "\\S+", "subject": "  git  ", "match": "git" },
        { "id": "set", "token": "[abc]", "what": "L'un de ces caractères, un seul.", "pattern": "[abc]+", "subject": "cabbage", "match": "cabba" },
        { "id": "negated-set", "token": "[^abc]", "what": "Tout caractère sauf ceux-là. Le ^ ne nie qu'en première position.", "pattern": "[^abc]+", "subject": "abcdef", "match": "def" },
        { "id": "range", "token": "[a-z]", "what": "Un intervalle de caractères, bornes comprises.", "pattern": "[a-z]+", "subject": "HTTP2xx", "match": "xx" },
        { "id": "unicode-prop", "token": "\\p{L}", "what": "Une propriété Unicode, ici « lettre ». Exige le drapeau u.", "pattern": "\\p{L}+", "flags": "u", "subject": "été 2026", "match": "été" },
        { "id": "escape", "token": "\\.", "what": "Une barre oblique inverse ôte son pouvoir au caractère suivant.", "pattern": "\\.js$", "subject": "index.js", "match": ".js" }
      ]
    },
    {
      "id": "quantifiers",
      "entries": [
        { "id": "star", "token": "*", "what": "Zéro fois ou plus.", "pattern": "ab*", "subject": "ac", "match": "a" },
        { "id": "plus", "token": "+", "what": "Une fois ou plus.", "pattern": "ab+", "subject": "abbb", "match": "abbb" },
        { "id": "opt", "token": "?", "what": "Zéro ou une fois : ce qui précède devient facultatif.", "pattern": "colou?r", "subject": "color", "match": "color" },
        { "id": "exact", "token": "{n}", "what": "Exactement n fois.", "pattern": "\\d{4}", "subject": "en 2026", "match": "2026" },
        { "id": "at-least", "token": "{n,}", "what": "Au moins n fois, sans plafond.", "pattern": "\\d{2,}", "subject": "1 23456", "match": "23456" },
        { "id": "between", "token": "{n,m}", "what": "Entre n et m fois. Aucune espace dans les accolades.", "pattern": "\\d{2,3}", "subject": "12345", "match": "123" },
        { "id": "greedy", "token": "gourmand", "what": "Par défaut, un quantificateur prend le plus possible.", "pattern": "<.+>", "subject": "<a><b>", "match": "<a><b>" },
        { "id": "lazy-star", "token": "*?", "what": "Paresseux : prend le moins possible.", "pattern": "<.*?>", "subject": "<a><b>", "match": "<a>" },
        { "id": "lazy-plus", "token": "+?", "what": "Une fois ou plus, mais le moins possible.", "pattern": "a.+?c", "subject": "abcbc", "match": "abc" },
        { "id": "lazy-between", "token": "{n,m}?", "what": "La forme paresseuse d'un intervalle : n fois, puis on s'arrête si ça suffit.", "pattern": "\\d{2,4}?", "subject": "12345", "match": "12" },
        { "id": "group-quantified", "token": "(?:…)+", "what": "Un quantificateur porte sur ce qui le précède immédiatement : grouper pour répéter plusieurs caractères.", "pattern": "(?:ab)+", "subject": "ababc", "match": "abab" },
        { "id": "backtracking", "token": "(a+)+b", "what": "Deux quantificateurs imbriqués sur la même matière : le retour arrière explose. À éviter sur une entrée non maîtrisée.", "pattern": "(a+)+b", "subject": "aaab", "match": "aaab" }
      ]
    },
    {
      "id": "anchors",
      "entries": [
        { "id": "start", "token": "^", "what": "Le début du texte ; le début d'une ligne avec le drapeau m.", "pattern": "^git", "subject": "git push", "match": "git" },
        { "id": "end", "token": "$", "what": "La fin du texte ; la fin d'une ligne avec le drapeau m.", "pattern": "js$", "subject": "app.js", "match": "js" },
        { "id": "multiline-start", "token": "^ (avec m)", "what": "Avec m, l'ancre s'applique à chaque ligne.", "pattern": "^b", "flags": "m", "subject": "a\nb", "match": "b" },
        { "id": "word-boundary", "token": "\\b", "what": "Une frontière de mot : entre \\w et autre chose. Ne consomme rien.", "pattern": "\\bcat\\b", "subject": "the cat sat", "match": "cat" },
        { "id": "non-boundary", "token": "\\B", "what": "L'inverse : partout où il n'y a pas de frontière de mot.", "pattern": "\\Bcat", "subject": "concat", "match": "cat" },
        { "id": "whole-string", "token": "^…$", "what": "Les deux ancres ensemble : valider tout le texte, et pas seulement en trouver un morceau.", "pattern": "^[a-z]+$", "subject": "slug", "match": "slug" }
      ]
    },
    {
      "id": "groups",
      "entries": [
        { "id": "capture", "token": "(…)", "what": "Groupe capturant : relu ensuite en $1, ou dans le tableau du résultat.", "pattern": "(\\d{4})-(\\d{2})", "subject": "2026-08", "match": "2026-08" },
        { "id": "non-capture", "token": "(?:…)", "what": "Groupe non capturant : grouper sans occuper un numéro.", "pattern": "(?:ab)+c", "subject": "ababc", "match": "ababc" },
        { "id": "alternation", "token": "|", "what": "L'un ou l'autre. La portée va au groupe le plus proche.", "pattern": "cat|dog", "subject": "a dog", "match": "dog" },
        { "id": "grouped-alternation", "token": "(a|b)", "what": "Grouper une alternative pour en borner la portée.", "pattern": "^(https?)://", "subject": "https://exemple", "match": "https://" },
        { "id": "optional-group", "token": "(…)?", "what": "Un groupe facultatif : absent, sa capture vaut undefined.", "pattern": "v(\\d+)(?:\\.(\\d+))?", "subject": "v2", "match": "v2" },
        { "id": "nested", "token": "((…)…)", "what": "Groupes imbriqués : numérotés dans l'ordre des parenthèses ouvrantes.", "pattern": "((\\d)\\d)", "subject": "42", "match": "42" }
      ]
    },
    {
      "id": "backrefs",
      "entries": [
        { "id": "backref-1", "token": "\\1", "what": "Rappelle ce que le premier groupe a capturé : ici, un caractère doublé.", "pattern": "(\\w)\\1", "subject": "letter", "match": "tt" },
        { "id": "backref-2", "token": "\\2", "what": "Le deuxième groupe. La numérotation suit les parenthèses ouvrantes.", "pattern": "(\\w)(\\w)\\2\\1", "subject": "abba", "match": "abba" },
        { "id": "backref-word", "token": "\\b(\\w+) \\1\\b", "what": "L'usage courant : trouver un mot répété deux fois de suite.", "pattern": "\\b(\\w+) \\1\\b", "subject": "un un texte", "match": "un un" },
        { "id": "replace-1", "token": "$1", "what": "Dans replace(), rappelle le premier groupe : replace(/(\\w+)@/, '$1 chez ').", "pattern": "(\\w+)@", "subject": "moi@exemple", "match": "moi@" },
        { "id": "replace-all", "token": "$&", "what": "Dans replace(), tout ce qui a été trouvé. $$ écrit un dollar littéral.", "pattern": "\\d+", "subject": "prix 42", "match": "42" },
        { "id": "replace-before", "token": "$` et $'", "what": "Dans replace(), ce qui précède et ce qui suit ce qui a été trouvé.", "pattern": "b", "subject": "abc", "match": "b" }
      ]
    },
    {
      "id": "named",
      "entries": [
        { "id": "named-group", "token": "(?<nom>…)", "what": "Groupe nommé : relu en resultat.groups.nom, plus lisible qu'un numéro.", "pattern": "(?<annee>\\d{4})-(?<mois>\\d{2})", "subject": "2026-08", "match": "2026-08" },
        { "id": "named-backref", "token": "\\k<nom>", "what": "Référence arrière vers un groupe nommé.", "pattern": "(?<c>\\w)\\k<c>", "subject": "letter", "match": "tt" },
        { "id": "named-replace", "token": "$<nom>", "what": "Dans replace(), rappelle un groupe nommé : replace(re, '$<mois>/$<annee>').", "pattern": "(?<annee>\\d{4})-(?<mois>\\d{2})", "subject": "2026-08", "match": "2026-08" },
        { "id": "named-optional", "token": "(?<nom>…)?", "what": "Un groupe nommé absent laisse sa clé à undefined, pas absente.", "pattern": "(?<proto>https?)?://", "subject": "://x", "match": "://" },
        { "id": "named-groups-object", "token": "resultat.groups", "what": "L'objet des groupes nommés est sans prototype ; sans aucun groupe nommé, il vaut undefined.", "pattern": "(?<mot>\\w+)", "subject": "salut", "match": "salut" }
      ]
    },
    {
      "id": "lookaround",
      "entries": [
        { "id": "lookahead", "token": "(?=…)", "what": "Assertion avant positive : ce qui suit doit correspondre, sans être pris.", "pattern": "\\d+(?= €)", "subject": "12 €", "match": "12" },
        { "id": "neg-lookahead", "token": "(?!…)", "what": "Assertion avant négative : ce qui suit ne doit pas correspondre.", "pattern": "foo(?!bar)", "subject": "foobaz", "match": "foo" },
        { "id": "lookbehind", "token": "(?<=…)", "what": "Assertion arrière positive : ce qui précède doit correspondre.", "pattern": "(?<=\\$)\\d+", "subject": "$42", "match": "42" },
        { "id": "neg-lookbehind", "token": "(?<!…)", "what": "Assertion arrière négative : ce qui précède ne doit pas correspondre.", "pattern": "(?<!\\$)\\d\\d", "subject": "€42", "match": "42" },
        { "id": "password-rule", "token": "^(?=.*\\d)", "what": "L'usage courant : plusieurs assertions au début pour exiger la présence de plusieurs choses.", "pattern": "^(?=.*\\d)(?=.*[a-z]).{6,}$", "subject": "motdepasse1", "match": "motdepasse1" },
        { "id": "zero-width", "token": "largeur nulle", "what": "Une assertion ne consomme rien : le curseur ne bouge pas, ce qui permet d'en enchaîner plusieurs.", "pattern": "(?=ab)a", "subject": "ab", "match": "a" }
      ]
    },
    {
      "id": "flags",
      "entries": [
        { "id": "flag-g", "token": "g", "what": "Global : toutes les occurrences. Nécessaire à matchAll() et à replaceAll() avec une expression.", "pattern": "a", "flags": "g", "subject": "aa", "match": "a" },
        { "id": "flag-i", "token": "i", "what": "Insensible à la casse.", "pattern": "git", "flags": "i", "subject": "GIT", "match": "GIT" },
        { "id": "flag-m", "token": "m", "what": "Multiligne : ^ et $ s'appliquent à chaque ligne.", "pattern": "^b", "flags": "m", "subject": "a\nb", "match": "b" },
        { "id": "flag-s", "token": "s", "what": "Le point prend aussi le saut de ligne (dotAll).", "pattern": "a.b", "flags": "s", "subject": "a\nb", "match": "a\nb" },
        { "id": "flag-u", "token": "u", "what": "Unicode : \\p{…}, les points de code hors du plan de base, les échappements stricts.", "pattern": "\\p{Lu}", "flags": "u", "subject": "aÉ", "match": "É" },
        { "id": "flag-v", "token": "v", "what": "Unicode étendu : opérations d'ensembles dans une classe, ici « lettre, sauf a-z ».", "pattern": "[\\p{L}--[a-z]]", "flags": "v", "subject": "aÉ", "match": "É" },
        { "id": "flag-y", "token": "y", "what": "Collant : la recherche part exactement de lastIndex, sans avancer.", "pattern": "ab", "flags": "y", "subject": "abab", "match": "ab" },
        { "id": "flag-d", "token": "d", "what": "Indices : le résultat porte .indices, position de chaque groupe.", "pattern": "(b)", "flags": "d", "subject": "ab", "match": "b" },
        { "id": "flag-state", "token": "lastIndex", "what": "Avec g ou y, une expression garde sa position entre deux test() : ne pas réutiliser un littéral partagé.", "pattern": "a", "flags": "g", "subject": "aa", "match": "a" }
      ]
    }
  ]
};
