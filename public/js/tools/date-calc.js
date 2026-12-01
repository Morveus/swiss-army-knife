/* Calculs entre deux dates : durée, arithmétique, jours ouvrés, âge.

   Quatre modes, choisis par le sélecteur du haut. L'outil « dates et
   timestamps » voisin répond à « quelle heure est-il, dans tous les formats ».
   Celui-ci répond à « combien de temps entre les deux », ce qui est une autre
   question et demande d'autres réponses.

   Toute l'arithmétique est dans `lib/datecalc.js`, testée à part. Il ne reste
   ici que la saisie, la mise en mots et l'affichage — construit à
   `createElement` et `textContent`, jamais en assemblant du HTML. */

import { h, field, segmented, copy } from '../ui.js';
import { store } from '../store.js';
import { t, tn, locale } from '../i18n.js';
import { workbench } from '../workbench.js';
import {
  DEFAULT_WEEKEND, DURATION_UNITS, HOLIDAY_SETS, MAX_HOLIDAY_LINES, MAX_INPUT, MAX_UNIT,
  addDuration, age, breakdown, countBusinessDays, dayKey, holidaySet, holidaysFor,
  calendarDays, normalizeWeekend, parseCount, parseDate, parseHolidayList,
} from '../lib/datecalc.js';

const MODES = ['diff', 'add', 'business', 'age'];

/** Les unités dont le libellé s'accorde ; les autres sont des symboles. */
const PLURAL_UNITS = new Set(['years', 'months', 'days']);

const pad = (n) => String(n).padStart(2, '0');

/** Valeur d'un `input[type=datetime-local]` pour une date locale. */
const localValue = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Millisecondes écoulées depuis minuit, à l'horloge murale. */
const timeOfDay = (d) => ((d.getHours() * 60 + d.getMinutes()) * 60 + d.getSeconds()) * 1000 + d.getMilliseconds();

const num = (n) => (Number.isFinite(n) ? n.toLocaleString(locale()) : '-');

/** Une durée mise en mots : les unités nulles de tête sont tues. */
function phrase(parts) {
  const units = [
    ['years', parts.years], ['months', parts.months], ['days', parts.days],
    ['hours', parts.hours], ['minutes', parts.minutes], ['seconds', parts.seconds],
  ].filter(([, v]) => v > 0);
  if (!units.length) return t('dc.zero');
  return units.map(([unit, v]) => (PLURAL_UNITS.has(unit)
    ? tn(`dc.unit.${unit}`, v)
    : t(`dc.unit.${unit}`, { n: num(v) }))).join(' ');
}

