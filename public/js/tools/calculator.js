import { h, field, copy, segmented, toast } from '../ui.js';
import { store } from '../store.js';
import { t, raw } from '../i18n.js';
import { workbench } from '../workbench.js';
import {
  evaluate, formatNumber, caretLine, isValidName, ExprError,
  CONSTANTS, FUNCTIONS, MAX_LENGTH,
} from '../lib/mathexpr.js';

const MAX_HISTORY = 60;
const MAX_VARS = 40;

/** Rebuilds the variable map from what storage holds, dropping anything odd. */
function readVars(list) {
  const out = new Map();
  if (!Array.isArray(list)) return out;
  for (const entry of list.slice(0, MAX_VARS)) {
    if (!Array.isArray(entry) || entry.length !== 2) continue;
    const [name, value] = entry;
    if (isValidName(name) && typeof value === 'number' && Number.isFinite(value)) out.set(name, value);
  }
  return out;
}

export default {
  id: 'calculator',
  mount(root) {
    const { s, save } = store('tool.calculator', {
      input: '(2 + 3) * 4 ^ 2',
      angle: 'deg',
      history: [],          // [{ expr, result, name }]
      vars: [],             // [[name, value]]
      ans: null,
    });

    const vars = readVars(s.vars);
    const persistVars = () => { s.vars = [...vars]; };

    const input = h('input', {
      type: 'text', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off',
      maxlength: String(MAX_LENGTH), value: String(s.input ?? ''),
      placeholder: t('calc.placeholder'),
      style: { fontFamily: 'var(--font-mono)', fontSize: '15px' },
    });

    const value = h('div', {
      text: '-',
      style: {
        fontSize: 'clamp(26px, 5vw, 40px)', fontWeight: '700', letterSpacing: '-.02em',
        fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere', lineHeight: '1.15',
      },
    });
    const assignedChip = h('span.chip.accent', { style: { display: 'none' } });
    const copyBtn = h('button.btn.sm.ghost.icon', {
      type: 'button', icon: 'copy', title: t('ui.copy'),
      onclick: () => { if (last !== null) copy(formatNumber(last)); },
    });
    const errBox = h('pre.out.err', {
      style: { display: 'none', whiteSpace: 'pre', overflowX: 'auto', margin: '0' },
    });

    const varsWrap = h('div.stack.tight');

    const histWrap = h('div.stack.tight');
    const clearHist = h('button.btn.sm.ghost.danger', {
      type: 'button', icon: 'trash', title: t('calc.clearHistory'),
      onclick: () => { s.history = []; renderHistory(); },
    }, t('calc.clearHistory'));

    let last = typeof s.ans === 'number' && Number.isFinite(s.ans) ? s.ans : null;

    /* ------------------------------ Rendering ------------------------------ */

    const renderVars = () => {
      if (!vars.size) { varsWrap.replaceChildren(h('p.note', { text: t('calc.varsEmpty') })); return; }
      varsWrap.replaceChildren(...[...vars].map(([name, v]) => h('div.row', { style: { gap: 'var(--sp-3)' } },
        h('code', { text: name, style: { fontWeight: '650' } }),
        h('span', { text: '=', style: { color: 'var(--fg-muted)' } }),
        h('code', { text: formatNumber(v), style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere' } }),
        h('button.btn.sm.ghost.icon', {
          type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(formatNumber(v)),
        }),
        h('button.btn.sm.ghost.icon', {
          type: 'button', icon: 'trash', title: t('calc.forget', { name }),
          onclick: () => { vars.delete(name); persistVars(); renderVars(); preview(); },
        }),
      )));
    };

    const renderHistory = () => {
      const list = Array.isArray(s.history) ? s.history : [];
      clearHist.hidden = !list.length;
      if (!list.length) { histWrap.replaceChildren(h('p.note', { text: t('calc.historyEmpty') })); return; }
      histWrap.replaceChildren(...list.map((entry) => h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'baseline' } },
        h('button.btn.sm.ghost', {
          type: 'button', title: t('calc.reuse'),
          style: { flex: '1', minWidth: '0', justifyContent: 'flex-start', fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere' },
          onclick: () => { input.value = entry.expr; s.input = entry.expr; input.focus(); preview(); },
        }, entry.expr),
        h('span', { text: '=', style: { color: 'var(--fg-muted)' } }),
        h('code', { text: entry.result, style: { fontWeight: '650', overflowWrap: 'anywhere' } }),
        h('button.btn.sm.ghost.icon', {
          type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(entry.result),
        }),
      )));
    };

    /** Evaluates without recording: the running answer shown as you type. */
    const preview = () => {
      const text = input.value;
      if (!text.trim()) {
        value.textContent = '-';
        assignedChip.style.display = 'none';
        errBox.style.display = 'none';
        return null;
      }
      try {
        const out = evaluate(text, { vars, angle: s.angle, ans: last });
        value.textContent = formatNumber(out.value);
        errBox.style.display = 'none';
        assignedChip.textContent = out.name ? t('calc.willDefine', { name: out.name }) : '';
        assignedChip.style.display = out.name ? '' : 'none';
        return out;
      } catch (err) {
        value.textContent = '-';
        assignedChip.style.display = 'none';
        // Two lines, plain text: the expression as typed, then a caret under
        // the offending token, then the message. `textContent` only.
        // Only a located `ExprError` is shown as it stands: anything else is
        // an internal failure, and a raw exception is not a message for a user.
        const located = err instanceof ExprError;
        const where = located ? `${text}\n${caretLine(text, err.pos, err.len)}\n` : '';
        errBox.textContent = where + (located ? err.message : t('calc.unknownError'));
        errBox.style.display = '';
        return null;
      }
    };

    /** Enter: records the line in the history, and any assignment it carries. */
    const commit = () => {
      const out = preview();
      if (!out) return;
      last = out.value;
      s.ans = out.value;
      if (out.name) {
        if (!vars.has(out.name) && vars.size >= MAX_VARS) { toast(t('calc.tooManyVars', { n: MAX_VARS }), 'err'); return; }
        vars.set(out.name, out.value);
        persistVars();
        renderVars();
      }
      const entry = { expr: out.expr.trim(), result: formatNumber(out.value), name: out.name };
      s.history = [entry, ...(Array.isArray(s.history) ? s.history : []).filter((x) => x.expr !== entry.expr)].slice(0, MAX_HISTORY);
      renderHistory();
      input.select();
    };

    input.addEventListener('input', () => { s.input = input.value; preview(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
    });

    const angleSeg = segmented(
      [{ value: 'deg', label: t('calc.degrees') }, { value: 'rad', label: t('calc.radians') }],
      s.angle === 'rad' ? 'rad' : 'deg',
      (v) => { s.angle = v; preview(); },
    );

    /* Quick insert: appends at the caret, never replaces what is typed. */
    const insert = (text) => {
      const start = input.selectionStart ?? input.value.length;
      const end = input.selectionEnd ?? start;
      input.value = input.value.slice(0, start) + text + input.value.slice(end);
      const caret = start + text.length - (text.endsWith(')') ? 1 : 0);
      input.setSelectionRange(caret, caret);
      s.input = input.value;
      input.focus();
      preview();
    };
    const quick = ['pi', 'e', 'ans', 'sqrt(', 'sin(', 'cos(', 'log(', 'ln(', '^', '%', '!'];
    const quickRow = h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)' } },
      ...quick.map((token) => h('button.btn.sm.ghost', {
        type: 'button', style: { fontFamily: 'var(--font-mono)' },
        onclick: () => insert(token.endsWith('(') ? `${token})` : token),
      }, token)));

    const reference = () => {
      const lines = raw('calc.reference');
      return h('div.stack.tight', {}, ...(Array.isArray(lines) ? lines : [String(lines)]).map((line) =>
        h('div', { text: line, style: { fontSize: '13px', color: 'var(--fg-muted)', overflowWrap: 'anywhere' } })));
    };

    const wb = workbench({
      id: 'calculator',
      railWidth: 340,
      sections: [
        { id: 'history', label: t('calc.history'), icon: 'clock', body: [h('div.row', {}, h('span', { style: { marginLeft: 'auto' } }, clearHist)), histWrap] },
        { id: 'vars', label: t('calc.variables'), icon: 'braces', body: varsWrap },
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          field(t('calc.angle'), angleSeg),
          h('span.chip', { text: t('calc.functionCount', { n: FUNCTIONS.size, c: CONSTANTS.size }) }),
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [reference(), h('p.note', { text: t('calc.note') })] },
      ],
      stage: h('div.wb-play', {},
        field(t('calc.expression'), input, t('calc.hint')),
        quickRow,
        h('section.card', {}, h('div.card-body.stack', {},
          h('div.row', { style: { alignItems: 'baseline' } },
            value,
            h('span', { style: { marginLeft: 'auto' } }, assignedChip),
            copyBtn,
          ),
          errBox,
        ))),
    });
    root.append(wb.el);

    renderVars();
    renderHistory();
    preview();
  },
};
