import { h, field, copy } from '../ui.js';
import { store } from '../store.js';
import { STYLES } from '../lib/unicode-styles.js';
import { t } from '../i18n.js';
import { workbench } from '../workbench.js';

export default {
  id: 'stylish-text',
  mount(root) {
    const { s } = store('tool.stylish-text', { input: 'Swiss Army Knife' });
    const list = h('div.stack.tight');
    const input = h('input', { type: 'text', maxlength: '300', spellcheck: 'false', value: s.input, placeholder: t('st.placeholder') });

    const render = () => {
      const text = input.value;
      list.replaceChildren(...STYLES.map((st) => {
        const value = text ? st.fn(text) : '';
        const name = t(`style.${st.id}`);
        return h('button.tool-card', {
          type: 'button', style: { flexDirection: 'row', alignItems: 'center', gap: 'var(--sp-3)' },
          title: t('st.clickToCopy'), onclick: () => copy(value, t('st.copied', { name })),
        },
          h('span.chip', { text: name, style: { minWidth: '150px', justifyContent: 'center' } }),
          h('span', { text: value || '…', style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '16px' } }),
        );
      }));
    };
    input.addEventListener('input', () => { s.input = input.value; render(); });

    const wb = workbench({
      id: 'stylish-text',
      sections: [{ id: 'input', label: t('wb.sec.input'), icon: 'type', body: field(t('st.text'), input, t('st.hint')) }],
      stage: list,
      stageScroll: 'scroll',
    });
    root.append(wb.el);
    render();
  },
};
