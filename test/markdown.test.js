/* Le lecteur Markdown — la moitié sensible de l'aperçu.

   Ce fichier tient deux promesses distinctes. La première est banale : le
   Marklown usuel doit produire ce qu'on en attend, titres, listes, tableaux
   compris. La seconde ne l'est pas : rien de ce qui entre ici, même écrit
   pour nuire, ne doit ressortir en balise, en attribut d'événement ou en
   URL exécutable. La batterie d'injections plus bas est là pour ça, et un
   test rouge y signale une régression de sécurité, pas un détail de rendu. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseMarkdown, toHtml, toText, stats, toDom, safeUrl, isRemote,
  LIMITS, MarkdownError, ALLOWED,
} from '../public/js/lib/markdown.js';

const html = (src) => toHtml(parseMarkdown(src));

/* --------------------------------- syntaxe --------------------------------- */

test('titres — ATX, fermeture facultative, et setext', () => {
  assert.equal(html('# Un'), '<h1>Un</h1>');
  assert.equal(html('###### Six'), '<h6>Six</h6>');
  assert.equal(html('####### Sept'), '<p>####### Sept</p>');   // sept dièses : du texte
  assert.equal(html('## Deux ##'), '<h2>Deux</h2>');
  assert.equal(html('Titre\n====='), '<h1>Titre</h1>');
  assert.equal(html('Titre\n-----'), '<h2>Titre</h2>');
  assert.equal(html('#Sanspace'), '<p>#Sanspace</p>');
});

test('emphases — une, deux, trois étoiles, et le souligné intramot', () => {
  assert.equal(html('*a*'), '<p><em>a</em></p>');
  assert.equal(html('**a**'), '<p><strong>a</strong></p>');
  assert.equal(html('***a***'), '<p><em><strong>a</strong></em></p>');
  assert.equal(html('_a_'), '<p><em>a</em></p>');
  // `_` au milieu d'un mot n'ouvre rien : `snake_case_name` reste tel quel.
  assert.equal(html('snake_case_name'), '<p>snake_case_name</p>');
  assert.equal(html('a*b*c'), '<p>a<em>b</em>c</p>');
  assert.equal(html('~~a~~'), '<p><s>a</s></p>');
  assert.equal(html('~a~'), '<p>~a~</p>');                     // un seul tilde : rien
  assert.equal(html('* pas une emphase'), '<ul>\n  <li>pas une emphase</li>\n</ul>');
});

test('code — en ligne, avec fond de code, et en bloc', () => {
  assert.equal(html('`a`'), '<p><code>a</code></p>');
  assert.equal(html('``a ` b``'), '<p><code>a ` b</code></p>');
  assert.equal(html('` `` `'), '<p><code>``</code></p>');
  assert.equal(html('```js\nconst a = 1;\n```'),
    '<pre><code class="language-js">const a = 1;\n</code></pre>');
  assert.equal(html('~~~\nx\n~~~'), '<pre><code>x\n</code></pre>');
  assert.equal(html('    indenté'), '<pre><code>indenté\n</code></pre>');
  // Le contenu d'un bloc n'est jamais relu comme du Markdown.
  assert.equal(html('```\n**pas gras**\n```'), '<pre><code>**pas gras**\n</code></pre>');
});

test('code — la langue est un identifiant, jamais une classe libre', () => {
  assert.match(html('```js\nx\n```'), /class="language-js"/);
  // Une info de bloc hostile ne devient pas une classe.
  const out = html('```" onload="alert(1)\nx\n```');
  assert.ok(!out.includes('onload'), out);
  assert.ok(!/class="language-[^"]*"/.test(out) || /class="language-onloadalert1"/.test(out), out);
});

test('listes — à puces, numérotées, imbriquées, serrées et lâches', () => {
  assert.equal(html('- a\n- b'), '<ul>\n  <li>a</li>\n  <li>b</li>\n</ul>');
  assert.equal(html('1. a\n2. b'), '<ol>\n  <li>a</li>\n  <li>b</li>\n</ol>');
  assert.equal(html('3. a\n4. b'), '<ol start="3">\n  <li>a</li>\n  <li>b</li>\n</ol>');
  assert.match(html('- a\n  - b'), /<ul>\s*<li>\s*a\s*<ul>\s*<li>b<\/li>/);
  // Une ligne vide entre deux points rend la liste lâche : ses points
  // reprennent leur paragraphe.
  assert.match(html('- a\n\n- b'), /<li>\s*<p>a<\/p>\s*<\/li>/);
  // Deux marqueurs différents font deux listes.
  const two = html('- a\n* b');
  assert.equal((two.match(/<ul>/g) || []).length, 2);
});

