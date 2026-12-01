/* Durées ISO 8601, dans les deux sens.
   Toute la logique vit dans js/lib/duration.js ; ce module ne fait que la
   relier au DOM — par `h()`, donc rien n'est jamais interprété comme du HTML. */

import { h, field, output, copy, toast } from '../ui.js';
import { store } from '../store.js';
import { t, tn, num, locale } from '../i18n.js';
import {
  parseDuration, formatIso, fromSeconds, convert, humanize, normalize,
  UNITS, LETTER, MAX_INPUT, MAX_SECONDS,
} from '../lib/duration.js';
import { workbench, wbGroup } from '../workbench.js';

const MODES = ['read', 'build', 'seconds'];
const ROWS = ['seconds', 'minutes', 'hours', 'days', 'weeks'];
const EXAMPLES = ['P1Y2M3DT4H5M6S', 'PT30M', 'P3W', 'P1DT12H', 'PT0.5S', '-PT15M'];

/** Un nombre lisible : entier tel quel, décimal borné à six chiffres. */
const nice = (v) => (Number.isInteger(v)
  ? num(v)
  : v.toLocaleString(locale(), { maximumFractionDigits: 6 }));

/** « 1 an, 2 mois et 3 jours » — la conjonction suit la langue de l'interface. */
function sentence(items) {
  if (!items.length) return t('dur.zeroPlain');
  const words = items.map((x) => tn(`dur.unit.${x.unit}`, x.value));
  try {
    return new Intl.ListFormat(locale(), { style: 'long', type: 'conjunction' }).format(words);
  } catch {
    return words.join(', ');
  }
}

