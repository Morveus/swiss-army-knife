/* Significativité d'un test A/B, et l'effectif qu'il aurait fallu prévoir.

   Le calcul est dans `lib/abtest.js`. Ce module y ajoute ce qui vaut autant
   que le résultat : ce que le résultat ne dit pas. Les deux avertissements du
   bas ne sont pas décoratifs — une valeur `p` n'est pas une probabilité que la
   variante soit meilleure, et un test regardé tous les jours jusqu'à ce qu'il
   passe ne prouve rien. */

import { h, field, segmented, copy } from '../ui.js';
import { mathWorkbench, note } from '../math-ui.js';
import { wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { parseNum, MAX_INPUT_LENGTH } from '../lib/numparse.js';
import {
  compare, sampleSize, durationDays, CONFIDENCE_LEVELS,
} from '../lib/abtest.js';

const MODES = ['significance', 'planning'];

const pct = (p, digits = 3) => (Number.isFinite(p) ? `${num(Number((p * 100).toPrecision(digits)))} %` : '-');
const pv = (p) => (Number.isFinite(p) ? (p < 0.0001 ? '< 0,0001' : num(Number(p.toPrecision(3)))) : '-');

export default {
  id: 'ab-test',
  mount(root) {
    const { s } = store('tool.ab-test', {
      mode: 'significance',
      va: '10000', ca: '500', vb: '10000', cb: '600',
      confidence: '0.95',
      baseline: '5', mde: '1', power: '80', traffic: '800',
    });
    if (!MODES.includes(s.mode)) s.mode = 'significance';
    if (!CONFIDENCE_LEVELS.includes(Number(s.confidence))) s.confidence = '0.95';
    for (const key of Object.keys(s)) {
      if (key === 'mode' || key === 'confidence') continue;
      s[key] = typeof s[key] === 'string' ? s[key].slice(0, MAX_INPUT_LENGTH) : '';
    }

    let render = () => {};
    const input = (key, placeholder, suffix = '') => {
      const el = h('input', {
        type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off',
        maxlength: String(MAX_INPUT_LENGTH), placeholder, value: s[key],
      });
      el.style.fontVariantNumeric = 'tabular-nums';
      el.style.flex = '1';
      el.style.minWidth = '0';
      el.addEventListener('input', () => { s[key] = el.value; render(); });
      if (!suffix) return el;
      return h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'center', flexWrap: 'nowrap' } },
        el, h('span', { text: suffix, style: { color: 'var(--fg-muted)', fontWeight: '600' } }));
    };

    const bigLine = () => h('div', {
      style: {
        fontSize: 'clamp(24px, 4.5vw, 38px)', fontWeight: '750', letterSpacing: '-.02em',
        fontVariantNumeric: 'tabular-nums',
      },
    });

    /* ---------------------------- Significativité ---------------------------- */
    const sigBig = bigLine();
    const sigChips = h('div.row');
    const sigTable = h('div.scroll-x');
    const sigVerdict = h('p', { style: { margin: '0', fontSize: '14px' } });

    const confSeg = segmented(
      CONFIDENCE_LEVELS.map((c) => ({ value: String(c), label: `${Math.round(c * 100)} %` })),
      s.confidence, (c) => { s.confidence = c; render(); });

    const sigIn = [
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('ab.visitorsA'), input('va', '10000'))),
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('ab.conversionsA'), input('ca', '500'))),
      ),
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('ab.visitorsB'), input('vb', '10000'))),
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('ab.conversionsB'), input('cb', '600'))),
      ),
      h('div.row', { style: { alignItems: 'center', gap: 'var(--sp-3)' } },
        h('span', { text: t('ab.confidence'), style: { fontSize: '13px', color: 'var(--fg-muted)' } }),
        confSeg),
    ];
    const sigOut = [
      h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } },
        sigBig,
        h('button.btn.sm.ghost.icon', {
          type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(sigVerdict.textContent),
        })),
      sigChips, sigVerdict, sigTable,
    ];

    const renderSignificance = () => {
      sigChips.replaceChildren();
      sigTable.replaceChildren();
      const int = (k) => {
        const n = parseNum(s[k]);
        return Number.isInteger(n) ? n : NaN;
      };
      const r = compare({
        a: { visitors: int('va'), conversions: int('ca') },
        b: { visitors: int('vb'), conversions: int('cb') },
        confidence: Number(s.confidence),
      });
      if (!r.ok) {
        sigBig.textContent = '-';
        sigVerdict.textContent = t(`ab.err.${r.reason}`);
        return;
      }
      sigBig.textContent = t('ab.lift', { n: r.relative === null ? '-' : pct(r.relative) });
      sigChips.append(...[
        h(r.significant ? 'span.chip.ok' : 'span.chip.warn', {
          text: t(r.significant ? 'ab.significant' : 'ab.notSignificant'),
        }),
        h('span.chip.accent', { text: t('ab.chip.p', { n: pv(r.pValue) }) }),
        h('span.chip', { text: t('ab.chip.z', { n: num(Number(r.z.toFixed(3))) }) }),
        h('span.chip', {
          text: t('ab.chip.interval', { low: pct(r.interval.low), high: pct(r.interval.high) }),
        }),
        r.observedPower !== null
          ? h('span.chip', { text: t('ab.chip.power', { n: pct(r.observedPower) }) })
          : null,
      ].filter(Boolean));
      sigVerdict.textContent = t(r.significant ? 'ab.verdict.yes' : 'ab.verdict.no', {
        confidence: `${Math.round(Number(s.confidence) * 100)}`,
      });
      sigTable.appendChild(h('table.tbl', {},
        h('thead', {}, h('tr', {},
          h('th', { text: t('ab.col.variant') }),
          h('th', { text: t('ab.col.visitors') }),
          h('th', { text: t('ab.col.conversions') }),
          h('th', { text: t('ab.col.rate') }))),
        h('tbody', {},
          h('tr', {}, h('td', { text: 'A' }), h('td.mono', { text: num(int('va')) }),
            h('td.mono', { text: num(int('ca')) }), h('td.mono', { text: pct(r.rateA, 4) })),
          h('tr', {}, h('td', { text: 'B' }), h('td.mono', { text: num(int('vb')) }),
            h('td.mono', { text: num(int('cb')) }), h('td.mono', { text: pct(r.rateB, 4) })),
          h('tr', {}, h('td', { text: t('ab.col.diff') }), h('td.mono', { text: '-' }),
            h('td.mono', { text: '-' }), h('td.mono', { text: pct(r.diff, 3) })),
        )));
    };

    /* ------------------------------- Planification ------------------------------- */
    const planBig = bigLine();
    const planChips = h('div.row');
    const planNote = h('p', { style: { margin: '0', fontSize: '14px', color: 'var(--fg-muted)' } });

    const planIn = [
      h('p', { style: { margin: '0', fontSize: '12px', color: 'var(--fg-dim)' }, text: t('ab.plan.hint') }),
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '1', minWidth: '130px' } },
          field(t('ab.plan.baseline'), input('baseline', '5', '%'))),
        h('div', { style: { flex: '1', minWidth: '130px' } },
          field(t('ab.plan.mde'), input('mde', '1', '%'), t('ab.plan.mdeHint'))),
      ),
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '1', minWidth: '130px' } },
          field(t('ab.plan.power'), input('power', '80', '%'))),
        h('div', { style: { flex: '1', minWidth: '130px' } },
          field(t('ab.plan.traffic'), input('traffic', '800'), t('ab.plan.trafficHint'))),
      ),
    ];
    const planOut = [planBig, planChips, planNote];

    const renderPlanning = () => {
      planChips.replaceChildren();
      const baseline = parseNum(s.baseline);
      const mde = parseNum(s.mde);
      const power = parseNum(s.power);
      const r = sampleSize({
        baseline: baseline === null ? NaN : baseline / 100,
        mde: mde === null ? NaN : mde / 100,
        power: power === null ? NaN : power / 100,
        confidence: Number(s.confidence),
      });
      if (!r.ok) {
        planBig.textContent = '-';
        planNote.textContent = t(`ab.err.${r.reason}`);
        return;
      }
      planBig.textContent = t('ab.plan.perVariant', { n: num(r.perVariant) });
      const traffic = parseNum(s.traffic);
      const days = durationDays(r.total, traffic ?? NaN);
      planChips.append(...[
        h('span.chip.accent', { text: t('ab.plan.total', { n: num(r.total) }) }),
        h('span.chip', { text: t('ab.plan.relative', { n: pct(r.relativeMde) }) }),
        days !== null ? h('span.chip', { text: t('ab.plan.days', { n: num(days) }) }) : null,
      ].filter(Boolean));
      planNote.textContent = t('ab.plan.note', {
        from: pct(r.baseline, 4), to: pct(r.target, 4),
        power: `${Math.round(r.power * 100)}`,
        confidence: `${Math.round(r.confidence * 100)}`,
      });
    };

    render = () => {
      const mode = MODES.includes(s.mode) ? s.mode : 'significance';
      if (mode === 'significance') renderSignificance(); else renderPlanning();
    };

    /* Ce que le résultat ne dit pas. Aussi important que ce qu'il dit. */
    const caveats = wbGroup(t('ab.caveats.title'),
      h('ul', { style: { margin: '0', paddingInlineStart: '1.1em', fontSize: '13px', lineHeight: '1.7', color: 'var(--fg-muted)' } },
        h('li', { text: t('ab.caveats.pValue') }),
        h('li', { text: t('ab.caveats.peeking') }),
        h('li', { text: t('ab.caveats.multiple') }),
        h('li', { text: t('ab.caveats.practical') }),
      ));

    // Chaque mode est un menu de l'établi, synchronisé avec `s.mode`.
    const initial = s.mode;
    const wb = mathWorkbench('ab-test', {
      calcs: [
        { id: 'significance', label: t('ab.sig.title'), tab: t('ab.tab.significance'), icon: 'activity', inputs: sigIn, result: sigOut },
        { id: 'planning', label: t('ab.plan.title'), tab: t('ab.tab.planning'), icon: 'calendar', inputs: planIn, result: planOut },
      ],
      help: [caveats, note(t('math.privacy'))],
      onSelect: (mode) => { if (MODES.includes(mode) && s.mode !== mode) { s.mode = mode; render(); } },
    });
    wb.select(MODES.includes(initial) ? initial : 'significance');
    root.append(wb.el);

    render();
  },
};
