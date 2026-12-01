import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { blobGet, blobSet, blobDelete, blobClear } from '../public/js/blob-store.js';

const source = (path) => readFileSync(new URL(`../public/js/${path}`, import.meta.url), 'utf8');

test('sans IndexedDB (navigation privée, stockage refusé), rien ne lève d’exception', async () => {
  assert.equal(typeof globalThis.indexedDB, 'undefined');
  assert.equal(await blobGet('tool.paintbrush'), undefined);
  assert.equal(await blobSet('tool.paintbrush', { v: 1 }), false);
  assert.equal(await blobDelete('tool.paintbrush'), false);
  assert.equal(await blobClear(), false);
});

test('Paintbrush garde sa toile, sa sélection et son historique dans un brouillon', () => {
  const code = source('tools/paintbrush.js');
  assert.match(code, /from '\.\.\/blob-store\.js'/);
  assert.match(code, /blobDraft\(DRAFT,/);
  assert.match(code, /restoreDraft\(session\)/);
  assert.match(code, /DRAFT_HISTORY = \d+/);
  for (const key of ['bitmap', 'undo', 'redo', 'selection']) assert.match(code, new RegExp(`${key}: `), key);
  assert.match(code, /tool: 'pencil', zoom: 1\b/, 'l’outil et le zoom passent par store()');
});

test('le collage photo garde ses fichiers, et « Tout effacer » vide aussi IndexedDB', () => {
  assert.match(source('tools/photo-collage.js'), /blobGet\(FILES\)/);
  assert.match(source('settings-view.js'), /clearAll\(\); blobClear\(\)/);
  assert.match(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), /'\/js\/blob-store\.js'/);
});
