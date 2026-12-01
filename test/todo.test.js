/* The to-do list. Everything the tool can do to a list goes through
   `public/js/lib/todo.js`, so the rules are testable without a browser: the
   list stays a plain array, and each operation returns a new one.

   The tool's promise — the list never leaves this device — is a matter of what
   the code does *not* do: no fetch, no worker, no synchronisation. The last
   test holds that line, because it is exactly the kind of thing a later commit
   could break without anybody noticing. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  TASKS_MAX, TEXT_MAX, FILTERS,
  addTask, cleanText, clearDone, counts, makeTask, moveTask, normalize, removeTask,
  renameTask, setAllDone, splitLines, toMarkdown, toggleTask, visible,
} from '../public/js/lib/todo.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { byId, search } from '../public/js/registry.js';

const task = (text, id, done = false) => makeTask(text, id, { done, createdAt: 1 });
const sample = () => [task('acheter du pain', 'a'), task('appeler Anne', 'b', true), task('ranger', 'c')];
const ids = (tasks) => tasks.map((x) => x.id).join('');

/* --------------------------------- Texts --------------------------------- */

test('cleanText — collapses whitespace, trims and bounds the length', () => {
  assert.equal(cleanText('  deux   mots \n '), 'deux mots');
  assert.equal(cleanText(''), '');
  assert.equal(cleanText(null), '');
  assert.equal(cleanText(undefined), '');
  assert.equal(cleanText(42), '42');
  assert.equal(cleanText('a'.repeat(TEXT_MAX + 50)).length, TEXT_MAX);
  // A cut in the middle of a word must not leave a trailing space behind.
  assert.equal(cleanText(`${'a'.repeat(TEXT_MAX - 1)} bcd`).endsWith('a'), true);
});

test('splitLines — a pasted list becomes tasks, markers understood', () => {
  const pasted = [
    '- acheter du pain',
    '* appeler Anne',
    '1. ranger',
    '2) laver',
    '',
    '   ',
    '- [x] déjà fait',
    '- [ ] pas encore',
    'sans marqueur',
  ].join('\n');
  assert.deepEqual(splitLines(pasted), [
    { text: 'acheter du pain', done: false },
    { text: 'appeler Anne', done: false },
    { text: 'ranger', done: false },
    { text: 'laver', done: false },
    { text: 'déjà fait', done: true },
    { text: 'pas encore', done: false },
    { text: 'sans marqueur', done: false },
  ]);
  assert.deepEqual(splitLines(''), []);
  assert.deepEqual(splitLines('une seule ligne'), [{ text: 'une seule ligne', done: false }]);
  // Windows line endings must not leave a carriage return in the text.
  assert.deepEqual(splitLines('a\r\nb'), [{ text: 'a', done: false }, { text: 'b', done: false }]);
});

/* ------------------------------ Storage shape ------------------------------ */

test('normalize — anything that is not a whole task is dropped', () => {
  const stored = [
    { id: 'a', text: 'garder', done: true, createdAt: 12 },
    { id: 'a', text: 'doublon d’identifiant', done: false },   // duplicate id
    { id: '', text: 'sans identifiant' },
    { id: 'b', text: '   ' },                                   // empty once trimmed
    { id: 'c', text: 'coche non booléenne', done: 'oui' },
    { id: 42, text: 'identifiant numérique' },
    null, 'chaîne', ['tableau'], undefined,
  ];
  const out = normalize(stored);
  assert.deepEqual(out, [
    { id: 'a', text: 'garder', done: true, createdAt: 12 },
    { id: 'c', text: 'coche non booléenne', done: false, createdAt: 0 },
  ]);
  assert.deepEqual(normalize('pas un tableau'), []);
  assert.deepEqual(normalize(null), []);
  assert.deepEqual(normalize(undefined), []);
});

test('normalize — the list stays bounded and the ids short', () => {
  const many = Array.from({ length: TASKS_MAX + 40 }, (_, i) => ({ id: `id-${i}`, text: `t${i}` }));
  assert.equal(normalize(many).length, TASKS_MAX);
  const [long] = normalize([{ id: 'x'.repeat(200), text: 'ok' }]);
  assert.equal(long.id.length, 64);
});

/* ------------------------------- Operations ------------------------------- */

test('addTask — appends, and refuses what would corrupt the list', () => {
  const tasks = sample();
  const added = addTask(tasks, task('nouvelle', 'd'));
  assert.equal(ids(added), 'abcd');
  assert.equal(ids(tasks), 'abc', 'the source list must not be touched');

  assert.equal(addTask(tasks, task('   ', 'e')), tasks, 'an empty text adds nothing');
  assert.equal(addTask(tasks, task('doublon', 'a')), tasks, 'a duplicate id adds nothing');
  assert.equal(addTask(tasks, null), tasks);

  const full = Array.from({ length: TASKS_MAX }, (_, i) => task(`t${i}`, `id${i}`));
  assert.equal(addTask(full, task('de trop', 'x')).length, TASKS_MAX);
});

test('toggleTask — only the target changes', () => {
  const tasks = sample();
  const toggled = toggleTask(tasks, 'a');
  assert.equal(toggled[0].done, true);
  assert.equal(toggled[1].done, true);
  assert.equal(tasks[0].done, false, 'the source list must not be touched');
  assert.equal(toggleTask(toggled, 'a')[0].done, false);
  assert.deepEqual(toggleTask(tasks, 'inconnu'), tasks);
});

