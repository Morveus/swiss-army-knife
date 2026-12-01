/* Shamir secret sharing.

   Two things are being defended here. The first is the maths: every k-subset
   of the n parts, without exception, has to give the secret back byte for
   byte — a scheme that works for the subsets one happens to try is not a
   scheme. The second is the format: parts get written down on paper and read
   back years later, so the frozen vectors at the bottom of this file must
   keep recombining. If they stop, the format has moved, and every part
   already printed has become unreadable. That is not a test to update; it is
   a change to undo, or a `SAK2` to add beside `SAK1`. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  split, combine, combineParsed, parseShare, formatShare, shareChecksum,
  toBase32, fromBase32, gmul, gdiv, fingerprint,
  ALPHABET, VERSION, MIN_K, MAX_N,
} from '../public/js/lib/shamir.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const enc = new TextEncoder();
const dec = new TextDecoder();
const text = (bytes) => dec.decode(bytes);

/** Every k-subset of `list`, as arrays of items. */
function subsets(list, k) {
  if (k === 0) return [[]];
  if (list.length < k) return [];
  const [head, ...rest] = list;
  return [...subsets(rest, k - 1).map((s) => [head, ...s]), ...subsets(rest, k)];
}

/* ------------------------------- GF(256) -------------------------------- */

test('GF(256) — the field behaves like a field', () => {
  assert.equal(gmul(0, 123), 0);
  assert.equal(gmul(123, 0), 0);
  assert.equal(gmul(1, 200), 200);
  // Every non-zero element has an inverse, and multiplication is commutative.
  for (let a = 1; a < 256; a++) {
    assert.equal(gdiv(gmul(a, 7), 7), a, `a=${a}`);
    assert.equal(gmul(a, 91), gmul(91, a), `a=${a}`);
  }
  assert.throws(() => gdiv(5, 0), /division by zero/);
});

/* -------------------------------- Base32 -------------------------------- */

test('base32 — round trip, and an alphabet free of confusable characters', () => {
  assert.equal(ALPHABET.length, 32);
  assert.equal(new Set(ALPHABET).size, 32);
  for (const banned of ['I', 'L', 'O', 'U']) {
    assert.ok(!ALPHABET.includes(banned), `${banned} should not be in the alphabet`);
  }

  for (const length of [0, 1, 2, 3, 4, 5, 7, 16, 100]) {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i++) bytes[i] = (i * 37 + 11) & 0xff;
    assert.deepEqual(fromBase32(toBase32(bytes)), bytes, `length ${length}`);
  }

  // What a hand copy actually gets wrong is read back the right way.
  assert.deepEqual(fromBase32('1G'), fromBase32('IG'));
  assert.deepEqual(fromBase32('00'), fromBase32('OO'));
  assert.throws(() => fromBase32('AB!'), /alphabet/);
});

/* ------------------------------ Round trip ------------------------------- */

test('round trip — every k-subset out of n gives the secret back', () => {
  const secrets = ['', 'x', 'correct horse battery staple', 'Où est passé le café ? 🥐'];
  const shapes = [[2, 3], [3, 5], [2, 5], [4, 4], [5, 6]];

  for (const secret of secrets) {
    const bytes = enc.encode(secret);
    for (const [k, n] of shapes) {
      const parts = split(bytes, k, n);
      assert.equal(parts.length, n);
      const combos = subsets(parts, k);
      // (5 choose 2) = 10, (6 choose 5) = 6… every one of them, not a sample.
      assert.ok(combos.length > 0);
      for (const combo of combos) {
        assert.equal(text(combine(combo).bytes), secret, `k=${k} n=${n} secret=${JSON.stringify(secret)}`);
      }
    }
  }
});

test('round trip — a secret of several kilobytes', () => {
  const secret = 'aé🥐'.repeat(1200);                       // > 8 kB of UTF-8
  const bytes = enc.encode(secret);
  assert.ok(bytes.length > 8000);
  const parts = split(bytes, 3, 5);
  assert.equal(text(combine([parts[4], parts[1], parts[0]]).bytes), secret);
});

test('round trip — a secret of arbitrary bytes, not just text', () => {
  const bytes = new Uint8Array(256);
  for (let i = 0; i < 256; i++) bytes[i] = i;               // 0x00 included
  const parts = split(bytes, 2, 3);
  assert.deepEqual(combine([parts[0], parts[2]]).bytes, bytes);
});