/** Une date lisible dans la langue de l'interface. */
const longDate = (d) => d.toLocaleDateString(locale(), { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
const longDateTime = (d) => d.toLocaleString(locale(), { dateStyle: 'full', timeStyle: 'short' });

export default {
  id: 'date-calc',
  mount(root) {
    const now = new Date();
    const today = dayKey(now);
    const { s } = store('tool.date-calc', {
      mode: 'diff',
      from: localValue(new Date(now.getFullYear(), now.getMonth(), now.getDate())),
      to: localValue(now),
      base: localValue(now),
      sign: 'add',
      years: '0', months: '0', weeks: '0', days: '7', hours: '0', minutes: '0', seconds: '0',
      bizFrom: today, bizTo: today,
      includeEnd: true,
      weekend: DEFAULT_WEEKEND.slice(),
      holidaySet: 'fr',
      customHolidays: '',
      birth: '1990-01-01',
      at: today,
    });

    /* Le stockage peut avoir été trafiqué : tout ce qui en sort est ramené
       dans son domaine avant de servir. Les listes fermées d'abord, puis les
       champs texte, tronqués. */
    if (!MODES.includes(s.mode)) s.mode = 'diff';
    if (s.sign !== 'add' && s.sign !== 'sub') s.sign = 'add';
    if (!HOLIDAY_SETS.includes(s.holidaySet)) s.holidaySet = 'fr';
    s.includeEnd = s.includeEnd !== false;
    s.weekend = [...normalizeWeekend(s.weekend)].sort();
    s.customHolidays = typeof s.customHolidays === 'string'
      ? s.customHolidays.slice(0, MAX_HOLIDAY_LINES * (MAX_INPUT + 40))
      : '';
    for (const key of ['from', 'to', 'base', 'bizFrom', 'bizTo', 'birth', 'at', ...DURATION_UNITS]) {
      s[key] = typeof s[key] === 'string' ? s[key].slice(0, MAX_INPUT) : '';
    }

    let render = () => {};

    /* --------------------------- Petits blocs --------------------------- */

    const big = (text) => h('div', {
      text,
      style: {
        fontSize: 'clamp(24px, 5vw, 40px)', fontWeight: '750', letterSpacing: '-.03em',
        lineHeight: '1.15', fontVariantNumeric: 'tabular-nums',
      },
    });

    const label = (text) => h('span', {
      text,
      style: {
        fontSize: '11.5px', letterSpacing: '.06em', textTransform: 'uppercase',
        color: 'var(--fg-dim)', fontWeight: '700',
      },
    });

    /** Une ligne « libellé — valeur — copier ». */
    const row = (name, value) => h('div.row', { style: { gap: 'var(--sp-3)' } },
      h('span', {
        text: name,
        style: { minWidth: '150px', fontSize: '12.5px', color: 'var(--fg-muted)', fontWeight: '600' },
      }),
      h('code', {
        text: value,
        style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '13.5px' },
      }),
      h('button.btn.sm.ghost.icon', {
        type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(value),
      }));

    /** Un champ date persistant, qui redéclenche le rendu à la frappe. */
    const dateInput = (key, type) => {
      const el = h('input', { type, value: s[key] });
      el.addEventListener('input', () => { s[key] = el.value.slice(0, MAX_INPUT); render(); });
      el.addEventListener('change', () => { s[key] = el.value.slice(0, MAX_INPUT); render(); });
      return el;
    };

    /** Le bouton « maintenant » / « aujourd'hui » qui va avec. */
    const nowBtn = (key, el, type) => h('button.btn.sm.ghost', {
      type: 'button', icon: 'clock',
      onclick: () => {
        const d = new Date();
        s[key] = type === 'date' ? dayKey(d) : localValue(d);
        el.value = s[key];
        render();
      },
    }, type === 'date' ? t('dc.today') : t('dc.now'));

    const dateField = (key, labelText, type = 'datetime-local') => {
      const el = dateInput(key, type);
      el.style.flex = '1';
      el.style.minWidth = '0';
      return field(labelText, h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'nowrap' } }, el, nowBtn(key, el, type)));
    };

    const countInput = (key) => {
      const el = h('input', {
        type: 'text', inputmode: 'numeric', spellcheck: 'false', autocomplete: 'off',
        maxlength: String(MAX_INPUT), value: s[key], placeholder: '0',
      });
      el.style.fontVariantNumeric = 'tabular-nums';
      el.addEventListener('input', () => { s[key] = el.value.slice(0, MAX_INPUT); render(); });
      return el;
    };

    /* ------------------------------ Mode 1 ------------------------------ */

    const diffFrom = dateField('from', t('dc.from'));
    const diffTo = dateField('to', t('dc.to'));
    const diffHead = h('div.stack.tight');
    const diffRows = h('div.stack.tight');
    const diffInputs = [diffFrom, diffTo];
    const diffPane = h('div.stack', {},
      h('section.card', {}, h('div.card-body.stack', {}, diffHead)),
      h('section.card', {}, h('div.card-body.stack', {}, label(t('dc.totals')), diffRows)));

    const renderDiff = () => {
      diffHead.replaceChildren();
      diffRows.replaceChildren();
      const a = parseDate(s.from);
      const b = parseDate(s.to);
      if (!a || !b) { diffHead.appendChild(h('div.out.err', { text: t('dc.badDate') })); return; }
      const r = breakdown(a, b);
      diffHead.append(
        big(phrase(r)),
        h('div.row', {},
          h('span.chip.accent', { text: r.negative ? t('dc.reversed') : t('dc.forward') }),
          h('span.chip', { text: tn('dc.calendarDays', Math.abs(r.totals.calendarDays)) })));
      const rows = [
        [t('dc.total.years'), num(r.totals.years)],
        [t('dc.total.months'), num(r.totals.months)],
        [t('dc.total.weeks'), num(r.totals.weeks)],
        [t('dc.total.days'), num(r.totals.days)],
        [t('dc.total.hours'), num(r.totals.hours)],
        [t('dc.total.minutes'), num(r.totals.minutes)],
        [t('dc.total.seconds'), num(r.totals.seconds)],
        [t('dc.total.milliseconds'), num(r.totals.milliseconds)],
      ];
      diffRows.append(...rows.map(([name, value]) => row(name, value)));
      // Les totaux se comptent en temps réellement écoulé : si l'intervalle a
      // traversé un changement d'heure, il ne fait pas un nombre rond
      // d'heures murales, et le dire vaut mieux que le laisser deviner.
      const wall = calendarDays(a, b) * 86400000 + (timeOfDay(b) - timeOfDay(a));
      if (wall !== r.totals.milliseconds) diffRows.appendChild(h('span.hint', { text: t('dc.dstNote') }));
    };

    /* ------------------------------ Mode 2 ------------------------------ */

    const addBase = dateField('base', t('dc.base'));
    const addOut = h('div.stack.tight');
    const addFields = h('div.grid2');
    for (const unit of DURATION_UNITS) {
      const el = countInput(unit);
      el.style.width = '100%';
      addFields.appendChild(field(t(`dc.field.${unit}`), el));
    }
    const signPicker = segmented(
      [{ value: 'add', label: t('dc.plus') }, { value: 'sub', label: t('dc.minus') }],
      s.sign,
      (v) => { s.sign = v; render(); },
    );
    const addInputs = [addBase, signPicker, addFields];
    const addPane = h('section.card', {}, h('div.card-body.stack', {}, addOut));

    const renderAdd = () => {
      addOut.replaceChildren();
      const base = parseDate(s.base);
      if (!base) { addOut.appendChild(h('div.out.err', { text: t('dc.badDate') })); return; }
      const parts = Object.create(null);
      for (const unit of DURATION_UNITS) {
        const v = parseCount(s[unit] || '0', { min: -MAX_UNIT, max: MAX_UNIT });
        if (v === null) { addOut.appendChild(h('div.out.err', { text: t('dc.badCount', { max: num(MAX_UNIT) }) })); return; }
        parts[unit] = v;
      }
      const out = addDuration(base, parts, s.sign === 'sub' ? -1 : 1);
      if (!out) { addOut.appendChild(h('div.out.err', { text: t('dc.outOfRange') })); return; }
      addOut.append(
        big(longDate(out)),
        h('div.row', {},
          h('span.chip.accent', { text: out.toLocaleTimeString(locale()) }),
          h('span.chip', { text: t('dc.fromBase', { date: longDateTime(base) }) })),
        row(t('dc.isoLocal'), localValue(out)),
        row(t('dc.dateOnly'), dayKey(out)));
    };

    /* ------------------------------ Mode 3 ------------------------------ */

    const bizFrom = dateField('bizFrom', t('dc.from'), 'date');
    const bizTo = dateField('bizTo', t('dc.to'), 'date');
    const weekendPicker = h('div.row', { role: 'group' });
    const holidayPicker = segmented(
      HOLIDAY_SETS.map((id) => ({ value: id, label: t(`dc.set.${id}`) })),
      s.holidaySet,
      (v) => { s.holidaySet = v; render(); },
    );
    const custom = h('textarea', {
      rows: '4', spellcheck: 'false', placeholder: t('dc.customPlaceholder'), value: s.customHolidays,
    });
    custom.addEventListener('input', () => {
      s.customHolidays = custom.value.slice(0, MAX_HOLIDAY_LINES * (MAX_INPUT + 40));
      render();
    });
    const includeEnd = h('input', { type: 'checkbox', checked: s.includeEnd });
    includeEnd.addEventListener('change', () => { s.includeEnd = includeEnd.checked; render(); });
    const bizOut = h('div.stack.tight');
    const bizList = h('div.stack.tight');

    // Lundi en tête : c'est l'ordre ISO, et celui de tous les calendriers de
    // bureau. L'index rendu reste celui de `Date#getDay` (0 = dimanche).
    const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
    const renderWeekend = () => {
      weekendPicker.replaceChildren();
      const active = new Set(s.weekend);
      const names = new Intl.DateTimeFormat(locale(), { weekday: 'short' });
      for (const day of WEEK_ORDER) {
        // 2024-01-07 est un dimanche : + day donne le jour voulu.
        const name = names.format(new Date(2024, 0, 7 + day));
        weekendPicker.appendChild(h('button.btn.sm', {
          type: 'button',
          text: name,
          'aria-pressed': String(active.has(day)),
          class: active.has(day) ? null : 'ghost',
          onclick: () => {
            const set = new Set(s.weekend);
            if (set.has(day)) set.delete(day); else set.add(day);
            s.weekend = [...set].sort();
            render();
          },
        }));
      }
    };

    const bizInputs = [
      bizFrom, bizTo,
      h('div.stack.tight', {}, label(t('dc.weekend')), weekendPicker),
      h('label.switch', {}, includeEnd, h('span.track', {}, h('span.thumb')), h('span', { text: t('dc.includeEnd') })),
      h('div.stack.tight', {}, label(t('dc.holidays')), holidayPicker),
      field(t('dc.custom'), custom, t('dc.customHint', { max: String(MAX_HOLIDAY_LINES) })),
    ];
    const bizPane = h('div.stack', {},
      h('section.card', {}, h('div.card-body.stack', {}, bizOut)),
      h('section.card', {}, h('div.card-body.stack', {}, label(t('dc.excluded')), bizList)));

    const renderBiz = () => {
      bizOut.replaceChildren();
      bizList.replaceChildren();
      renderWeekend();
      const a = parseDate(s.bizFrom);
      const b = parseDate(s.bizTo);
      if (!a || !b) { bizOut.appendChild(h('div.out.err', { text: t('dc.badDate') })); return; }

      const parsed = parseHolidayList(s.customHolidays);
      const holidays = holidaySet(s.holidaySet, a, b, parsed.dates);
      const r = countBusinessDays(a, b, { weekend: s.weekend, holidays, includeEnd: s.includeEnd });
      if (!r.ok) { bizOut.appendChild(h('div.out.err', { text: t(`dc.err.${r.reason}`) })); return; }

      bizOut.append(
        big(tn('dc.businessDays', r.business)),
        h('div.row', {},
          h('span.chip.accent', { text: tn('dc.totalDays', r.total) }),
          h('span.chip', { text: tn('dc.weekendDays', r.weekend) }),
          h('span.chip', { text: tn('dc.holidayDays', r.holidays) }),
          r.swapped ? h('span.chip', { text: t('dc.reversed') }) : null,
          h('button.btn.sm.ghost.icon', {
            type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(String(r.business)),
          })));
      if (parsed.rejected.length) {
        bizOut.appendChild(h('span.hint', { text: tn('dc.ignoredLines', parsed.rejected.length) }));
      }
      if (parsed.truncated) bizOut.appendChild(h('span.hint', { text: t('dc.truncated', { max: String(MAX_HOLIDAY_LINES) }) }));

      // Les libellés du jeu embarqué, pour les années réellement traversées.
      const named = new Map();
      if (s.holidaySet !== 'none') {
        for (let y = Math.min(a.getFullYear(), b.getFullYear()); y <= Math.max(a.getFullYear(), b.getFullYear()); y++) {
          for (const holiday of holidaysFor(s.holidaySet, y)) named.set(holiday.date, t(`dc.hol.${holiday.key}`));
        }
      }
      if (!r.holidayDates.length) { bizList.appendChild(h('span.hint', { text: t('dc.noHoliday') })); return; }
      for (const date of r.holidayDates.slice(0, 200)) {
        bizList.appendChild(row(date, named.get(date) || t('dc.hol.custom')));
      }
      if (r.holidayDates.length > 200) {
        bizList.appendChild(h('span.hint', { text: tn('dc.moreHolidays', r.holidayDates.length - 200) }));
      }
    };

    /* ------------------------------ Mode 4 ------------------------------ */

    const birthField = dateField('birth', t('dc.birth'), 'date');
    const atField = dateField('at', t('dc.at'), 'date');
    const ageOut = h('div.stack.tight');
    const ageInputs = [birthField, atField];
    const agePane = h('section.card', {}, h('div.card-body.stack', {}, ageOut));

    const renderAge = () => {
      ageOut.replaceChildren();
      const birth = parseDate(s.birth);
      const at = parseDate(s.at);
      if (!birth || !at) { ageOut.appendChild(h('div.out.err', { text: t('dc.badDate') })); return; }
      const r = age(birth, at);
      if (!r) { ageOut.appendChild(h('div.out.err', { text: t('dc.notBornYet') })); return; }
      ageOut.append(
        big(phrase({ years: r.years, months: r.months, days: r.days, hours: 0, minutes: 0, seconds: 0 })),
        h('div.row', {},
          h('span.chip.accent', { text: tn('dc.ageYears', r.years) }),
          r.isBirthday ? h('span.chip', { text: t('dc.happyBirthday') }) : null),
        row(t('dc.nextBirthday'), longDate(r.nextBirthday)),
        row(t('dc.daysToNext'), num(r.daysToNext)),
        row(t('dc.turning'), num(r.turning)),
        row(t('dc.livedDays'), num(r.totalDays)),
        row(t('dc.livedMonths'), num(r.totalMonths)));
    };

    /* ------------------------------ Assemblage --------------------------- */

    // Chaque mode est un menu : ses saisies à gauche, son résultat à droite.
    const panes = { diff: diffPane, add: addPane, business: bizPane, age: agePane };
    const inputs = { diff: diffInputs, add: addInputs, business: bizInputs, age: ageInputs };
    const icons = { diff: 'diff', add: 'plus', business: 'calendar', age: 'clock' };
    const body = h('div.stack');

    render = () => {
      const renderers = { diff: renderDiff, add: renderAdd, business: renderBiz, age: renderAge };
      renderers[s.mode]();
      if (body.firstChild !== panes[s.mode]) body.replaceChildren(panes[s.mode]);
    };

    const wb = workbench({
      id: 'date-calc',
      railWidth: 330,
      sections: MODES.map((m) => ({ id: m, label: t(`dc.mode.${m}`), icon: icons[m], body: inputs[m] })),
      tab: s.mode,
      onSelect: (m) => { if (MODES.includes(m)) { s.mode = m; render(); } },
      stage: body,
      stageScroll: 'scroll',
    });
    root.append(wb.el);
  },
};
