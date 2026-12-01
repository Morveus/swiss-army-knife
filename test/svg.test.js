/* SVG : optimisation, data URI — et refus.

   Un SVG n'est pas une image, c'est un document que le navigateur exécute.
   La moitié de ce fichier ne vérifie donc pas que l'outil allège : elle
   vérifie qu'il désarme. Un `<script>`, un `onload`, un `foreignObject`, un
   `javascript:` déguisé, un `<!DOCTYPE>` avec sous-ensemble interne, une
   bombe d'entités, un `__proto__` glissé dans les options : chacun doit
   ressortir en document propre ou en erreur nette, jamais en surprise. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  optimizeSvg, analyse, toDataUri, toCssUrl, refKind, shorten, roundNumbers,
  parsePath, writePath, optimizePath, readOptions, stripProlog,
  SvgError, XmlError, LIMITS, DEFAULT_ATTRS,
} from '../public/js/lib/svg.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const svg = (body, attrs = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"${attrs ? ` ${attrs}` : ''}>${body}</svg>`;

const run = (source, options) => optimizeSvg(source, options);

const boom = (source, options) => {
  try { optimizeSvg(source, options); }
  catch (e) { return e; }
  throw new Error('aucune erreur levée');
};

/* ----------------------------- nombres et chemins ----------------------------- */

test('nombres — arrondi, zéro de tête retiré, zéro négatif ramené à zéro', () => {
  assert.equal(shorten('10.123456', 2), '10.12');
  assert.equal(shorten('0.5000', 2), '.5');
  assert.equal(shorten('-0.5000', 2), '-.5');
  assert.equal(shorten('12.000', 2), '12');
  assert.equal(shorten('-0.001', 2), '0');          // -0 n'existe pas dans un SVG
  assert.equal(shorten('3', 0), '3');
  assert.equal(shorten('3.7', 0), '4');
  assert.equal(shorten('pas un nombre', 2), 'pas un nombre');
  // Une précision absurde est ramenée dans les bornes, jamais propagée.
  assert.equal(shorten('1.23456789012', 99), '1.23456789');
  assert.equal(shorten('1.23456789012', -5), '1');
  assert.equal(shorten('1.5', NaN), '2');
});

test('nombres — les unités et les mots-clés survivent à l’arrondi', () => {
  assert.equal(roundNumbers('10.5678px', 2), '10.57px');
  assert.equal(roundNumbers('0 0 100.000 50.000', 2), '0 0 100 50');
  assert.equal(roundNumbers('none', 2), 'none');
  assert.equal(roundNumbers('translate(1.23456 -0.98765)', 3), 'translate(1.235 -.988)');
});

test('chemins — lecture, répétition implicite et drapeaux de l’arc', () => {
  const p = parsePath('M 10 10 L 20 20 30 30');
  // Une répétition implicite après un moveto est un lineto, pas un moveto.
  assert.deepEqual(p.map((x) => x.cmd), ['M', 'L', 'L']);

  // Le piège classique : « 011 1 » vaut drapeau 0, drapeau 1, puis 1 et 1.
  const arc = parsePath('a5 5 0 011 1');
  assert.deepEqual(arc[0].args, ['5', '5', '0', '0', '1', '1', '1']);

  assert.equal(optimizePath('M 10 10 L 20 20 a 5 5 0 0 1 1 1 z', 1), 'M10 10L20 20a5 5 0 0 1 1 1z');
  // Un séparateur ne subsiste que là où deux jetons se colleraient.
  assert.equal(optimizePath('M 1.5 -2.5 L 0.25 0.75', 2), 'M1.5-2.5L.25.75');
});