test('k-1 parts do not give the secret back', () => {
  const secret = enc.encode('la phrase de passe de sauvegarde');
  const parts = split(secret, 3, 5);
  for (const combo of subsets(parts, 2)) {
    // Below the threshold the tool refuses outright: it does not hand over a
    // wrong secret with a straight face.
    assert.throws(() => combine(combo), /2 part\(s\) fournie\(s\), il en faut 3/);
  }

  // And forced through anyway, the maths gives nothing away: interpolating on
  // 2 of the 3 points needed produces bytes unrelated to the secret.
  const parsed = [parseShare(parts[0]), parseShare(parts[1])];
  parsed[0].k = 2; parsed[1].k = 2;
  let recovered = null;
  try { recovered = combineParsed(parsed).bytes; } catch { /* the payload tag caught it */ }
  if (recovered) assert.notDeepEqual(recovered, secret);
});

test('the parts of one split share their identifier, and not their content', () => {
  const parts = split(enc.encode('secret'), 2, 4).map(parseShare);
  const ids = new Set(parts.map((p) => p.setId));
  assert.equal(ids.size, 1, 'the four parts belong to the same split');
  assert.deepEqual(parts.map((p) => p.index), [1, 2, 3, 4]);
  assert.deepEqual(parts.map((p) => p.k), [2, 2, 2, 2]);
  // Two splits of the same secret share nothing: the draw is fresh each time.
  const other = split(enc.encode('secret'), 2, 4).map(parseShare);
  assert.notEqual(other[0].setId, parts[0].setId);
  assert.notDeepEqual(other[0].bytes, parts[0].bytes);
});

/* ------------------------------ Refusals -------------------------------- */

test('a part with one character changed is refused by the checksum', () => {
  const parts = split(enc.encode('phrase de passe'), 2, 3);
  const line = parts[0];

  let tried = 0;
  // Every position of the payload, one character at a time. Not one of them
  // may pass: a part read wrong off paper has to stop here, not come back as
  // a wrong secret half a minute later.
  for (let i = VERSION.length + 1; i < line.length; i++) {
    const ch = line[i];
    if (ch === '-') continue;
    const other = ALPHABET[(ALPHABET.indexOf(ch) + 7) % 32];
    if (other === ch) continue;
    const broken = line.slice(0, i) + other + line.slice(i + 1);
    if (broken === line) continue;
    tried++;
    assert.throws(() => parseShare(broken), /refusée|illisible|impossible|tronquée/, `position ${i}`);
  }
  assert.ok(tried > 20, `too few mutations tried: ${tried}`);
});

test('a truncated, overlong or foreign part is refused', () => {
  const [line] = split(enc.encode('abc'), 2, 2);
  assert.throws(() => parseShare(line.slice(0, -1)), /refusée|illisible/);
  assert.throws(() => parseShare(`${line}Z`), /refusée|illisible/);
  assert.throws(() => parseShare('SAK2-ABCD-2-1-AAAA-AAAAAA'), /format de part inconnu/i);
  assert.throws(() => parseShare('1-a3f9b2'), /illisible|inconnu/i);     // the ssss format, unsupported in v1
  assert.throws(() => parseShare('   '), /vide/);
});

test('two parts from two different splits are refused', () => {
  const a = split(enc.encode('un secret'), 2, 3);
  const b = split(enc.encode('un autre secret'), 2, 3);
  assert.throws(() => combine([a[0], b[1]]), /deux découpages différents/);

  // Same trap with a threshold that does not match.
  const c = split(enc.encode('un secret'), 3, 4);
  assert.throws(() => combineParsed([
    { ...parseShare(a[0]), setId: parseShare(c[0]).setId },
    parseShare(c[0]),
  ]), /contradictoires/);
});

test('the same part twice is not two parts', () => {
  const parts = split(enc.encode('secret'), 3, 5);
  assert.throws(() => combine([parts[1], parts[1], parts[2]]), /deux fois/);
});

