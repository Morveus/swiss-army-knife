import { h, field, copy } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { workbench } from '../workbench.js';

/** Splits an identifier or a sentence into words, whatever its original case. */
export function words(text) {
  return String(text)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();

// The displayed name comes from the catalogue (`case.<id>`): most are technical
// terms identical in both languages, three are not.
export const CASES = [
  { id: 'camel', fn: (w) => w.map((x, i) => (i ? cap(x) : x.toLowerCase())).join('') },
  { id: 'pascal', fn: (w) => w.map(cap).join('') },
  { id: 'snake', fn: (w) => w.map((x) => x.toLowerCase()).join('_') },
  { id: 'constant', fn: (w) => w.map((x) => x.toUpperCase()).join('_') },
  { id: 'kebab', fn: (w) => w.map((x) => x.toLowerCase()).join('-') },
  { id: 'train', fn: (w) => w.map(cap).join('-') },
  { id: 'dot', fn: (w) => w.map((x) => x.toLowerCase()).join('.') },
  { id: 'path', fn: (w) => w.map((x) => x.toLowerCase()).join('/') },
  { id: 'title', fn: (w) => w.map(cap).join(' ') },
  { id: 'sentence', fn: (w) => (w.length ? cap(w.join(' ').toLowerCase()) : '') },
  { id: 'lower', fn: (w) => w.join(' ').toLowerCase() },
  { id: 'upper', fn: (w) => w.join(' ').toUpperCase() },
];

export default {
  id: 'case-convert',
  mount(root) {
    const { s } = store('tool.case-convert', { input: t('cc.sample') });
    const list = h('div.stack.tight');
    const input = h('input', { type: 'text', spellcheck: 'false', value: s.input, placeholder: t('cc.placeholder') });

    const render = () => {
      const w = words(input.value);
      list.replaceChildren(...CASES.map((c) => {
        const v = w.length ? c.fn(w) : '';
        return h('div.row', { style: { gap: 'var(--sp-3)' } },
          h('span.chip', { text: t(`case.${c.id}`), style: { minWidth: '148px', justifyContent: 'center' } }),
          h('code', { text: v || '-', style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '13.5px' } }),
          h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(v) }),
        );
      }));
    };
    input.addEventListener('input', () => { s.input = input.value; render(); });

    const wb = workbench({
      id: 'case-convert',
      sections: [{ id: 'input', label: t('wb.sec.input'), icon: 'type', body: field(t('cc.text'), input) }],
      stage: list,
      stageScroll: 'scroll',
    });
    root.append(wb.el);
    render();
  },
};
