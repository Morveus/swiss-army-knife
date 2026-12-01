import { h, field, toggleRow, copy } from '../ui.js';
import { store } from '../store.js';
import { t, tn } from '../i18n.js';
import { scriptURL } from '../trusted.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';

const FLAGS = ['g', 'i', 'm', 's', 'u', 'y'];

export default {
  id: 'regex',
  mount(root) {
    const { s } = store('tool.regex', {
      pattern: '(\\w+)@(\\w+)\\.(\\w{2,})', flags: 'gi', text: t('rx.sampleText'), replace: '$1 [at] $2', doReplace: false,
    });

    const pattern = h('input', { type: 'text', spellcheck: 'false', class: 'mono', value: s.pattern, placeholder: '\\d{4}-\\d{2}-\\d{2}' });
    pattern.style.fontFamily = 'var(--font-mono)';
    const text = h('textarea', { spellcheck: 'false', value: s.text, placeholder: t('rx.textPlaceholder') });
    const replace = h('input', { type: 'text', spellcheck: 'false', value: s.replace, placeholder: t('rx.replacePlaceholder') });
    const highlight = h('div.out', { dataset: { empty: t('rx.highlightEmpty') } });
    const groups = h('div.wb-scroll.is-boxed', { dataset: { empty: t('rx.groupsEmpty') } });
    const status = h('div.row');
    const replaced = h('div.out', { dataset: { empty: t('rx.replaceEmpty') } });

    const flagsRow = h('div.stack.tight');
    const setFlag = (f, on) => { s.flags = on ? (s.flags.includes(f) ? s.flags : s.flags + f) : s.flags.replace(f, ''); run(); };
    for (const f of FLAGS) {
      const cb = h('input', { type: 'checkbox', checked: s.flags.includes(f), onchange: (e) => setFlag(f, e.target.checked) });
      flagsRow.appendChild(h('label.switch', {}, cb, h('span.track', {}, h('span.thumb')), h('span', { text: `${f} · ${t(`rx.flag.${f}`)}` })));
    }

    let worker = null, timer = null;
    const kill = () => { if (worker) { worker.terminate(); worker = null; } if (timer) { clearTimeout(timer); timer = null; } };
    root.addEventListener('sak:unmount', kill);

    const run = () => {
      kill();
      status.replaceChildren(); groups.replaceChildren();
      if (!pattern.value) { highlight.replaceChildren(); replaced.textContent = ''; return; }
      worker = new Worker(scriptURL('/js/workers/regex-worker.js'));
      timer = setTimeout(() => {
        kill();
        status.replaceChildren(h('span.chip.danger', { text: t('rx.tooCostly') }));
      }, 1000);
      worker.onmessage = (e) => {
        kill();
        const r = e.data;
        if (!r.ok) {
          status.replaceChildren(h('span.chip.danger', { text: t('rx.invalid', { err: r.error }) }));
          highlight.replaceChildren(); return;
        }
        paint(r);
      };
      worker.postMessage({ pattern: pattern.value, flags: s.flags, text: text.value, replace: replace.value, doReplace: !!s.doReplace });
    };

    const paint = (r) => {
      highlight.replaceChildren();
      let cursor = 0;
      const frag = document.createDocumentFragment();
      for (const m of r.matches) {
        if (m.index > cursor) frag.appendChild(document.createTextNode(text.value.slice(cursor, m.index)));
        frag.appendChild(h('mark', { text: m.text, style: { background: 'var(--accent-soft)', color: 'var(--fg)', borderRadius: '3px', padding: '0 2px', boxShadow: 'inset 0 0 0 1px var(--accent-line)' } }));
        cursor = m.index + (m.text.length || 1);
      }
      frag.appendChild(document.createTextNode(text.value.slice(cursor)));
      highlight.appendChild(frag);

      status.replaceChildren(
        h('span.chip', { class: r.matches.length ? 'ok' : '', text: tn('rx.matches', r.matches.length) + (r.truncated ? t('rx.truncated') : '') }),
        h('span.chip', { text: `/${pattern.value}/${s.flags}` }),
      );

      if (r.matches.length) {
        const rows = r.matches.slice(0, 100).map((m, i) => h('tr', {},
          h('td', { text: String(i + 1) }), h('td', { text: String(m.index) }), h('td.mono', { text: m.text }),
          h('td.mono', { text: m.groups.map((g, gi) => `$${gi + 1}=${g ?? '∅'}`).join('  ') || '-' }),
          h('td.mono', { text: m.named ? Object.entries(m.named).map(([k, v]) => `${k}=${v ?? '∅'}`).join('  ') : '-' }),
        ));
        groups.appendChild(h('div', {}, h('table.tbl', {},
          h('thead', {}, h('tr', {}, ...['#', t('rx.colPos'), t('rx.colMatch'), t('rx.colGroups'), t('rx.colNamed')].map((label) => h('th', { text: label })))),
          h('tbody', {}, ...rows))));
      }
      replaced.textContent = r.replaced ?? '';
    };

    pattern.addEventListener('input', () => { s.pattern = pattern.value; run(); });
    text.addEventListener('input', () => { s.text = text.value; run(); });
    replace.addEventListener('input', () => { s.replace = replace.value; run(); });

    const replacedPane = wbPane(t('rx.result'), replaced,
      h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(replaced.textContent) }, t('ui.copy')));
    const panes = wbPanes(
      wbPane(t('rx.text'), text),
      wbPane(t('rx.matchesLabel'), highlight),
      wbPane(t('rx.colGroups'), groups));
    panes.classList.add('is-grid');
    const syncReplace = () => {
      replaceField.style.display = s.doReplace ? '' : 'none';
      if (s.doReplace) panes.append(replacedPane); else replacedPane.remove();
    };
    const replaceField = field(t('rx.replacement'), replace);

    const wb = workbench({
      id: 'regex',
      sections: [
        {
          id: 'pattern', label: t('rx.pattern'), icon: 'code',
          body: h('div.stack', {},
            field(t('rx.pattern'), pattern),
            wbGroup(t('rx.flags'), flagsRow)),
        },
        {
          id: 'replace', label: t('rx.replacement'), icon: 'refresh',
          body: h('div.stack', {},
            toggleRow(t('rx.previewReplace'), s, 'doReplace', () => { syncReplace(); run(); }),
            replaceField),
        },
      ],
      bar: status,
      stage: panes,
    });
    syncReplace();
    root.append(wb.el);
    run();
  },
};
