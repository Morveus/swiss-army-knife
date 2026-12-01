/* HTML → Markdown: the conversion, its edge cases, and hostile input.

   The converter is pure — a string in, a string and a report out — so every
   guarantee the tool claims is checked here rather than through a browser.
   The security half of the file is the part that matters: what must not come
   out of a paste is pinned as tightly as what must. */

import test from 'node:test';
import assert from 'node:assert/strict';

import { convert, htmlToMarkdown, LIMITS, MarkdownError } from '../public/js/lib/html-markdown.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const md = (html, options) => htmlToMarkdown(html, options).trimEnd();

/* --------------------------------- structure -------------------------------- */

test('titres — les six niveaux, et rien pour un titre vide', () => {
  assert.equal(md('<h1>Un</h1><h3>Trois</h3><h6>Six</h6>'), '# Un\n\n### Trois\n\n###### Six');
  assert.equal(md('<h2>  </h2><p>a</p>'), 'a');
  // Un titre est une ligne : ce qui l'aère dans la source ne la coupe pas.
  assert.equal(md('<h2>Deux\n  mots</h2>'), '## Deux mots');
});

test('emphases — les marqueurs, et les espaces qui restent dehors', () => {
  assert.equal(md('<p><b>gras</b> et <i>italique</i> et <s>barré</s></p>'), '**gras** et *italique* et ~~barré~~');
  // `* a *` n'est pas de l'emphase : l'espace sort du marqueur.
  assert.equal(md('<p>a<em> b </em>c</p>'), 'a *b* c');
  assert.equal(md('<p>a<strong> </strong>b</p>'), 'a b');
});

test('liens et images — cible, titre, et repli sur le texte', () => {
  assert.equal(md('<p><a href="https://x.tld">ici</a></p>'), '[ici](https://x.tld)');
  assert.equal(md('<p><a href="https://x.tld" title="Un titre">ici</a></p>'), '[ici](https://x.tld "Un titre")');
  assert.equal(md('<p><img src="/a.png" alt="Chat"></p>'), '![Chat](/a.png)');
  // Une cible qui porte une espace ou une parenthèse fermerait la cible.
  assert.equal(md('<p><a href="/a b(c)">x</a></p>'), '[x](</a b(c)>)');
  // Un lien sans texte ne devient pas un bouton mort : sa cible en tient lieu.
  assert.equal(md('<p><a href="https://x.tld"></a></p>'), '[https://x.tld](https://x.tld)');
});

test('listes — imbrication, puce choisie, et numérotation qui part de start', () => {
  assert.equal(md('<ul><li>un</li><li>deux<ul><li>a</li></ul></li></ul>'), '- un\n- deux\n  - a');
  assert.equal(md('<ol start="3"><li>trois</li><li>quatre</li></ol>'), '3. trois\n4. quatre');
  assert.equal(md('<ul><li>un</li></ul>', { bullet: '*' }), '* un');
  // Une puce inconnue ne casse rien : elle retombe sur celle par défaut.
  assert.equal(md('<ul><li>un</li></ul>', { bullet: 'X' }), '- un');
  // Un paragraphe qui suit dans l'item reste dans l'item : il est aligné.
  assert.equal(md('<ul><li><p>un</p><p>suite</p></li></ul>'), '- un\n\n  suite');
});

test('tableaux — en-tête, alignement, et barre verticale échappée', () => {
  const html = '<table><thead><tr><th>Nom</th><th align="right">Prix</th></tr></thead>'
    + '<tbody><tr><td>Café</td><td align="right">2</td></tr></tbody></table>';
  assert.equal(md(html), '| Nom | Prix |\n| --- | ---: |\n| Café | 2 |');
  // Une barre dans une cellule couperait la colonne : elle est échappée une
  // fois, jamais deux — un `\\|` afficherait la contre-oblique.
  assert.equal(md('<table><tr><th>a|b</th></tr></table>'), '| a\\|b |\n| --- |');
  // GFM n'a pas de tableau sans en-tête : il en écrit un vide plutôt que de
  // perdre la première ligne de données.
  assert.equal(md('<table><tr><td>x</td><td>y</td></tr></table>'), '|  |  |\n| --- | --- |\n| x | y |');
  // Les lignes courtes sont complétées, jamais tronquées.
  assert.equal(md('<table><tr><th>a</th><th>b</th></tr><tr><td>x</td></tr></table>'),
    '| a | b |\n| --- | --- |\n| x |  |');
});