test('a surplus part that contradicts the others is caught', () => {
  const a = split(enc.encode('le bon secret'), 2, 4);
  const parsed = a.map(parseShare);
  // A part of the right split, the right length, with a valid checksum — and
  // a damaged payload. Only cross-checking beyond the threshold sees it.
  const forged = { ...parsed[3], bytes: Uint8Array.from(parsed[3].bytes, (b, i) => (i === 0 ? b ^ 0x5a : b)) };
  assert.throws(() => combineParsed([parsed[0], parsed[1], forged]), /contredit les autres/);
  // With exactly k parts there is nothing to compare against: the tool says so.
  assert.equal(combineParsed([parsed[0], parsed[1]]).crossChecked.length, 0);
  assert.equal(combineParsed(parsed).crossChecked.length, 2);
});

test('impossible splits are refused up front', () => {
  const secret = enc.encode('x');
  assert.throws(() => split(secret, 1, 3), /inférieur à 2/);
  assert.throws(() => split(secret, 4, 3), /inatteignable/);
  assert.throws(() => split(secret, 2, 256), /255 parts/);
  assert.throws(() => split(secret, 2.5, 3), /entiers/);
  assert.throws(() => combine(''), /Aucune part/);
  assert.equal(MIN_K, 2);
  assert.equal(MAX_N, 255);
});

/* --------------------------- Format and reading -------------------------- */

test('the format is the documented one, and reading it forgives a hand copy', () => {
  const [line] = split(enc.encode('bonjour'), 2, 2);
  assert.match(line, /^SAK1-[0-9A-Z]{4}-\d{1,3}-\d{1,3}-[0-9A-Z]+-[0-9A-Z]{6}$/);

  const parsed = parseShare(line);
  assert.equal(parsed.version, 'SAK1');
  assert.equal(parsed.checksum.length, 6);
  assert.equal(shareChecksum(line), parsed.checksum);
  assert.equal(formatShare(parsed), line);

  // Lower case, stray spaces, and the three confusions of a copy by hand.
  const mangled = ` ${line.toLowerCase().replace(/1/g, 'l').replace(/0/g, 'O')} `;
  assert.equal(parseShare(mangled).line, line);
});

test('fingerprint — stable, truncated, and readable out loud', async () => {
  const fp = await fingerprint(enc.encode('abc'));
  // SHA-256("abc") = ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
  assert.equal(fp, 'BA78-16BF-8F01-CFEA');
  assert.equal(await fingerprint(enc.encode('abc')), fp);
  assert.notEqual(await fingerprint(enc.encode('abd')), fp);
});

/* ---------------------------- Frozen vectors ----------------------------- */

/* Written down by hand, exactly as they would be on paper. If this test goes
   red, the format has changed and every part already printed has stopped
   being readable. */
const FROZEN = {
  secret: 'Où est passé le café ? 🥐',
  fingerprint: '9652-75A8-DA93-7200',
  k: 3,
  parts: [
    'SAK1-95DA-3-1-G9BYY9T4XTV29F3XFTHVV8G6M2QKJH9J19H31FKE9359ATKE7M-VZSGDG',
    'SAK1-95DA-3-2-GVZ4SWMCT149CFTWTP87XGZW4N95Z660T5TF08WV44NX2MKZJG-2MWKHP',
    'SAK1-95DA-3-3-0QK60V78BE6WD8THS90B18JKMP8G7ZCHQ9R06D6NAV0V99XM74-P7ZG98',
    'SAK1-95DA-3-4-982BF178RADVHVQG1KAQFSJ3AAN2Z61TK4NB006HXR5K7VJDJW-QR80XF',
    'SAK1-95DA-3-5-S4E9P6MC95FEGWQX2C2VK1ZCT9MQ7ZBBY8Q465WZK7GNC6W678-DJBMS6',
  ],
};

test('frozen vectors — parts written in 2026 still recombine', async () => {
  for (const combo of subsets(FROZEN.parts, FROZEN.k)) {
    assert.equal(text(combine(combo).bytes), FROZEN.secret);
  }
  const all = combine(FROZEN.parts.join('\n'));
  assert.equal(text(all.bytes), FROZEN.secret);
  assert.equal(all.setId, '95DA');
  assert.equal(all.k, 3);
  assert.deepEqual(all.crossChecked, [4, 5]);
  assert.equal(await fingerprint(all.bytes), FROZEN.fingerprint);
});
