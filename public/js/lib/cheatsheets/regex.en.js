/* Regular expression cheat sheet (JavaScript syntax), English. Pure data:
   only JSON behind an `export default`.

   Every line carries a minimal example — pattern, subject, what is found —
   and `test/cheatsheet.test.js` compiles that pattern and checks it really
   finds that: a wrong example turns the suite red. To try a pattern of your
   own, the "Regular expressions" tool is next door; nothing is compiled
   here. */

export default {
  "sheet": "regex",
  "lang": "en",
  "groups": [
    {
      "id": "classes",
      "entries": [
        { "id": "dot", "token": ".", "what": "Any character except a line break (see the s flag).", "pattern": "a.c", "subject": "abc", "match": "abc" },
        { "id": "digit", "token": "\\d", "what": "An ASCII digit, 0 to 9.", "pattern": "\\d+", "subject": "lot 42", "match": "42" },
        { "id": "non-digit", "token": "\\D", "what": "Anything but a digit.", "pattern": "\\D+", "subject": "42kg", "match": "kg" },
        { "id": "word", "token": "\\w", "what": "ASCII letter, digit or underscore. No accents, no dashes.", "pattern": "\\w+", "subject": "user_1!", "match": "user_1" },
        { "id": "non-word", "token": "\\W", "what": "Everything \\w leaves out.", "pattern": "\\W", "subject": "a+b", "match": "+" },
        { "id": "space", "token": "\\s", "what": "A space, a tab, a line break.", "pattern": "a\\sb", "subject": "a b", "match": "a b" },
        { "id": "non-space", "token": "\\S", "what": "Anything that is not whitespace.", "pattern": "\\S+", "subject": "  git  ", "match": "git" },
        { "id": "set", "token": "[abc]", "what": "One of these characters, exactly one.", "pattern": "[abc]+", "subject": "cabbage", "match": "cabba" },
        { "id": "negated-set", "token": "[^abc]", "what": "Any character but these. The ^ only negates in first position.", "pattern": "[^abc]+", "subject": "abcdef", "match": "def" },
        { "id": "range", "token": "[a-z]", "what": "A character range, both ends included.", "pattern": "[a-z]+", "subject": "HTTP2xx", "match": "xx" },
        { "id": "unicode-prop", "token": "\\p{L}", "what": "A Unicode property, here \"letter\". Requires the u flag.", "pattern": "\\p{L}+", "flags": "u", "subject": "été 2026", "match": "été" },
        { "id": "escape", "token": "\\.", "what": "A backslash strips the next character of its power.", "pattern": "\\.js$", "subject": "index.js", "match": ".js" }
      ]
    },
    {
      "id": "quantifiers",
      "entries": [
        { "id": "star", "token": "*", "what": "Zero times or more.", "pattern": "ab*", "subject": "ac", "match": "a" },
        { "id": "plus", "token": "+", "what": "Once or more.", "pattern": "ab+", "subject": "abbb", "match": "abbb" },
        { "id": "opt", "token": "?", "what": "Zero or one time: what precedes becomes optional.", "pattern": "colou?r", "subject": "color", "match": "color" },
        { "id": "exact", "token": "{n}", "what": "Exactly n times.", "pattern": "\\d{4}", "subject": "in 2026", "match": "2026" },
        { "id": "at-least", "token": "{n,}", "what": "At least n times, no ceiling.", "pattern": "\\d{2,}", "subject": "1 23456", "match": "23456" },
        { "id": "between", "token": "{n,m}", "what": "Between n and m times. No spaces inside the braces.", "pattern": "\\d{2,3}", "subject": "12345", "match": "123" },
        { "id": "greedy", "token": "greedy", "what": "By default a quantifier takes as much as it can.", "pattern": "<.+>", "subject": "<a><b>", "match": "<a><b>" },
        { "id": "lazy-star", "token": "*?", "what": "Lazy: takes as little as it can.", "pattern": "<.*?>", "subject": "<a><b>", "match": "<a>" },
        { "id": "lazy-plus", "token": "+?", "what": "Once or more, but as little as possible.", "pattern": "a.+?c", "subject": "abcbc", "match": "abc" },
        { "id": "lazy-between", "token": "{n,m}?", "what": "The lazy form of a range: n times, then stop if that is enough.", "pattern": "\\d{2,4}?", "subject": "12345", "match": "12" },
        { "id": "group-quantified", "token": "(?:…)+", "what": "A quantifier applies to what immediately precedes it: group to repeat more than one character.", "pattern": "(?:ab)+", "subject": "ababc", "match": "abab" },
        { "id": "backtracking", "token": "(a+)+b", "what": "Two quantifiers nested over the same material: backtracking explodes. Avoid on input you do not control.", "pattern": "(a+)+b", "subject": "aaab", "match": "aaab" }
      ]
    },
    {
      "id": "anchors",
      "entries": [
        { "id": "start", "token": "^", "what": "The start of the string; the start of a line with the m flag.", "pattern": "^git", "subject": "git push", "match": "git" },
        { "id": "end", "token": "$", "what": "The end of the string; the end of a line with the m flag.", "pattern": "js$", "subject": "app.js", "match": "js" },
        { "id": "multiline-start", "token": "^ (with m)", "what": "With m, the anchor applies to every line.", "pattern": "^b", "flags": "m", "subject": "a\nb", "match": "b" },
        { "id": "word-boundary", "token": "\\b", "what": "A word boundary: between \\w and anything else. Consumes nothing.", "pattern": "\\bcat\\b", "subject": "the cat sat", "match": "cat" },
        { "id": "non-boundary", "token": "\\B", "what": "The opposite: anywhere there is no word boundary.", "pattern": "\\Bcat", "subject": "concat", "match": "cat" },
        { "id": "whole-string", "token": "^…$", "what": "Both anchors together: validate the whole string instead of finding a piece of it.", "pattern": "^[a-z]+$", "subject": "slug", "match": "slug" }
      ]
    },
    {
      "id": "groups",
      "entries": [
        { "id": "capture", "token": "(…)", "what": "Capturing group: read back as $1, or from the result array.", "pattern": "(\\d{4})-(\\d{2})", "subject": "2026-08", "match": "2026-08" },
        { "id": "non-capture", "token": "(?:…)", "what": "Non-capturing group: group without taking a number.", "pattern": "(?:ab)+c", "subject": "ababc", "match": "ababc" },
        { "id": "alternation", "token": "|", "what": "One or the other. Its reach goes to the nearest group.", "pattern": "cat|dog", "subject": "a dog", "match": "dog" },
        { "id": "grouped-alternation", "token": "(a|b)", "what": "Group an alternation to bound its reach.", "pattern": "^(https?)://", "subject": "https://example", "match": "https://" },
        { "id": "optional-group", "token": "(…)?", "what": "An optional group: when absent, its capture is undefined.", "pattern": "v(\\d+)(?:\\.(\\d+))?", "subject": "v2", "match": "v2" },
        { "id": "nested", "token": "((…)…)", "what": "Nested groups: numbered in the order of their opening parentheses.", "pattern": "((\\d)\\d)", "subject": "42", "match": "42" }
      ]
    },
    {
      "id": "backrefs",
      "entries": [
        { "id": "backref-1", "token": "\\1", "what": "Recalls what the first group captured: here, a doubled character.", "pattern": "(\\w)\\1", "subject": "letter", "match": "tt" },
        { "id": "backref-2", "token": "\\2", "what": "The second group. Numbering follows the opening parentheses.", "pattern": "(\\w)(\\w)\\2\\1", "subject": "abba", "match": "abba" },
        { "id": "backref-word", "token": "\\b(\\w+) \\1\\b", "what": "The everyday use: finding a word typed twice in a row.", "pattern": "\\b(\\w+) \\1\\b", "subject": "the the text", "match": "the the" },
        { "id": "replace-1", "token": "$1", "what": "In replace(), recalls the first group: replace(/(\\w+)@/, '$1 at ').", "pattern": "(\\w+)@", "subject": "me@example", "match": "me@" },
        { "id": "replace-all", "token": "$&", "what": "In replace(), the whole match. $$ writes a literal dollar sign.", "pattern": "\\d+", "subject": "price 42", "match": "42" },
        { "id": "replace-before", "token": "$` and $'", "what": "In replace(), what precedes and what follows the match.", "pattern": "b", "subject": "abc", "match": "b" }
      ]
    },
    {
      "id": "named",
      "entries": [
        { "id": "named-group", "token": "(?<name>…)", "what": "Named group: read back as result.groups.name, easier than a number.", "pattern": "(?<year>\\d{4})-(?<month>\\d{2})", "subject": "2026-08", "match": "2026-08" },
        { "id": "named-backref", "token": "\\k<name>", "what": "A backreference to a named group.", "pattern": "(?<c>\\w)\\k<c>", "subject": "letter", "match": "tt" },
        { "id": "named-replace", "token": "$<name>", "what": "In replace(), recalls a named group: replace(re, '$<month>/$<year>').", "pattern": "(?<year>\\d{4})-(?<month>\\d{2})", "subject": "2026-08", "match": "2026-08" },
        { "id": "named-optional", "token": "(?<name>…)?", "what": "An absent named group leaves its key undefined, not missing.", "pattern": "(?<proto>https?)?://", "subject": "://x", "match": "://" },
        { "id": "named-groups-object", "token": "result.groups", "what": "The named-group object has no prototype; with no named group at all it is undefined.", "pattern": "(?<word>\\w+)", "subject": "hello", "match": "hello" }
      ]
    },
    {
      "id": "lookaround",
      "entries": [
        { "id": "lookahead", "token": "(?=…)", "what": "Positive lookahead: what follows must match, without being taken.", "pattern": "\\d+(?= €)", "subject": "12 €", "match": "12" },
        { "id": "neg-lookahead", "token": "(?!…)", "what": "Negative lookahead: what follows must not match.", "pattern": "foo(?!bar)", "subject": "foobaz", "match": "foo" },
        { "id": "lookbehind", "token": "(?<=…)", "what": "Positive lookbehind: what precedes must match.", "pattern": "(?<=\\$)\\d+", "subject": "$42", "match": "42" },
        { "id": "neg-lookbehind", "token": "(?<!…)", "what": "Negative lookbehind: what precedes must not match.", "pattern": "(?<!\\$)\\d\\d", "subject": "€42", "match": "42" },
        { "id": "password-rule", "token": "^(?=.*\\d)", "what": "The everyday use: several lookaheads up front to require several things at once.", "pattern": "^(?=.*\\d)(?=.*[a-z]).{6,}$", "subject": "password1", "match": "password1" },
        { "id": "zero-width", "token": "zero width", "what": "A lookaround consumes nothing: the cursor stays put, which is what lets you chain several.", "pattern": "(?=ab)a", "subject": "ab", "match": "a" }
      ]
    },
    {
      "id": "flags",
      "entries": [
        { "id": "flag-g", "token": "g", "what": "Global: every occurrence. Required by matchAll() and by replaceAll() with an expression.", "pattern": "a", "flags": "g", "subject": "aa", "match": "a" },
        { "id": "flag-i", "token": "i", "what": "Case insensitive.", "pattern": "git", "flags": "i", "subject": "GIT", "match": "GIT" },
        { "id": "flag-m", "token": "m", "what": "Multiline: ^ and $ apply to each line.", "pattern": "^b", "flags": "m", "subject": "a\nb", "match": "b" },
        { "id": "flag-s", "token": "s", "what": "The dot takes line breaks too (dotAll).", "pattern": "a.b", "flags": "s", "subject": "a\nb", "match": "a\nb" },
        { "id": "flag-u", "token": "u", "what": "Unicode: \\p{…}, code points beyond the basic plane, strict escapes.", "pattern": "\\p{Lu}", "flags": "u", "subject": "aÉ", "match": "É" },
        { "id": "flag-v", "token": "v", "what": "Extended Unicode: set operations inside a class, here \"letter, minus a-z\".", "pattern": "[\\p{L}--[a-z]]", "flags": "v", "subject": "aÉ", "match": "É" },
        { "id": "flag-y", "token": "y", "what": "Sticky: the search starts exactly at lastIndex and does not move forward.", "pattern": "ab", "flags": "y", "subject": "abab", "match": "ab" },
        { "id": "flag-d", "token": "d", "what": "Indices: the result carries .indices, the position of each group.", "pattern": "(b)", "flags": "d", "subject": "ab", "match": "b" },
        { "id": "flag-state", "token": "lastIndex", "what": "With g or y an expression keeps its position between two test() calls: never share such a literal.", "pattern": "a", "flags": "g", "subject": "aa", "match": "a" }
      ]
    }
  ]
};
