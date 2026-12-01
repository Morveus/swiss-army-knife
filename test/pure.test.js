import test from 'node:test';
import assert from 'node:assert/strict';

import { md5 } from '../public/js/lib/md5.js';
import { textToB64, b64ToText, bytesToHex, hexToBytes, b64ToBytes } from '../public/js/lib/codec.js';
import { parseCron, nextRuns, describe } from '../public/js/lib/cron.js';
import { diffLines } from '../public/js/lib/diff.js';
import { slugify } from '../public/js/tools/slugify.js';
import { words, CASES } from '../public/js/tools/case-convert.js';
import { parseBase, toBase } from '../public/js/tools/number-base.js';
import { toOctal, toSymbolic, fromOctal } from '../public/js/tools/chmod.js';
import { parseCidr, describeNetwork } from '../public/js/tools/cidr.js';
import { decodeJwt } from '../public/js/tools/jwt.js';
import { uuidV4, uuidV7, nanoid, ulid } from '../public/js/tools/uuid.js';
import { buildAlphabet, entropyBits, clamp, password, passphrase } from '../public/js/lib/secret.js';
import { LANGUAGES, DEFAULT_LANG, WORDS_PER_LIST, loadWords, pickLanguage, capitalize, deaccent, formatPassphrase, passphraseBits, charPool, naiveBits } from '../public/js/lib/wordlists.js';
import { analyse } from '../public/js/tools/text-stats.js';
import { guarantees, offlineState, isThirdParty, summarizeRequests, verdict } from '../public/js/lib/privacy.js';
import { setLang } from '../public/js/i18n.js';

// These tests exercise the French messages: we pin the language so as not to
// depend on the machine locale (Node populates `navigator.language`).
setLang('fr');

const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const enc = new TextEncoder();

test('md5 — RFC 1321 vectors', () => {
  assert.equal(hex(md5(enc.encode(''))), 'd41d8cd98f00b204e9800998ecf8427e');
  assert.equal(hex(md5(enc.encode('abc'))), '900150983cd24fb0d6963f7d28e17f72');
  assert.equal(hex(md5(enc.encode('message digest'))), 'f96b697d7cb7938d525a2f31aaf161d0');
  assert.equal(hex(md5(enc.encode('a'.repeat(1000000)))), '7707d6ae4e027c70eea2a935c2296f21');
});

test('base64 — UTF-8 round trip and URL variant', () => {
  const s = 'Où est passé le café ? 🥐';
  assert.equal(b64ToText(textToB64(s)), s);
  const u = textToB64(s, true);
  assert.ok(!u.includes('+') && !u.includes('/') && !u.includes('='));
  assert.equal(b64ToText(u), s);
  assert.throws(() => b64ToText('****'), /Base64 invalide/);
});

test('hex — round trip and rejection', () => {
  assert.equal(bytesToHex(hexToBytes('de:ad be-ef')), 'deadbeef');
  assert.throws(() => hexToBytes('xyz'), /invalide/);
  assert.equal(b64ToBytes('AAEC').length, 3);
});

test('cron — parsing, description and next runs', () => {
  const c = parseCron('*/15 8-18 * * 1-5');
  assert.equal(c.minute.size, 4);
  assert.ok(describe(c).length > 10);
  const runs = nextRuns(parseCron('0 0 29 2 *'), new Date('2026-08-30T10:00:00'), 2);
  assert.equal(runs.length, 2);
  assert.equal(runs[0].getMonth(), 1);
  assert.equal(runs[0].getDate(), 29);
  assert.throws(() => parseCron('* * *'), /5 champs/);
  assert.throws(() => parseCron('99 * * * *'), /minute/);
  assert.equal(nextRuns(parseCron('@daily'), new Date('2026-08-30T10:00:00'), 1)[0].getHours(), 0);
});

test('diff — additions, deletions and equality', () => {
  const d = diffLines('a\nb\nc', 'a\nx\nc');
  assert.equal(d.filter((p) => p.type === 'eq').length, 2);
  assert.equal(d.filter((p) => p.type === 'add')[0].text, 'x');
  assert.equal(d.filter((p) => p.type === 'del')[0].text, 'b');
  assert.ok(diffLines('même', 'même').every((p) => p.type === 'eq'));
});