test('listes de tâches — une marque, jamais une case à cocher', () => {
  const out = html('- [x] fait\n- [ ] à faire');
  assert.match(out, /<li class="md-task md-task-done"><span class="md-tick">☑<\/span> fait<\/li>/);
  assert.match(out, /<li class="md-task"><span class="md-tick">☐<\/span> à faire<\/li>/);
  assert.ok(!out.includes('<input'), 'aucune commande de formulaire ne doit sortir d’ici');
});

test('citations — imbriquées, et continuation paresseuse', () => {
  assert.equal(html('> a'), '<blockquote>\n  <p>a</p>\n</blockquote>');
  assert.match(html('> > a'), /<blockquote>\s*<blockquote>\s*<p>a<\/p>/);
  assert.equal(html('> a\nb'), '<blockquote>\n  <p>a\nb</p>\n</blockquote>');
});

test('règles horizontales, et la ligne qui n’en est pas une', () => {
  for (const rule of ['---', '***', '___', '- - -', '* * *']) {
    assert.equal(html(rule), '<hr>', rule);
  }
  assert.equal(html('--'), '<p>--</p>');
});

test('tableaux — en-tête, alignements, cellules manquantes', () => {
  const out = html('| a | b | c |\n|:--|:-:|--:|\n| 1 | 2 |');
  assert.match(out, /<th class="md-left">a<\/th>/);
  assert.match(out, /<th class="md-center">b<\/th>/);
  assert.match(out, /<th class="md-right">c<\/th>/);
  assert.match(out, /<td class="md-right"><\/td>/);   // la cellule absente reste vide
  // Sans ligne d'alignement, ce n'est qu'un paragraphe avec des barres.
  assert.equal(html('| a | b |'), '<p>| a | b |</p>');
});

test('sauts de ligne — deux espaces ou une barre inverse', () => {
  assert.equal(html('a  \nb'), '<p>a<br>b</p>');
  assert.equal(html('a\\\nb'), '<p>a<br>b</p>');
  assert.equal(html('a\nb'), '<p>a\nb</p>');          // saut léger : un espace pour le navigateur
});

test('échappements et entités', () => {
  assert.equal(html('\\*pas gras\\*'), '<p>*pas gras*</p>');
  assert.equal(html('a &amp; b'), '<p>a &amp; b</p>');
  assert.equal(html('&hellip;'), '<p>…</p>');
  assert.equal(html('5 &lt; 6'), '<p>5 &lt; 6</p>');
});

/* ---------------------------------- liens ---------------------------------- */

test('liens — en ligne, avec titre, automatiques et par référence', () => {
  assert.equal(html('[a](https://e.org)'), '<p><a href="https://e.org">a</a></p>');
  assert.equal(html('[a](https://e.org "t")'), '<p><a href="https://e.org" title="t">a</a></p>');
  assert.equal(html('<https://e.org>'), '<p><a href="https://e.org">https://e.org</a></p>');
  assert.equal(html('<a@e.org>'), '<p><a href="mailto:a@e.org">a@e.org</a></p>');
  assert.equal(html('[a][r]\n\n[r]: https://e.org'), '<p><a href="https://e.org">a</a></p>');
  assert.equal(html('[r]\n\n[r]: https://e.org'), '<p><a href="https://e.org">r</a></p>');
  // Une définition placée après son usage compte quand même : deux passes.
  assert.equal(html('[r]: https://e.org\n\nvoir [r]'), '<p>voir <a href="https://e.org">r</a></p>');
  // Une référence inconnue reste du texte, crochets compris.
  assert.equal(html('[inconnue][x]'), '<p>[inconnue][x]</p>');
});

test('liens — un lien ne contient pas un lien', () => {
  const out = html('[a [b](https://e.org) c](https://f.org)');
  assert.equal((out.match(/<a /g) || []).length, 1);
});

test('images — le texte de remplacement, le titre, la destination', () => {
  assert.equal(html('![alt](https://e.org/i.png)'),
    '<p><img alt="alt" src="https://e.org/i.png"></p>');
  assert.equal(html('![](https://e.org/i.png)'), '<p><img alt="" src="https://e.org/i.png"></p>');
});

/* ------------------------------ les destinations ---------------------------- */

