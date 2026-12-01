/* Parses a 5-field cron expression (minute hour day month day-of-week) and
   computes the next runs, in local time.

   Error messages and the description are translated at call time: describing
   the same expression in English and then in French needs no recomputation. */

import { t, tn, raw } from '../i18n.js';

const NAMES = {
  month: { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 },
  dow: { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 },
};

const ALIASES = {
  '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@hourly': '0 * * * *',
};

// `key` addresses the i18n catalogue; the rest is purely numeric.
const FIELDS = [
  { key: 'minute', min: 0, max: 59 },
  { key: 'hour', min: 0, max: 23 },
  { key: 'dom', min: 1, max: 31 },
  { key: 'month', min: 1, max: 12, names: 'month' },
  { key: 'dow', min: 0, max: 6, names: 'dow' },
];

const fieldName = (spec) => t(`cronlib.field.${spec.key}`);

function parseField(text, spec) {
  const out = new Set();
  const field = fieldName(spec);
  for (const part of text.split(',')) {
    if (!part) throw new Error(t('cronlib.emptyItem', { field }));
    const [rangePart, stepPart] = part.split('/');
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step < 1) throw new Error(t('cronlib.badStep', { field, step: stepPart }));

    let lo, hi;
    if (rangePart === '*') { lo = spec.min; hi = spec.max; }
    else {
      const bounds = rangePart.split('-');
      if (bounds.length > 2) throw new Error(t('cronlib.badRange', { field, range: rangePart }));
      const val = (token) => {
        const key = token.toLowerCase();
        const named = spec.names ? NAMES[spec.names][key] : undefined;
        const n = named !== undefined ? named : Number(token);
        if (!Number.isInteger(n)) throw new Error(t('cronlib.badValue', { field, value: token }));
        const v = (spec.names === 'dow' && n === 7) ? 0 : n;   // Sunday accepted as 0 and as 7
        if (v < spec.min || v > spec.max) {
          throw new Error(t('cronlib.outOfRange', { field, value: token, min: spec.min, max: spec.max }));
        }
        return v;
      };
      lo = val(bounds[0]);
      hi = bounds.length === 2 ? val(bounds[1]) : (stepPart !== undefined ? spec.max : lo);
    }
    if (lo > hi) throw new Error(t('cronlib.decreasing', { field }));
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

export function parseCron(expression) {
  const rawText = expression.trim().toLowerCase();
  const text = ALIASES[rawText] ?? rawText;
  const parts = text.split(/\s+/);
  if (parts.length !== 5) throw new Error(tn('cronlib.fieldCount', parts.length));
  const sets = FIELDS.map((f, i) => parseField(parts[i], f));
  return {
    minute: sets[0], hour: sets[1], dom: sets[2], month: sets[3], dow: sets[4],
    domRestricted: parts[2] !== '*', dowRestricted: parts[4] !== '*', fields: parts,
  };
}

/** Next runs. Cron ORs day-of-month with day-of-week as soon as both are restricted. */
export function nextRuns(cron, from = new Date(), count = 5) {
  const out = [];
  const d = new Date(from.getTime());
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const dayMatches = () => (cron.domRestricted && cron.dowRestricted
    ? (cron.dom.has(d.getDate()) || cron.dow.has(d.getDay()))
    : (cron.dom.has(d.getDate()) && cron.dow.has(d.getDay())));

  // We skip by month, then day, then hour instead of stepping minute by
  // minute: a yearly expression stays instantaneous.
  let guard = 0;
  while (out.length < count && guard++ < 200000) {
    if (!cron.month.has(d.getMonth() + 1)) {
      d.setMonth(d.getMonth() + 1, 1); d.setHours(0, 0, 0, 0);
      if (d.getFullYear() > from.getFullYear() + 20) break;
      continue;
    }
    if (!dayMatches()) { d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); continue; }
    if (!cron.hour.has(d.getHours())) { d.setHours(d.getHours() + 1, 0, 0, 0); continue; }
    if (!cron.minute.has(d.getMinutes())) { d.setMinutes(d.getMinutes() + 1, 0, 0); continue; }
    out.push(new Date(d.getTime()));
    d.setMinutes(d.getMinutes() + 1, 0, 0);
  }
  return out;
}

const list = (values, fmt) => {
  const arr = [...values].sort((a, b) => a - b).map(fmt);
  if (arr.length === 1) return arr[0];
  return `${arr.slice(0, -1).join(', ')} ${t('cronlib.and')} ${arr.at(-1)}`;
};

/** Natural-language description, deliberately plain: it describes, it does not paraphrase everything. */
export function describe(cron) {
  const { fields } = cron;
  const dowNames = raw('cronlib.dowNames');
  const monthNames = raw('cronlib.monthNames');
  const sorted = (set) => [...set].sort((a, b) => a - b);

  const everyMinute = fields[0] === '*';
  const time = everyMinute
    ? (fields[1] === '*'
      ? t('cronlib.everyMinute')
      : t('cronlib.everyMinuteOf', { hours: list(cron.hour, (hh) => t('cronlib.hour', { h: hh })) }))
    : (fields[1] === '*'
      ? t('cronlib.atMinuteOfHour', { minutes: list(cron.minute, String) })
      : t('cronlib.atTimes', {
        times: sorted(cron.hour)
          .map((hh) => sorted(cron.minute).map((mm) => t('cronlib.time', { h: hh, m: String(mm).padStart(2, '0') })).join(', '))
          .join(', '),
      }));

  const days = [];
  if (cron.domRestricted) days.push(t('cronlib.domList', { list: list(cron.dom, String) }));
  if (cron.dowRestricted) days.push(t('cronlib.dowList', { list: list(cron.dow, (d) => dowNames[d]) }));
  const dayPart = days.length
    ? days.join(cron.domRestricted && cron.dowRestricted ? t('cronlib.or') : '')
    : t('cronlib.everyDay');
  const monthPart = fields[3] === '*' ? '' : t('cronlib.inMonths', { list: list(cron.month, (m) => monthNames[m - 1]) });
  return `${time.charAt(0).toUpperCase()}${time.slice(1)}, ${dayPart}${monthPart}.`;
}
