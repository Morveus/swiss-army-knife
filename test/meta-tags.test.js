/* Le générateur de balises meta / Open Graph.

   Ce qui compte ici tient en trois points, et les tests sont écrits dans cet
   ordre : l'ordre des balises est stable (un diff de `<head>` doit rester
   lisible), tout ce qui sort est échappé, et une URL d'un schéma dangereux
   n'atteint jamais un attribut. Le reste — longueurs conseillées, variantes de
   type, entrée hostile — suit. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ADVICE, LIMITS, ROBOTS, TYPES,
  advise, buildTags, cleanText, displayHost, escapeHtml, keywordList,
  normalize, ogLocale, previewModel, renderHead, renderTag, safeUrl,
} from '../public/js/lib/meta-tags.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const BASE = {
  type: 'website',
  title: 'Un titre',
  description: 'Une description',
  canonical: 'https://exemple.test/page',
  image: 'https://exemple.test/img/card.png',
  imageAlt: 'Une image',
  siteName: 'Le site',
  author: 'Ada',
  lang: 'fr-FR',
  robots: ROBOTS[0],
  twitterSite: '@site',
  twitterCreator: '@ada',
};

const names = (input) => buildTags(input).tags.map((tag) => (
  tag.tag === 'title' ? 'title' : (tag.tag === 'link' ? `link:${tag.attrs[0][1]}` : tag.attrs[0][1])));

const contentOf = (input, name) => {
  const tag = buildTags(input).tags.find((x) => x.tag !== 'title' && x.attrs[0][1] === name);
  return tag ? tag.attrs[1][1] : null;
};

/* ------------------------------ Échappement ------------------------------ */