test('slugify — accents, punctuation and edges', () => {
  assert.equal(slugify('Où est passé le café de l’été ?'), 'ou-est-passe-le-cafe-de-lete');
  assert.equal(slugify('  --Bonjour--  ', { sep: '_' }), 'bonjour');
  assert.equal(slugify('Déjà Vu', { lower: false }), 'Deja-Vu');
});

test('case — splitting and conversions', () => {
  assert.deepEqual(words('leHTTPServeur_estPrêt'), ['le', 'HTTP', 'Serveur', 'est', 'Prêt']);
  const w = words('le petit chat');
  const byId = Object.fromEntries(CASES.map((c) => [c.id, c.fn(w)]));
  assert.equal(byId.camel, 'lePetitChat');
  assert.equal(byId.pascal, 'LePetitChat');
  assert.equal(byId.snake, 'le_petit_chat');
  assert.equal(byId.kebab, 'le-petit-chat');
  assert.equal(byId.constant, 'LE_PETIT_CHAT');
});

test('number bases — BigInt and signs', () => {
  assert.equal(toBase(parseBase('255', 10), 16), 'ff');
  assert.equal(toBase(parseBase('ff', 16), 2), '11111111');
  assert.equal(toBase(parseBase('-42', 10), 10), '-42');
  assert.equal(toBase(parseBase('123456789012345678901234567890', 10), 10), '123456789012345678901234567890');
  assert.throws(() => parseBase('2', 2), /n’existe pas/);
});

test('chmod — octal, symbolic and round trip', () => {
  assert.equal(toOctal(fromOctal('755')), '755');
  assert.equal(toSymbolic(fromOctal('644')), 'rw-r--r--');
  assert.equal(toSymbolic(fromOctal('777')), 'rwxrwxrwx');
  assert.equal(fromOctal('888'), null);
});

test('CIDR — network, broadcast and range', () => {
  const n = describeNetwork(parseCidr('192.168.1.10/24'));
  assert.equal(n.total, 256);
  assert.equal(n.usable, 254);
  assert.equal(n.kind, 'private');
  const p31 = describeNetwork(parseCidr('10.0.0.0/31'));
  assert.equal(p31.usable, 2);
  assert.equal(describeNetwork(parseCidr('8.8.8.8/32')).kind, 'public');
  assert.throws(() => parseCidr('300.1.1.1/24'), /0 et 255/);
  assert.throws(() => parseCidr('10.0.0.1/33'), /0 à 32/);
});

test('JWT — decoding and rejections', () => {
  const t = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMiLCJuYW1lIjoiQWxpY2UifQ.abc';
  const d = decodeJwt(t);
  assert.equal(d.header.alg, 'HS256');
  assert.equal(d.payload.name, 'Alice');
  assert.throws(() => decodeJwt('a.b'), /trois segments/);
  assert.throws(() => decodeJwt('###.###.###'), /base64url invalide/);
});

