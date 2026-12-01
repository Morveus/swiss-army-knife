/* Catalogue consistency, and actual translation of the pure functions.
   These tests run under Node: the modules they touch (i18n, store, cron,
   codec, chmod, cidr…) must therefore stay usable outside a browser. */

import test from 'node:test';
import assert from 'node:assert/strict';

import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { LANGS, t, tn, raw, lang, setLang, onLangChange, locale, num } from '../public/js/i18n.js';
import { TOOLS, CATEGORIES, search, toolName, byId } from '../public/js/registry.js';
import { parseCron, describe as describeCron } from '../public/js/lib/cron.js';
import { b64ToText } from '../public/js/lib/codec.js';
import { parseCidr, describeNetwork } from '../public/js/tools/cidr.js';
import { parseBase } from '../public/js/tools/number-base.js';
import { decodeJwt } from '../public/js/tools/jwt.js';

test('catalogues — the same keys on both sides', () => {
  const en = Object.keys(EN).sort();
  const fr = Object.keys(FR).sort();
  assert.deepEqual(fr.filter((k) => !EN[k]), [], 'keys present in French only');
  assert.deepEqual(en.filter((k) => !FR[k]), [], 'keys present in English only');
  assert.deepEqual(en, fr);
});

test('catalogues — no empty value, the same {…} parameters', () => {
  const params = (v) => (Array.isArray(v) ? [] : [...String(v).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort());
  for (const key of Object.keys(EN)) {
    assert.ok(EN[key] !== '' && FR[key] !== '', `empty value for ${key}`);
    assert.equal(Array.isArray(EN[key]), Array.isArray(FR[key]), `different type for ${key}`);
    if (Array.isArray(EN[key])) assert.equal(EN[key].length, FR[key].length, `different length for ${key}`);
    assert.deepEqual(params(EN[key]), params(FR[key]), `different parameters for ${key}`);
  }
});

test('catalogues — every tool and every category is translated', () => {
  for (const tool of TOOLS) {
    for (const suffix of ['name', 'desc', 'keywords']) {
      assert.ok(EN[`tool.${tool.id}.${suffix}`], `tool.${tool.id}.${suffix} missing in English`);
      assert.ok(FR[`tool.${tool.id}.${suffix}`], `tool.${tool.id}.${suffix} missing in French`);
    }
  }
  for (const cat of CATEGORIES) assert.ok(EN[`cat.${cat}`] && FR[`cat.${cat}`], `category ${cat}`);
  assert.equal(TOOLS.length, 170);
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
});

test('t — interpolation, fallback and raw values', () => {
  setLang('en');
  assert.equal(t('cidr.usable', { n: 254 }), '254 usable');
  assert.equal(t('clé.inconnue'), 'clé.inconnue');           // falls back to the key itself
  assert.equal(raw('cronlib.dowNames').length, 7);
  assert.equal(raw('cronlib.monthNames').length, 12);
  assert.equal(locale(), 'en-US');
  assert.equal(LANGS.map((l) => l.id).join(','), 'en,fr');
});

test('tn — plural according to the language', () => {
  setLang('en');
  assert.equal(tn('diff.add', 1), '1 addition');
  assert.equal(tn('diff.add', 3), '3 additions');
  setLang('fr');
  assert.equal(tn('diff.add', 1), '1 ajout');
  assert.equal(tn('diff.add', 3), '3 ajouts');
  assert.equal(num(1234), (1234).toLocaleString('fr-FR'));
  setLang('en');
});

test('setLang — switching, rejecting an unknown language, and notifying', () => {
  setLang('en');
  let notified = [];
  const off = onLangChange((id) => notified.push(id));

  setLang('fr');
  assert.equal(lang(), 'fr');
  assert.deepEqual(notified, ['fr']);

  setLang('fr');                                     // already active: no further event
  assert.deepEqual(notified, ['fr']);

  setLang('de');                                     // unknown: ignored
  assert.equal(lang(), 'fr');
  assert.deepEqual(notified, ['fr']);

  off();
  setLang('en');
  assert.deepEqual(notified, ['fr']);                // unsubscribed
  assert.equal(lang(), 'en');
});

test('registry — names follow the language, search is bilingual', () => {
  setLang('en');
  assert.equal(toolName(byId('hash')), 'Hashes');
  setLang('fr');
  assert.equal(toolName(byId('hash')), 'Empreintes');

  // Search finds the tool whatever the language of the query.
  for (const query of ['hashes', 'empreintes', 'checksum', 'md5']) {
    assert.ok(search(query).some((x) => x.id === 'hash'), `"${query}" should find hash`);
  }
  assert.equal(search('zzzzz').length, 0);
  assert.equal(search('').length, TOOLS.length);
  setLang('en');
});

test('cron — description and errors translated', () => {
  setLang('en');
  const c = parseCron('0 9 * * 1-5');
  const en = describeCron(c);
  assert.match(en, /Monday/);
  assert.match(en, /Friday/);
  assert.throws(() => parseCron('99 * * * *'), /minute/);
  assert.throws(() => parseCron('* * *'), /5 fields/);

  setLang('fr');
  const fr = describeCron(parseCron('0 9 * * 1-5'));
  assert.match(fr, /lundi/);
  assert.match(fr, /vendredi/);
  assert.throws(() => parseCron('* * *'), /5 champs/);
  assert.notEqual(en, fr);
  setLang('en');
});

test('tool errors — translated, but identical results', () => {
  setLang('en');
  assert.throws(() => b64ToText('****'), /Invalid base64/);
  assert.throws(() => parseBase('2', 2), /does not exist/);
  assert.throws(() => parseCidr('300.1.1.1/24'), /between 0 and 255/);
  assert.throws(() => decodeJwt('a.b'), /three/);
  assert.equal(describeNetwork(parseCidr('192.168.1.10/24')).kind, 'private');

  setLang('fr');
  assert.throws(() => b64ToText('****'), /Base64 invalide/);
  assert.throws(() => parseBase('2', 2), /n’existe pas/);
  assert.throws(() => parseCidr('300.1.1.1/24'), /0 et 255/);
  assert.throws(() => decodeJwt('a.b'), /trois segments/);
  // `kind` is a stable identifier: it does not move with the language.
  assert.equal(describeNetwork(parseCidr('192.168.1.10/24')).kind, 'private');
  setLang('en');
});
