/* XML : lecture, mise en forme, conversion — et refus.

   Le dernier tiers du fichier est le plus important : il ne vérifie pas que
   l'outil marche, mais qu'il ne se laisse pas retourner. Une bombe XML, une
   entité inventée, une profondeur absurde, un `__proto__` glissé dans un nom
   d'élément : chacun de ces cas doit ressortir en erreur nette, jamais en
   boucle, en pile pleine, ni en prototype pollué. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseXml, serialize, formatXml, stats, toJson, fromJson, isName, XmlError, LIMITS,
} from '../public/js/lib/xml.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

/* ------------------------------- lecture ------------------------------- */

test('lecture — déclaration, éléments, attributs, commentaires', () => {
  const doc = parseXml(`<?xml version="1.0" encoding="UTF-8"?>
    <!-- catalogue -->
    <catalogue lang="fr">
      <livre id="1" prix="12.50">Dune</livre>
      <livre id="2">Fondation</livre>
    </catalogue>`);
  assert.equal(doc.decl.version, '1.0');
  assert.equal(doc.decl.encoding, 'UTF-8');
  assert.equal(doc.root.name, 'catalogue');
  const st = stats(doc);
  assert.deepEqual(st, { elements: 3, attributes: 4, depth: 2 });
  assert.equal(doc.children.filter((c) => c.type === 'comment').length, 1);
});

test('lecture — CDATA, instruction de traitement et balise vide', () => {
  const doc = parseXml('<r><?php echo 1; ?><a/><b><![CDATA[<pas & du balisage>]]></b></r>');
  const [pi, a, b] = doc.root.children;
  assert.equal(pi.type, 'pi');
  assert.equal(pi.target, 'php');
  assert.equal(a.name, 'a');
  assert.equal(a.empty, true);
  assert.equal(b.children[0].type, 'cdata');
  assert.equal(b.children[0].value, '<pas & du balisage>');
});

test('lecture — les cinq entités et les références de caractère', () => {
  const doc = parseXml('<r t="a &amp; b &#233; &#x2014;">&lt;x&gt; &apos;&quot;</r>');
  assert.equal(doc.root.attrs[0].value, 'a & b é —');
  assert.equal(doc.root.children[0].value, '<x> \'"');
});

test('lecture — les espaces de noms restent des préfixes, sans résolution', () => {
  const doc = parseXml('<soap:Envelope xmlns:soap="urn:x"><soap:Body/></soap:Envelope>');
  assert.equal(doc.root.name, 'soap:Envelope');
  assert.equal(doc.root.attrs[0].name, 'xmlns:soap');
  assert.equal(doc.root.children[0].name, 'soap:Body');
});

/* ------------------------- erreurs, avec position ------------------------- */

const boom = (source) => {
  try { parseXml(source); }
  catch (e) { return e; }
  throw new Error('aucune erreur levée');
};

test('erreurs — chaque défaut de forme est situé en ligne et colonne', () => {
  const e = boom('<a>\n  <b>\n</a>');
  assert.ok(e instanceof XmlError);
  assert.equal(e.line, 3);
  assert.equal(e.col, 1);
  assert.match(e.message, /« b » est fermé par « a »/);
  assert.match(e.message, /ligne 3, colonne 1/);

  assert.match(boom('<a><b></b>').message, /jamais fermé/);
  assert.match(boom('</a>').message, /alors que rien n’est ouvert/);
  assert.match(boom('<a/><b/>').message, /Deuxième élément racine/);
  assert.match(boom('   ').message, /Aucun élément racine/);
  assert.match(boom('bonjour<a/>').message, /Texte hors de l’élément racine/);
  assert.match(boom('<a x=1/>').message, /entre guillemets/);
  assert.match(boom('<a x="1" x="2"/>').message, /deux fois/);
  assert.match(boom('<a x="<"/>').message, /« < » doit s’écrire/);
  assert.match(boom('<a x="1"y="2"/>').message, /espace est requise/);
  assert.match(boom('<a><!-- non terminé </a>').message, /jamais fermé/);
  assert.match(boom('<a>]]></a>').message, /hors d’une section CDATA/);
  assert.match(boom('<a>&#xD800;</a>').message, /Référence de caractère invalide/);

  const pos = boom('<racine>\n  <enfant attribut>\n  </enfant>\n</racine>');
  assert.equal(pos.line, 2);
  assert.ok(pos.col > 10, 'la colonne doit désigner l’attribut fautif');
});

test('erreurs — les messages suivent la langue', () => {
  setLang('en');
  assert.match(boom('<a><b></a>').message, /is closed by/);
  assert.match(boom('<!DOCTYPE a><a/>').message, /DOCTYPE refused/);
  setLang('fr');
  assert.match(boom('<a><b></a>').message, /est fermé par/);
});

/* ------------------------------ mise en forme ------------------------------ */

