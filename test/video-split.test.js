/* Positioning of the "Video split for stories" tool. The intended use case —
   cutting a video up to post it as several stories — must be stated on screen,
   not merely hidden in the `keywords`.

   Since the move to multiple languages, the labels are no longer
   written in `mount()` but in the i18n catalogues: that is where we check the
   positioning, and in both languages. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { TOOLS, byId, toolName, toolDesc } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';
import '../public/js/tools/video-split.js';

const SOURCE = readFileSync(new URL('../public/js/tools/video-split.js', import.meta.url), 'utf8');
const entry = byId('video-split');

/** The labels the screen displays, for a given language. */
const shown = (cat) => [
  cat['vs.dropTitle'], cat['vs.dropHint'], cat['vs.intro'],
  cat['vs.segLen'], cat['vs.segLenHint'], cat['vs.shortThreshold'], cat['vs.shortHint'],
].join('\n');

test('registry — the tool exists and its name names stories', () => {
  assert.ok(entry, 'video-split entry missing from the catalogue');
  for (const [id, cat] of [['en', EN], ['fr', FR]]) {
    setLang(id);
    assert.match(toolName(entry), /stories/i, `name without "stories" in ${id}`);
    assert.match(toolDesc(entry), /story|stories/i, `description without "story" in ${id}`);
    assert.ok(cat['tool.video-split.name'] && cat['tool.video-split.desc']);
  }
});

test('the module no longer carries hard-coded metadata', () => {
  // Name, description and keywords come from the catalogues: leaving them in
  // the module too would make two sources of truth, one of them untranslated.
  assert.ok(!/\bname:\s*'/.test(SOURCE), 'the module must no longer carry a `name`');
  assert.ok(!/\bdesc:\s*'/.test(SOURCE), 'the module must no longer carry a `desc`');
  assert.ok(!/\bkeywords:\s*\[/.test(SOURCE), 'the module must no longer carry `keywords`');
  assert.match(SOURCE, /from '\.\.\/i18n\.js'/, 'the module must take its labels from i18n');
});

test('the keywords cover social networks, in both languages', () => {
  for (const k of ['stories', 'instagram', 'tiktok']) {
    assert.ok(EN['tool.video-split.keywords'].includes(k), `keyword "${k}" missing in English`);
    assert.ok(FR['tool.video-split.keywords'].includes(k), `keyword "${k}" missing in French`);
  }
  assert.ok(FR['tool.video-split.keywords'].includes('réseaux sociaux'), 'keyword "réseaux sociaux" missing');
  assert.ok(EN['tool.video-split.keywords'].includes('social'), 'keyword "social" missing in English');
});

test('the description names social networks, not video processing', () => {
  assert.match(FR['tool.video-split.desc'], /stories|story/i);
  assert.ok(!/traitement vidéo/i.test(FR['tool.video-split.desc']));
  assert.match(FR['vs.intro'], /instagram|tiktok|réseaux sociaux/i);
  assert.match(EN['vs.intro'], /instagram|tiktok|social/i);
});

test('the tool screen states the use case, outside keywords', () => {
  for (const [id, cat] of [['en', EN], ['fr', FR]]) {
    const text = shown(cat);
    assert.match(text, /stor(y|ies)/i, `the displayed text must name stories (${id})`);
    assert.match(text, /instagram/i, `a concrete network must be cited (${id})`);
    assert.match(text, /60 s/, `the segment length must be tied to the 60 s story limit (${id})`);
  }
  assert.match(shown(FR), /réseaux sociaux/i);
  assert.match(shown(EN), /social/i);
});

test('the drop zone announces stories and privacy', () => {
  for (const [id, cat] of [['en', EN], ['fr', FR]]) {
    assert.match(cat['vs.dropTitle'], /stor(y|ies)/i, `drop zone without "stories" (${id})`);
  }
  assert.match(FR['vs.dropHint'], /rien ne quitte ton appareil/);
  assert.match(EN['vs.dropHint'], /nothing leaves your device/);
});

test('the default segment length fits inside a story', () => {
  const m = /store\('tool\.video-split', \{ segment: (\d+)/.exec(SOURCE);
  assert.ok(m, 'default segment setting not found');
  const segment = Number(m[1]);
  assert.ok(segment > 0 && segment <= 60, `default segment ${segment} s: beyond a 60 s story`);
});

test('the catalogue keeps unique ids', () => {
  const ids = TOOLS.map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate ids in the catalogue');
});
