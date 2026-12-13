import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LIMIT, THEMES, fitLabel, initials, moveEntry, newScenario, readScenario, scenarioFile,
  screenSize, viewportOffset, wrapText,
} from '../public/js/lib/conversation.js';
import { conversationTheme } from '../public/js/conversation-themes.js';

const sample = { me: 'Alex', contact: 'Camille', date: 'Today', hello: 'Hi', reply: 'Hello', place: 'Here' };
const scenario = () => newScenario(sample);

test('the scenario file round-trips the draft and keeps participants linked after reordering', () => {
  const draft = scenario();
  const file = scenarioFile(draft);
  assert.equal(moveEntry(draft.entries, 'reply', 'date'), true);
  assert.equal(moveEntry(draft.entries, 'missing', 'date'), false);
  assert.deepEqual(draft.entries.map((e) => e.id), ['reply', 'date', 'hello', 'place']);
  assert.deepEqual(readScenario(JSON.parse(JSON.stringify(file))), draft);
  assert.deepEqual(screenSize(draft), [390, 844]);
  assert.deepEqual(screenSize({ ...draft, device: 'custom', width: 540, height: 980 }), [540, 980]);
});

test('scenario validation rejects broken references, invalid controls and executable or remote images', () => {
  const draft = scenario();
  for (const patch of [
    { mode: 'system' }, { battery: 120 }, { clock: '24:00' }, { group: 'true' }, { typing: 'unknown' },
    { entries: [{ ...draft.entries[1], from: 'unknown' }] },
    { entries: [draft.entries[1], draft.entries[1]] },
    { entries: [{ ...draft.entries[1], text: 'a'.repeat(LIMIT.text + 1) }] },
    ...['https://example.test/a.png', 'data:image/svg+xml;base64,YQ==', 'blob:https://example.test/a'].map(
      (data) => ({ people: [{ ...draft.people[0], image: { data, width: 4, height: 4 } }, draft.people[1]] }),
    ),
  ]) assert.throws(() => readScenario(scenarioFile({ ...draft, ...patch })), /invalid-scenario/);
  assert.throws(() => readScenario({ ...scenarioFile(draft), version: 2 }), /invalid-scenario/);

  const injected = JSON.parse('{"__proto__":{"bad":true},"constructor":"invalid"}');
  const restored = readScenario(scenarioFile({ ...injected, ...draft }));
  assert.deepEqual(restored, draft);
});

test('line fitting preserves empty lines and grapheme clusters, and clamps the visible window', () => {
  const measure = (str) => [...new Intl.Segmenter().segment(str)].length;
  assert.deepEqual(wrapText('One two\n\n👩🏽‍🚒👩🏽‍🚒👩🏽‍🚒', 2, measure), ['On', 'e', 'tw', 'o', '', '👩🏽‍🚒👩🏽‍🚒', '👩🏽‍🚒']);
  assert.deepEqual(wrapText('One two', 4, measure), ['One', 'two']);
  assert.equal(fitLabel('ABCD', 3, measure), 'AB…');
  assert.equal(initials('Émilie 👩🏽‍🚒'), 'É👩🏽‍🚒');
  assert.equal(viewportOffset(null, 85), 85);
  assert.equal(viewportOffset(100, 85), 85);
  assert.equal(viewportOffset(0, 85), 0);
});

test('each theme defines a distinct light and dark palette', () => {
  const paper = new Set();
  for (const id of THEMES) {
    for (const mode of ['light', 'dark']) {
      const theme = conversationTheme(id, mode);
      assert.ok(theme.radius > 0);
      assert.notEqual(theme.paper, theme.ink);
      assert.notEqual(theme.incoming, theme.outgoing);
      paper.add(theme.paper);
    }
  }
  assert.equal(paper.size, THEMES.length * 2);
});
