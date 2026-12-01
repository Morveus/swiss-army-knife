import { h, field, copy } from '../ui.js';
import { store } from '../store.js';
import { t, locale, lang } from '../i18n.js';
import { workbench } from '../workbench.js';

const pad = (n, w = 2) => String(n).padStart(w, '0');

export function formats(d) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const localIso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
  const start = new Date(d.getFullYear(), 0, 1);
  const dayOfYear = Math.floor((d - start) / 86400000) + 1;
  const thursday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7) + 3);
  const week = 1 + Math.round((thursday - new Date(thursday.getFullYear(), 0, 4)) / 604800000);
  return [
    [t('dt.tsS'), String(Math.floor(d.getTime() / 1000))],
    [t('dt.tsMs'), String(d.getTime())],
    [t('dt.isoUtc'), d.toISOString()],
    [t('dt.isoLocal'), localIso],
    [t('dt.rfc'), d.toUTCString()],
    [t('dt.localFull'), d.toLocaleString(locale(), { dateStyle: 'full', timeStyle: 'medium' })],
    [t('dt.dateOnly'), `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`],
    [t('dt.timeOnly'), `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`],
    [t('dt.isoWeek'), t('dt.isoWeekValue', { y: d.getFullYear(), w: pad(week) })],
    [t('dt.dayOfYear'), String(dayOfYear)],
  ];
}

function relative(d) {
  const diff = d.getTime() - Date.now();
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat(lang(), { numeric: 'auto' });
  const units = [['year', 31536000000], ['month', 2592000000], ['day', 86400000], ['hour', 3600000], ['minute', 60000], ['second', 1000]];
  for (const [unit, ms] of units) if (abs >= ms || unit === 'second') return rtf.format(Math.round(diff / ms), unit);
  return '';
}

export default {
  id: 'datetime',
  mount(root) {
    const { s } = store('tool.datetime', { input: '' });
    const rows = h('div.stack.tight');
    const info = h('div.row');
    const input = h('input', { type: 'text', spellcheck: 'false', value: s.input, placeholder: t('dt.placeholder') });
    const live = h('div.row');

    // "now" and "maintenant" are both accepted whatever the displayed language.
    const parse = (rawValue) => {
      const v = rawValue.trim();
      if (!v || /^(maintenant|now)$/i.test(v)) return new Date();
      if (/^-?\d{1,11}$/.test(v)) return new Date(Number(v) * 1000);     // seconds
      if (/^-?\d{12,}$/.test(v)) return new Date(Number(v));             // milliseconds
      const d = new Date(v);
      return Number.isNaN(d.getTime()) ? null : d;
    };

    const render = () => {
      rows.replaceChildren(); info.replaceChildren();
      const d = parse(input.value);
      if (!d) { rows.appendChild(h('div.out.err', { text: t('dt.notRecognized') })); return; }
      info.append(h('span.chip.accent', { text: relative(d) }),
        h('span.chip', { text: Intl.DateTimeFormat().resolvedOptions().timeZone }),
        h('span.chip', { text: `UTC${-d.getTimezoneOffset() >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(d.getTimezoneOffset()) / 60))}:${pad(Math.abs(d.getTimezoneOffset()) % 60)}` }));
      rows.append(...formats(d).map(([label, value]) => h('div.row', { style: { gap: 'var(--sp-3)' } },
        h('span', { text: label, style: { minWidth: '150px', fontSize: '12.5px', color: 'var(--fg-muted)', fontWeight: '600' } }),
        h('code', { text: value, style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '13.5px' } }),
        h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(value) }))));
    };

    input.addEventListener('input', () => { s.input = input.value; render(); });

    const tick = () => {
      const now = new Date();
      live.replaceChildren(
        h('span.chip', { text: t('dt.now', { time: now.toLocaleTimeString(locale()) }) }),
        h('span.chip', { text: t('dt.epoch', { n: Math.floor(now.getTime() / 1000) }) }),
        h('button.btn.sm.ghost', { type: 'button', icon: 'clock', onclick: () => { input.value = String(Math.floor(Date.now() / 1000)); s.input = input.value; render(); } }, t('dt.useNow')),
      );
    };
    const timer = setInterval(tick, 1000);
    root.addEventListener('sak:unmount', () => clearInterval(timer));

    const wb = workbench({
      id: 'datetime',
      sections: [{ id: 'input', label: t('wb.sec.input'), icon: 'clock', body: [field(t('dt.value'), input), live] }],
      bar: info,
      stage: rows,
      stageScroll: 'scroll',
    });
    root.append(wb.el);
    tick(); render();
  },
};