test('safeUrl — les schémas admis, et tous les autres', () => {
  for (const ok of ['https://e.org', 'http://e.org', 'mailto:a@e.org', '/relatif', '#ancre', '?q=1']) {
    assert.equal(safeUrl(ok), ok, ok);
  }
  for (const ko of [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    '  javascript:alert(1)',
    'vbscript:msgbox',
    'data:text/html,<script>alert(1)</script>',
    'data:image/svg+xml;base64,AAAA',      // une image SVG est un document
    'file:///etc/passwd',
    'ftp://e.org/x',
    'tel:+33100000000',
    // Relative au protocole, dans les quatre écritures qu'un navigateur
    // accepte : une origine choisie par le document, pas par nous.
    '//e.org/x',
    '/\\e.org/x',
    '\\\\e.org/x',
    '\\/e.org/x',
    '',
    null,
  ]) {
    assert.equal(safeUrl(ko), null, String(ko));
  }
  // Les caractères de contrôle sont retirés avant la lecture du schéma :
  // `java\tscript:` est un schéma qu'un navigateur accepte, pas nous.
  assert.equal(safeUrl('java\tscript:alert(1)'), null);
  assert.equal(safeUrl('java\nscript:alert(1)'), null);
  assert.equal(safeUrl('java script:alert(1)'), null);
  // Une image en `data:` reste une image, et seulement dans ce cas.
  assert.equal(safeUrl('data:image/png;base64,AAAA', { image: true }), 'data:image/png;base64,AAAA');
  assert.equal(safeUrl('data:image/png;base64,AAAA'), null);
  assert.equal(safeUrl('data:text/html;base64,AAAA', { image: true }), null);
  assert.equal(safeUrl(`https://e.org/${'a'.repeat(3000)}`), null);
});

test('isRemote — ce qui coûterait une requête vers un tiers', () => {
  assert.equal(isRemote('https://e.org/i.png'), true);
  assert.equal(isRemote('/local.png'), false);
  assert.equal(isRemote('data:image/png;base64,AAAA'), false);
});

/* ---------------------------- la batterie d'injection ---------------------- */

const PAYLOADS = [
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '<iframe src="https://evil.example"></iframe>',
  '<svg/onload=alert(1)>',
  '<a href="javascript:alert(1)">x</a>',
  '<body onload=alert(1)>',
  '<style>*{background:url(https://evil.example)}</style>',
  '<link rel=stylesheet href="https://evil.example/x.css">',
  '<meta http-equiv="refresh" content="0;url=https://evil.example">',
  '<object data="https://evil.example"></object>',
  '<form action="https://evil.example"><input name=a></form>',
  '[x](javascript:alert(1))',
  '[x](JAVASCRIPT:alert(1))',
  '[x](  javascript:alert(1))',
  '[x](java\tscript:alert(1))',
  '[x](&#106;avascript:alert(1))',
  '[x](&#x6a;avascript:alert(1))',
  '[x](&#0000106;avascript:alert(1))',
  '[x](vbscript:msgbox(1))',
  '[x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
  '![x](javascript:alert(1))',
  '![x](data:text/html,<script>alert(1)</script>)',
  '![x](data:image/svg+xml;base64,PHN2Zy8+)',
  '<https://e.org" onmouseover="alert(1)>',
  '[x]: javascript:alert(1)\n\n[x]',
  '[x](https://e.org "a\\" onmouseover=\\"alert(1)")',
  '`<script>alert(1)</script>`',
  '> <script>alert(1)</script>',
  '| <script>alert(1)</script> |\n|---|\n| a |',
  '- <img src=x onerror=alert(1)>',
  '```\n<script>alert(1)</script>\n```',
  '<!-- <script>alert(1)</script> -->',
  '<sCrIpT>alert(1)</sCrIpT>',
  '<script\n>alert(1)</script>',
];