test('identifiers — formats and uniqueness', () => {
  assert.match(uuidV4(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.match(uuidV7(), /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(nanoid().length, 21);
  assert.equal(ulid().length, 26);
  assert.equal(new Set(Array.from({ length: 500 }, uuidV4)).size, 500);
  const a = uuidV7(); const b = uuidV7();
  assert.ok(a.slice(0, 8) <= b.slice(0, 8), 'v7 UUIDs stay sortable over time');
});

test('passwords — alphabet and entropy', () => {
  assert.equal(buildAlphabet({ lower: true, upper: false, digits: false, symbols: false, ambiguous: false }).length, 25);
  assert.equal(buildAlphabet({}), '');
  assert.equal(entropyBits(64, 20), 120);
  assert.equal(entropyBits(1, 20), 0);
});

test('passwords — drawn from the requested alphabet', () => {
  const alpha = buildAlphabet({ lower: true, digits: true });
  const p = password(alpha, 32);
  assert.equal(p.length, 32);
  for (const c of p) assert.ok(alpha.includes(c), `character outside the alphabet: ${c}`);
  assert.notEqual(password(alpha, 32), p, 'two successive draws differ');
});

test('passphrases — dictionary words and separator', async () => {
  const dict = await loadWords(DEFAULT_LANG);
  const parts = passphrase(dict, 5, '-').split('-');
  assert.equal(parts.length, 5);
  for (const w of parts) assert.ok(dict.includes(w), `word outside the dictionary: ${w}`);
  assert.equal(passphrase(dict, 4, ' ').split(' ').length, 4);
  // With no usable dictionary, nothing rather than an exception.
  assert.equal(passphrase([], 4, '-'), '');
  assert.equal(passphrase(dict, 0, '-'), '');
});

test('clamping of numeric inputs', () => {
  assert.equal(clamp('40', 4, 256, 20), 40);
  assert.equal(clamp('1000', 4, 256, 20), 256);
  assert.equal(clamp('0', 4, 256, 20), 4);
  assert.equal(clamp('abc', 4, 256, 20), 20);
  assert.equal(clamp('', 3, 12, 5), 5);
});

test('text statistics', () => {
  const a = analyse('Bonjour le monde. Ça va ?');
  assert.equal(a.words, 5);
  assert.equal(a.sentences, 2);
  assert.equal(a.lines, 1);
});
test('privacy — the advertised guarantees are complete', () => {
  const list = guarantees();
  assert.equal(list.length, 4);
  for (const g of list) {
    assert.match(g.id, /^[a-z-]+$/);
    assert.ok(g.icon && g.title && g.text, `incomplete guarantee: ${g.id}`);
  }
  const titles = list.map((g) => g.title).join(' ');
  assert.match(titles, /Aucune donnée envoyée/);
  assert.match(titles, /hors ligne/i);
});

test('offline state — one case per observable combination', () => {
  assert.equal(offlineState({ online: true, supported: true, ready: true }).id, 'ready');
  assert.equal(offlineState({ online: false, supported: true, ready: true }).id, 'offline-ready');
  assert.equal(offlineState({ online: true, supported: true, ready: false }).id, 'installing');
  assert.equal(offlineState({ online: false, supported: true, ready: false }).id, 'offline-cold');
  assert.equal(offlineState({ supported: false }).id, 'local-only');

  // Offline with no cache: the only case where we warn.
  assert.equal(offlineState({ online: false, supported: true, ready: false }).tone, 'warn');
  assert.equal(offlineState({ online: false, supported: true, ready: true }).tone, 'ok');

  // With no argument, we never announce an offline state that is not ready.
  assert.equal(offlineState().id, 'installing');
  for (const st of [offlineState(), offlineState({ ready: true }), offlineState({ supported: false })]) {
    assert.ok(st.label && st.detail);
  }
});

test('third-party origin — local schemes and relative URLs', () => {
  const origin = 'https://swissarmy.morve.us';
  assert.equal(isThirdParty('/js/main.js', origin), false);
  assert.equal(isThirdParty('https://swissarmy.morve.us/css/app.css', origin), false);
  assert.equal(isThirdParty('https://cdn.example.com/tracker.js', origin), true);
  assert.equal(isThirdParty('http://swissarmy.morve.us/x', origin), true);   // different scheme = different origin
  assert.equal(isThirdParty('data:image/png;base64,AAAA', origin), false);
  assert.equal(isThirdParty('blob:https://swissarmy.morve.us/abc', origin), false);
  assert.equal(isThirdParty('', origin), false);
  assert.equal(isThirdParty(null, origin), false);
  assert.equal(isThirdParty('http://[oups', origin), false);
});

test('network monitor — counting and verdict', () => {
  const origin = 'https://swissarmy.morve.us';
  const clean = summarizeRequests([
    { name: `${origin}/js/main.js` },
    { name: `${origin}/css/app.css` },
    { name: 'data:font/woff2;base64,AA' },
  ], origin);
  assert.deepEqual(clean, { total: 3, own: 3, thirdParty: 0, hosts: [] });
  assert.equal(verdict(clean).tone, 'ok');
  assert.match(verdict(clean).label, /Aucune requête/);

  const dirty = summarizeRequests([
    { name: `${origin}/js/main.js` },
    { name: 'https://tracker.example.com/a.js' },
    { name: 'https://tracker.example.com/b.js' },
    { name: 'https://ads.example.net/c.js' },
  ], origin);
  assert.equal(dirty.total, 4);
  assert.equal(dirty.own, 1);
  assert.equal(dirty.thirdParty, 3);
  assert.deepEqual(dirty.hosts, ['ads.example.net', 'tracker.example.com']);
  assert.equal(verdict(dirty).tone, 'danger');
  assert.match(verdict(dirty).label, /^3 requêtes vers un tiers$/);

  // Empty or missing entries: no false positive.
  assert.equal(summarizeRequests([], origin).thirdParty, 0);
  assert.equal(summarizeRequests(undefined, origin).total, 0);
  assert.equal(summarizeRequests([{}, { name: '' }], origin).total, 0);
  assert.equal(verdict(null).tone, 'ok');
});

test('dictionaries — six BIP-0039 languages, sane and distinct words', async () => {
  assert.deepEqual(LANGUAGES.map((l) => l.id), ['fr', 'en', 'es', 'pt', 'it', 'cs']);
  for (const { id } of LANGUAGES) {
    const list = await loadWords(id);
    assert.equal(list.length, WORDS_PER_LIST, `${id}: ${list.length} words instead of 2048`);
    assert.equal(new Set(list).size, list.length, `${id}: duplicates`);
  }
  // An unknown language falls back to French rather than breaking.
  assert.equal(await loadWords('kl'), await loadWords('fr'));
  assert.equal(await loadWords(undefined), await loadWords('fr'));
});

test('dictionaries — closest language to the browser', () => {
  assert.equal(pickLanguage(['de-CH', 'fr-CH']), 'fr');
  assert.equal(pickLanguage(['cs-CZ', 'en-US']), 'cs');
  assert.equal(pickLanguage(['pt-BR', 'es-AR', 'en']), 'pt');
  assert.equal(pickLanguage(['it']), 'it');
  assert.equal(pickLanguage('EN-GB'), 'en');
  assert.equal(pickLanguage(['ja', 'ko']), 'fr');
  assert.equal(pickLanguage([]), 'fr');
  assert.equal(pickLanguage(undefined), 'fr');
  assert.equal(pickLanguage([null, 42, 'es']), 'es');
});

test('passphrase — pure formatting', () => {
  const w = ['pomme', 'phare', 'sauge'];
  assert.equal(capitalize('pomme'), 'Pomme');
  assert.equal(capitalize(''), '');
  assert.equal(formatPassphrase(w, { sep: '-' }), 'pomme-phare-sauge');
  assert.equal(formatPassphrase(w, { sep: ' ', capitals: true }), 'Pomme Phare Sauge');
  assert.equal(formatPassphrase(w, { sep: '-', digit: 7, digitAt: 1 }), 'pomme-phare7-sauge');
  assert.equal(formatPassphrase(w, { sep: '-', capitals: true, digit: 0, digitAt: 2 }), 'Pomme-Phare-Sauge0');
  // Position out of bounds: pulled back into the phrase, never an exception.
  assert.equal(formatPassphrase(w, { sep: '-', digit: 3, digitAt: 99 }), 'pomme-phare-sauge3');
  assert.equal(formatPassphrase(w, { sep: '-', digit: 3, digitAt: -5 }), 'pomme3-phare-sauge');
  assert.equal(formatPassphrase([], { sep: '-', digit: 3 }), '');
});

/* Accents are dropped unless they are explicitly asked for. */
test('passphrase — deaccent', () => {
  assert.equal(deaccent('écrire'), 'ecrire');
  assert.equal(deaccent('cafés-crème'), 'cafes-creme');
  assert.equal(deaccent('ñandú'), 'nandu');
  assert.equal(deaccent('žluťoučký'), 'zlutoucky');
  assert.equal(deaccent('crypto'), 'crypto');       // nothing to strip
  assert.equal(deaccent(''), '');
  assert.equal(deaccent(undefined), undefined);
  // A decomposed word gives the same result as its composed twin.
  assert.equal(deaccent('e\u0301crire'), deaccent('écrire'));
  // The result is recomposed: no combining mark left behind.
  assert.equal(deaccent('écrire').normalize('NFC'), deaccent('écrire'));
});

test('passphrase — formatting with and without accents', () => {
  const w = ['écrire', 'ñandú', 'pomme'];
  // The option defaults to keeping them: only the callers decide.
  assert.equal(formatPassphrase(w, { sep: '-' }), 'écrire-ñandú-pomme');
  assert.equal(formatPassphrase(w, { sep: '-', accents: true }), 'écrire-ñandú-pomme');
  assert.equal(formatPassphrase(w, { sep: '-', accents: false }), 'ecrire-nandu-pomme');
  // Stripping happens before the capital and before the digit.
  assert.equal(formatPassphrase(w, { sep: '-', accents: false, capitals: true }), 'Ecrire-Nandu-Pomme');
  assert.equal(formatPassphrase(w, { sep: '-', accents: false, digit: 4, digitAt: 0 }), 'ecrire4-nandu-pomme');
});

test('passphrase — entropy', () => {
  assert.equal(passphraseBits(256, 5), 40);
  assert.ok(passphraseBits(256, 5, true) > passphraseBits(256, 5));
  assert.equal(passphraseBits(1, 5), 0);
  assert.equal(passphraseBits(256, 0), 0);
});

// Beside the real figure, the one an attacker who ignores the
// method would compute. A ceiling, and the tests pin it as such.
test('passphrase — the character pool an onlooker would assume', () => {
  assert.equal(charPool('pomme-cerise'), 27);          // a-z plus the separator
  assert.equal(charPool('Pomme-Cerise'), 53);          // both cases plus the separator
  assert.equal(charPool('pomme4-cerise'), 37);         // a-z, 0-9, the separator
  assert.equal(charPool('pomme cerise fleur'), 27);    // one distinct separator, counted once
  assert.equal(charPool('ecrire nandu'), 27);
  assert.equal(charPool('écrire nandu'), 28);          // the accented letter counts for itself
  assert.equal(charPool(''), 0);
  assert.equal(charPool(null), 0);
});

test('passphrase — entropy against a naive attacker', () => {
  // 12 characters over a 27-character pool: 12 × log2(27) ≈ 57 bits.
  assert.equal(naiveBits('pomme-cerise'), Math.round(12 * Math.log2(27)));
  // Always a ceiling above the honest figure, never a replacement for it.
  const phrase = 'pomme-cerise-fleur-arbre-nuage-riviere-montagne';
  assert.ok(naiveBits(phrase) > passphraseBits(WORDS_PER_LIST, 7));
  // Longer words inflate it although the draw has not changed: that is exactly
  // why the tool reads it on the shortest phrase it drew.
  assert.ok(naiveBits('montagne-riviere') > naiveBits('nid-bas'));
  // Degenerate inputs stay at zero rather than producing a NaN or an Infinity.
  assert.equal(naiveBits(''), 0);
  assert.equal(naiveBits(null), 0);
  assert.equal(naiveBits('----'), 0);                  // a single distinct character: no pool
});

test('passphrase — drawn in the right language', async () => {
  for (const { id } of LANGUAGES) {
    const dict = new Set(await loadWords(id));
    for (let i = 0; i < 20; i++) {
      const parts = passphrase([...dict], 4, '-').split('-');
      assert.equal(parts.length, 4);
      for (const p of parts) assert.ok(dict.has(p), `${id}: "${p}" outside the dictionary`);
    }
  }
  const caps = passphrase(await loadWords('en'), 4, ' ', { capitals: true });
  assert.match(caps, /^\p{Lu}\p{Ll}+( \p{Lu}\p{Ll}+){3}$/u);
  const withDigit = passphrase(await loadWords('es'), 4, '-', { digit: true });
  assert.equal((withDigit.match(/[0-9]/g) || []).length, 1);
  assert.match(withDigit, /^\p{Ll}+[0-9]?(-\p{Ll}+[0-9]?){3}$/u);
  // Over 60 draws, the digit does not stay stuck to the same word.
  const fr = await loadWords('fr');
  const spots = new Set(Array.from({ length: 60 }, () =>
    passphrase(fr, 4, '-', { digit: true }).split('-').findIndex((p) => /[0-9]$/.test(p))));
  assert.ok(spots.size > 1, 'the digit should move around');
});

test('passphrase — accents: false leaves nothing but A-Z, whatever the language', async () => {
  for (const { id } of LANGUAGES) {
    const dict = await loadWords(id);
    for (let i = 0; i < 20; i++) {
      assert.match(passphrase(dict, 5, '-', { accents: false }), /^[a-z]+(-[a-z]+){4}$/,
        `${id}: an accent survived`);
      assert.match(passphrase(dict, 5, '-', { accents: false, capitals: true, digit: true }),
        /^[A-Z][a-z]*[0-9]?(-[A-Z][a-z]*[0-9]?){4}$/, `${id}: an accent survived`);
    }
    // Left to itself the draw keeps the dictionary untouched, accents included.
    const kept = new Set(dict);
    for (let i = 0; i < 20; i++) {
      for (const part of passphrase(dict, 5, '-').split('-')) assert.ok(kept.has(part));
    }
  }
});