test('mise en forme — indentation réglable, et minification', () => {
  const source = '<r><a><b>x</b></a><c/></r>';
  assert.equal(formatXml(source), '<r>\n  <a>\n    <b>x</b>\n  </a>\n  <c/>\n</r>');
  assert.equal(formatXml(source, { indent: '\t' }), '<r>\n\t<a>\n\t\t<b>x</b>\n\t</a>\n\t<c/>\n</r>');
  assert.equal(formatXml('<r>\n  <a>  x  </a>\n</r>', { minify: true }), '<r><a>x</a></r>');
});

test('mise en forme — la déclaration est conservée, et rien n’est réécrit à tort', () => {
  const out = formatXml('<?xml version="1.0" encoding="UTF-8"?><r><a>é &amp; &lt;</a></r>');
  assert.equal(out, '<?xml version="1.0" encoding="UTF-8"?>\n<r>\n  <a>é &amp; &lt;</a>\n</r>');
});

test('mise en forme — le contenu mixte n’est jamais réindenté', () => {
  // Déplacer l'espace avant `<b>` changerait le texte rendu : on n'y touche pas.
  const source = '<p>Bonjour <b>toi</b>, ça va ?</p>';
  assert.equal(formatXml(source), source);
  assert.equal(formatXml(`<r>\n  ${source}\n</r>`), `<r>\n  ${source}\n</r>`);
});

test('mise en forme — xml:space="preserve" gèle tout le sous-arbre', () => {
  const source = '<r><pre xml:space="preserve">  a\n   b  <i> c </i>\n</pre><q>  x  </q></r>';
  const out = formatXml(source);
  assert.match(out, /<pre xml:space="preserve">  a\n   b  <i> c <\/i>\n<\/pre>/);
  assert.match(out, /<q>x<\/q>/, 'hors preserve, le texte seul est rogné');
  // Idempotence : reformater un document déjà formaté ne le déplace plus.
  assert.equal(formatXml(out), out);
});

test('mise en forme — CDATA et commentaires traversent le formatage', () => {
  const out = formatXml('<r><!--note--><d><![CDATA[a<b]]></d></r>');
  assert.equal(out, '<r>\n  <!--note-->\n  <d><![CDATA[a<b]]></d>\n</r>');
});

/* ------------------------------- conversions ------------------------------- */

test('XML → JSON — attributs, texte, nœuds répétés', () => {
  const json = toJson(parseXml(
    '<catalogue lang="fr"><livre id="1">Dune</livre><livre id="2">Fondation</livre><vide/><note>x</note></catalogue>',
  ));
  assert.deepEqual(JSON.parse(JSON.stringify(json)), {
    catalogue: {
      '@lang': 'fr',
      livre: [{ '@id': '1', '#text': 'Dune' }, { '@id': '2', '#text': 'Fondation' }],
      vide: '',
      note: 'x',
    },
  });
});

test('XML → JSON — les préfixes d’espace de noms restent dans les clés', () => {
  const json = toJson(parseXml('<s:E xmlns:s="urn:x"><s:B><n>1</n></s:B></s:E>'));
  assert.deepEqual(JSON.parse(JSON.stringify(json)), {
    's:E': { '@xmlns:s': 'urn:x', 's:B': { n: '1' } },
  });
});

test('JSON → XML — même convention, dans l’autre sens', () => {
  const xml = fromJson({
    catalogue: {
      '@lang': 'fr',
      livre: [{ '@id': '1', '#text': 'Dune' }, { '@id': '2', '#text': 'Fondation' }],
      vide: null,
    },
  });
  assert.equal(xml, '<catalogue lang="fr">\n'
    + '  <livre id="1">Dune</livre>\n'
    + '  <livre id="2">Fondation</livre>\n'
    + '  <vide/>\n'
    + '</catalogue>');
});

test('conversion — l’aller-retour rend le document d’origine', () => {
  const source = '<r a="1"><x>un</x><x>deux</x><y z="&amp;">t</y><vide/></r>';
  const round = fromJson(JSON.parse(JSON.stringify(toJson(parseXml(source)))), { minify: true });
  assert.equal(round, source);
});

test('JSON → XML — les valeurs impossibles sont refusées, pas devinées', () => {
  assert.throws(() => fromJson('texte'), /doit être un objet/);
  assert.throws(() => fromJson({ a: {}, b: {} }), /exactement un élément racine/);
  assert.throws(() => fromJson({ '1nom': 'x' }), /n’est pas un nom XML/);
  assert.throws(() => fromJson({ r: { '@a': { b: 1 } } }), /doit être une chaîne/);
  assert.throws(() => fromJson({ r: { a: [[1]] } }), /tableau de tableaux/);
  // Nombres et booléens deviennent du texte, sans surprise.
  assert.equal(fromJson({ r: { n: 12, b: true } }, { minify: true }), '<r><n>12</n><b>true</b></r>');
});