test('tableaux — une cellule fusionnée sort du Markdown', () => {
  const html = '<table><tr><th>A</th><th>B</th></tr><tr><td colspan="2">large</td></tr></table>';
  // Sans l'option, le tableau est aplati : les mots restent, la fusion non.
  const plain = convert(html);
  assert.equal(plain.report.flattened, 1);
  assert.ok(!plain.markdown.includes('<table'));
  assert.ok(plain.markdown.includes('large'));
  // Avec elle, il repart en HTML, colspan compris.
  const kept = convert(html, { keepHtml: true });
  assert.equal(kept.report.kept, 1);
  assert.match(kept.markdown, /<table><tr><th>A<\/th>.*colspan="2"/);
});

test('code — clôture assez longue, langue déclarée, et code en ligne', () => {
  assert.equal(md('<pre><code class="language-js">let a = 1;</code></pre>'), '```js\nlet a = 1;\n```');
  assert.equal(md('<pre><code class="hljs lang-python">x = 1</code></pre>'), '```python\nx = 1\n```');
  assert.equal(md('<pre>a</pre>'), '```\na\n```');
  // Une clôture doit être plus longue que la plus longue suite d'accents
  // graves du contenu, sinon elle se referme au milieu.
  assert.equal(md('<pre>a ``` b</pre>'), '````\na ``` b\n````');
  assert.equal(md('<p>voir <code>a`b</code></p>'), 'voir ``a`b``');
  // Le contenu d'un `pre` n'est pas de la prose : rien n'y est échappé.
  assert.equal(md('<pre>a * b _ c</pre>'), '```\na * b _ c\n```');
  // Une classe qui n'est qu'un habillage n'est pas une langue.
  assert.equal(md('<pre><code class="highlight">x</code></pre>'), '```\nx\n```');
});

test('citations — imbriquées, et la ligne vide qui reste une ligne de citation', () => {
  assert.equal(md('<blockquote><p>Un</p><p>Deux</p></blockquote>'), '> Un\n>\n> Deux');
  assert.equal(md('<blockquote><blockquote>Deux</blockquote></blockquote>'), '> > Deux');
});

test('sauts, filets et blancs — ce qui se voit et ce qui disparaît', () => {
  // Un `br` est un saut dur : deux espaces en fin de ligne, et eux seuls.
  assert.equal(convert('<p>a<br>b</p>').markdown, 'a  \nb\n');
  assert.equal(md('<p>a</p><hr><p>b</p>'), 'a\n\n---\n\nb');
  assert.equal(md('<p>   </p><p>a</p>'), 'a');
  assert.equal(convert('').markdown, '');
  assert.equal(convert('<div></div>').markdown, '');
});

test('échappement — ce qui ferait un autre Markdown', () => {
  assert.equal(md('<p>3 * 4 et a_b et [x]</p>'), '3 \\* 4 et a\\_b et \\[x\\]');
  // En début de ligne seulement : une liste, un titre, une citation.
  assert.equal(md('<p>- pas une liste</p>'), '\\- pas une liste');
  assert.equal(md('<p># pas un titre</p>'), '\\# pas un titre');
  assert.equal(md('<p>&gt; pas une citation</p>'), '\\> pas une citation');
  assert.equal(md('<p>1. pas un item</p>'), '1\\. pas un item');
  // Mais pas au milieu : la prose reste lisible.
  assert.equal(md('<p>voir le # 3</p>'), 'voir le # 3');
  // Une contre-oblique du texte est doublée, ou elle mangerait le caractère
  // suivant à la relecture.
  assert.equal(md('<p>a\\b</p>'), 'a\\\\b');
  // Ce qui ressemble à du balisage ou à une entité est neutralisé.
  assert.equal(md('<p>&lt;b&gt;pas gras&lt;/b&gt;</p>'), '\\<b>pas gras\\</b>');
  assert.equal(md('<p>&amp;amp;</p>'), '\\&amp;');
});

/* --------------------------------- nettoyage -------------------------------- */

test('nettoyage — commentaires, habillage, et balises renommées', () => {
  assert.equal(md('<p>a<!-- caché -->b</p>'), 'ab');
  assert.equal(md('<div class="x"><span style="color:red">rouge</span></div>'), 'rouge');
  assert.equal(md('<p><font face="Arial">f</font><big>g</big></p>'), 'fg');
  assert.equal(md('<p><tt>x</tt> <kbd>y</kbd></p>'), '`x` `y`');
  assert.equal(md('<center>centré</center>'), 'centré');
  // La litière d'un traitement de texte : des balises à espace de noms.
  assert.equal(md('<p><o:p>a</o:p>b</p>'), 'b');
  const { report } = convert('<div><span>a</span></div>');
  assert.ok(report.unwrapped >= 2);
});

