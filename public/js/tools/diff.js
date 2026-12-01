import { h, toggleRow, copy } from '../ui.js';
import { store } from '../store.js';
import { diffLines, diffWords } from '../lib/diff.js';
import { t, tn } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';

export default {
  id: 'diff',
  mount(root) {
    const { s } = store('tool.diff', { left: '', right: '', byWord: false, ignoreCase: false, trim: false });
    const left = h('textarea', { class: 'tall', spellcheck: 'false', placeholder: t('diff.a'), value: s.left });
    const right = h('textarea', { class: 'tall', spellcheck: 'false', placeholder: t('diff.b'), value: s.right });
    const view = h('div.out', { dataset: { empty: t('diff.empty') } });
    const stat = h('div.row');

    const prep = (text) => {
      let v = text;
      if (s.trim) v = v.split('\n').map((l) => l.trim()).join('\n');
      if (s.ignoreCase) v = v.toLowerCase();
      return v;
    };

    const render = () => {
      view.replaceChildren(); stat.replaceChildren();
      if (!left.value && !right.value) return;
      const parts = s.byWord ? diffWords(prep(left.value), prep(right.value)) : diffLines(prep(left.value), prep(right.value));
      let add = 0, del = 0;
      const frag = document.createDocumentFragment();
      for (const p of parts) {
        if (p.type === 'add') add++; else if (p.type === 'del') del++;
        const style = p.type === 'add'
          ? { background: 'color-mix(in srgb, var(--ok) 20%, transparent)', color: 'var(--fg)' }
          : p.type === 'del'
            ? { background: 'color-mix(in srgb, var(--danger) 20%, transparent)', color: 'var(--fg)', textDecoration: 'line-through' }
            : { color: 'var(--fg-muted)' };
        const prefix = s.byWord ? '' : (p.type === 'add' ? '+ ' : p.type === 'del' ? '- ' : '  ');
        frag.appendChild(h('span', { style, text: prefix + p.text }));
        if (!s.byWord) frag.appendChild(document.createTextNode('\n'));
      }
      view.appendChild(frag);
      stat.append(
        h('span.chip.ok', { text: tn('diff.add', add) }),
        h('span.chip.danger', { text: tn('diff.del', del) }),
        h('span.chip', { text: add + del === 0 ? t('diff.same') : t('diff.different') }),
      );
    };

    left.addEventListener('input', () => { s.left = left.value; render(); });
    right.addEventListener('input', () => { s.right = right.value; render(); });

    const panes = wbPanes(
      wbPane(t('diff.a'), left),
      wbPane(t('diff.b'), right),
      wbPane(t('diff.differences'), view));
    panes.classList.add('is-grid');
    const wb = workbench({
      id: 'diff',
      sections: [{
        id: 'options', label: t('wb.sec.options'), icon: 'settings',
        body: h('div.stack.tight', {},
          toggleRow(t('diff.byWord'), s, 'byWord', render),
          toggleRow(t('diff.ignoreCase'), s, 'ignoreCase', render),
          toggleRow(t('diff.trim'), s, 'trim', render)),
      }],
      actions: h('button.btn.primary', { type: 'button', icon: 'copy', onclick: () => copy(view.textContent) }, t('ui.copy')),
      bar: stat,
      stage: panes,
    });
    root.append(wb.el);
    render();
  },
};
