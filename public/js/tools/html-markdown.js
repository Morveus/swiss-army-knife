import { h, field, output, copy, toast, download, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';
import { convert, BULLETS, MarkdownError } from '../lib/html-markdown.js';

/* The pasted markup never reaches the page as markup. It is read by
   `lib/html-markdown.js`, which parses it into a plain tree without a DOM,
   and what comes back is one Markdown string written through `textContent`.
   Nothing here loads a resource named by the source, and nothing here
   executes it. */

/** The counters worth showing, in the order they read best. Zero is not
    interesting: a chip appears only once it has something to say. */
const COUNTS = ['headings', 'lists', 'tables', 'code', 'quotes', 'links', 'images'];
const CLEANED = ['dropped', 'unwrapped', 'attributes'];

export default {
  id: 'html-markdown',
  mount(root) {
    const { s } = store('tool.html-markdown', { input: '', keepHtml: false, bullet: '-' });
    if (!BULLETS.includes(s.bullet)) s.bullet = '-';

    const out = output(t('h2m.empty'));
    const status = h('div.row');
    const ta = h('textarea', {
      class: 'tall', spellcheck: 'false', value: s.input, placeholder: t('h2m.placeholder'),
    });

    const render = () => {
      status.replaceChildren();
      if (!ta.value.trim()) { out.set(''); return; }
      try {
        const { markdown, report } = convert(ta.value, { keepHtml: s.keepHtml, bullet: s.bullet });
        out.set(markdown);
        if (!markdown) { status.appendChild(h('span.chip', { text: t('h2m.nothing') })); return; }

        status.appendChild(h('span.chip.ok', { text: t('h2m.converted') }));
        for (const key of COUNTS) {
          if (report[key]) status.appendChild(h('span.chip', { text: t(`h2m.n.${key}`, { n: num(report[key]) }) }));
        }
        const cleaned = CLEANED.reduce((sum, key) => sum + report[key], 0);
        if (cleaned) status.appendChild(h('span.chip', { text: t('h2m.n.cleaned', { n: num(cleaned) }) }));
        if (report.refused) status.appendChild(h('span.chip.danger', { text: t('h2m.n.refused', { n: num(report.refused) }) }));
        if (report.kept) status.appendChild(h('span.chip', { text: t('h2m.n.kept', { n: num(report.kept) }) }));
        if (report.flattened) status.appendChild(h('span.chip', { text: t('h2m.n.flattened', { n: num(report.flattened) }) }));
        status.appendChild(h('span.chip', { text: t('h2m.bytes', { n: num(new Blob([markdown]).size) }) }));
      } catch (e) {
        out.set(e && e.message ? e.message : String(e), true);
        status.appendChild(h('span.chip.danger', {
          text: e instanceof MarkdownError ? t('h2m.refusedDoc') : t('h2m.unreadable'),
        }));
      }
    };

    ta.addEventListener('input', () => { s.input = ta.value; render(); });

    const bulletSel = h('select', {},
      ...BULLETS.map((b) => h('option', { value: b, text: t('h2m.bulletOption', { c: b }), selected: s.bullet === b })));
    bulletSel.addEventListener('change', () => { s.bullet = bulletSel.value; render(); });

    const wb = workbench({
      id: 'html-markdown',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {},
          field(t('h2m.bullet'), bulletSel),
          toggleRow(t('h2m.keepHtml'), s, 'keepHtml', render)) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: () => ['safety', 'cleaning', 'keepHint'].map((key) => h('p', { text: t(`h2m.${key}`) })) },
      ],
      bar: status,
      stage: wbPanes(
        wbPane(t('h2m.source'), ta, h('button.btn.sm.ghost', {
          type: 'button',
          icon: 'trash',
          onclick: () => { ta.value = ''; s.input = ''; render(); ta.focus(); },
        }, t('h2m.clear'))),
        wbPane(t('h2m.result'), out, [
          h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('ui.copy')),
          h('button.btn.sm.ghost', {
            type: 'button',
            icon: 'download',
            onclick: () => (out.textContent
              ? download('document.md', out.textContent, 'text/markdown')
              : toast(t('h2m.nothingToDownload'), 'err')),
          }, t('h2m.download')),
        ])),
    });
    root.append(wb.el);
    render();
  },
};