test('keepHtml — ce que Markdown ne dit pas, dans les deux sens', () => {
  assert.equal(md('<p>H<sub>2</sub>O <mark>vu</mark> <u>souligné</u></p>'), 'H2O vu souligné');
  assert.equal(md('<p>H<sub>2</sub>O <mark>vu</mark></p>', { keepHtml: true }), 'H<sub>2</sub>O <mark>vu</mark>');
  // Même en HTML gardé, la liste blanche d'attributs s'applique.
  assert.equal(md('<p><mark onclick="alert(1)" style="x">v</mark></p>', { keepHtml: true }), '<mark>v</mark>');
  assert.equal(md('<p><abbr title="Organisation">ONU</abbr></p>', { keepHtml: true }), '<abbr title="Organisation">ONU</abbr>');
  // Un fragment gardé est échappé comme du HTML, pas comme du Markdown.
  assert.equal(md('<p><u>a &lt; b</u></p>', { keepHtml: true }), '<u>a &lt; b</u>');
});

test('liste de définitions — les mots survivent, la forme non', () => {
  assert.equal(md('<dl><dt>Terme</dt><dd>Sens</dd></dl>'), '**Terme**\n\nSens');
});

/* ------------------------------- entrée hostile ------------------------------ */

test('hostile — un script n’est jamais du texte', () => {
  assert.equal(md('<p>avant</p><script>alert("pwn")</script><p>après</p>'), 'avant\n\naprès');
  assert.equal(md('<style>p{color:red}</style><p>a</p>'), 'a');
  assert.equal(md('<p>a</p><iframe src="https://evil.tld"></iframe>'), 'a');
  assert.equal(md('<object data="x.swf">repli</object><p>a</p>'), 'a');
  assert.equal(md('<svg><text>vecteur</text></svg><p>a</p>'), 'a');
  assert.equal(md('<form><input value="v"><textarea>t</textarea><button>b</button></form><p>a</p>'), 'a');
  // Un `script` mal fermé ne doit pas non plus recracher son contenu.
  assert.ok(!md('<div><script>var a = "</p>";</script></div>').includes('var a'));
});

test('hostile — les schémas d’URL dangereux sont refusés', () => {
  for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,<script>x</script>',
    'vbscript:msgbox', 'java\nscript:alert(1)', 'jav\tascript:alert(1)']) {
    const { markdown, report } = convert(`<p><a href="${bad.replace(/"/g, '&quot;')}">texte</a></p>`);
    assert.equal(markdown.trimEnd(), 'texte', `refus attendu pour ${JSON.stringify(bad)}`);
    assert.equal(report.refused, 1);
    assert.ok(!/javascript|vbscript|data:/i.test(markdown), `fuite pour ${JSON.stringify(bad)}`);
  }
  // Une image refusée ne garde que son texte de remplacement.
  assert.equal(md('<p><img src="javascript:alert(1)" alt="rien"></p>'), 'rien');
  // Les schémas ordinaires passent, eux.
  assert.equal(md('<p><a href="mailto:a@b.tld">écrire</a></p>'), '[écrire](mailto:a@b.tld)');
  assert.equal(md('<p><a href="#ancre">ici</a></p>'), '[ici](#ancre)');
});

test('hostile — aucun gestionnaire d’événement ne survit, même en HTML gardé', () => {
  const html = '<p onmouseover="x()"><a href="https://x.tld" onclick="steal()" onerror="y()">l</a>'
    + '<mark ondblclick="z()">m</mark><img src="/a.png" onload="w()" alt="i"></p>';
  for (const keepHtml of [false, true]) {
    const { markdown } = convert(html, { keepHtml });
    assert.ok(!/\bon[a-z]+\s*=/i.test(markdown), `gestionnaire resté (keepHtml=${keepHtml})`);
    assert.ok(!markdown.includes('steal'));
  }
});

test('hostile — la profondeur, la taille et le nombre d’étapes sont bornés', () => {
  // Le refus vient du lecteur, qui borne à la même profondeur ; celui du
  // convertisseur est la seconde barrière, si jamais la première montait.
  const deep = '<div>'.repeat(LIMITS.depth + 40) + 'x' + '</div>'.repeat(LIMITS.depth + 40);
  assert.throws(() => convert(deep), /profonde/);
  // Trop grand : le refus vient du lecteur, avant même la conversion.
  assert.throws(() => convert('a'.repeat(LIMITS.chars + 1)), /trop grand/);
  assert.throws(() => convert(null), MarkdownError);
  assert.throws(() => convert(42), MarkdownError);
});