test('renameTask — renames, and refuses to empty a task', () => {
  const tasks = sample();
  assert.equal(renameTask(tasks, 'a', '  du   pain  ')[0].text, 'du pain');
  assert.equal(renameTask(tasks, 'a', '   '), tasks, 'an emptied text changes nothing');
  assert.equal(renameTask(tasks, 'inconnu', 'x').length, 3);
  assert.equal(renameTask(tasks, 'a', 'x'.repeat(TEXT_MAX + 10))[0].text.length, TEXT_MAX);
});

test('removeTask / clearDone / setAllDone', () => {
  const tasks = sample();
  assert.equal(ids(removeTask(tasks, 'b')), 'ac');
  assert.deepEqual(removeTask(tasks, 'inconnu'), tasks);
  assert.equal(ids(clearDone(tasks)), 'ac');
  assert.deepEqual(clearDone(clearDone(tasks)), clearDone(tasks));
  assert.equal(setAllDone(tasks, true).every((x) => x.done), true);
  assert.equal(setAllDone(tasks, false).some((x) => x.done), false);
  assert.equal(ids(tasks), 'abc', 'the source list must not be touched');
});

test('moveTask — moves inside the list, and never outside it', () => {
  const tasks = sample();
  assert.equal(ids(moveTask(tasks, 'c', -1)), 'acb');
  assert.equal(ids(moveTask(tasks, 'a', 1)), 'bac');
  assert.equal(ids(moveTask(tasks, 'a', 2)), 'bca');
  assert.equal(moveTask(tasks, 'a', -1), tasks, 'the first one cannot go up');
  assert.equal(moveTask(tasks, 'c', 1), tasks, 'the last one cannot go down');
  assert.equal(moveTask(tasks, 'a', 99), tasks);
  assert.equal(moveTask(tasks, 'inconnu', 1), tasks);
  assert.equal(moveTask(tasks, 'a', 0), tasks);
  assert.equal(moveTask(tasks, 'a', 'x'), tasks, 'a non-numeric step moves nothing');
});

test('counts and visible — the three views agree with the counters', () => {
  const tasks = sample();
  assert.deepEqual(counts(tasks), { total: 3, done: 1, active: 2 });
  assert.deepEqual(counts([]), { total: 0, done: 0, active: 0 });

  assert.equal(ids(visible(tasks, 'all')), 'abc');
  assert.equal(ids(visible(tasks, 'active')), 'ac');
  assert.equal(ids(visible(tasks, 'done')), 'b');
  assert.equal(ids(visible(tasks, 'n’importe quoi')), 'abc', 'an unknown filter shows everything');

  for (const filter of FILTERS) {
    assert.equal(visible(tasks, filter).length + (filter === 'all' ? 0 : counts(tasks)[filter === 'active' ? 'done' : 'active']), 3);
  }
});

test('toMarkdown — a checklist that splitLines reads back', () => {
  const tasks = sample();
  assert.equal(toMarkdown(tasks), '- [ ] acheter du pain\n- [x] appeler Anne\n- [ ] ranger');
  assert.equal(toMarkdown([]), '');
  // Round trip: what the tool copies out, it can paste back in.
  assert.deepEqual(
    splitLines(toMarkdown(tasks)),
    tasks.map((x) => ({ text: x.text, done: x.done })),
  );
});

/* -------------------------- Catalogue and promise -------------------------- */

test('the tool is registered and findable in both languages', () => {
  const tool = byId('todo');
  assert.ok(tool, 'todo missing from the catalogue');
  assert.equal(tool.category, 'tools');
  for (const catalogue of [EN, FR]) {
    for (const suffix of ['name', 'desc', 'keywords']) {
      assert.ok(catalogue[`tool.todo.${suffix}`], `tool.todo.${suffix} missing`);
    }
  }
  for (const query of ['todo', 'tâches', 'checklist', 'to-do']) {
    assert.ok(search(query).some((x) => x.id === 'todo'), `"${query}" does not find the tool`);
  }
});

test('the warning says the list is bound to this device', () => {
  // The point of the spec: someone must not expect to find on a phone a list
  // started on a computer. Both catalogues have to say so.
  assert.match(FR['todo.deviceOnly'], /appareil/);
  assert.match(FR['todo.deviceOnly'], /ordinateur/);
  assert.match(FR['todo.deviceOnly'], /téléphone/);
  assert.match(EN['todo.deviceOnly'], /device/);
  assert.match(EN['todo.deviceOnly'], /computer/);
  assert.match(EN['todo.deviceOnly'], /phone/);

  const view = readFileSync(new URL('../public/js/tools/todo.js', import.meta.url), 'utf8');
  assert.match(view, /todo\.deviceOnly/, 'the warning must actually be displayed');
});

test('the tool sends nothing anywhere', () => {
  for (const file of ['../public/js/tools/todo.js', '../public/js/lib/todo.js']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const forbidden of [/\bfetch\s*\(/, /XMLHttpRequest/, /new WebSocket/, /sendBeacon/, /import\s*\(/]) {
      assert.ok(!forbidden.test(source), `${file} must not use ${forbidden}`);
    }
  }
});
