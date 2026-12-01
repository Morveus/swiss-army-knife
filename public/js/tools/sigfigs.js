/* Chiffres significatifs, notations et propagation d'incertitude.

   Deux cartes : l'arrondi et les notations d'un côté, la propagation de
   l'autre — qui est la vraie raison de l'outil. Le calcul est dans
   `lib/sigfigs.js`. */

import { h, field, segmented, copy } from '../ui.js';
import { mathWorkbench, note } from '../math-ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { parseNum, MAX_INPUT_LENGTH } from '../lib/numparse.js';
import {
  significantDigits, roundSig, scientific, engineering,
  propagate, OPERATIONS, MAX_SIGFIGS,
} from '../lib/sigfigs.js';

const MODES = ['round', 'uncertainty'];

const show = (n) => (Number.isFinite(n) ? num(n) : '-');

export default {
  id: 'sigfigs',
  mount(root) {
    const { s } = store('tool.sigfigs', {
      mode: 'round',
      value: '12345.6789', digits: '3',
      a: '12.3', ua: '0.2', b: '4.50', ub: '0.05', operation: 'mul',
    });
    if (!MODES.includes(s.mode)) s.mode = 'round';
    if (!OPERATIONS.includes(s.operation)) s.operation = 'mul';
    for (const key of Object.keys(s)) {
      if (key === 'mode' || key === 'operation') continue;
      s[key] = typeof s[key] === 'string' ? s[key].slice(0, MAX_INPUT_LENGTH) : '';
    }

    let render = () => {};
    const input = (key, placeholder) => {
      const el = h('input', {
        type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off',
        maxlength: String(MAX_INPUT_LENGTH), placeholder, value: s[key],
      });
      el.style.fontVariantNumeric = 'tabular-nums';
      el.addEventListener('input', () => { s[key] = el.value; render(); });
      return el;
    };

    /* ------------------------------- Arrondi ------------------------------- */
    const roundBig = h('div', {
      style: {
        fontSize: 'clamp(26px, 5vw, 42px)', fontWeight: '750', letterSpacing: '-.03em',
        fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere',
      },
    });
    const roundChips = h('div.row');
    const roundTable = h('div.scroll-x');

    const roundIn = [
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '2', minWidth: '160px' } }, field(t('sig.value'), input('value', '12345.6789'))),
        h('div', { style: { flex: '1', minWidth: '110px' } },
          field(t('sig.digits'), input('digits', '3'), t('sig.digitsHint', { max: num(MAX_SIGFIGS) }))),
      ),
    ];
    const roundOut = [roundBig, roundChips, roundTable];

    const renderRound = () => {
      roundChips.replaceChildren();
      roundTable.replaceChildren();
      const value = parseNum(s.value);
      const digitsRaw = parseNum(s.digits);
      const digits = Number.isInteger(digitsRaw) ? digitsRaw : null;
      if (value === null || digits === null) {
        roundBig.textContent = '-';
        roundChips.append(h('span.chip.warn', { text: t('sig.err.value') }));
        return;
      }
      const rounded = roundSig(value, digits);
      if (rounded === null) {
        roundBig.textContent = '-';
        roundChips.append(h('span.chip.warn', { text: t('sig.err.digits', { max: num(MAX_SIGFIGS) }) }));
        return;
      }
      roundBig.textContent = show(rounded);
      const entered = significantDigits(s.value);
      roundChips.append(...[
        h('span.chip.accent', { text: t('sig.chip.digits', { n: num(digits) }) }),
        entered !== null ? h('span.chip', { text: t('sig.chip.entered', { n: num(entered) }) }) : null,
      ].filter(Boolean));
      const sci = scientific(rounded, digits);
      const eng = engineering(rounded, digits);
      roundTable.appendChild(h('table.tbl', {}, h('tbody', {},
        h('tr', {}, h('td', { text: t('sig.row.rounded') }), h('td.mono', { text: show(rounded) })),
        h('tr', {}, h('td', { text: t('sig.row.scientific') }), h('td.mono', { text: sci.text })),
        h('tr', {}, h('td', { text: t('sig.row.engineering') }),
          h('td.mono', { text: eng.prefix ? `${eng.text}   (${eng.mantissa} ${eng.prefix})` : eng.text })),
      )));
    };

    /* ----------------------------- Incertitude ----------------------------- */
    const uBig = h('div', {
      style: {
        fontSize: 'clamp(26px, 5vw, 42px)', fontWeight: '750', letterSpacing: '-.03em',
        fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere',
      },
    });
    const uChips = h('div.row');
    const uFormula = h('code', {
      style: { display: 'block', fontSize: '13.5px', color: 'var(--fg-muted)', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap', lineHeight: '1.6' },
    });

    const opSeg = segmented(
      OPERATIONS.map((o) => ({ value: o, label: t(`sig.op.${o}`) })),
      s.operation, (o) => { s.operation = o; render(); });

    const secondLabel = h('span');
    const secondUncertainty = h('div');

    const uIn = [
      h('div.row', {}, opSeg),
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('sig.unc.a'), input('a', '12.3'))),
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('sig.unc.ua'), input('ua', '0.2'))),
      ),
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(secondLabel, input('b', '4.50'))),
        secondUncertainty,
      ),
    ];
    const uOut = [
      h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } },
        uBig,
        h('button.btn.sm.ghost.icon', {
          type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(uBig.textContent),
        })),
      uChips, uFormula,
    ];

    const ubField = h('div', { style: { flex: '1', minWidth: '120px' } },
      field(t('sig.unc.ub'), input('ub', '0.05')));

    const renderUncertainty = () => {
      uChips.replaceChildren();
      const isPow = s.operation === 'pow';
      secondLabel.textContent = t(isPow ? 'sig.unc.exponent' : 'sig.unc.b');
      // Une puissance n'a pas d'incertitude sur l'exposant : le champ disparaît.
      if (isPow) secondUncertainty.replaceChildren();
      else secondUncertainty.replaceChildren(ubField);
      secondUncertainty.style.flex = isPow ? '0' : '1';
      secondUncertainty.style.minWidth = isPow ? '0' : '120px';

      const a = parseNum(s.a); const ua = parseNum(s.ua);
      const b = parseNum(s.b); const ub = parseNum(s.ub);
      const r = propagate({
        a: a ?? NaN, ua: ua ?? NaN, b: b ?? NaN, ub: isPow ? 0 : (ub ?? NaN),
        operation: s.operation,
      });
      if (!r.ok) {
        uBig.textContent = '-';
        uFormula.textContent = t(`sig.err.${r.reason}`);
        return;
      }
      uBig.textContent = r.formatted.text;
      uChips.append(
        h('span.chip.accent', { text: t('sig.chip.absolute', { n: num(Number(r.uncertainty.toPrecision(4))) }) }),
        h('span.chip', { text: t('sig.chip.relative', { n: num(Number((r.relative * 100).toPrecision(3))) }) }),
        h('span.chip', { text: t('sig.chip.raw', { n: num(Number(r.value.toPrecision(10))) }) }),
      );
      uFormula.textContent = [
        `${t(`sig.op.${s.operation}`)} : ${num(r.value)}`,
        `Δ = ${r.formula} = ${num(Number(r.uncertainty.toPrecision(6)))}`,
        `${t('sig.written')} : ${r.formatted.text}`,
      ].join('\n');
    };

    render = () => {
      const mode = MODES.includes(s.mode) ? s.mode : 'round';
      if (mode === 'round') renderRound(); else renderUncertainty();
    };

    // Chaque mode est un menu de l'établi, synchronisé avec `s.mode`.
    const initial = s.mode;
    const wb = mathWorkbench('sigfigs', {
      calcs: [
        { id: 'round', label: t('sig.round.title'), tab: t('sig.tab.round'), icon: 'hash', inputs: roundIn, result: roundOut },
        { id: 'uncertainty', label: t('sig.unc.title'), tab: t('sig.mode.uncertainty'), icon: 'target', inputs: uIn, result: uOut },
      ],
      help: [note(t('sig.hint')), note(t('math.privacy'))],
      onSelect: (mode) => { if (MODES.includes(mode) && s.mode !== mode) { s.mode = mode; render(); } },
    });
    wb.select(MODES.includes(initial) ? initial : 'round');
    root.append(wb.el);

    render();
  },
};