test('chemins — une grammaire qui ne tient pas laisse le « d » intact', () => {
  assert.equal(parsePath('Q 1 2'), null);            // arité incomplète
  assert.equal(parsePath('X 1 2'), null);            // commande inconnue
  assert.equal(parsePath('1 2 3'), null);            // aucune commande
  assert.equal(parsePath('a5 5 0 2 1 1 1'), null);   // drapeau qui n’est ni 0 ni 1
  assert.equal(parsePath(''), null);
  const weird = 'M 1 1 ??? 2';
  assert.equal(optimizePath(weird, 2), weird);
  // Et dans un document, ce « d » traverse l’optimiseur sans être touché.
  assert.ok(run(svg(`<path d="${weird}"/>`)).svg.includes(weird));
});

test('chemins — l’écriture ne fabrique jamais un nombre ambigu', () => {
  const segments = parsePath('M0.5 0.5 0.5 0.5');
  const out = writePath(segments, 2);
  assert.equal(out, 'M.5.5L.5.5');
  // Relu, cela redonne exactement les mêmes coordonnées.
  assert.deepEqual(parsePath(out).flatMap((seg) => seg.args), ['.5', '.5', '.5', '.5']);
});

/* --------------------------------- allègement --------------------------------- */

test('allègement — commentaires, métadonnées d’éditeur et espaces de noms morts', () => {
  const source = `<svg xmlns="http://www.w3.org/2000/svg"
      xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
      xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"
      version="1.1" viewBox="0 0 10 10">
    <!-- fait avec un éditeur -->
    <metadata><x/></metadata>
    <sodipodi:namedview id="base"/>
    <g inkscape:label="Calque 1"><rect width="4" height="4"/></g>
  </svg>`;
  const r = run(source);
  assert.equal(r.report.comments, 1);
  assert.equal(r.report.metadata, 2);
  assert.equal(r.report.editorAttrs, 1);
  assert.ok(r.report.namespaces >= 2);
  assert.ok(!r.svg.includes('inkscape'));
  assert.ok(!r.svg.includes('sodipodi'));
  assert.ok(!r.svg.includes('version='));
  assert.ok(r.svg.includes('<rect width="4" height="4"/>'));
  assert.ok(r.after < r.before);
});

test('allègement — identifiants inutilisés retirés, identifiants visés gardés', () => {
  const r = run(svg('<defs><linearGradient id="grad"><stop offset="0"/></linearGradient></defs>'
    + '<rect id="orphelin" width="4" height="4" fill="url(#grad)"/>'));
  assert.ok(r.svg.includes('id="grad"'), 'un id visé par url(#…) reste');
  assert.ok(!r.svg.includes('orphelin'));
  assert.equal(r.report.unusedIds, 1);

  // Un identifiant que seule la feuille de style désigne compte comme utilisé.
  const styled = run(svg('<style>#garde{fill:red}</style><rect id="garde" width="4" height="4"/>'));
  assert.ok(styled.svg.includes('id="garde"'));

  // Et un identifiant que seule une animation SMIL vise également.
  const smil = run(svg('<rect id="cible" width="4" height="4"/><animate begin="cible.click" attributeName="x" to="5"/>'));
  assert.ok(smil.svg.includes('id="cible"'));
});

test('allègement — attributs par défaut, et l’ancêtre qui les rend porteurs', () => {
  const r = run(svg('<rect width="4" height="4" fill-opacity="1" stroke-linecap="butt" opacity="1"/>'));
  assert.ok(!r.svg.includes('fill-opacity'));
  assert.ok(!r.svg.includes('stroke-linecap'));
  assert.equal(r.report.defaultAttrs, 3);

  // Ici l'ancêtre pose la propriété : la retirer du fils la ferait hériter.
  const inherited = run(svg('<g fill-opacity="0.5"><rect width="4" height="4" fill-opacity="1"/></g>'));
  assert.ok(inherited.svg.includes('<rect width="4" height="4" fill-opacity="1"/>'));

  // Une feuille de style peut poser n'importe quoi : la passe ne tourne pas.
  const styled = run(svg('<style>rect{opacity:.2}</style><rect width="4" height="4" opacity="1"/>'));
  assert.ok(styled.svg.includes('opacity="1"'));

  // `overflow` n'est volontairement pas dans la table : la feuille de style du
  // navigateur pose `hidden` sur `svg`, retirer `visible` déplacerait le clip.
  assert.ok(!Object.hasOwn(DEFAULT_ATTRS, 'overflow'));
  assert.ok(run(svg('<rect width="4" height="4"/>', 'overflow="visible"')).svg.includes('overflow'));
});

