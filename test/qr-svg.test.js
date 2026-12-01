/* Rendu QR partagé par l'outil QR code et l'export des parts Shamir
  .

   Ce qui est vérifié ici n'est pas « ça produit une image » mais « ça produit
   la bonne » : le symbole encodé est relu par le décodeur du dépôt, celui de
   l'outil de lecture, et doit rendre exactement le texte entré. Un encodeur
   qu'on ne relit pas est un encodeur qu'on ne sait pas juste. */

import test from 'node:test';
import assert from 'node:assert/strict';

import { qrMatrix, qrPathData, qrSide, isAlphanumeric, EC_LEVELS } from '../public/js/lib/qr-svg.js';
import { newMatrix, setBit, decodeMatrix } from '../public/js/lib/qr-decode.js';
import { split, parseShare } from '../public/js/lib/shamir.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

/** Recopie la grille de `qrMatrix` dans la matrice binaire du décodeur. */
const toBitMatrix = (mx) => {
  const m = newMatrix(mx.count);
  for (let r = 0; r < mx.count; r++) {
    for (let c = 0; c < mx.count; c++) if (mx.isDark(r, c)) setBit(m, c, r, 1);
  }
  return m;
};

const roundTrip = (text, opts) => decodeMatrix(toBitMatrix(qrMatrix(text, opts)));

/* ------------------------------- le mode -------------------------------- */

test('mode — alphanumérique quand le texte s’y prête, octets sinon', () => {
  assert.equal(isAlphanumeric('SAK1-ABCD-3-1-ZZZZ-QWER'), true);
  assert.equal(isAlphanumeric('ABC 123 $%*+-./:'), true);
  assert.equal(isAlphanumeric('minuscules'), false);
  assert.equal(isAlphanumeric('accentué'), false);
  assert.equal(isAlphanumeric('a#b'), false);

  assert.equal(qrMatrix('SAK1-ABCD-3-1-ZZZZ-QWER').mode, 'Alphanumeric');
  assert.equal(qrMatrix('https://swissarmy.morve.us').mode, 'Byte');
  // Le mode se force, quand l'appelant sait mieux.
  assert.equal(qrMatrix('SAK1-ABCD', { mode: 'Byte' }).mode, 'Byte');
});

test('mode — l’alphanumérique tient dans un symbole plus petit', () => {
  const line = `SAK1-ABCD-3-1-${'Z'.repeat(200)}-QWER`;
  assert.ok(qrMatrix(line).count < qrMatrix(line, { mode: 'Byte' }).count);
});

/* ------------------------------ le symbole ------------------------------ */

test('symbole — le décodeur du dépôt relit ce que l’encodeur écrit', () => {
  for (const ec of EC_LEVELS) {
    const text = 'SAK1-ABCD-3-1-ZZZZ9WXYK7VT-QWER';
    const res = roundTrip(text, { ec });
    assert.equal(res.ok, true, `correction ${ec}`);
    assert.equal(res.text, text);
    assert.equal(res.ecLevel, ec);
  }
});

test('symbole — un texte hors alphanumérique se relit aussi', () => {
  const text = 'https://swissarmy.morve.us — accentué';
  const res = roundTrip(text);
  assert.equal(res.ok, true);
  assert.equal(res.text, text);
});

test('symbole — une correction inconnue retombe sur M', () => {
  const res = roundTrip('SAK1-ABCD', { ec: 'Z' });
  assert.equal(res.ok, true);
  assert.equal(res.ecLevel, 'M');
});

/* ------------------------ les parts Shamir en QR ------------------------ */

test('parts Shamir — chaque part encodée en QR se relit à l’identique', () => {
  const secret = new TextEncoder().encode('correct horse battery staple — clé de secours 2026');
  const shares = split(secret, 3, 5);
  assert.equal(shares.length, 5);
  for (const line of shares) {
    const mx = qrMatrix(line, { ec: 'Q' });
    assert.equal(mx.mode, 'Alphanumeric', 'une part est faite de majuscules, de chiffres et de tirets');
    const res = decodeMatrix(toBitMatrix(mx));
    assert.equal(res.ok, true);
    assert.equal(res.text, line);
    // Et ce qui ressort du QR reste une part valide pour l'outil.
    assert.equal(parseShare(res.text).setId, parseShare(line).setId);
  }
});

test('parts Shamir — une part démesurée est refusée, pas tronquée', () => {
  const line = `SAK1-ABCD-3-1-${'Z'.repeat(6000)}-QWER`;
  assert.throws(() => qrMatrix(line, { ec: 'Q' }));
});

/* ------------------------------ la géométrie ---------------------------- */

test('géométrie — un carré par module noir, et rien d’autre', () => {
  const mx = qrMatrix('SAK1-ABCD-3-1-ZZZZ-QWER');
  const d = qrPathData(mx, { margin: 4, scale: 8 });
  let dark = 0;
  for (let r = 0; r < mx.count; r++) for (let c = 0; c < mx.count; c++) if (mx.isDark(r, c)) dark++;
  assert.equal(d.match(/M/g).length, dark);
  assert.ok(dark > 0);
  // La marge décale tout, l'échelle dimensionne : le module (0,0), coin d'un
  // motif de repérage, est noir dans tout QR et tombe donc là où on l'attend.
  const first = qrPathData(mx, { margin: 0, scale: 1 });
  assert.match(first, /^M0 0h1v1h-1z/);
  assert.equal(qrSide(mx.count, 4, 8), (mx.count + 8) * 8);
  assert.equal(qrSide(21, 0, 1), 21);
});

test('géométrie — une grille sans module noir ne donne aucun tracé', () => {
  assert.equal(qrPathData({ count: 5, isDark: () => false }, {}), '');
});
