/* The defensive counterpart of the stylish-text tool: instead of dressing a
   text up in Unicode, it undresses it.

   Everything shown here is built node by node. The analysed text never goes
   near an HTML sink — not once, not for the highlighted rendering, not for a
   table cell — and a signalled character is never re-inserted as itself: it
   becomes a token bearing its short name, so that a right-to-left override
   cannot turn the tool's own display around.

   The measurement lives in `lib/invisibles.js`; what is left here is the
   interface. */

import { h, copy, toast, output } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import {
  scan, clean, normalize, markLabel, CATEGORIES, FORMS, severityOf, hex, MAX_CHARS,
} from '../lib/invisibles.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';

/* A family maps onto one of the three colours the shell already knows. */
const TONE_CLASS = { danger: 'danger', warn: 'warn', notice: '' };

/* The demonstration text. Written with escapes rather than the characters
   themselves: a source file that carries an invisible right-to-left override
   is the very trick this tool exists to expose, and it would show up in every
   diff of this repository as nothing at all. */
const SAMPLE = 'if (user.isAdmin\u202E) { \u202D// grant\u202C }\n'
  + '\u0440aypal.com\thello\u200Bworld\u00A0!';

export default {
  id: 'invisible-chars',
  mount(root) {
    const { s } = store('tool.invisible-chars', { input: '', form: 'NFC' });
    if (!FORMS.includes(s.form)) s.form = 'NFC';

    const ta = h('textarea', {
      class: 'tall', spellcheck: 'false', placeholder: t('inv.placeholder'), value: s.input,
    });

    const verdict = h('div.verdict');
    const countRow = h('div.row');
    const highlight = output(t('inv.nothingYet'));
    const table = h('div.wb-scroll.is-boxed');
    const mixedBox = h('div');
    const cleanRow = h('div.stack.tight');
    const notice = h('div');

    /* ------------------------------------------------------------ verdict */

    const TONE_FG = {
      clean: 'var(--ok)', notice: 'var(--fg-muted)',
      warn: 'var(--warn)', danger: 'var(--danger)',
    };

    const setVerdict = (report) => {
      const tone = ta.value ? report.tone : 'empty';
      const fg = TONE_FG[report.tone] ?? 'var(--fg-muted)';
      const neutral = tone === 'empty' || report.tone === 'notice';
      Object.assign(verdict.style, {
        color: neutral ? 'var(--fg)' : fg,
        borderColor: neutral ? 'var(--border)' : `color-mix(in srgb, ${fg} 40%, transparent)`,
        background: neutral ? 'var(--surface-2)' : `color-mix(in srgb, ${fg} 10%, transparent)`,
      });
      const title = tone === 'empty' ? t('inv.verdict.empty') : t(`inv.verdict.${report.tone}`);
      const detail = tone === 'empty'
        ? t('inv.verdict.emptyHint')
        : t('inv.verdict.detail', { n: num(report.flagged), c: num(report.scanned) });
      verdict.replaceChildren(
        h('span', { icon: report.tone === 'clean' && tone !== 'empty' ? 'check' : 'eye' }),
        h('div', {}, h('strong', { text: title }), h('p', { text: detail })),
      );
    };

    /* ----------------------------------------------------------- counters */

    const counters = (report) => {
      const present = CATEGORIES.filter((c) => report.counts[c] > 0);
      countRow.replaceChildren(...(present.length
        ? present.map((c) => h('span.chip', {
          class: TONE_CLASS[severityOf(c)],
          text: `${t(`inv.cat.${c}`)} · ${num(report.counts[c])}`,
          title: t(`inv.catHint.${c}`),
        }))
        : [h('span.chip.ok', { text: t('inv.noneFound') })]));
      if (report.mixed.length) {
        countRow.appendChild(h('span.chip.warn', {
          text: `${t('inv.cat.mixed')} · ${num(report.mixed.length)}`,
          title: t('inv.catHint.mixed'),
        }));
      }
    };

    /* -------------------------------------------------- highlighted text */

    /** One token per signalled character, and plain text nodes for the rest.
        `textContent` everywhere: no string of the input is ever parsed. */
    const paint = (report) => {
      highlight.replaceChildren();
      if (!ta.value) return;
      for (const seg of report.segments) {
        if (seg.type === 'text') { highlight.appendChild(document.createTextNode(seg.text)); continue; }
        highlight.appendChild(h('span.chip', {
          class: TONE_CLASS[severityOf(seg.category)],
          text: seg.label,
          title: `U+${hex(seg.cp)} ${seg.name}`,
          style: { margin: '0 1px', verticalAlign: 'baseline' },
        }));
      }
      if (report.markTruncated) {
        highlight.appendChild(h('div', {
          text: t('inv.markTruncated'),
          style: { marginTop: 'var(--sp-2)', color: 'var(--fg-dim)', fontSize: '12px' },
        }));
      }
    };

    /* -------------------------------------------------------------- table */

    const rows = (report) => {
      if (!report.chars.length) {
        table.replaceChildren(h('div.empty', { text: t('inv.tableEmpty') }));
        return;
      }
      const head = h('tr', {}, ...['glyph', 'code', 'name', 'family', 'script', 'count']
        .map((k) => h('th', { text: t(`inv.col.${k}`) })));
      const body = report.chars.map((c) => h('tr', {},
        h('td', {}, h('span.chip', {
          class: TONE_CLASS[severityOf(c.category)],
          text: markLabel(c.cp, c.category),
          title: c.name,
        }), c.ascii ? h('span', { text: ` → ${c.ascii}`, style: { color: 'var(--fg-dim)' } }) : null),
        h('td.mono', { text: `U+${hex(c.cp)}` }),
        h('td', { text: c.name }),
        h('td', { text: t(`inv.cat.${c.category}`) }),
        h('td', { text: c.script ?? '-' }),
        h('td', { text: num(c.count) })));
      table.replaceChildren(h('table.tbl', {}, h('thead', {}, head), h('tbody', {}, ...body)));
    };

    /* ------------------------------------------------------ mixed scripts */

    const mixed = (report) => {
      if (!report.mixed.length) {
        mixedBox.replaceChildren(h('div.empty', { text: t('inv.mixedNone') }));
        return;
      }
      mixedBox.replaceChildren(h('div.stack.tight', {}, ...report.mixed.map((w) => h('div.row', {},
        h('span.chip.warn', { text: w.word }),
        h('span', {
          text: w.scripts.join(' + '),
          style: { fontSize: '12px', color: 'var(--fg-muted)' },
        })))));
    };

    /* ----------------------------------------------------------- cleaning */

    const apply = (text, message) => {
      if (text === ta.value) { toast(t('inv.nothingChanged')); return; }
      ta.value = text;
      s.input = text;
      render();
      toast(message);
    };

    const cleanButtons = (report) => {
      const present = CATEGORIES.filter((c) => report.counts[c] > 0);
      cleanRow.replaceChildren(
        h('button.btn.sm', {
          type: 'button', disabled: !present.length,
          onclick: () => apply(clean(ta.value, present), t('inv.cleanedAll')),
        }, h('span', { icon: 'trash' }), t('inv.cleanAll')),
        ...present.map((c) => h('button.btn.sm.ghost', {
          type: 'button', title: t('inv.catHint.' + c),
          onclick: () => apply(clean(ta.value, [c]), t('inv.cleanedOne', { cat: t(`inv.cat.${c}`) })),
        }, `${t(`inv.cat.${c}`)} (${num(report.counts[c])})`)),
      );
    };

    /* ------------------------------------------------------------- render */

    const render = () => {
      const report = scan(ta.value);
      setVerdict(report);
      counters(report);
      paint(report);
      rows(report);
      mixed(report);
      cleanButtons(report);
      notice.replaceChildren(...(report.truncated
        ? [h('span.chip.warn', { text: t('inv.truncated', { n: num(MAX_CHARS) }) })]
        : []));
    };

    ta.addEventListener('input', () => { s.input = ta.value; render(); });

    /* -------------------------------------------------------- normalising */

    const formSelect = h('select', { onchange: () => { s.form = formSelect.value; } },
      ...FORMS.map((f) => h('option', { value: f, selected: f === s.form, text: f })));

    const normButton = h('button.btn.sm', {
      type: 'button',
      onclick: () => {
        try {
          apply(normalize(ta.value, formSelect.value), t('inv.normalised', { form: formSelect.value }));
        } catch {
          toast(t('inv.normFailed'), 'err');
        }
      },
    }, h('span', { icon: 'refresh' }), t('inv.normalise'));

    /* ---------------------------------------------------------------- DOM */

    const panes = wbPanes(
      wbPane(t('inv.text'), ta),
      wbPane(t('inv.highlightTitle'), highlight),
      wbPane(t('inv.tableTitle'), table));
    panes.classList.add('is-grid');

    const wb = workbench({
      id: 'invisible-chars',
      sections: [
        { id: 'details', label: t('wb.sec.details'), icon: 'eye', body: h('div.stack', {}, verdict, h('p.wb-note', { text: t('inv.highlightHint') })) },
        {
          id: 'clean', label: t('inv.cleanTitle'), icon: 'wand',
          body: h('div.stack', {},
            wbGroup(null, h('p.wb-note', { text: t('inv.cleanHint') }), cleanRow),
            wbGroup(null, h('div.row', {}, formSelect, normButton), h('p.wb-note', { text: t('inv.normHint') }))),
        },
        { id: 'mixed', label: t('inv.mixedShort'), icon: 'globe', body: h('div.stack', {}, h('p.wb-note', { text: t('inv.mixedHint') }), mixedBox) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.wb-note', { text: t('inv.textHint') }) },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'copy', onclick: () => copy(ta.value) }, t('inv.copyText')),
        h('button.btn', {
          type: 'button', onclick: () => { ta.value = SAMPLE; s.input = SAMPLE; render(); },
        }, t('inv.loadSample')),
      ],
      bar: [notice, countRow],
      stage: panes,
    });
    root.append(wb.el);
    render();
  },
};