export default {
  id: 'duration',
  mount(root) {
    const { s } = store('tool.duration', {
      mode: 'read',
      iso: 'P1Y2M3DT4H5M6S',
      tolerant: false,
      negative: false,
      seconds: '93784',
      secondsWeeks: false,
      build: { years: '1', months: '2', weeks: '', days: '3', hours: '4', minutes: '5', seconds: '6' },
    });
    if (!MODES.includes(s.mode)) s.mode = 'read';
    if (!s.build || typeof s.build !== 'object') s.build = {};

    const outIso = output(t('dur.outEmpty'));
    const outPlain = output(t('dur.outEmpty'));
    const note = h('p.note');
    const breakdown = h('div.stack.tight');
    const conversions = h('div.stack.tight');
    const convNote = h('p.note');

    /* ------------------------------- Entrées ------------------------------ */

    const isoInput = h('input', {
      type: 'text', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'characters',
      maxlength: String(MAX_INPUT), placeholder: t('dur.placeholderIso'),
      value: typeof s.iso === 'string' ? s.iso : '',
    });
    isoInput.style.fontFamily = 'var(--font-mono)';

    const tolInput = h('input', { type: 'checkbox', checked: !!s.tolerant });
    const tolField = h('label.switch', {}, tolInput,
      h('span.track', {}, h('span.thumb')),
      h('span', { text: t('dur.tolerant') }));

    const readField = field(t('dur.iso'), isoInput, t('dur.isoHint'));

    const buildInputs = new Map();
    for (const u of UNITS) {
      const stored = s.build?.[u];
      buildInputs.set(u, h('input', {
        type: 'number', min: '0', step: 'any', inputmode: 'decimal', autocomplete: 'off',
        placeholder: '0', value: typeof stored === 'string' || typeof stored === 'number' ? String(stored) : '',
      }));
    }
    const negInput = h('input', { type: 'checkbox', checked: !!s.negative });
    const negField = h('label.switch', {}, negInput,
      h('span.track', {}, h('span.thumb')),
      h('span', { text: t('dur.negative') }));

    const buildBox = h('div.stack.tight', {},
      h('div.grid2', {}, ...UNITS.map((u) => field(t(`dur.field.${u}`), buildInputs.get(u)))),
      negField,
    );

    const secInput = h('input', {
      type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off',
      maxlength: '24', placeholder: t('dur.placeholderSeconds'),
      value: typeof s.seconds === 'string' ? s.seconds : '',
    });
    const secWeeksInput = h('input', { type: 'checkbox', checked: !!s.secondsWeeks });
    const secWeeksField = h('label.switch', {}, secWeeksInput,
      h('span.track', {}, h('span.thumb')),
      h('span', { text: t('dur.useWeeks') }));
    const secBox = h('div.stack.tight', {},
      field(t('dur.seconds'), secInput, t('dur.secondsHint')),
      secWeeksField,
    );

    /* ------------------------------ Affichage ----------------------------- */

    /** Le refus, dit en toutes lettres : la raison, jamais un code brut. */
    const why = (r) => t(`dur.bad.${r.reason}`, {
      char: r.char ?? '',
      unit: r.unit ? t(`dur.field.${r.unit}`) : '',
      value: r.value ?? '',
      max: num(r.max ?? 0),
    });

    const clearOut = (message) => {
      outIso.set(message ?? '', !!message);
      outPlain.set('', false);
      note.textContent = '';
      breakdown.replaceChildren();
      conversions.replaceChildren();
      convNote.textContent = '';
    };

    /** Une ligne « terme = valeur », alignée comme dans les outils voisins. */
    const row = (label, value, hint) => h('div.row', {
      style: { gap: 'var(--sp-3)', flexWrap: 'nowrap', alignItems: 'baseline' },
    },
      h('code', { text: label, style: { minWidth: '64px', fontSize: '14px' } }),
      h('span', { text: '=', style: { color: 'var(--fg-dim)' } }),
      h('span', { text: value, style: { fontVariantNumeric: 'tabular-nums' } }),
      hint ? h('span', { text: hint, style: { fontSize: '12px', color: 'var(--fg-dim)' } }) : null,
    );

    const renderBreakdown = (parts) => {
      const items = humanize(parts);
      if (!items.length) { breakdown.replaceChildren(h('p.note', { text: t('dur.zeroPlain') })); return; }
      breakdown.replaceChildren(h('div.stack.tight', {}, ...items.map((x) => row(
        `${nice(x.value)}${LETTER[x.unit]}`,
        tn(`dur.unit.${x.unit}`, x.value),
        x.unit === 'years' || x.unit === 'months' ? t('dur.calendarTag') : '',
      ))));
    };

    const renderConversions = (parts) => {
      const c = convert(parts);
      conversions.replaceChildren(h('div.stack.tight', {}, ...ROWS.map((u) => row(
        t(`dur.field.${u}`),
        nice(c.exact[u]),
        c.calendar ? t('dur.approxOf', { n: nice(c.approx[u]) }) : '',
      ))));
      convNote.textContent = c.calendar ? t('dur.calendarWarn') : t('dur.exactNote');
    };

    /** Le rendu commun : une durée, son écriture, sa lecture et ses conversions. */
    const show = (parts, sign, extra) => {
      const p = normalize(parts);
      const iso = formatIso(p, { sign });
      outIso.set(iso, false);
      const plain = sentence(humanize(p));
      outPlain.set(sign < 0 ? t('dur.negativePlain', { text: plain }) : plain, false);
      note.textContent = [extra, sign < 0 ? t('dur.negativeNote') : ''].filter(Boolean).join(' ');
      renderBreakdown(p);
      renderConversions(p);
    };

    const render = () => {
      if (s.mode === 'read') {
        const raw = isoInput.value.trim();
        if (!raw) return clearOut('');
        const r = parseDuration(raw, { tolerant: tolInput.checked });
        if (!r.ok) return clearOut(why(r));
        const warnings = r.tolerated.map((k) => t(`dur.tolerated.${k}`)).join(' ');
        return show(r.parts, r.sign, warnings);
      }

      if (s.mode === 'build') {
        const parts = {};
        for (const u of UNITS) {
          const raw = buildInputs.get(u).value.trim().replace(',', '.');
          if (raw === '') { parts[u] = 0; continue; }
          const v = Number(raw);
          if (!Number.isFinite(v)) return clearOut(t('dur.bad.notNumber'));
          if (v < 0) return clearOut(t('dur.bad.negativeField'));
          parts[u] = v;
        }
        return show(parts, negInput.checked ? -1 : 1, '');
      }

      const raw = secInput.value.trim();
      if (!raw) return clearOut('');
      const r = fromSeconds(raw, { weeks: secWeeksInput.checked });
      if (!r.ok) return clearOut(why(r));
      return show(r.parts, r.sign, t('dur.fromSecondsNote'));
    };

    isoInput.addEventListener('input', () => { s.iso = isoInput.value; render(); });
    tolInput.addEventListener('change', () => { s.tolerant = tolInput.checked; render(); });
    negInput.addEventListener('change', () => { s.negative = negInput.checked; render(); });
    secInput.addEventListener('input', () => { s.seconds = secInput.value; render(); });
    secWeeksInput.addEventListener('change', () => { s.secondsWeeks = secWeeksInput.checked; render(); });
    for (const [u, input] of buildInputs) {
      input.addEventListener('input', () => {
        s.build = { ...s.build, [u]: input.value };
        render();
      });
    }

    /** Fait passer l'écriture obtenue dans le sens lecture : l'aller-retour se voit. */
    const backToRead = () => {
      if (outIso.classList.contains('err') || !outIso.textContent) return toast(t('dur.nothingToSwap'), 'err');
      isoInput.value = outIso.textContent;
      s.iso = isoInput.value;
      wb.select('read');
      return undefined;
    };

    const actions = [
      h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(outIso.textContent) }, t('dur.copyIso')),
      h('button.btn.sm.ghost', { type: 'button', icon: 'copy', onclick: () => copy(outPlain.textContent) }, t('dur.copyPlain')),
      h('button.btn.sm.ghost', { type: 'button', icon: 'refresh', onclick: backToRead }, t('dur.swap')),
    ];

    const examples = h('div.row', {}, ...EXAMPLES.map((ex) => h('button.btn.sm.ghost', {
      type: 'button',
      onclick: () => {
        isoInput.value = ex;
        s.iso = ex;
        if (wb.current === 'read') render(); else wb.select('read');
      },
    }, ex)));

    // Les trois sens de lecture sont trois menus : la saisie à gauche, la
    // durée obtenue (écriture, lecture, décomposition, conversions) à droite.
    const wb = workbench({
      id: 'duration',
      sections: [
        {
          id: 'read', label: t('dur.mode.read'), icon: 'search',
          body: [readField, tolField, wbGroup(t('dur.examples'), examples, h('p', { text: t('dur.examplesNote') }))],
        },
        { id: 'build', label: t('dur.mode.build'), icon: 'plus', body: buildBox },
        { id: 'seconds', label: t('dur.mode.seconds'), icon: 'timer', body: secBox },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p', { text: t('dur.note', { max: num(MAX_SECONDS) }) }) },
      ],
      tab: s.mode,
      onSelect: (m) => { if (MODES.includes(m)) { s.mode = m; render(); } },
      actions,
      stage: h('div.stack', {},
        h('div.grid2', {},
          field(t('dur.outIso'), outIso),
          field(t('dur.outPlain'), outPlain)),
        note,
        h('section.card', {},
          h('header.card-head', { text: t('dur.breakdown') }),
          h('div.card-body', {}, breakdown, h('p.note', { text: t('dur.breakdownNote') }))),
        h('section.card', {},
          h('header.card-head', { text: t('dur.conversions') }),
          h('div.card-body', {}, conversions, convNote))),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    render();
  },
};
