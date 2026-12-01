/* By design, the password generator and the passphrase
   generator are two distinct tools, no longer a single tool with a toggle.
   As in `video-split.test.js`, the labels live in `mount()`, which needs a
   DOM: we therefore check them against the source. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { TOOLS, byId, search, toolName } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';
import { offlineState } from '../public/js/lib/privacy.js';
import password from '../public/js/tools/password.js';
import passphrase from '../public/js/tools/passphrase.js';

const source = (id) => readFileSync(new URL(`../public/js/tools/${id}.js`, import.meta.url), 'utf8');

test('two distinct catalogue entries', () => {
  // Since the multilingual work, the name comes from the i18n
  // catalogue and the module carries nothing but its id and its `mount`.
  setLang('fr');
  for (const [tool, id, name, enName] of [
    [password, 'password', 'Mot de passe', 'Password'],
    [passphrase, 'passphrase', 'Phrase de passe', 'Passphrase'],
  ]) {
    const entry = byId(id);
    assert.ok(entry, `tool "${id}" missing from the catalogue`);
    assert.equal(toolName(entry), name);
    assert.equal(FR[`tool.${id}.name`], name);
    assert.equal(EN[`tool.${id}.name`], enName);
    assert.equal(entry.category, 'generators');
    assert.equal(tool.id, entry.id, `mismatched id for ${id}`);
    assert.equal(typeof tool.mount, 'function');
  }
  setLang('en');
  assert.notEqual(byId('password').icon, byId('passphrase').icon, 'two tools, two icons');
  assert.equal(new Set(TOOLS.map((t) => t.id)).size, TOOLS.length, 'unique identifiers');
});

test('each tool does exactly one thing', () => {
  const pw = source('password');
  assert.ok(!/mode/.test(pw), 'no characters / words toggle left in the password tool');
  assert.ok(!/passphrase\(/.test(pw), 'the password tool no longer generates a phrase');
  assert.ok(!/WORDS/.test(pw), 'the dictionary has no place here any more');

  const pp = source('passphrase');
  assert.ok(!/mode/.test(pp), 'no toggle left in the passphrase tool');
  assert.ok(!/buildAlphabet/.test(pp), 'the passphrase tool does not draw characters');

  // The shared draw is factored out, not duplicated.
  for (const [id, src] of [['password', pw], ['passphrase', pp]]) {
    assert.match(src, /from '\.\.\/lib\/secret\.js'/, `${id} must import lib/secret.js`);
    assert.ok(!/function pick|getRandomValues\(/.test(src), `${id} does not redefine the random draw`);
  }
});

test('the passphrase tool exposes language, capitals, digit and accents', () => {
  const pp = source('passphrase');
  assert.match(pp, /from '\.\.\/lib\/wordlists\.js'/, 'the dictionaries come from lib/wordlists.js');
  assert.match(pp, /field\(t\('pp\.dictionary'\), langSel\)/, 'a dictionary selector');
  assert.match(pp, /toggleRow\(t\('pp\.capitals'\)/, 'a capitals toggle');
  assert.match(pp, /toggleRow\(t\('pp\.digit'\)/, 'a digit toggle');
  // Accents are given back by a switch, and only by a switch.
  assert.match(pp, /toggleRow\(t\('pp\.accents'\)/, 'an accents toggle');
  assert.match(pp, /accents: false/, 'accents are off by default');
  assert.match(pp, /accents: s\.accents/, 'the toggle reaches the draw');
  // The default language is derived from the browser, not hard-coded.
  assert.match(pp, /lang: browserLang\(\)/);

  // The three labels exist in both catalogues.
  for (const key of ['pp.dictionary', 'pp.capitals', 'pp.digit', 'pp.accents']) {
    assert.ok(EN[key] && FR[key], `label ${key} missing`);
  }
  // The phrase dictionary stays independent of the interface language.
  assert.match(pp, /Deliberately independent of the interface language/);
});

// A lone entropy figure quietly assumed the attacker knew how the
// phrase was made. The tool now shows both readings, and says which one counts.
test('the passphrase tool shows both entropy readings and explains them', () => {
  const pp = source('passphrase');
  assert.match(pp, /naiveBits/, 'the naive figure is computed');
  assert.match(pp, /t\('pp\.entropy',/, 'the informed figure is still shown');
  assert.match(pp, /t\('pp\.entropyNaive',/, 'the naive figure is shown beside it');
  // The colour belongs to the honest figure alone: a green badge on a ceiling
  // would be the very lie this spec set out to remove.
  assert.match(pp, /class: level, text: t\('pp\.entropy'/, 'only the informed figure is coloured');
  assert.ok(!/class: level[^)]*entropyNaive/.test(pp), 'the naive figure carries no verdict colour');
  // The explanation lives on the page, not only in a tooltip.
  assert.match(pp, /t\('pp\.entropyWhy'\)/, 'an explanation is folded into the page');

  for (const key of ['pp.entropy', 'pp.entropyHint', 'pp.entropyNaive', 'pp.entropyNaiveHint',
    'pp.entropyWhy', 'pp.entropyWhy1', 'pp.entropyWhy2', 'pp.entropyWhy3']) {
    assert.ok(EN[key] && FR[key], `label ${key} missing`);
  }
  // Both figures are named after the attacker they assume, in both languages:
  // a bare "bits of entropy" is what made the old chip misleading.
  assert.match(FR['pp.entropy'], /informé/);
  assert.match(FR['pp.entropyNaive'], /naïf/);
  assert.match(EN['pp.entropy'], /informed/);
  assert.match(EN['pp.entropyNaive'], /naive/);
  // And the explanation says, in both languages, which one to rely on.
  assert.match(FR['pp.entropyWhy1'], /Kerckhoffs/);
  assert.match(EN['pp.entropyWhy1'], /Kerckhoffs/);
});

test('the offline tool count announced follows the catalogue', () => {
  // The count is interpolated, so it follows the catalogue in both languages.
  setLang('fr');
  const fr = offlineState({ online: false, ready: true }).detail;
  assert.match(fr, new RegExp(`les ${TOOLS.length} outils`), `mismatched announcement: ${fr}`);
  setLang('en');
  const en = offlineState({ online: false, ready: true }).detail;
  assert.match(en, new RegExp(`all ${TOOLS.length} tools`), `mismatched announcement: ${en}`);
});

test('search leads to the expected tool', () => {
  assert.equal(search('mot de passe')[0].id, 'password');
  assert.equal(search('phrase de passe')[0].id, 'passphrase');
  assert.equal(search('diceware')[0].id, 'passphrase');
  assert.ok(search('entropie').map((t) => t.id).includes('password'));
});
