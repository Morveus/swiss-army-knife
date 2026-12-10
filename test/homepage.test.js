/* L'accueil, « L'Établi console ». Le listing lui-même est du DOM, donc ce qui
   peut se casser sans bruit est ailleurs : le découpage en sections (une famille
   ou un favori perdu en route), les chaînes qui doivent exister dans les deux
   catalogues, et la règle du dépôt sur les couleurs — l'accueil suit les thèmes,
   il n'en pose aucun. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { TOOLS, CATEGORIES } from '../public/js/registry.js';
import { homeSections, pickFamily, nonEmpty, flatten, FAVORITES } from '../public/js/lib/home.js';
import { tabKey, familyForKey, FAMILY_KEYS } from '../public/js/home-view.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

const read = (p) => readFileSync(new URL(`../public/${p}`, import.meta.url), 'utf8');

/* `js/theme.js` touche à `window` dès l'import : sous Node on lit sa liste de
   thèmes dans la source, ce qui suffit ici. */
const themeIds = () => [...read('js/theme.js')
  .slice(read('js/theme.js').indexOf('export const THEMES'))
  .split('export const ACCENTS')[0]
  .matchAll(/\{ id: '([a-z]+)'/g)].map((m) => m[1]);

/* ------------------------------- Le listing ------------------------------- */

test('sans filtre, le listing rend les 174 outils et les 13 familles', () => {
  const sections = homeSections();
  assert.equal(sections.length, CATEGORIES.length);
  assert.equal(CATEGORIES.length, 13);
  assert.deepEqual(sections.map((s) => s.id), [...CATEGORIES]);
  assert.equal(flatten(sections).length, TOOLS.length);
  assert.equal(TOOLS.length, 174);
  assert.equal(nonEmpty(sections).length, sections.length, 'aucune famille n’est vide');
});

test('les quatre premières familles sont celles de l’usage', () => {
  /* L'ordre du menu est décidé par l'usage. Média, Entrées et
     sorties, Outils, Web ouvrent la marche ; le reste importe peu, donc rien
     n'est verrouillé au-delà. Cet ordre est aussi celui de la barre latérale,
     des onglets de l'accueil et de ⌥1–0. */
  assert.deepEqual(CATEGORIES.slice(0, 4), ['media', 'io', 'tools', 'web']);
  assert.deepEqual(homeSections().slice(0, 4).map((s) => s.id), ['media', 'io', 'tools', 'web']);
  assert.deepEqual(new Set(CATEGORIES).size, CATEGORIES.length);
});

test('le filtre réduit la liste, et reste bilingue', () => {
  setLang('en');
  const filtered = flatten(homeSections({ query: 'base64' }));
  assert.ok(filtered.length > 0);
  assert.ok(filtered.length < TOOLS.length, 'le filtre doit réduire la liste');
  assert.ok(filtered.some((x) => x.id === 'base64'));

  // C'est `search()` du catalogue qui filtre : chercher en français avec
  // l'interface en anglais fonctionne, contrairement au `indexOf` de la maquette.
  assert.ok(flatten(homeSections({ query: 'empreintes' })).some((x) => x.id === 'hash'));

  const none = homeSections({ query: 'zzzzz' });
  assert.equal(flatten(none).length, 0);
  assert.equal(nonEmpty(none).length, 0);
  assert.equal(none.length, CATEGORIES.length, 'les familles vides restent, pour les onglets');
});

test('les favoris passent en tête, et seulement quand il y en a', () => {
  assert.ok(!homeSections().some((s) => s.id === FAVORITES));

  const sections = homeSections({ favorites: ['jwt', 'uuid'] });
  assert.equal(sections[0].id, FAVORITES);
  assert.deepEqual(sections[0].tools.map((x) => x.id), ['jwt', 'uuid']);
  assert.equal(sections.length, CATEGORIES.length + 1);

  // Un favori qui ne correspond pas au filtre disparaît de la section, sans
  // faire disparaître la section tant que l'un d'eux tient.
  const filtered = homeSections({ favorites: ['jwt', 'uuid'], query: 'jwt' });
  assert.deepEqual(filtered[0].tools.map((x) => x.id), ['jwt']);
});

test('un onglet restreint à une famille, « toutes » ne restreint rien', () => {
  const sections = homeSections({ favorites: ['jwt'] });
  assert.equal(pickFamily(sections, '').length, sections.length);

  const crypto = nonEmpty(pickFamily(sections, 'crypto'));
  assert.equal(crypto.length, 1);
  assert.ok(crypto[0].tools.every((x) => x.category === 'crypto'));

  const favs = pickFamily(sections, FAVORITES);
  assert.deepEqual(flatten(favs).map((x) => x.id), ['jwt']);
});

/* ------------------------------ Les onglets ------------------------------- */

/* Le clavier n'a que dix chiffres : ⌥1 à ⌥9, puis ⌥0 pour la dixième famille.
   « Toutes les familles » a laissé ⌥0 et vit sur Échap. Au-delà de la dixième,
   un onglet qui afficherait « 11 » annoncerait une touche morte : il vaut mieux
   qu'il n'affiche rien. */

test('l’indice d’un onglet ne promet que des touches qui existent', () => {
  const families = homeSections().filter((s) => s.id !== FAVORITES);
  const keys = families.map((s) => tabKey(families, s));

  assert.deepEqual(FAMILY_KEYS, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']);
  assert.deepEqual(keys.slice(0, FAMILY_KEYS.length), FAMILY_KEYS.slice(0, families.length));
  for (const key of keys.slice(FAMILY_KEYS.length)) {
    assert.equal(key, '', 'au-delà de la dixième famille, l’onglet se passe d’indice');
  }
  assert.equal(tabKey(families, { id: FAVORITES }), '★', 'les favoris ne prennent pas un chiffre');
});

test('chaque chiffre affiché mène à la famille qui le porte, et lui seule', () => {
  const families = homeSections().filter((s) => s.id !== FAVORITES);
  for (const section of families) {
    const key = tabKey(families, section);
    if (!key) { assert.equal(familyForKey(families, key), null); continue; }
    assert.equal(familyForKey(families, key), section.id, `⌥${key} doit mener à ${section.id}`);
  }
  // ⌥0 est la dixième famille, plus « toutes » : c'est Échap qui y revient.
  assert.equal(familyForKey(families, '0'), families[9]?.id ?? null);
  // Un chiffre sans famille en face ne fait rien plutôt que de retomber quelque part.
  assert.equal(familyForKey(families.slice(0, 3), '7'), null);
  assert.equal(familyForKey(families, 'x'), null);
});

test('la numérotation des familles ne glisse ni au filtrage ni avec les favoris', () => {
  const ranked = (options) => {
    const families = homeSections(options).filter((s) => s.id !== FAVORITES);
    return Object.fromEntries(families.map((s) => [s.id, tabKey(families, s)]));
  };
  const plain = ranked({});
  assert.deepEqual(ranked({ query: 'zzzzz' }), plain, 'un filtre sans résultat ne renumérote rien');
  assert.deepEqual(ranked({ query: 'base64' }), plain, 'un filtre ne renumérote rien');
  assert.deepEqual(ranked({ favorites: ['jwt'] }), plain, 'les favoris ne décalent pas les chiffres');
});

test('la dixième famille, et toute famille sans chiffre, restent atteignables', () => {
  const families = homeSections().filter((s) => s.id !== FAVORITES);
  assert.ok(families.length >= 10, 'ce test perd son objet en dessous de dix familles');

  // La dixième, celle qui a failli passer hors de portée du clavier, et toutes
  // celles qui n'ont plus de chiffre du tout — à partir de la onzième.
  const fragile = new Set([...families.slice(9), ...families.filter((s) => !tabKey(families, s))]);
  assert.equal(fragile.size, families.length - 9, 'la dixième et tout ce qui la suit');
  assert.deepEqual([...fragile].filter((s) => !tabKey(families, s)).map((s) => s.id),
    families.slice(FAMILY_KEYS.length).map((s) => s.id), 'seules les familles au-delà de la dixième sont muettes');

  for (const section of fragile) {
    // Les flèches parcourent le listing complet : ses outils y sont.
    assert.ok(flatten(nonEmpty(homeSections())).some((x) => x.category === section.id),
      `la famille ${section.id} doit rester dans le listing`);
    // Et le filtrage textuel la retrouve par son nom, dans les deux langues.
    for (const catalogue of [FR, EN]) {
      const query = catalogue[`cat.${section.id}`].split(' ')[0];
      assert.ok(flatten(homeSections({ query })).some((x) => x.category === section.id),
        `« ${query} » doit ramener la famille ${section.id}`);
    }
  }
});

/* --------------------------------- Les mots ------------------------------- */

test('chaque clé i18n de l’accueil existe dans les deux catalogues', () => {
  const source = read('js/home-view.js');
  const keys = [...source.matchAll(/\bt\(\s*'([^']+)'/g)].map((m) => m[1]);
  const plurals = [...source.matchAll(/\btn\(\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(keys.length >= 12, `trop peu de clés trouvées dans home-view.js : ${keys.length}`);

  for (const key of keys) {
    assert.ok(EN[key] !== undefined, `manque ${key} en anglais`);
    assert.ok(FR[key] !== undefined, `manque ${key} en français`);
  }
  for (const key of plurals) {
    for (const cat of ['one', 'other']) {
      assert.ok(EN[`${key}.${cat}`] !== undefined, `manque ${key}.${cat} en anglais`);
      assert.ok(FR[`${key}.${cat}`] !== undefined, `manque ${key}.${cat} en français`);
    }
  }
  // Les compteurs de la barre d'état haute, déportés dans la topbar.
  for (const key of ['home.tools', 'home.familyCount']) {
    assert.ok(EN[`${key}.other`] && FR[`${key}.other`], `manque ${key} pour la topbar`);
  }
});

test('aucune chaîne visible en dur dans l’accueil', () => {
  const source = read('js/home-view.js');
  // Les seules chaînes littérales affichées sont l'invite (une marque) et les
  // touches de la ligne de raccourcis, qui ne se traduisent pas.
  const shown = [...source.matchAll(/\btext:\s*'([^']*)'/g)].map((m) => m[1]);
  const allowed = new Set(['❯', '★', '↑', '↓', '↵', 'Tab', '⌥', '1–0', 'Esc']);
  for (const value of shown) {
    assert.ok(allowed.has(value), `chaîne en dur à traduire : « ${value} »`);
  }
  assert.ok(!/innerHTML/.test(source), 'aucun innerHTML : tout passe par h()');
});

/* ------------------------------- Les couleurs ----------------------------- */

const COLOR = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/;

/** Le bloc « Home » de app.css, jusqu'au titre de section suivant.
    (Le titre est en anglais depuis le passage des commentaires de code à
    l'anglais : la prose des tests, elle, reste en français.) */
function homeStyles() {
  const css = read('css/app.css');
  const start = css.indexOf('/* --------------------------------- Home');
  assert.ok(start !== -1, 'bloc Home introuvable dans app.css');
  const rest = css.slice(start + 10);
  const end = rest.search(/\n\/\* -{5,}/);
  return rest.slice(0, end === -1 ? undefined : end);
}

test('l’accueil ne pose aucune couleur : ni dans son CSS, ni dans son JS', () => {
  const styles = homeStyles();
  assert.ok(styles.includes('.home-cell'), 'bloc Accueil incomplet');
  assert.ok(!COLOR.test(styles), `couleur en dur dans le CSS de l’accueil :\n${styles.match(COLOR)}`);
  assert.match(styles, /var\(--accent\)/, 'l’accent vient bien des variables du thème');

  for (const file of ['js/home-view.js', 'js/lib/home.js']) {
    assert.ok(!COLOR.test(read(file)), `couleur en dur dans ${file}`);
  }
  assert.ok(!/\.hero|promise-strip/.test(read('css/app.css')), 'restes de l’ancien accueil dans app.css');
  assert.ok(!/homeView\s*\(\)\s*\{/.test(read('js/main.js')), 'l’accueil vit désormais dans home-view.js');
});

test('le thème phosphor est déclaré des deux côtés, avec ses deux modes', () => {
  const ids = themeIds();
  assert.ok(ids.includes('phosphor'), `thèmes déclarés : ${ids.join(', ')}`);
  const themes = read('css/themes.css');
  for (const id of ids) {
    for (const mode of ['dark', 'light']) {
      assert.ok(themes.includes(`[data-theme="${id}"][data-mode="${mode}"]`), `thème ${id} ${mode} absent`);
    }
    assert.ok(EN[`theme.${id}.hint`] && FR[`theme.${id}.hint`], `libellé du thème ${id}`);
  }
  // Le rouge du logo ne suit jamais l'accent, phosphor compris.
  const block = /\[data-theme="phosphor"\]\[data-mode="dark"\] \{([^}]+)\}/.exec(themes);
  assert.ok(block, 'bloc phosphor sombre introuvable');
  assert.match(block[1], /--accent: hsl\(/, 'phosphor pose son propre ambre');
  assert.ok(!/--logo-red/.test(block[1]), 'le logo ne se redéfinit pas par thème');
});
