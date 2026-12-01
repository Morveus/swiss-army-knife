/* Numeronym generator and reverse reader.
   All the logic lives in js/lib/numeronym.js; this module only wires it to
   the DOM — through `h()`, so nothing is ever parsed as HTML. */

import { h, field, output, copy, download, toast } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import {
  numeronymize, readAll, KNOWN, DEFAULT_MIN, MIN_FLOOR, MAX_INPUT,
} from '../lib/numeronym.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';

const MODES = ['gen', 'read'];
const MAX_MIN = 24;

export default {
  id: 'numeronym',
  mount(root) {
    const { s } = store('tool.numeronym', {
      input: t('nn.sample'), mode: 'gen', min: DEFAULT_MIN, filter: '',
    });
    if (!MODES.includes(s.mode)) s.mode = 'gen';

    const out = output(t('nn.outEmpty'));
    const note = h('p.note');
    const ta = h('textarea', {
      class: 'tall', spellcheck: 'false', maxlength: String(MAX_INPUT),
      placeholder: t('nn.placeholderGen'), value: typeof s.input === 'string' ? s.input : '',
    });
    ta.style.fontFamily = 'var(--font-ui)';

    const minInput = h('input', {
      type: 'number', min: String(MIN_FLOOR), max: String(MAX_MIN), step: '1',
      value: String(clampMin(s.min)),
    });

    const minField = h('label.field', {}, t('nn.min'), minInput);

    const lines = (result) => {
      const parts = [];
      for (const item of result.items) {
        if (!item.ok) { parts.push(t(`nn.bad.${item.reason}`, { input: item.input })); continue; }
        const shape = t('nn.shape', {
          code: item.input, first: item.first, last: item.last,
          n: num(item.hidden), total: num(item.length),
        });
        parts.push(item.matches.length
          ? `${shape} · ${item.matches.map((m) => m.term).join(', ')}`
          : `${shape} · ${t('nn.noMatch')}`);
      }
      return parts.join('\n');
    };

    const render = () => {
      const min = clampMin(s.min);
      minField.style.display = s.mode === 'gen' ? '' : 'none';
      ta.placeholder = s.mode === 'gen' ? t('nn.placeholderGen') : t('nn.placeholderRead');

      if (!ta.value.trim()) { out.set('', false); note.textContent = ''; return; }

      if (s.mode === 'gen') {
        const r = numeronymize(ta.value, { min });
        out.set(r.text, false);
        note.textContent = [
          t('nn.statGen', { words: num(r.words), short: num(r.shortened) }),
          r.truncated ? t('nn.truncated', { n: num(MAX_INPUT) }) : '',
          r.capped ? t('nn.capped') : '',
        ].filter(Boolean).join(' ');
        return;
      }

      const r = readAll(ta.value);
      const text = lines(r);
      out.set(text || t('nn.noneFound'), false);
      note.textContent = [
        t('nn.statRead', { n: num(r.items.length) }),
        r.truncated ? t('nn.truncated', { n: num(MAX_INPUT) }) : '',
        r.capped ? t('nn.cappedRead') : '',
      ].filter(Boolean).join(' ');
    };

    ta.addEventListener('input', () => { s.input = ta.value; render(); });
    minInput.addEventListener('input', () => { s.min = clampMin(minInput.value); render(); });
    minInput.addEventListener('change', () => { minInput.value = String(clampMin(s.min)); render(); });

    const modeSeg = h('div.seg', { role: 'group', 'aria-label': t('nn.mode') }, ...MODES.map((m) =>
      h('button', {
        type: 'button', text: t(`nn.mode.${m}`), 'aria-pressed': String(s.mode === m),
        onclick: (e) => {
          s.mode = m;
          for (const b of e.currentTarget.parentElement.children) {
            b.setAttribute('aria-pressed', String(b === e.currentTarget));
          }
          render();
        },
      })));

    const actions = [
      h('button.btn.primary', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('conv.copy')),
      h('button.btn', {
        type: 'button',
        icon: 'download',
        onclick: () => {
          if (!out.textContent) return toast(t('conv.nothingToDownload'), 'err');
          download('numeronym.txt', out.textContent, 'text/plain;charset=utf-8');
        },
      }, t('conv.download')),
    ];
    const clearBtn = h('button.btn.sm.ghost', {
      type: 'button', icon: 'trash',
      onclick: () => { ta.value = ''; s.input = ''; render(); ta.focus(); },
    }, t('conv.clear'));

    /* ------------------------------ Glossary ------------------------------ */
    const list = h('div.stack.tight');
    const filterInput = h('input', {
      type: 'search', placeholder: t('nn.filter'), spellcheck: 'false',
      value: typeof s.filter === 'string' ? s.filter : '',
    });

    const renderList = () => {
      const q = filterInput.value.trim().toLowerCase();
      const rows = KNOWN
        .filter((e) => !q || e.code.includes(q) || e.term.includes(q) || t(`nn.g.${e.term}`).toLowerCase().includes(q))
        .map((e) => h('div.row', { style: { gap: 'var(--sp-3)', flexWrap: 'nowrap', alignItems: 'baseline' } },
          h('code', {
            text: e.code,
            style: { minWidth: '58px', fontSize: '12.5px' },
          }),
          h('div.stack.tight', { style: { gap: '2px', flex: '1', minWidth: '0' } },
            h('span', { text: e.term, style: { fontSize: '13px', fontWeight: '600' } }),
            h('span', { text: t(`nn.g.${e.term}`), style: { fontSize: '12px', color: 'var(--fg-dim)' } })),
          h('button.btn.sm.ghost', {
            type: 'button', title: t('ui.copy'), text: t('ui.copy'),
            onclick: () => copy(e.code),
          }),
        ));
      list.replaceChildren(rows.length ? h('div.stack.tight', {}, ...rows) : h('div.empty', { text: t('nn.noEntry') }));
    };
    filterInput.addEventListener('input', () => { s.filter = filterInput.value; renderList(); });

    const wb = workbench({
      id: 'numeronym',
      sections: [
        {
          id: 'options', label: t('wb.sec.options'), icon: 'settings',
          body: h('div.stack', {}, wbGroup(t('nn.mode'), modeSeg), minField),
        },
        {
          id: 'known', label: t('nn.knownShort'), icon: 'checklist',
          body: h('div.stack', {}, h('p.wb-note', { text: t('nn.known') }), field(t('nn.filter'), filterInput), list),
        },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.wb-note', { text: t('nn.note') }) },
      ],
      actions,
      stage: wbPanes(wbPane(t('nn.input'), ta, clearBtn), wbPane(t('nn.output'), out, null, note)),
    });
    root.append(wb.el);

    render();
    renderList();
  },
};

function clampMin(value) {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_MIN;
  return Math.min(MAX_MIN, Math.max(MIN_FLOOR, n));
}
