/* A small to-do list, kept in this browser.

   Deliberately device-bound: like every other tool here, nothing is sent
   anywhere, so there is no account and no synchronisation. A list started on a
   computer is not the list a phone shows — the tool states it plainly, right
   under the input, rather than letting someone find out the hard way.

   All the rules live in `lib/todo.js`, which is pure and tested; this module
   only wires them to the DOM. */

import { h, toast, copy, download, segmented } from '../ui.js';
import { store } from '../store.js';
import { uuidV4 } from './uuid.js';
import { t, tn } from '../i18n.js';
import { workbench } from '../workbench.js';
import {
  TEXT_MAX, FILTERS, addTask, clearDone, counts, makeTask, moveTask, normalize,
  removeTask, renameTask, setAllDone, splitLines, toMarkdown, toggleTask, visible,
} from '../lib/todo.js';

export default {
  id: 'todo',
  mount(root) {
    const { s } = store('tool.todo', { tasks: [], filter: 'all' });
    // Storage can be hand-edited or restored from an import: it is re-checked
    // at every mount rather than trusted.
    s.tasks = normalize(s.tasks);
    if (!FILTERS.includes(s.filter)) s.filter = 'all';

    const list = h('div.stack.tight');
    const remaining = h('span.chip.accent');
    const doneChip = h('span.chip');

    /** Appends one task. Returns false when the list is full or the text empty. */
    const addOne = (text, done = false) => {
      const before = s.tasks.length;
      s.tasks = addTask(s.tasks, makeTask(text, uuidV4(), { done, createdAt: Date.now() }));
      return s.tasks.length > before;
    };

    const row = (task) => {
      const box = h('input', {
        type: 'checkbox', checked: task.done, 'aria-label': task.text,
        onchange: () => { s.tasks = toggleTask(s.tasks, task.id); render(); },
        style: { width: '20px', height: '20px', flex: 'none', accentColor: 'var(--accent)', cursor: 'pointer' },
      });

      const text = h('input', {
        type: 'text', value: task.text, maxlength: String(TEXT_MAX), spellcheck: 'true',
        'aria-label': t('todo.taskLabel'),
        style: {
          flex: '1', minWidth: '0', border: 'none', background: 'transparent', padding: '0',
          fontSize: '15px', fontFamily: 'var(--font-ui)',
          color: task.done ? 'var(--fg-dim)' : 'var(--fg)',
          textDecoration: task.done ? 'line-through' : 'none',
        },
      });
      // Renaming happens as you type — there is no "save" button anywhere in
      // this application — but an emptied line is refused rather than silently
      // dropping the task. Whitespace is tidied once editing is over, so the
      // caret is never moved under the fingers.
      text.addEventListener('input', () => { s.tasks = renameTask(s.tasks, task.id, text.value); });
      text.addEventListener('blur', () => {
        const current = s.tasks.find((x) => x.id === task.id);
        if (current) text.value = current.text;
      });

      // One chevron, turned a quarter to the left or to the right: the icon set
      // has no dedicated arrow, and rotating it keeps the two buttons a pair.
      const move = (delta, title) => {
        const button = h('button.btn.sm.ghost.icon', {
          type: 'button', icon: 'chevron', title,
          onclick: () => { s.tasks = moveTask(s.tasks, task.id, delta); render(); },
        });
        button.firstElementChild.style.transform = `rotate(${delta < 0 ? -90 : 90}deg)`;
        return button;
      };

      return h('div.row', {
        style: {
          alignItems: 'center', gap: 'var(--sp-3)', padding: 'var(--sp-2) var(--sp-3)',
          background: 'var(--surface-2)', border: '1px solid var(--border-soft)',
          borderRadius: 'var(--r-md)', flexWrap: 'nowrap',
        },
      },
      box, text,
      // Reordering only makes sense on the unfiltered list: a "done" view
      // would move a task past neighbours it does not show.
      s.filter === 'all' ? move(-1, t('todo.moveUp')) : null,
      s.filter === 'all' ? move(1, t('todo.moveDown')) : null,
      h('button.btn.sm.ghost.icon.danger', {
        type: 'button', icon: 'trash', title: t('todo.delete'),
        onclick: () => { s.tasks = removeTask(s.tasks, task.id); render(); },
      }));
    };

    const render = () => {
      const rows = visible(s.tasks, s.filter).map(row);
      list.replaceChildren(...(rows.length ? rows : [h('div.empty', {
        text: s.tasks.length ? t('todo.emptyFilter') : t('todo.empty'),
      })]));
      const c = counts(s.tasks);
      remaining.textContent = tn('todo.remaining', c.active);
      doneChip.textContent = tn('todo.doneCount', c.done);
      doneChip.hidden = c.done === 0;
    };

    /* ------------------------------- Adding ------------------------------- */
    const input = h('input', {
      type: 'text', maxlength: String(TEXT_MAX), placeholder: t('todo.placeholder'),
      'aria-label': t('todo.placeholder'), style: { flex: '1', minWidth: '0', fontSize: '16px' },
    });

    const submit = () => {
      if (!input.value.trim()) return;
      if (!addOne(input.value)) return toast(t('todo.full'), 'err');
      input.value = '';
      render();
      input.focus();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });

    // Pasting several lines at once creates several tasks: a Markdown or
    // bulleted list keeps its shape, and `- [x]` items arrive already ticked.
    input.addEventListener('paste', (e) => {
      const pasted = e.clipboardData?.getData('text') ?? '';
      if (!pasted.includes('\n')) return;
      e.preventDefault();
      const lines = splitLines(pasted);
      let added = 0;
      for (const line of lines) if (addOne(line.text, line.done)) added++;
      render();
      toast(added < lines.length ? t('todo.full') : tn('todo.added', added), added < lines.length ? 'err' : '');
    });

    /* ------------------------------ Toolbar ------------------------------ */
    const filters = segmented(
      FILTERS.map((id) => ({ value: id, label: t(`todo.filter.${id}`) })),
      s.filter,
      (value) => { s.filter = FILTERS.includes(value) ? value : 'all'; render(); },
    );

    const allDone = () => counts(s.tasks).total > 0 && counts(s.tasks).active === 0;

    const wb = workbench({
      id: 'todo',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'filter', body: [
          filters,
          h('button.btn.ghost', {
            type: 'button', icon: 'check',
            onclick: () => { s.tasks = setAllDone(s.tasks, !allDone()); render(); },
          }, t('todo.toggleAll')),
          h('button.btn.ghost.danger', {
            type: 'button', icon: 'trash',
            onclick: () => {
              const c = counts(s.tasks);
              if (!c.done) return toast(t('todo.nothingDone'), 'err');
              s.tasks = clearDone(s.tasks);
              render();
              toast(tn('todo.cleared', c.done));
            },
          }, t('todo.clearDone')),
        ] },
        { id: 'export', label: t('wb.sec.export'), icon: 'download', body: [
          h('button.btn', {
            type: 'button', icon: 'copy',
            onclick: () => (s.tasks.length ? copy(toMarkdown(s.tasks)) : toast(t('todo.nothingToCopy'), 'err')),
          }, t('todo.copyList')),
          h('button.btn', {
            type: 'button', icon: 'download',
            onclick: () => (s.tasks.length
              ? download('todo.md', toMarkdown(s.tasks), 'text/markdown;charset=utf-8')
              : toast(t('todo.nothingToCopy'), 'err')),
          }, t('todo.downloadList')),
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.note', { text: t('todo.deviceOnly') }) },
      ],
      bar: [remaining, doneChip],
      stage: h('div.wb-play', {},
        h('div.row', { style: { flexWrap: 'nowrap' } }, input,
          h('button.btn.primary', { type: 'button', icon: 'plus', onclick: submit }, t('todo.add'))),
        list),
    });
    root.append(wb.el);

    render();
  },
};
