/* Pure logic of the to-do list: an array of tasks in, a new array out.
   Nothing here touches the DOM or the storage, so `test/todo.test.js` can
   exercise every rule the tool leans on.

   The list is deliberately device-bound: it lives in this browser's
   localStorage and nowhere else — no account, no server, no synchronisation.
   The tool says so out loud (`todo.deviceOnly` in the catalogues), because a
   list started on a computer will simply not be there on a phone. */

export const TEXT_MAX = 280;      // a task is a note, not a document
export const TASKS_MAX = 500;     // keeps the stored blob small and the list readable
export const FILTERS = ['all', 'active', 'done'];

/** One line of text, whitespace collapsed and bounded. */
export const cleanText = (value) => String(value ?? '')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, TEXT_MAX)
  .trim();

/* Leading list markers of a pasted list: "- ", "* ", "1. ", "[ ] ", "[x] ". */
const MARKER = /^\s*(?:[-*•]|\d+[.)])\s+/;
const CHECKBOX = /^\s*\[([ xX])\]\s*/;

/**
 * Turns pasted text into tasks-to-be. Each line becomes one entry; bullet and
 * checkbox markers are understood, so a Markdown list pastes as a real list.
 * Returns `[{ text, done }]` — ids are the caller's business.
 */
export function splitLines(text) {
  return String(text ?? '').split(/\r?\n/).map((line) => {
    const body = line.replace(MARKER, '');
    const box = CHECKBOX.exec(body);
    return {
      text: cleanText(box ? body.slice(box[0].length) : body),
      done: box ? box[1].toLowerCase() === 'x' : false,
    };
  }).filter((x) => x.text !== '');
}

/** A task, ready to be stored. `id` and `createdAt` come from the caller. */
export function makeTask(text, id, { done = false, createdAt = 0 } = {}) {
  return { id: String(id), text: cleanText(text), done: !!done, createdAt: Number(createdAt) || 0 };
}

/* Storage can be edited by hand or restored from an import: never trust its
   shape. Anything that is not a plain, complete task is dropped rather than
   guessed at. */
export function normalize(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const id = typeof item.id === 'string' ? item.id.slice(0, 64) : '';
    const text = cleanText(item.text);
    if (!id || !text || seen.has(id)) continue;
    seen.add(id);
    out.push(makeTask(text, id, { done: item.done === true, createdAt: item.createdAt }));
    if (out.length >= TASKS_MAX) break;
  }
  return out;
}

const patchTask = (tasks, id, patch) => tasks.map((x) => (x.id === id ? { ...x, ...patch } : x));

/** Appends a task. An empty text, a duplicate id or a full list changes nothing. */
export function addTask(tasks, task) {
  if (!task || !task.text || !task.id || tasks.length >= TASKS_MAX) return tasks;
  if (tasks.some((x) => x.id === task.id)) return tasks;
  return [...tasks, task];
}

export const toggleTask = (tasks, id) => tasks.map((x) => (x.id === id ? { ...x, done: !x.done } : x));
export const removeTask = (tasks, id) => tasks.filter((x) => x.id !== id);
export const clearDone = (tasks) => tasks.filter((x) => !x.done);
export const setAllDone = (tasks, done) => tasks.map((x) => ({ ...x, done: !!done }));

/** Renames a task. An emptied text is refused: deleting is a separate gesture. */
export function renameTask(tasks, id, text) {
  const value = cleanText(text);
  return value ? patchTask(tasks, id, { text: value }) : tasks;
}

/** Moves a task by `delta` places. Out of bounds, the list comes back as it was. */
export function moveTask(tasks, id, delta) {
  const from = tasks.findIndex((x) => x.id === id);
  const to = from + Math.trunc(Number(delta) || 0);
  if (from < 0 || to < 0 || to >= tasks.length || to === from) return tasks;
  const out = [...tasks];
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
}

export function counts(tasks) {
  const done = tasks.filter((x) => x.done).length;
  return { total: tasks.length, done, active: tasks.length - done };
}

export function visible(tasks, filter) {
  if (filter === 'active') return tasks.filter((x) => !x.done);
  if (filter === 'done') return tasks.filter((x) => x.done);
  return tasks;
}

/** The list as a Markdown checklist, for copying it out or saving it. */
export const toMarkdown = (tasks) => tasks.map((x) => `- [${x.done ? 'x' : ' '}] ${x.text}`).join('\n');
