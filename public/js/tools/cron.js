import { h, field, copy } from '../ui.js';
import { store } from '../store.js';
import { parseCron, nextRuns, describe } from '../lib/cron.js';
import { t, locale } from '../i18n.js';
import { workbench } from '../workbench.js';

const PRESETS = [
  ['*/5 * * * *', 'cron.preset.5min'], ['0 * * * *', 'cron.preset.hourly'],
  ['0 3 * * *', 'cron.preset.daily3'], ['0 9 * * 1-5', 'cron.preset.weekdays9'],
  ['0 0 1 * *', 'cron.preset.monthly'], ['*/15 8-18 * * 1-5', 'cron.preset.office'],
];

const CHIPS = ['cron.chipMinute', 'cron.chipHour', 'cron.chipDay', 'cron.chipMonth', 'cron.chipDow'];

export default {
  id: 'cron',
  mount(root) {
    const { s } = store('tool.cron', { input: '*/15 8-18 * * 1-5' });
    const input = h('input', { type: 'text', spellcheck: 'false', value: s.input, placeholder: t('cron.placeholder') });
    input.style.fontFamily = 'var(--font-mono)';
    const status = h('div');
    const runs = h('div');
    const legend = h('div.row');

    const render = () => {
      status.replaceChildren(); runs.replaceChildren(); legend.replaceChildren();
      if (!input.value.trim()) return;
      let cron;
      try { cron = parseCron(input.value); }
      catch (e) { status.appendChild(h('div.out.err', { text: e.message })); return; }

      status.appendChild(h('div.out', { text: describe(cron) }));
      legend.append(...cron.fields.map((f, i) => h('span.chip', { text: `${t(CHIPS[i])} : ${f}` })));

      const list = nextRuns(cron, new Date(), 8);
      runs.appendChild(h('div.scroll-x', {}, h('table.tbl', {},
        h('thead', {}, h('tr', {}, h('th', { text: '#' }), h('th', { text: t('cron.colNext') }), h('th', { text: t('cron.colIn') }))),
        h('tbody', {}, ...list.map((d, i) => {
          const delta = d - Date.now();
          const mins = Math.round(delta / 60000);
          const human = mins < 60 ? t('cron.inMin', { n: mins })
            : mins < 1440 ? t('cron.inHour', { n: Math.round(mins / 60) })
              : t('cron.inDay', { n: Math.round(mins / 1440) });
          return h('tr', {}, h('td', { text: String(i + 1) }),
            h('td.mono', { text: d.toLocaleString(locale(), { dateStyle: 'full', timeStyle: 'short' }) }),
            h('td', { text: human }));
        })))));
      if (!list.length) runs.appendChild(h('div.empty', { text: t('cron.noRuns') }));
    };
    input.addEventListener('input', () => { s.input = input.value; render(); });

    const wb = workbench({
      id: 'cron',
      sections: [{
        id: 'input', label: t('wb.sec.input'), icon: 'clock',
        body: [
          field(t('cron.expression'), input, t('cron.exprHint')),
          h('div.row', {}, ...PRESETS.map(([expr, key]) =>
            h('button.btn.sm.ghost', { type: 'button', title: expr, text: t(key), onclick: () => { input.value = expr; s.input = expr; render(); } }))),
        ],
      }],
      actions: h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(input.value) }, t('cron.copyExpr')),
      bar: legend,
      stage: h('div.stack', {}, status, runs),
      stageScroll: 'scroll',
    });
    root.append(wb.el);
    render();
  },
};