test('escapeHtml — les cinq caractères, et rien d’autre', () => {
  assert.equal(escapeHtml('<a href="x">&\'</a>'),
    '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  assert.equal(escapeHtml('café — 🥐'), 'café — 🥐');
  assert.equal(escapeHtml(null), '');
  // L'esperluette est traitée en premier : pas de double échappement.
  assert.equal(escapeHtml('&lt;'), '&amp;lt;');
});

test('rendu — un guillemet saisi ne peut pas fermer un attribut', () => {
  const html = renderHead({ ...BASE, title: '" onload="alert(1)', description: "l'</title><script>" });
  // Un attribut ne peut naître que d'un guillemet non échappé : c'est cela
  // que l'on cherche, pas la suite de caractères en elle-même.
  assert.ok(!/onload="/.test(html), `attribut injecté :\n${html}`);
  for (const ligne of html.split('\n')) {
    assert.equal((ligne.match(/"/g) || []).length % 2, 0, `guillemets déséquilibrés : ${ligne}`);
  }
  assert.ok(!html.includes('<script'), `balise injectée :\n${html}`);
  assert.ok(html.includes('&quot; onload=&quot;alert(1)'));
  assert.ok(html.includes('&lt;/title&gt;&lt;script&gt;'));
  // Une seule balise par ligne, et autant de lignes que de balises.
  assert.equal(html.split('\n').length, buildTags({ ...BASE, title: 'x' }).tags.length);
});

test('rendu — la forme de chaque type de balise', () => {
  assert.equal(renderTag({ tag: 'title', attrs: [], text: 'A & B' }), '<title>A &amp; B</title>');
  assert.equal(renderTag({ tag: 'link', attrs: [['rel', 'canonical'], ['href', 'https://a.test/?x=1&y=2']], text: '' }),
    '<link rel="canonical" href="https://a.test/?x=1&amp;y=2">');
  assert.equal(renderTag({ tag: 'meta', attrs: [['name', 'robots'], ['content', 'index, follow']], text: '' }),
    '<meta name="robots" content="index, follow">');
});

/* --------------------------------- URLs ---------------------------------- */

test('safeUrl — seuls http et https passent', () => {
  for (const hostile of [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    '  javascript:alert(1)',
    'data:text/html;base64,PHNjcmlwdD4=',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'blob:https://exemple.test/abcd',
  ]) {
    const r = safeUrl(hostile);
    assert.equal(r.ok, false, `${hostile} aurait dû être refusé`);
    assert.equal(r.url, '');
  }
  assert.equal(safeUrl('/page').reason, 'urlRelative');
  assert.equal(safeUrl('https://exemple.test/a').url, 'https://exemple.test/a');
  assert.equal(safeUrl('http://exemple.test').url, 'http://exemple.test/');
  // Absent n'est pas une erreur.
  assert.deepEqual(safeUrl(''), { ok: true, url: '', reason: '' });
  assert.deepEqual(safeUrl(undefined), { ok: true, url: '', reason: '' });
});

test('buildTags — une URL refusée n’atteint aucun attribut', () => {
  const html = renderHead({ ...BASE, canonical: 'javascript:alert(1)', image: 'data:text/html,<script>' });
  assert.ok(!html.includes('javascript'), html);
  assert.ok(!html.includes('data:text/html'), html);
  assert.ok(!html.includes('og:image'), html);
  assert.ok(!html.includes('canonical'), html);
  const { warnings } = buildTags({ ...BASE, canonical: 'javascript:alert(1)', image: 'data:text/html,x' });
  assert.deepEqual(warnings.filter((w) => w.key === 'urlScheme').map((w) => w.params.field), ['canonical', 'image']);
});

test('displayHost — le nom d’hôte, sans www, ou rien', () => {
  assert.equal(displayHost('https://www.exemple.test/a/b?c=1'), 'exemple.test');
  assert.equal(displayHost('https://sous.exemple.test'), 'sous.exemple.test');
  assert.equal(displayHost('javascript:alert(1)'), '');
  assert.equal(displayHost(''), '');
});

/* ------------------------------ Ordre stable ------------------------------ */

test('buildTags — l’ordre des balises ne bouge pas', () => {
  assert.deepEqual(names(BASE), [
    'title', 'description', 'author', 'robots', 'link:canonical',
    'og:type', 'og:site_name', 'og:title', 'og:description', 'og:url',
    'og:image', 'og:image:alt', 'og:locale',
    'twitter:card', 'twitter:site', 'twitter:creator',
    'twitter:title', 'twitter:description', 'twitter:image', 'twitter:image:alt',
  ]);
  // Deux constructions successives donnent exactement le même texte.
  assert.equal(renderHead(BASE), renderHead({ ...BASE }));
  // L'ordre des clés de l'objet d'entrée n'y change rien.
  const inverse = Object.fromEntries(Object.entries(BASE).reverse());
  assert.equal(renderHead(inverse), renderHead(BASE));
});

test('buildTags — un champ vide retire sa balise, sans décaler les autres', () => {
  const sans = names({ ...BASE, image: '', imageAlt: '', author: '' });
  assert.ok(!sans.some((n) => n.includes('image')), sans.join(' '));
  assert.ok(!sans.includes('author'));
  assert.equal(contentOf({ ...BASE, image: '' }, 'twitter:card'), 'summary');
  assert.equal(contentOf(BASE, 'twitter:card'), 'summary_large_image');
});

/* ---------------------------- Variantes de type --------------------------- */

test('buildTags — page, article et produit', () => {
  const article = names({ ...BASE, type: 'article', publishedTime: '2026-03-14', modifiedTime: '2026-04-02', section: 'Web', keywords: 'a, b' });
  assert.ok(article.includes('article:published_time'));
  assert.ok(article.includes('article:modified_time'));
  assert.ok(article.includes('article:author'));
  assert.ok(article.includes('article:section'));
  assert.equal(article.filter((n) => n === 'article:tag').length, 2);
  assert.ok(!article.includes('keywords'), 'article:tag remplace meta keywords');

  const produit = { ...BASE, type: 'product', price: '19.90', currency: 'eur', availability: 'in stock' };
  assert.equal(contentOf(produit, 'product:price:amount'), '19.90');
  assert.equal(contentOf(produit, 'product:price:currency'), 'EUR');
  assert.equal(contentOf(produit, 'product:availability'), 'in stock');
  assert.equal(contentOf(produit, 'product:brand'), 'Le site');
  assert.equal(contentOf(produit, 'og:type'), 'product');

  // Le type « page » garde les mots-clés dans une meta classique.
  assert.equal(contentOf({ ...BASE, keywords: 'a, b, a' }, 'keywords'), 'a, b');
  // Un type inconnu retombe sur website plutôt que d'atteindre la sortie.
  assert.equal(contentOf({ ...BASE, type: 'evil' }, 'og:type'), 'website');
  assert.deepEqual(TYPES, ['website', 'article', 'product']);
});

test('buildTags — robots et pseudos normalisés', () => {
  assert.equal(contentOf({ ...BASE, robots: 'noindex, nofollow' }, 'robots'), 'noindex, nofollow');
  // Une valeur hors liste est écartée : rien d'arbitraire n'entre dans robots.
  assert.equal(contentOf({ ...BASE, robots: 'noindex"><script>' }, 'robots'), null);
  assert.equal(contentOf({ ...BASE, twitterSite: '@@site' }, 'twitter:site'), '@site');
  assert.equal(contentOf({ ...BASE, twitterCreator: 'https://x.com/ada' }, 'twitter:creator'), '@httpsxcomada');
  assert.equal(contentOf({ ...BASE, twitterSite: '@@@' }, 'twitter:site'), null);
});

test('ogLocale — de l’étiquette BCP-47 à la forme Open Graph', () => {
  assert.equal(ogLocale('fr-FR'), 'fr_FR');
  assert.equal(ogLocale('EN-us'), 'en_US');
  assert.equal(ogLocale('fr'), 'fr');
  // Ce qui n'est pas une étiquette de langue est écarté en entier, jamais
  // rafistolé : rien d'un texte hostile ne se retrouve dans og:locale.
  assert.equal(ogLocale('fr_FR'), '');              // le souligné n'est pas un séparateur BCP-47
  assert.equal(ogLocale('"><script>'), '');
  assert.equal(ogLocale('fr-FR-extra'), '');
  assert.equal(ogLocale('es-419'), 'es_419');
  assert.equal(ogLocale(''), '');
});

/* ------------------------- Longueurs conseillées -------------------------- */

test('advise — conseille sans jamais refuser', () => {
  assert.equal(advise('title', '').state, 'empty');
  assert.equal(advise('title', 'court').state, 'short');
  assert.equal(advise('title', 'x'.repeat(ADVICE.title.min)).state, 'ok');
  assert.equal(advise('title', 'x'.repeat(ADVICE.title.max)).state, 'ok');
  assert.equal(advise('title', 'x'.repeat(ADVICE.title.max + 1)).state, 'long');
  assert.equal(advise('description', 'x'.repeat(200)).state, 'long');
  assert.equal(advise('inconnu', 'x').state, 'ok');
  assert.equal(advise('title', 'x'.repeat(500)).length, 500);
  // Un titre trop long sort quand même, entier : le conseil n'est qu'un conseil.
  const long = 'x'.repeat(300);
  assert.ok(renderHead({ ...BASE, title: long }).includes(long));
});

test('advise — la longueur est celle du texte nettoyé', () => {
  assert.equal(advise('title', '  deux   espaces  ').length, 'deux espaces'.length);
});

/* -------------------------------- Aperçu ---------------------------------- */

test('previewModel — tout est local, rien n’est une URL d’image', () => {
  const model = previewModel(BASE);
  assert.equal(model.host, 'exemple.test');
  assert.equal(model.imageHost, 'exemple.test');
  assert.equal(model.hasImage, true);
  assert.equal(model.large, true);
  assert.equal(model.title, 'Un titre');
  // Le modèle ne transporte jamais l'URL de l'image : rien à charger.
  assert.ok(!Object.values(model).some((v) => typeof v === 'string' && v.includes('//')), JSON.stringify(model));

  const sansImage = previewModel({ ...BASE, image: 'javascript:alert(1)' });
  assert.equal(sansImage.hasImage, false);
  assert.equal(sansImage.large, false);
  assert.equal(sansImage.card, 'summary');
});

/* ----------------------------- Entrée hostile ----------------------------- */

test('normalize — la pollution de prototype reste sans effet', () => {
  const hostile = JSON.parse('{"__proto__":{"pollué":"oui"},"constructor":{"x":1},"prototype":{"y":2},"title":"ok"}');
  const clean = normalize(hostile);
  assert.equal(clean.title, 'ok');
  assert.equal({}.pollué, undefined, 'Object.prototype a été pollué');
  assert.equal(clean.__proto__ && clean.__proto__.pollué, undefined);
  // Aucune clé étrangère ne traverse : la liste des champs est fixe.
  assert.ok(!Object.keys(clean).includes('pollué'));
  assert.deepEqual(names(hostile).slice(0, 2), ['title', 'og:type']);
  assert.equal({}.pollué, undefined);
});

test('entrée hostile — volume, caractères de contrôle et bornes', () => {
  // Un volume absurde est borné plutôt que recopié : le rendu reste instantané.
  const énorme = 'a'.repeat(500_000);
  const début = Date.now();
  const html = renderHead({ ...BASE, title: énorme, description: énorme, canonical: `https://exemple.test/${énorme}` });
  assert.ok(Date.now() - début < 1000, 'le rendu ne doit pas ramer sur une entrée énorme');
  assert.ok(html.length < 20_000, `sortie non bornée : ${html.length} caractères`);
  assert.equal(cleanText(énorme).length, LIMITS.field);

  // Sauts de ligne et caractères de contrôle : une balise reste sur une ligne.
  const bruit = 'a\nb\r\nc d e‮f';
  assert.equal(cleanText(bruit), 'a b c d e f');
  assert.equal(renderHead({ title: bruit }).split('\n').length, buildTags({ title: bruit }).tags.length);

  // Le nombre de mots-clés est plafonné, quel que soit ce qui est collé.
  const beaucoup = Array.from({ length: 500 }, (_, i) => `mot${i}`).join(', ');
  assert.equal(keywordList(beaucoup).length, LIMITS.keywords);
  assert.equal(keywordList('a,,,  ,a,A , b').join('|'), 'a|b');
  assert.equal(keywordList('').length, 0);

  // Rien de tout cela ne lève : l'outil refuse proprement ou tronque.
  for (const valeur of [null, undefined, 0, false, [], 'x']) {
    assert.doesNotThrow(() => renderHead(valeur));
    assert.doesNotThrow(() => previewModel(valeur));
  }
});

test('avertissements — ce qui manque est signalé, jamais bloquant', () => {
  const vide = buildTags({});
  assert.deepEqual(vide.warnings.map((w) => w.key), ['titleMissing', 'descriptionMissing', 'imageMissing']);
  assert.equal(vide.tags.length, 2, 'og:type et twitter:card sortent toujours');

  assert.ok(buildTags({ ...BASE, imageAlt: '' }).warnings.some((w) => w.key === 'imageWithoutAlt'));
  assert.ok(buildTags({ ...BASE, type: 'article' }).warnings.some((w) => w.key === 'articleNoDate'));
  assert.ok(buildTags({ ...BASE, type: 'product', price: '9' }).warnings.some((w) => w.key === 'productNoCurrency'));
  assert.equal(buildTags(BASE).warnings.length, 0);
});

/* ------------------------------- Catalogue -------------------------------- */

test('catalogue — l’outil est déclaré et traduit des deux côtés', () => {
  const tool = byId('meta-tags');
  assert.ok(tool, 'meta-tags absent du registre');
  assert.equal(tool.category, 'web');
  assert.ok(TOOLS.filter((x) => x.id === 'meta-tags').length === 1);

  for (const key of [...new Set([...Object.keys(EN), ...Object.keys(FR)])].filter((k) => k.startsWith('meta.'))) {
    assert.ok(EN[key], `${key} manque en anglais`);
    assert.ok(FR[key], `${key} manque en français`);
  }
  // Toutes les clés que le module réclame existent réellement.
  const requises = [
    ...['website', 'article', 'product'].map((x) => `meta.type.${x}`),
    ...['empty', 'short', 'ok', 'long'].map((x) => `meta.advice.${x}`),
    ...['titleMissing', 'descriptionMissing', 'imageMissing', 'imageWithoutAlt',
      'articleNoDate', 'productNoCurrency', 'urlRelative', 'urlScheme', 'urlHost'].map((x) => `meta.warn.${x}`),
    ...['none', 'in-stock', 'out-of-stock', 'preorder'].map((x) => `meta.availability.${x}`),
    ...['noImage', 'noAlt', 'noHost', 'noTitle', 'noDescription', 'local'].map((x) => `meta.preview.${x}`),
  ];
  for (const key of requises) assert.ok(EN[key] && FR[key], `clé absente : ${key}`);
});