test('injection — aucune charge connue ne produit de balise ni de gestionnaire', () => {
  for (const payload of PAYLOADS) {
    const out = html(payload);
    assert.ok(!/<script/i.test(out), `script échappé : ${payload}\n${out}`);
    assert.ok(!/<iframe/i.test(out), `iframe échappée : ${payload}\n${out}`);
    assert.ok(!/<svg/i.test(out), `svg échappé : ${payload}\n${out}`);
    assert.ok(!/<style/i.test(out), `style échappé : ${payload}\n${out}`);
    assert.ok(!/<link/i.test(out), `link échappé : ${payload}\n${out}`);
    assert.ok(!/<object/i.test(out), `object échappé : ${payload}\n${out}`);
    assert.ok(!/<input/i.test(out), `input échappé : ${payload}\n${out}`);
    // Un `onerror=` ou un `javascript:` échappé n'est que du texte ; ce qui
    // compte est ce qui sort réellement en balise, donc on ne lit que celles-là.
    for (const tag of out.match(/<[^>]*>/g) || []) {
      // Un `onmouseover=` à l'intérieur d'une valeur entre guillemets est du
      // texte échappé : on lit les noms d'attributs sans leurs valeurs.
      const names = tag.replace(/"[^"]*"/g, '""');
      assert.ok(!/\son[a-z]+\s*=/i.test(names), `gestionnaire d’événement : ${payload}\n${tag}`);
      assert.ok(!/javascript:/i.test(tag), `schéma javascript : ${payload}\n${tag}`);
      assert.ok(!/vbscript:/i.test(tag), `schéma vbscript : ${payload}\n${tag}`);
      assert.ok(!/data:text\/html/i.test(tag), `data:text/html : ${payload}\n${tag}`);
    }
    // Toute balise sortante appartient à la liste blanche, sans exception.
    for (const m of out.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9]*)/g)) {
      assert.ok(ALLOWED.has(m[1].toLowerCase()), `balise hors liste blanche « ${m[1]} » : ${payload}`);
    }
  }
});

test('injection — le HTML brut de la source ressort en texte, jamais en balise', () => {
  assert.equal(html('<b>gras ?</b>'), '<p>&lt;b&gt;gras ?&lt;/b&gt;</p>');
  assert.equal(toText(parseMarkdown('<script>alert(1)</script>')), '<script>alert(1)</script>');
});

test('injection — un lien refusé perd sa destination, pas son texte', () => {
  assert.equal(html('[clic](javascript:alert(1))'), '<p><a>clic</a></p>');
  assert.equal(html('![photo](javascript:alert(1))'), '<p><img alt="photo"></p>');
});

/* -------------------------- la pollution de prototype ---------------------- */

test('pollution de prototype — __proto__ reste une clé, jamais un point d’entrée', () => {
  const before = Object.prototype.polluted;
  const tree = parseMarkdown([
    '[__proto__]: https://e.org',
    '[constructor]: https://e.org',
    '[prototype]: https://e.org',
    '',
    'voir [__proto__] et [constructor] et [prototype]',
  ].join('\n'));
  const out = toHtml(tree);
  assert.equal((out.match(/<a /g) || []).length, 3);
  assert.equal(Object.prototype.polluted, before);
  assert.equal(({}).polluted, undefined);
  // Les nœuds portent des attributs sans prototype : rien n'y est hérité.
  assert.equal(Object.getPrototypeOf(tree.attrs), null);
});

test('pollution de prototype — un attribut nommé __proto__ ne remonte nulle part', () => {
  const tree = parseMarkdown('[a](https://e.org)');
  const link = tree.children[0].children[0];
  link.attrs.__proto__ = 'https://evil.example';    // eslint-disable-line no-proto
  assert.equal(Object.prototype.href, undefined);
  assert.ok(!toHtml(tree).includes('evil.example'));
});

/* ------------------------------- les bornes -------------------------------- */

test('bornes — un document trop gros est refusé, proprement', () => {
  assert.throws(() => parseMarkdown('a'.repeat(LIMITS.chars + 1)), MarkdownError);
  assert.throws(() => parseMarkdown('\n'.repeat(LIMITS.lines + 1)), MarkdownError);
  assert.throws(() => parseMarkdown(42), MarkdownError);
});

test('bornes — une imbrication profonde est refusée sans faire déborder la pile', () => {
  const deep = `${'> '.repeat(LIMITS.depth + 10)}a`;
  assert.throws(() => parseMarkdown(deep), MarkdownError);
});

test('bornes — une entrée pathologique se termine, et vite', () => {
  const started = Date.now();
  for (const nasty of [
    '['.repeat(20_000),
    '!['.repeat(10_000),
    '*'.repeat(20_000),
    `${'`'.repeat(5_000)}a`,
    '- '.repeat(20_000),
    `${'a|'.repeat(5_000)}\n${'-|'.repeat(5_000)}\n${'b|'.repeat(5_000)}`,
    '_a'.repeat(20_000),
  ]) {
    // Le contrat est le même dans les deux cas : soit ça rend, soit ça refuse
    // en `MarkdownError`. Ce qui est interdit, c'est de ne pas revenir.
    try { toHtml(parseMarkdown(nasty)); } catch (e) {
      assert.ok(e instanceof MarkdownError, `erreur inattendue : ${e}`);
    }
  }
  assert.ok(Date.now() - started < 20_000, 'la lecture des entrées pathologiques a traîné');
});

/* ------------------------------ texte et compte ---------------------------- */

