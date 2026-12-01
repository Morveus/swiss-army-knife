/* Numeronyms: generation, whole-sentence pass, reverse reading, the trade's
   own list — and hostile input, which must be refused rather than survived. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  numeronym, numeronymize, read, readAll, known, KNOWN,
  MAX_INPUT, MAX_TOKENS, MAX_READ_TOKENS, MIN_FLOOR, DEFAULT_MIN,
} from '../public/js/lib/numeronym.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS, byId, search } from '../public/js/registry.js';

test('numeronym — the three canonical ones', () => {
  assert.equal(numeronym('internationalization'), 'i18n');
  assert.equal(numeronym('kubernetes'), 'k8s');
  assert.equal(numeronym('accessibility'), 'a11y');
  assert.equal(numeronym('localization'), 'l10n');
});

test('numeronym — case is kept, the count is the letters removed', () => {
  assert.equal(numeronym('Internationalization'), 'I18n');
  assert.equal(numeronym('KUBERNETES'), 'K8S');
  assert.equal(numeronym('abcde'), 'a3e');
});

test('numeronym — accents count for one letter, composed or not', () => {
  assert.equal(numeronym('accessibilité'), 'a11é');
  assert.equal(numeronym('café'), 'c2é');
  const decomposed = 'café';                       // e + combining acute
  assert.equal(numeronym(decomposed), 'c2é');
  assert.equal(numeronym('élève'), 'é3e');
  assert.equal(numeronym('œuvre'), 'œ3e');
});

test('numeronym — a word too short to abbreviate comes back untouched', () => {
  assert.equal(numeronym(''), '');
  assert.equal(numeronym('a'), 'a');
  assert.equal(numeronym('ab'), 'ab');
  assert.equal(numeronym('abc'), 'abc');                 // default threshold is 4
  assert.equal(numeronym('abc', { min: MIN_FLOOR }), 'a1c');
  assert.equal(numeronym('mots', { min: 5 }), 'mots');
  assert.equal(numeronym('mots', { min: 4 }), 'm2s');
});

test('numeronym — the threshold never drops below the floor, nor breaks on rubbish', () => {
  assert.equal(numeronym('ab', { min: 0 }), 'ab');
  assert.equal(numeronym('ab', { min: -50 }), 'ab');
  assert.equal(numeronym('abc', { min: Number.NaN }), 'abc');
  assert.equal(numeronym('abc', { min: 2 }), 'a1c');      // clamped to 3
  assert.equal(DEFAULT_MIN >= MIN_FLOOR, true);
});

test('numeronymize — word by word, everything else untouched', () => {
  const r = numeronymize('Où est passée l’accessibilité de kubernetes ?');
  assert.equal(r.text, 'Où est p4e l’a11é de k8s ?');
  assert.equal(r.words, 7);
  assert.equal(r.shortened, 3);
  assert.equal(r.truncated, false);
  assert.equal(r.capped, false);
});

test('numeronymize — punctuation, digits and emoji pass through', () => {
  const r = numeronymize('IPv6, 2001:db8::1 — kubernetes 🥐 (orchestration)');
  assert.ok(r.text.includes('2001:db8::1'));
  assert.ok(r.text.includes('🥐'));
  assert.ok(r.text.includes('k8s'));
  assert.ok(r.text.includes('(o11n)'));
  assert.equal(numeronymize('').text, '');
  assert.equal(numeronymize(null).text, '');
});

test('numeronymize — the threshold is honoured on a whole sentence', () => {
  assert.equal(numeronymize('un mot très court ici', { min: 20 }).text, 'un mot très court ici');
  assert.equal(numeronymize('un mot très court ici', { min: 4 }).text, 'un mot t2s c3t ici');
});

/* ------------------------------ Reverse reading --------------------------- */

test('read — shape, count and known words', () => {
  const r = read('a11y');
  assert.equal(r.ok, true);
  assert.equal(r.first, 'a');
  assert.equal(r.last, 'y');
  assert.equal(r.hidden, 11);
  assert.equal(r.length, 13);
  assert.deepEqual(r.matches.map((m) => m.term), ['accessibility']);
});

test('read — a numeronym read by several words returns all of them', () => {
  assert.deepEqual(read('s11n').matches.map((m) => m.term), ['serialization', 'specification']);
  assert.deepEqual(read('c11n').matches.map((m) => m.term), ['configuration', 'customization']);
});

test('read — an unknown but well-formed numeronym is explained, not refused', () => {
  const r = read('z42q');
  assert.equal(r.ok, true);
  assert.equal(r.hidden, 42);
  assert.equal(r.length, 44);
  assert.deepEqual(r.matches, []);
});

test('read — case and surrounding spaces do not matter', () => {
  assert.deepEqual(read('  I18N  ').matches.map((m) => m.term), ['internationalization']);
  assert.equal(read('  I18N  ').input, 'I18N');
});