test('allègement — conteneurs vides retirés de bas en haut', () => {
  const r = run(svg('<g><g><defs/></g></g><rect width="4" height="4"/>'));
  assert.equal(r.report.emptyNodes, 3);
  assert.equal(r.svg, svg('<rect width="4" height="4"/>'));
});

test('allègement — minification et mise en forme donnent le même document', () => {
  const source = svg('<g><rect width="4" height="4"/></g>');
  const min = run(source, { minify: true }).svg;
  const pretty = run(source, { minify: false, indent: '  ' }).svg;
  assert.ok(!min.includes('\n'));
  assert.ok(pretty.includes('\n  <g>'));
  assert.equal(min, pretty.replace(/\n\s*/g, ''));
});

test('allègement — l’espace de noms SVG est reposé s’il manque', () => {
  const r = run('<svg viewBox="0 0 10 10"><rect width="4" height="4"/></svg>');
  assert.ok(r.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
});

test('allègement — width et height ne partent que si on le demande', () => {
  const source = svg('<rect width="4" height="4"/>', 'width="24" height="24"');
  assert.ok(run(source).svg.includes('width="24"'));
  const stripped = run(source, { removeDimensions: true });
  assert.ok(!stripped.svg.includes('width="24"'));
  assert.ok(stripped.svg.includes('viewBox'));
});

test('allègement — title et desc sont gardés par défaut, l’accessibilité d’abord', () => {
  const source = svg('<title>Un cœur</title><desc>rouge</desc><rect width="4" height="4"/>');
  assert.ok(run(source).svg.includes('<title>Un cœur</title>'));
  assert.ok(!run(source, { removeTitles: true }).svg.includes('<title>'));
});

/* ---------------------------------- sécurité ---------------------------------- */

test('sécurité — script, gestionnaires, foreignObject : retirés sans réglage', () => {
  const source = svg('<script>alert(1)</script>'
    + '<rect width="4" height="4" onload="alert(2)" onClick="alert(3)"/>'
    + '<foreignObject><b/></foreignObject>'
    + '<handler/>');
  // Même en demandant explicitement de tout garder, ils partent.
  for (const options of [{}, { removeComments: false, removeMetadata: false, removeUnusedIds: false, removeDefaultAttrs: false }]) {
    const r = run(source, options);
    assert.equal(r.report.scripts, 1);
    assert.equal(r.report.foreignObjects, 1);
    assert.equal(r.report.events, 3);          // onload, onClick, <handler>
    for (const needle of ['script', 'onload', 'onClick', 'foreignObject', 'alert']) {
      assert.ok(!r.svg.includes(needle), `« ${needle} » ne doit pas survivre`);
    }
  }
});

test('sécurité — tout schéma exécutable est refusé, même déguisé', () => {
  const cases = [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    ' javascript:alert(1)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    'vbscript:msgbox(1)',
    'data:text/html;base64,PHNjcmlwdD4=',
    'data:image/svg+xml,<svg onload="alert(1)"/>',
  ];
  for (const href of cases) {
    const r = run(svg(`<a xlink:href="${href.replace(/"/g, '&quot;').replace(/</g, '&lt;')}"><rect width="4" height="4"/></a>`));
    assert.ok(!/javascript|vbscript|text\/html|onload/i.test(r.svg), `« ${href} » a survécu : ${r.svg}`);
    assert.ok(r.report.externals >= 1);
  }
});

test('sécurité — les références sortantes partent, le fragment local reste', () => {
  assert.equal(refKind('#a'), 'local');
  assert.equal(refKind('#'), 'empty');
  assert.equal(refKind(''), 'empty');
  assert.equal(refKind('data:image/png;base64,AAAA'), 'data');
  assert.equal(refKind('data:image/svg+xml;base64,AAAA'), 'external');
  assert.equal(refKind('https://exemple.test/a.png'), 'external');
  assert.equal(refKind('../voisin.svg#x'), 'external');
  assert.equal(refKind('//exemple.test/a.png'), 'external');

  const r = run(svg('<image href="https://exemple.test/pixel.png"/>'
    + '<use xlink:href="#garde"/>'
    + '<rect id="garde" width="4" height="4" fill="url(https://exemple.test/x.svg#g)"/>'));
  assert.ok(!r.svg.includes('exemple.test'));
  assert.ok(!r.svg.includes('<image'), 'une image sans référence ne dessine rien');
  assert.ok(r.svg.includes('<use xlink:href="#garde"/>'));
  assert.ok(r.report.externals >= 2);
});

test('sécurité — une feuille de style ne rapatrie rien du dehors', () => {
  const r = run(svg('<style>@import url(https://exemple.test/x.css);'
    + 'rect{fill:url(https://exemple.test/y.svg#g);background:url(#local)}</style>'
    + '<rect id="local" width="4" height="4"/>'));
  assert.ok(!r.svg.includes('exemple.test'));
  assert.ok(!r.svg.includes('@import'));
  assert.ok(r.svg.includes('url(#local)'), 'une référence locale reste');
  assert.ok(r.report.externals >= 1);

  // Même chose dans un attribut `style`.
  const inline = run(svg('<rect width="4" height="4" style="fill:url(https://exemple.test/x#g)"/>'));
  assert.ok(!inline.svg.includes('exemple.test'));
});

test('sécurité — une animation ne peut pas reposer ce qui vient d’être retiré', () => {
  const r = run(svg('<rect width="4" height="4">'
    + '<set attributeName="onclick" to="alert(1)"/>'
    + '<set attributeName="href" to="javascript:alert(2)"/>'
    + '<animate attributeName="x" to="5"/>'
    + '</rect>'));
  assert.ok(!r.svg.includes('onclick'));
  assert.ok(!r.svg.includes('javascript'));
  assert.ok(r.svg.includes('<animate attributeName="x" to="5"/>'), 'une animation légitime survit');
  assert.equal(r.report.events, 2);
});

test('sécurité — instruction de traitement et feuille de style externe', () => {
  const r = run('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">'
    + '<?xml-stylesheet href="https://exemple.test/x.css"?><rect width="4" height="4"/></svg>');
  assert.ok(!r.svg.includes('exemple.test'));
  assert.ok(!r.svg.includes('xml-stylesheet'));
  assert.equal(r.report.externals, 1);
});

/* ----------------------------- entrée hostile ----------------------------- */

test('hostile — le DOCTYPE sans sous-ensemble est retiré, avec sous-ensemble refusé', () => {
  const plain = '<?xml version="1.0"?>\n'
    + '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n'
    + svg('<rect width="4" height="4"/>');
  const r = run(plain);
  assert.equal(r.report.doctype, true);
  assert.ok(!/doctype/i.test(r.svg));

  const bomb = '<!DOCTYPE svg [<!ENTITY lol "haha"><!ENTITY lol2 "&lol;&lol;&lol;">]>' + svg('<rect/>');
  const e = boom(bomb);
  assert.ok(e instanceof SvgError);
  assert.match(e.message, /DOCTYPE refusé/);

  // Le refus vaut aussi quand le DOCTYPE n'est jamais fermé.
  assert.match(boom('<!DOCTYPE svg ' + svg('<rect/>')).message, /DOCTYPE refusé/);
  // Un `<!DOCTYPE` écrit dans le corps n'est pas un prologue : c'est du
  // balisage invalide, et le parseur XML le dit.
  assert.ok(boom(svg('<text><!DOCTYPE x></text>')) instanceof XmlError);
});

test('hostile — une entité inventée ne se résout pas, elle échoue', () => {
  const e = boom(svg('<text>&lol;</text>'));
  assert.ok(e instanceof XmlError);
  assert.match(e.message, /Entité/i);
  // Les cinq entités prédéfinies, elles, passent.
  assert.ok(run(svg('<text>a &amp; b</text>')).svg.includes('&amp;'));
});

test('hostile — ce qui n’est pas un SVG, une source vide ou démesurée est refusé', () => {
  assert.match(boom('<html><body/></html>').message, /n’est pas un SVG/);
  assert.match(boom('   ').message, /vide/);
  assert.match(boom('').message, /vide/);
  const huge = `<svg xmlns="http://www.w3.org/2000/svg">${' '.repeat(LIMITS.chars)}</svg>`;
  assert.match(boom(huge).message, /trop volumineuse/);
  // Un document malformé ressort en erreur située, jamais en boucle.
  assert.ok(boom('<svg><g></svg>') instanceof XmlError);
});

test('hostile — une imbrication démesurée est bornée, la pile ne déborde pas', () => {
  const deep = `<svg xmlns="http://www.w3.org/2000/svg">${'<g>'.repeat(400)}<rect/>${'</g>'.repeat(400)}</svg>`;
  const e = boom(deep);
  assert.ok(e instanceof XmlError || e instanceof SvgError);
  assert.match(e.message, /profond/i);
  // Juste sous la borne, en revanche, le document passe.
  const ok = `<svg xmlns="http://www.w3.org/2000/svg">${'<g>'.repeat(100)}<rect width="1" height="1"/>${'</g>'.repeat(100)}</svg>`;
  assert.ok(run(ok).svg.includes('<rect'));
});

test('hostile — les options venues du stockage sont bornées, __proto__ compris', () => {
  const polluted = JSON.parse('{"__proto__":{"pollué":true},"precision":"99","minify":"non","inconnu":1}');
  const o = readOptions(polluted);
  assert.equal(o.precision, 8);            // ramené dans les bornes
  assert.equal(o.minify, true);            // « non » est une chaîne, donc vrai
  assert.equal(o.inconnu, undefined);      // une clé inconnue n'entre pas
  assert.equal(({}).pollué, undefined);
  assert.equal(Object.prototype.pollué, undefined);

  assert.equal(readOptions(null).precision, 2);
  assert.equal(readOptions('pas un objet').precision, 2);
  assert.equal(readOptions({ precision: 'oups' }).precision, 2);
  assert.equal(readOptions({ indent: 'x'.repeat(200) }).indent.length, 8);
  assert.equal(readOptions({ indent: 42 }).indent, '  ');

  // Et le document lui-même ne pollue rien : `__proto__` y est un nom.
  const r = run(svg('<rect width="4" height="4" data-x="1"/>'));
  assert.ok(r.svg.includes('data-x="1"'));
});

test('hostile — le prologue ne touche que ce qui précède l’élément racine', () => {
  assert.equal(stripProlog('﻿  <svg/>').text, '<svg/>');
  assert.equal(stripProlog('<svg/>').doctype, false);
  const kept = stripProlog('<?xml version="1.0"?><!DOCTYPE svg><svg/>');
  assert.equal(kept.doctype, true);
  assert.equal(kept.text, '<?xml version="1.0"?><svg/>');
});

/* ---------------------------------- data URI ---------------------------------- */

test('data URI — encodage en pourcent, et plus court que le Base64', () => {
  const r = analyse(svg('<rect width="4" height="4" fill="#f00"/>'));
  assert.ok(r.dataUri.startsWith('data:image/svg+xml,'));
  assert.ok(r.base64Uri.startsWith('data:image/svg+xml;base64,'));
  assert.ok(r.dataUriBytes < r.base64Bytes, 'le pourcent doit battre le Base64 sur du balisage');

  // Rien de ce qui casserait une url() CSS ou un attribut HTML ne reste brut.
  for (const ch of ['<', '>', '#', '"', '&', '%3C%3C']) {
    if (ch === '%3C%3C') continue;
    assert.ok(!r.dataUri.includes(ch), `« ${ch} » doit être encodé`);
  }
  assert.ok(r.dataUri.includes('%3C'), '« < » est encodé');
  assert.ok(r.dataUri.includes('%23f00'), '« # » d’une couleur est encodé');

  // Les guillemets doubles deviennent simples : la data URI se pose telle
  // quelle entre guillemets doubles.
  assert.ok(r.dataUri.includes("xmlns='http://www.w3.org/2000/svg'"));
  assert.equal(toCssUrl(r.svg), `url("${r.dataUri}")`);
});

test('data URI — l’UTF-8 passe en octets, pas en points de code', () => {
  const uri = toDataUri('<svg><text>é🥐</text></svg>');
  assert.ok(uri.includes('%C3%A9'), 'é vaut deux octets');
  assert.ok(uri.includes('%F0%9F%A5%90'), 'un croissant vaut quatre octets');
  assert.equal(decodeURIComponent(uri.slice('data:image/svg+xml,'.length)), '<svg><text>é🥐</text></svg>');
});

test('data URI — la variante Base64 fait l’aller-retour', () => {
  const source = svg('<rect width="4" height="4"/>');
  const b64 = toDataUri(source, { base64: true });
  const payload = b64.slice('data:image/svg+xml;base64,'.length);
  assert.equal(Buffer.from(payload, 'base64').toString('utf8'), source);
  // Une option qui n'est pas un objet retombe sur le pourcent.
  assert.ok(toDataUri(source, null).startsWith('data:image/svg+xml,'));
  assert.ok(toDataUri(null).startsWith('data:image/svg+xml,'));
});

/* ---------------------------------- le tout ---------------------------------- */

test('bout en bout — un SVG d’éditeur est allégé, désarmé et mesuré', () => {
  const source = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
     xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
     version="1.1" width="24" height="24" viewBox="0 0 24.000000 24.000000">
  <!-- exporté le 31/08/2026 -->
  <metadata><rdf:RDF xmlns:rdf="urn:x"/></metadata>
  <g id="calque1" inkscape:groupmode="layer" opacity="1">
    <path id="jamais-visé" d="M 12.000000 20.500000 L 3.500000 12.000000 Z"
          fill="#e11" fill-opacity="1" stroke-width="1" onmouseover="alert(1)"/>
  </g>
  <script type="text/javascript">alert(2)</script>
  <image xlink:href="https://exemple.test/logo.png"/>
</svg>`;
  const r = analyse(source, { precision: 1 });

  assert.equal(r.svg, '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" '
    + 'viewBox="0 0 24 24"><g><path d="M12 20.5L3.5 12Z" fill="#e11"/></g></svg>');
  assert.equal(r.report.scripts, 1);
  assert.equal(r.report.events, 1);
  assert.equal(r.report.externals, 1);
  assert.equal(r.report.doctype, true);
  assert.ok(r.saved > 0 && r.ratio > 0.6, `gain attendu, obtenu ${r.ratio}`);
  assert.equal(r.before - r.after, r.saved);
  assert.ok(r.dataUriBytes < r.base64Bytes);
});

test('registre — l’outil est déclaré une fois, et traduit des deux côtés', () => {
  const tool = TOOLS.find((x) => x.id === 'svg-optimize');
  assert.ok(tool, 'svg-optimize absent du catalogue');
  assert.equal(tool.category, 'web');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.svg-optimize.${suffix}`], `tool.svg-optimize.${suffix} manque en anglais`);
    assert.ok(FR[`tool.svg-optimize.${suffix}`], `tool.svg-optimize.${suffix} manque en français`);
  }
});
