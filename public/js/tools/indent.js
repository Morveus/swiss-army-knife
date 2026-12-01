import { h, field, output, copy, toast, download, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { process, detect, OPERATIONS, WIDTHS, IndentError } from '../lib/indent.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';

const EOL_CHOICES = ['keep', 'lf', 'crlf', 'cr'];

/** Makes an invisible ending visible in the report. */
const EOL_LABEL = { lf: 'LF', crlf: 'CRLF', cr: 'CR', mixed: null, none: null };

export default {
  id: 'indent',
  mount(root) {
    const { s } = store('tool.indent', {
      input: t('ind.sample'),
      operation: 'tabsToSpaces',
      width: 4,
      target: 2,
      useTabs: false,
      scope: 'lead',
      eol: 'keep',
      trim: false,
      finalNewline: false,
    });
    if (!OPERATIONS.includes(s.operation)) s.operation = 'tabsToSpaces';
    if (!EOL_CHOICES.includes(s.eol)) s.eol = 'keep';

    const out = output(t('ind.empty'));
    const status = h('div.row');
    const report = h('div.row');
    const ta = h('textarea', { class: 'tall', spellcheck: 'false', value: s.input, placeholder: t('ind.placeholder') });

    const chip = (text, cls = '') => h(`span.chip${cls}`, { text });

    const renderReport = (text) => {
      report.replaceChildren();
      if (text === '') return;
      const d = detect(text, { assumeTab: Number(s.width) || 4 });
      const styleKey = d.style === 'none' ? 'ind.styleNone'
        : d.style === 'tabs' ? 'ind.styleTabs'
          : d.style === 'mixed' ? 'ind.styleMixed'
            : 'ind.styleSpaces';
      const styleText = d.style === 'spaces' && d.width
        ? t('ind.styleSpacesWidth', { n: num(d.width) })
        : t(styleKey);
      report.append(
        chip(t('ind.detected', { style: styleText }), d.style === 'mixed' ? '.danger' : '.ok'),
        chip(t('ind.eol', { eol: EOL_LABEL[d.eol] || t(`ind.eol${d.eol === 'mixed' ? 'Mixed' : 'None'}`) })),
        chip(t('ind.lineCount', { n: num(d.lines) })),
      );
      if (d.trailingLines) report.appendChild(chip(t('ind.trailing', { n: num(d.trailingLines) }), '.danger'));
      report.appendChild(chip(d.finalNewline ? t('ind.finalYes') : t('ind.finalNo'), d.finalNewline ? '.ok' : ''));
    };

    const render = () => {
      status.replaceChildren();
      const text = ta.value;
      renderReport(text);
      if (text === '') { out.set(''); return; }
      try {
        const result = process(text, {
          operation: s.operation,
          width: Number(s.width) || 4,
          target: Number(s.target) || 2,
          useTabs: !!s.useTabs,
          scope: s.scope,
          eol: s.eol,
          trim: !!s.trim,
          finalNewline: !!s.finalNewline,
        });
        out.set(result);
        status.append(
          chip(t('ind.done'), '.ok'),
          chip(t('ind.bytes', { n: num(new Blob([result]).size) })),
          chip(result === text ? t('ind.unchanged') : t('ind.changed')),
        );
      } catch (e) {
        out.set(e instanceof IndentError ? e.message : String(e && e.message ? e.message : e), true);
        status.appendChild(chip(t('ind.refused'), '.danger'));
      }
    };

    ta.addEventListener('input', () => { s.input = ta.value; render(); });

    /* ------------------------------ controls ----------------------------- */
    const opRow = h('div.grid2');
    for (const op of OPERATIONS) {
      opRow.appendChild(h('button.btn.sm', {
        type: 'button', text: t(`ind.op.${op}`), dataset: { op },
        class: s.operation === op ? 'primary' : '',
        onclick: () => {
          s.operation = op;
          for (const b of opRow.querySelectorAll('button[data-op]')) b.classList.toggle('primary', b.dataset.op === op);
          syncOptions();
          render();
        },
      }));
    }

    const widthSel = h('select', {},
      ...WIDTHS.map((w) => h('option', { value: String(w), text: t('ind.widthN', { n: String(w) }), selected: Number(s.width) === w })));
    widthSel.addEventListener('change', () => { s.width = Number(widthSel.value); render(); });

    const targetSel = h('select', {},
      ...WIDTHS.map((w) => h('option', { value: String(w), text: t('ind.widthN', { n: String(w) }), selected: Number(s.target) === w })));
    targetSel.addEventListener('change', () => { s.target = Number(targetSel.value); render(); });

    const eolSel = h('select', {},
      ...EOL_CHOICES.map((v) => h('option', { value: v, text: t(`ind.eolOpt.${v}`), selected: s.eol === v })));
    eolSel.addEventListener('change', () => { s.eol = eolSel.value; render(); });

    const widthField = field(t('ind.readWidth'), widthSel, t('ind.readWidthHint'));
    const targetField = field(t('ind.writeWidth'), targetSel);
    const tabsSwitch = toggleRow(t('ind.useTabs'), s, 'useTabs', render);
    const scopeSwitch = h('label.switch', {},
      h('input', {
        type: 'checkbox', checked: s.scope === 'all',
        onchange: (e) => { s.scope = e.target.checked ? 'all' : 'lead'; render(); },
      }),
      h('span.track', {}, h('span.thumb')),
      h('span', { text: t('ind.scopeAll') }));

    /** Only the options an operation actually reads stay visible: a hidden
        control is a control that cannot mislead. */
    const syncOptions = () => {
      const op = s.operation;
      const usesRead = op === 'tabsToSpaces' || op === 'spacesToTabs' || op === 'reindent';
      const usesWrite = op === 'reindent' || op === 'indent' || op === 'outdent';
      const usesTabs = op === 'reindent' || op === 'indent';
      widthField.hidden = !usesRead;
      targetField.hidden = !usesWrite;
      tabsSwitch.hidden = !usesTabs;
      scopeSwitch.hidden = op !== 'tabsToSpaces';
    };
    syncOptions();

    const wb = workbench({
      id: 'indent',
      sections: [
        {
          id: 'options', label: t('wb.sec.options'), icon: 'settings',
          body: h('div.stack', {},
            wbGroup(t('ind.operation'), opRow),
            wbGroup(null, widthField, targetField, tabsSwitch, scopeSwitch)),
        },
        {
          id: 'eol', label: t('ind.eolLabel'), icon: 'menu',
          body: h('div.stack', {},
            field(t('ind.eolLabel'), eolSel),
            toggleRow(t('ind.trim'), s, 'trim', render),
            toggleRow(t('ind.final'), s, 'finalNewline', render)),
        },
        {
          id: 'help', label: t('wb.sec.help'), icon: 'book',
          body: h('div.stack', {}, ...['hintColumns', 'hintScope', 'hintLocal'].map((key) => h('p.wb-note', { text: t(`ind.${key}`) }))),
        },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('ui.copy')),
        h('button.btn', {
          type: 'button', icon: 'download',
          onclick: () => (out.textContent
            ? download('indent.txt', out.textContent, 'text/plain')
            : toast(t('ind.nothingToDownload'), 'err')),
        }, t('ind.download')),
      ],
      bar: [report, status],
      stage: wbPanes(
        wbPane(t('ind.source'), ta, h('button.btn.sm.ghost', {
          type: 'button', icon: 'trash',
          onclick: () => { ta.value = ''; s.input = ''; render(); ta.focus(); },
        }, t('ind.clear'))),
        wbPane(t('ind.result'), out, h('button.btn.sm.ghost', {
          type: 'button', icon: 'refresh', title: t('ind.applyHint'),
          onclick: () => {
            if (!out.textContent) { toast(t('ind.nothingToApply'), 'err'); return; }
            ta.value = out.textContent;
            s.input = ta.value;
            render();
          },
        }, t('ind.apply')))),
    });
    root.append(wb.el);
    render();
  },
};
