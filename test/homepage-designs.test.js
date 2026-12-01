/* Home-page mockups (`design/homepage/`). These are static files: there is no
   function to call, so the tests cover what can actually break quietly — a
   copied catalogue drifting away from the real one, a remote font or script
   slipped into a mockup that claims precisely that the page calls nobody, a
   proposal forgotten in the comparison page, or a dark theme declared without
   its light counterpart. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

import { TOOLS, CATEGORIES } from '../public/js/registry.js';
import { FR } from '../public/js/i18n/fr.js';

const DIR = new URL('../design/homepage/', import.meta.url);
const read = (name) => readFileSync(new URL(name, DIR), 'utf8');

/** The proposals, in the order the comparison page presents them. */
const MOCKUPS = [
  '1-etabli.html',
  '2-grille-suisse.html',
  '3-le-couteau.html',
  '4-console.html',
  '5-tableau-de-bord.html',
  '6-etabli-console.html',
];

/* ------------------------------ The catalogue ------------------------------ */

/** Replays `design/homepage/tools.js` in a minimal sandbox. */
function loadCopiedCatalogue() {
  const sandbox = {};
  const run = new Function('window', read('tools.js'));
  run(sandbox);
  return sandbox;
}

test('tools.js copies the application catalogue exactly', () => {
  const { SAK_TOOLS, SAK_CATEGORIES } = loadCopiedCatalogue();

  // The catalogue now lives in two pieces: registry.js carries the id, the
  // family and the icon, the French catalogue carries the name and description.
  assert.deepEqual(SAK_CATEGORIES, CATEGORIES.map((c) => FR[`cat.${c}`]),
    'the mockup families have drifted from registry.js / i18n');
  assert.deepEqual(
    SAK_TOOLS,
    TOOLS.map(({ id, category, icon }) => ({
      id,
      name: FR[`tool.${id}.name`],
      category: FR[`cat.${category}`],
      icon,
      desc: FR[`tool.${id}.desc`],
    })),
    'the mockup catalogue has drifted — regenerate design/homepage/tools.js',
  );
});

test('every catalogue icon has a stroke in the mockup icon set', () => {
  const icons = read('icons.js');
  for (const name of new Set(TOOLS.map((t) => t.icon))) {
    assert.match(icons, new RegExp(`(^|\\s)'?${name}'?:`, 'm'),
      `icon "${name}" has no stroke in design/homepage/icons.js`);
  }
  assert.match(icons, /'swiss-cross':/, 'the brand cross must stay available');
});

/* ------------------------- The product promise -------------------------- */

const ALL_PAGES = [...MOCKUPS, 'index.html'];

for (const file of ALL_PAGES) {
  test(`${file} — no third-party resource`, () => {
    const html = read(file);

    // A mockup that boasts "no data sent" cannot go and fetch a font or a
    // script elsewhere: that would give it the lie.
    assert.ok(!/https?:\/\//.test(html.replace(/https?:\/\/www\.w3\.org\/2000\/svg/g, '')),
      `${file} contains an absolute URL`);
    assert.ok(!/<link[^>]+rel=["']?stylesheet/i.test(html),
      `${file} loads an external stylesheet`);
    for (const attr of ['src="//', "src='//"]) {
      assert.ok(!html.includes(attr), `${file} loads a protocol-relative resource`);
    }
  });

  test(`${file} — sane minimal HTML structure`, () => {
    const html = read(file);
    assert.match(html, /^<!DOCTYPE html>/, 'missing doctype');
    assert.match(html, /<html lang="fr">/, 'the language must be declared');
    assert.match(html, /<meta name="viewport"[^>]+width=device-width/, 'missing viewport');
    assert.match(html, /<title>[^<]+<\/title>/, 'missing title');
    assert.match(html, /<meta name="description" content="[^"]{40,}"/,
      'description missing or too short');
  });
}

test('the mockups rely on the shared catalogue, not on copied names', () => {
  for (const file of MOCKUPS) {
    const html = read(file);
    assert.match(html, /<script src="tools\.js"><\/script>/,
      `${file} must load the shared catalogue`);
  }
});

/* ------------------------------- The themes ------------------------------- */

test('a mockup that handles dark also handles explicit light', () => {
  for (const file of ALL_PAGES) {
    const html = read(file);
    if (!html.includes('prefers-color-scheme: dark')) continue;   // a deliberate stance

    assert.ok(html.includes(':root:not([data-theme="light"])'),
      `${file}: the dark block must give way to an explicit light choice`);
    assert.ok(html.includes(':root[data-theme="dark"]'),
      `${file}: the explicit dark choice must win too`);
  }
});

test('every page paints its own background', () => {
  for (const file of ALL_PAGES) {
    const body = /body\s*\{([^}]+)\}/.exec(read(file));
    assert.ok(body, `${file}: no body rule`);
    assert.match(body[1], /background:/,
      `${file}: without an explicit background, the page borrows its host's`);
    assert.match(body[1], /color:/, `${file}: text colour not set`);
  }
});

/* ------------------------ The comparison page --------------------------- */

test('the comparison page shows every proposal, and nothing else', () => {
  const index = read('index.html');
  for (const file of MOCKUPS) {
    assert.ok(index.includes(`'${file}'`), `${file} missing from the comparison page`);
  }

  const listed = [...index.matchAll(/file: '([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(listed, MOCKUPS, 'the order or the content of the list has changed');

  for (const key of ['pour', 'prix', 'effort', 'thesis']) {
    assert.equal(
      [...index.matchAll(new RegExp(`^\\s{6}${key}:`, 'gm'))].length, MOCKUPS.length,
      `every proposal must fill in "${key}"`,
    );
  }
});

test('the folder holds only the expected files', () => {
  const found = readdirSync(DIR).sort();
  assert.deepEqual(found, [...MOCKUPS, 'README.md', 'icons.js', 'index.html', 'tools.js'].sort(),
    'unexpected or missing file in design/homepage/');
});

test('the mockups do not touch the shipped application', () => {
  // Guard rail: the folder is an attachment to a discussion, not served code.
  const shell = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.ok(!shell.includes('design/'), 'public/index.html must not reference the mockups');
});