test('conversion — le texte reste du texte, jamais du balisage', () => {
  const xml = fromJson({ r: '<script>alert(1)</script>' }, { minify: true });
  assert.equal(xml, '<r>&lt;script&gt;alert(1)&lt;/script&gt;</r>');
  // Et il repasse en texte à la relecture : rien n'a été interprété.
  assert.equal(toJson(parseXml(xml)).r, '<script>alert(1)</script>');
  assert.equal(fromJson({ r: { '@a': '" onload="x' } }, { minify: true }), '<r a="&quot; onload=&quot;x"/>');
});

/* ------------------------------ entrée hostile ------------------------------ */

test('hostile — la bombe XML est refusée à la déclaration, pas après expansion', () => {
  const bombe = `<?xml version="1.0"?>
<!DOCTYPE lolz [
 <!ENTITY lol "lol">
 <!ENTITY lol1 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
 <!ENTITY lol2 "&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;&lol1;">
 <!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">
]>
<lolz>&lol3;</lolz>`;
  const started = Date.now();
  const e = boom(bombe);
  assert.ok(e instanceof XmlError);
  assert.match(e.message, /DOCTYPE refusé/);
  assert.equal(e.line, 2, 'l’erreur désigne la ligne du DOCTYPE');
  assert.ok(Date.now() - started < 1000, 'le refus est immédiat : rien n’a été développé');
});

test('hostile — entité externe et entité inventée : refus net', () => {
  assert.match(boom('<!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><r>&x;</r>').message, /DOCTYPE refusé/);
  assert.match(boom('<r>&xxe;</r>').message, /Entité inconnue/);
  assert.match(boom('<r>&nbsp;</r>').message, /Entité inconnue/, 'même les entités HTML familières');
  assert.match(boom('<r a="&maison;"/>').message, /Entité inconnue/);
});

test('hostile — profondeur, taille et volume sont bornés, sans pile pleine', () => {
  const profond = `${'<a>'.repeat(LIMITS.depth + 5)}x${'</a>'.repeat(LIMITS.depth + 5)}`;
  assert.throws(() => parseXml(profond), /Imbrication trop profonde/);

  assert.throws(() => parseXml('<a/>', { limits: { chars: 3 } }), /Document trop grand/);
  assert.throws(() => parseXml('<a><b/><c/></a>', { limits: { nodes: 2 } }), /plus de 2 éléments/);

  // Un document large mais plat passe, et ne fige rien : c'est la profondeur
  // qui coûte une pile, pas le nombre de frères.
  const large = `<r>${'<i>x</i>'.repeat(20_000)}</r>`;
  const started = Date.now();
  assert.equal(stats(parseXml(large)).elements, 20_001);
  assert.ok(Date.now() - started < 5000, 'un gros document plat doit rester rapide');

  // Le même mur, du côté JSON : la conversion inverse ne récurse pas sans fin.
  let nid = 'x';
  for (let i = 0; i < LIMITS.depth + 5; i++) nid = { a: nid };
  assert.throws(() => fromJson({ r: nid }), /Imbrication trop profonde/);
});

test('hostile — un nom d’élément « __proto__ » reste une clé, jamais un prototype', () => {
  const json = toJson(parseXml('<r><__proto__ constructor="x">pollué</__proto__><prototype>2</prototype></r>'));
  const cible = json.r;
  assert.equal(Object.getPrototypeOf(cible), Object.prototype);
  assert.equal(Object.getPrototypeOf({}), Object.prototype, 'le prototype global est intact');
  assert.equal({}.polluted, undefined);
  assert.deepEqual(Object.keys(cible), ['__proto__', 'prototype']);
  assert.equal(cible.__proto__['#text'], 'pollué');
  assert.equal(cible.__proto__['@constructor'], 'x');

  // Et dans l'autre sens. Le JSON passe par `JSON.parse`, qui est le vrai
  // chemin d'entrée de l'outil : contrairement à un littéral JavaScript, il
  // pose bien `__proto__` en propriété propre. C'est donc là, et pas dans un
  // objet écrit à la main, que la clé piégée arrive réellement.
  const piege = JSON.parse('{"r":{"__proto__":"x","constructor":"y"}}');
  assert.equal(fromJson(piege, { minify: true }),
    '<r><__proto__>x</__proto__><constructor>y</constructor></r>');
  assert.equal({}.x, undefined);
});

test('hostile — noms, valeurs et fragments malformés ne passent jamais en silence', () => {
  for (const source of ['<1a/>', '<a', '<a>', '<!FOO>', '<a></a', '<?', '<a b/>', '<a b="/>']) {
    assert.throws(() => parseXml(source), XmlError, `accepté à tort : ${source}`);
  }
  assert.equal(isName('__proto__'), true);
  assert.equal(isName('1a'), false);
  assert.equal(isName('a b'), false);
  assert.equal(isName(''), false);
  assert.equal(isName(null), false);
});

test('sérialisation — un document sans déclaration n’en invente pas une', () => {
  const doc = parseXml('<r/>');
  assert.equal(serialize(doc), '<r/>');
  assert.equal(serialize(parseXml('<?xml version="1.0"?><r/>'), { declaration: false }), '<r/>');
});
