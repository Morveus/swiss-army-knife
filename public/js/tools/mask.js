import { h, field, output, copy, download, toast, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { t, tn } from '../i18n.js';
import { maskBatch, FILLERS, MAX_LINES } from '../lib/mask.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';

export default {
  id: 'mask',
  mount(root) {
    // Only the settings are persisted. What is typed is a secret: it lives in
    // the textarea and nowhere else — no localStorage, no URL, no title.
    const { s } = store('tool.mask', {
      keepStart: 4, keepEnd: 4, fill: FILLERS[0],
      preserveLength: true, fixedLength: 8, keepSeparators: true,
    });

    const out = output(t('mask.empty'));
    const status = h('div.row', {});
    const input = h('textarea.tall', {
      spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off',
      placeholder: t('mask.placeholder'),
    });

    const num = (key, min, max) => {
      const i = h('input', { type: 'number', min: String(min), max: String(max), value: String(s[key]) });
      i.addEventListener('input', () => { s[key] = i.value; render(); });
      return i;
    };
    const keepStart = num('keepStart', 0, 64);
    const keepEnd = num('keepEnd', 0, 64);
    const fixedLength = num('fixedLength', 1, 64);
    const fill = h('select', {}, ...FILLERS.map((f) => h('option', { value: f, text: f, selected: s.fill === f })));
    fill.addEventListener('change', () => { s.fill = fill.value; render(); });

    const fixedField = field(t('mask.fixedLength'), fixedLength, t('mask.fixedLengthHint'));

    const render = () => {
      // `label.field` is display:flex, so the [hidden] attribute would not
      // take: the style is set directly.
      fixedField.style.display = s.preserveLength ? 'none' : '';
      status.replaceChildren();
      let r;
      try {
        r = maskBatch(input.value, s);
      } catch (e) {
        out.set(e && e.message ? e.message : String(e), true);
        return;
      }
      out.set(r.output);
      if (r.count === 0) return;
      status.append(h('span.chip', { text: tn('mask.masked', r.count) }));
      if (r.fullyMasked > 0) status.append(h('span.chip.warn', { text: tn('mask.tooShort', r.fullyMasked) }));
    };

    input.addEventListener('input', render);

    const warning = () => h('div.status-panel', { dataset: { tone: 'warn' } },
      h('strong', { text: t('mask.warnTitle') }),
      h('p', { style: { margin: '4px 0 0' }, text: t('mask.warnBody') }));

    const wb = workbench({
      id: 'mask',
      sections: [
        {
          id: 'options', label: t('wb.sec.options'), icon: 'settings',
          body: h('div.stack', {}, warning(),
            wbGroup(null,
              h('div.grid2', {}, field(t('mask.keepStart'), keepStart), field(t('mask.keepEnd'), keepEnd))),
            wbGroup(null, field(t('mask.fill'), fill), fixedField),
            wbGroup(null,
              toggleRow(t('mask.preserveLength'), s, 'preserveLength', render),
              toggleRow(t('mask.keepSeparators'), s, 'keepSeparators', render))),
        },
        {
          id: 'help', label: t('wb.sec.help'), icon: 'book',
          body: h('div.stack', {},
            h('p.wb-note', { text: t('mask.inputHint', { max: MAX_LINES }) }),
            h('p.wb-note', { text: t('mask.note') })),
        },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('ui.copy')),
        h('button.btn', {
          type: 'button', icon: 'download',
          onclick: () => {
            if (!out.textContent) return toast(t('conv.nothingToDownload'), 'err');
            download('mask.txt', out.textContent, 'text/plain;charset=utf-8');
          },
        }, t('conv.download')),
      ],
      bar: status,
      stage: wbPanes(
        wbPane(t('mask.input'), input, h('button.btn.sm.ghost', {
          type: 'button', icon: 'trash',
          onclick: () => { input.value = ''; render(); input.focus(); },
        }, t('conv.clear'))),
        wbPane(t('mask.output'), out)),
    });
    root.append(wb.el);

    render();
  },
};