test('hostile — un tableau creux ne se déplie pas en centaines de mégaoctets', () => {
  // Un tableau Markdown est un rectangle : chaque ligne écrit autant de
  // cellules que la plus large. Borner les cellules *lues* ne suffit donc
  // pas — mille lignes vides à côté d'une ligne de mille cellules font un
  // million de cellules à écrire, depuis un collage de quelques kilooctets.
  const n = 9000;
  const html = `<table>${'<tr>'.repeat(n)}<tr>${'<td>x'.repeat(n)}</table>`;
  assert.ok(html.length < 100_000, 'le collage tient en quelques dizaines de kilooctets');
  const started = Date.now();
  assert.throws(() => convert(html), (e) => e instanceof MarkdownError && /cellules/.test(e.message));
  assert.ok(Date.now() - started < 2000, 'le refus doit être immédiat, pas après le dépliage');
  // Un tableau ordinaire reste évidemment converti.
  assert.equal(md('<table><tr><th>A</th></tr><tr><td>1</td></tr></table>'), '| A |\n| --- |\n| 1 |');
});

test('hostile — une balise nommée « constructor » est lue comme une autre', () => {
  // Les tables indexées par un nom de balise doivent être sans prototype :
  // sinon `<constructor>` trouve `Object.prototype.constructor`, une fonction
  // que `?.` n'enjambe pas, et la lecture casse sur un `TypeError`.
  assert.equal(md('<constructor><p>a</p>'), 'a');
  assert.equal(md('<p>a</p><constructor><p>b</p>'), 'a\n\nb');
  for (const name of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', 'prototype']) {
    assert.doesNotThrow(() => convert(`<${name}><p>x</p></${name}>`), name);
    assert.doesNotThrow(() => convert(`<p ${name}="v">x</p>`, { keepHtml: true }), name);
  }
});

test('hostile — un gros document passe, et vite', () => {
  const html = '<ul>' + '<li>un <b>item</b> avec un <a href="/x">lien</a></li>'.repeat(4000) + '</ul>';
  const started = Date.now();
  const { markdown, report } = convert(html);
  assert.equal(report.links, 4000);
  assert.ok(markdown.startsWith('- un **item** avec un [lien](/x)'));
  assert.ok(Date.now() - started < 5000, 'la conversion doit rester rapide');
});

test('hostile — la pollution de prototype ne prend pas', () => {
  const before = { ...{} };
  convert('<p __proto__="x" constructor="y" prototype="z">a</p>');
  convert('<__proto__>a</__proto__><p>b</p>');
  convert('<p><a href="https://x.tld" __proto__="polluted">l</a></p>', { keepHtml: true });
  assert.equal({}.polluted, undefined);
  assert.equal({}.x, undefined);
  assert.deepEqual({ ...{} }, before);
  // Une balise nommée `constructor` reste une clé, jamais un appel.
  assert.equal(md('<p>a</p>', { __proto__: { keepHtml: true } }), 'a');
});

test('hostile — un balisage malformé est lu, pas refusé', () => {
  assert.equal(md('<p>a<p>b'), 'a\n\nb');
  assert.equal(md('<ul><li>a<li>b</ul>'), '- a\n- b');
  assert.equal(md('<b>gras sans fin'), '**gras sans fin**');
  assert.equal(md('<p>a < b</p>'), 'a < b');
  assert.equal(md('<table><tr><td>seule'), '|  |\n| --- |\n| seule |');
  assert.doesNotThrow(() => convert('<<<>>><p a=<b>x'));
});

/* ---------------------------------- rapport --------------------------------- */

test('rapport — il compte ce que l’interface affiche', () => {
  const { report } = convert('<h1>T</h1><ul><li>a</li></ul><pre>c</pre><blockquote>q</blockquote>'
    + '<p><a href="/l">l</a><img src="/i.png" alt="i"><br></p><script>x</script>');
  assert.equal(report.headings, 1);
  assert.equal(report.lists, 1);
  assert.equal(report.code, 1);
  assert.equal(report.quotes, 1);
  assert.equal(report.links, 1);
  assert.equal(report.images, 1);
  assert.equal(report.breaks, 1);
  assert.equal(report.dropped, 1);
  assert.equal(report.refused, 0);
});

test('la sortie se termine par une seule fin de ligne, ou est vide', () => {
  assert.equal(convert('<p>a</p>').markdown, 'a\n');
  assert.equal(convert('<p>a</p><p>b</p>').markdown, 'a\n\nb\n');
  assert.equal(convert('   ').markdown, '');
});
