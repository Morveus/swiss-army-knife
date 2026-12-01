import { h, field, copy, download, toast, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { buildAlphabet, entropyBits, clamp, password } from '../lib/secret.js';
import { t } from '../i18n.js';
import { workbench, wbGroup } from '../workbench.js';

export default {
  id: 'password',
  mount(root) {
    const { s } = store('tool.password', {
      length: 20, count: 5, lower: true, upper: true, digits: true, symbols: true, ambiguous: false,
    });
    const list = h('div.stack.tight');
    const info = h('div.row');
    let values = [];

    const generate = () => {
      const n = clamp(s.count, 1, 100, 1);
      const alpha = buildAlphabet(s);
      if (!alpha) {
        list.replaceChildren(h('div.empty', { text: t('pw.chooseSet') }));
        info.replaceChildren();
        values = [];
        return;
      }
      const len = clamp(s.length, 4, 256, 20);
      values = Array.from({ length: n }, () => password(alpha, len));
      const bits = entropyBits(alpha.length, len);
      const level = bits >= 100 ? 'ok' : bits >= 70 ? 'warn' : 'danger';
      info.replaceChildren(h('span.chip', { class: level, text: t('pw.entropy', { n: bits }) }),
        h('span.chip', { text: t('pw.possibleChars', { n: alpha.length }) }));
      list.replaceChildren(...values.map((v) => h('div.row', { style: { gap: 'var(--sp-2)' } },
        h('code', { text: v, style: { flex: '1', overflowWrap: 'anywhere', fontSize: '14px', letterSpacing: '.02em' } }),
        h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(v) }),
      )));
    };

    const numField = (key, min, max, label) => {
      const i = h('input', { type: 'number', min: String(min), max: String(max), value: String(s[key]) });
      i.addEventListener('input', () => { s[key] = Number(i.value) || min; generate(); });
      return field(label, i);
    };

    const wb = workbench({
      id: 'password',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          h('div.grid2', {}, numField('length', 4, 256, t('pw.length')), numField('count', 1, 100, t('pw.quantity'))),
          wbGroup(null,
            toggleRow('a-z', s, 'lower', generate), toggleRow('A-Z', s, 'upper', generate),
            toggleRow('0-9', s, 'digits', generate), toggleRow(t('pw.symbols'), s, 'symbols', generate),
            toggleRow(t('pw.ambiguous'), s, 'ambiguous', generate)),
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.wb-note', { text: t('pw.note') }) },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'refresh', onclick: generate }, t('pw.regenerate')),
        h('button.btn.ghost', { type: 'button', icon: 'download', onclick: () => values.length ? download(t('pw.filename'), values.join('\n'), 'text/plain') : toast(t('pw.nothingToExport'), 'err') }, t('pw.export')),
      ],
      bar: info,
      stage: list,
      stageScroll: 'scroll',
    });
    root.append(wb.el);
    generate();
  },
};