test('toText — le document sans sa mise en forme', () => {
  assert.equal(toText(parseMarkdown('# T\n\nDu **texte**.')), 'T\n\nDu texte.');
  assert.equal(toText(parseMarkdown('- a\n- b')), 'a\nb');
});

test('stats — ce que la ligne d’état annonce', () => {
  const s = stats(parseMarkdown([
    '# T', '', 'un [lien](https://e.org) et ![i](https://e.org/i.png)', '',
    '| a |', '|---|', '| b |', '', '```', 'x', '```', '', '- [x] fait',
  ].join('\n')));
  assert.equal(s.headings, 1);
  assert.equal(s.links, 1);
  assert.equal(s.images, 1);
  assert.equal(s.tables, 1);
  assert.equal(s.code, 1);
  assert.equal(s.tasks, 1);
  assert.ok(s.words > 0);
});

/* --------------------------------- le DOM ---------------------------------- */

/* Un document minuscule : `toDom` est la frontière réellement exposée, et la
   tester ailleurs que dans un navigateur veut dire s'en donner un. Chaque
   nœud garde ce qu'on lui a demandé de poser, rien de plus. */
function fakeDoc() {
  const node = (tag) => ({
    tag,
    attrs: new Map(),
    children: [],
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    appendChild(child) { this.children.push(child); return child; },
    set textContent(v) { this.children = [{ text: String(v) }]; },
  });
  return {
    createElement: (tag) => node(tag),
    createTextNode: (text) => ({ text: String(text) }),
    createDocumentFragment: () => node('#fragment'),
  };
}

const walk = (n, fn) => { fn(n); for (const c of n.children || []) walk(c, fn); };

test('toDom — n’émet que des éléments de la liste blanche', () => {
  const doc = fakeDoc();
  const frag = toDom(parseMarkdown(PAYLOADS.join('\n\n')), doc);
  walk(frag, (n) => {
    if (!n.tag || n.tag === '#fragment') return;
    assert.ok(ALLOWED.has(n.tag), `balise hors liste blanche : ${n.tag}`);
    for (const [k, v] of n.attrs) {
      assert.ok(!/^on/i.test(k), `attribut d’événement : ${k}`);
      assert.ok(!/javascript:|vbscript:|data:text\/html/i.test(v), `URL exécutable : ${k}="${v}"`);
    }
  });
});

test('toDom — un lien sort avec rel et target, une destination refusée sans href', () => {
  const doc = fakeDoc();
  const frag = toDom(parseMarkdown('[a](https://e.org) [b](javascript:alert(1))'), doc);
  const links = [];
  walk(frag, (n) => { if (n.tag === 'a') links.push(n); });
  assert.equal(links.length, 2);
  assert.equal(links[0].attrs.get('href'), 'https://e.org');
  assert.equal(links[0].attrs.get('rel'), 'noopener noreferrer nofollow');
  assert.equal(links[0].attrs.get('target'), '_blank');
  assert.equal(links[1].attrs.has('href'), false);
});

test('toDom — une image distante n’est pas chargée, elle est remplacée', () => {
  const doc = fakeDoc();
  const frag = toDom(parseMarkdown('![photo](https://e.org/i.png)'), doc);
  const found = [];
  walk(frag, (n) => { if (n.tag) found.push(n); });
  assert.ok(!found.some((n) => n.tag === 'img'), 'aucune requête réseau ne doit partir de l’aperçu');
  const sub = found.find((n) => n.attrs && n.attrs.get('class') === 'md-img');
  assert.ok(sub, 'le substitut doit exister');
  assert.equal(sub.children[0].text, 'photo');
});

test('toDom — une image en data: reste une image', () => {
  const doc = fakeDoc();
  const src = 'data:image/png;base64,iVBORw0KGgo=';
  const frag = toDom(parseMarkdown(`![p](${src})`), doc);
  const imgs = [];
  walk(frag, (n) => { if (n.tag === 'img') imgs.push(n); });
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].attrs.get('src'), src);
  assert.equal(imgs[0].attrs.get('alt'), 'p');
});

test('toDom — les blocs portent leur ligne source, ce qui synchronise le défilement', () => {
  const doc = fakeDoc();
  const frag = toDom(parseMarkdown('# a\n\npara\n\n- b'), doc);
  const lines = [];
  walk(frag, (n) => { if (n.attrs && n.attrs.has('data-line')) lines.push([n.tag, n.attrs.get('data-line')]); });
  assert.deepEqual(lines.slice(0, 3), [['h1', '0'], ['p', '2'], ['ul', '4']]);
});