test('read — what is not a numeronym is refused with a reason', () => {
  assert.equal(read('').reason, 'empty');
  assert.equal(read('   ').reason, 'empty');
  assert.equal(read('abc').reason, 'shape');
  assert.equal(read('11y').reason, 'shape');
  assert.equal(read('a11').reason, 'shape');
  assert.equal(read('a1.1y').reason, 'shape');
  assert.equal(read('a0y').reason, 'range');
  assert.equal(read('a99999y').reason, 'shape');          // more digits than allowed
  assert.equal(read('a'.repeat(200)).reason, 'shape');
  assert.equal(read(undefined).reason, 'empty');
});

test('readAll — several numeronyms in one paste, read once each', () => {
  const r = readAll('On parle i18n, k8s, i18n et de sérialisation (s11n).');
  const codes = r.items.filter((i) => i.ok).map((i) => i.input.toLowerCase());
  assert.deepEqual(codes, ['i18n', 'k8s', 's11n']);
  assert.equal(r.truncated, false);
  assert.equal(r.capped, false);
});

/* ------------------------- The trade's own numeronyms --------------------- */

test('KNOWN — every entry regenerates its own code', () => {
  for (const entry of KNOWN) {
    assert.equal(numeronym(entry.term), entry.code, `${entry.term} should give ${entry.code}`);
  }
  assert.ok(KNOWN.length >= 20);
});

test('KNOWN — terms are unique, and each one is glossed in both languages', () => {
  const terms = KNOWN.map((e) => e.term);
  assert.equal(new Set(terms).size, terms.length);
  for (const term of terms) {
    assert.ok(EN[`nn.g.${term}`], `nn.g.${term} missing in English`);
    assert.ok(FR[`nn.g.${term}`], `nn.g.${term} missing in French`);
  }
});

test('known — the index never hands out its own array', () => {
  const first = known('i18n');
  first.push({ code: 'x1x', term: 'nonsense' });
  assert.equal(known('i18n').length, 1);
});

/* -------------------------------- Hostile input --------------------------- */

test('hostile — prototype pollution never reaches Object.prototype', () => {
  assert.deepEqual(known('__proto__'), []);
  assert.deepEqual(known('constructor'), []);
  assert.deepEqual(known('prototype'), []);
  assert.equal(read('__proto__').ok, false);

  const r = readAll('__proto__ constructor prototype toString valueOf a11y');
  assert.equal(r.items.filter((i) => i.ok).length, 1);
  const probe = {};
  assert.equal(probe.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(({}).term, undefined);

  // A JSON payload aimed at the state cannot reach the numeronym pass either.
  const payload = JSON.parse('{"__proto__": {"polluted": "yes"}}');
  assert.equal(numeronymize(String(payload.length)).text, 'u7d');
  assert.equal(({}).polluted, undefined);
});

test('hostile — an oversized paste is cut, not swallowed', () => {
  const huge = 'kubernetes '.repeat(200000);             // ~2.2 MB
  const started = Date.now();
  const r = numeronymize(huge);
  assert.equal(r.truncated, true);
  assert.ok(r.text.length <= MAX_INPUT + 16, 'output stays bounded');
  assert.ok(Date.now() - started < 4000, 'the pass must not hang');
});

test('hostile — the number of words and of candidates is capped', () => {
  const many = 'a'.repeat(1).concat(' ', Array.from({ length: 6000 }, () => 'kubernetes').join(' '));
  const r = numeronymize(many.slice(0, MAX_INPUT));
  assert.ok(r.words <= MAX_TOKENS);

  const codes = Array.from({ length: 500 }, (_, i) => `a${i % 400}y`).join(' ');
  const rr = readAll(codes);
  assert.ok(rr.items.length <= MAX_READ_TOKENS);
  assert.equal(rr.capped, true);
});

test('hostile — a pile of combining marks stays one word and one letter', () => {
  const bomb = `e${'́'.repeat(5000)}`;
  const r = numeronymize(bomb);
  assert.equal(r.words, 1);
  assert.equal(r.shortened, 0);                          // one letter: nothing to hide
  const long = `caf${'́'.repeat(3000)}e`;
  assert.equal(numeronym(long).length <= 8, true);
});

test('hostile — surrogate pairs and control characters do not break the pass', () => {
  assert.equal(numeronymize(' kubernetes ').text, ' k8s ');
  assert.equal(numeronym('𝔞𝔟𝔠𝔡𝔢'), '𝔞3𝔢');               // astral letters count as one each
  assert.equal(read('a11y ').ok, false);
});

/* --------------------------------- Catalogue ------------------------------- */

test('the tool is listed once and found by search', () => {
  const tool = byId('numeronym');
  assert.ok(tool, 'numeronym must be listed in TOOLS');
  assert.equal(tool.category, 'text');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
  assert.ok(search('numeronym').some((x) => x.id === 'numeronym'));
  assert.ok(search('i18n').some((x) => x.id === 'numeronym'));
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.numeronym.${suffix}`], `English ${suffix}`);
    assert.ok(FR[`tool.numeronym.${suffix}`], `French ${suffix}`);
  }
});
