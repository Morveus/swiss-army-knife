import { h, field, copy } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { workbench } from '../workbench.js';

const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';

/** Parses a value in base 2-36 into a BigInt (sign handled). */
export function parseBase(text, base) {
  const clean = text.trim().toLowerCase().replace(/[\s_]/g, '');
  if (!clean) return null;
  const neg = clean.startsWith('-');
  const body = (neg ? clean.slice(1) : clean).replace(/^0[bxo]/, '');
  if (!body) throw new Error(t('nb.emptyValue'));
  let n = 0n;
  const b = BigInt(base);
  for (const ch of body) {
    const d = DIGITS.indexOf(ch);
    if (d < 0 || d >= base) throw new Error(t('nb.badDigit', { ch, base }));
    n = n * b + BigInt(d);
  }
  return neg ? -n : n;
}

export function toBase(n, base) {
  if (n === null) return '';
  const neg = n < 0n;
  let x = neg ? -n : n, out = '';
  const b = BigInt(base);
  if (x === 0n) out = '0';
  while (x > 0n) { out = DIGITS[Number(x % b)] + out; x /= b; }
  return (neg ? '-' : '') + out;
}

export default {
  id: 'number-base',
  mount(root) {
    const { s } = store('tool.number-base', { input: '255', base: 10, custom: 36 });
    const rows = h('div.stack.tight');
    const err = h('div.out.err', { style: { display: 'none' } });

    const baseSel = h('select', {}, ...[2, 8, 10, 16].map((b) => h('option', { value: String(b), text: t('nb.base', { n: b }), selected: Number(s.base) === b })));
    const input = h('input', { type: 'text', spellcheck: 'false', value: s.input, placeholder: t('nb.placeholder') });
    const customIn = h('input', { type: 'number', min: '2', max: '36', value: String(s.custom) });

    const line = (label, value, extra) => h('div.row', { style: { gap: 'var(--sp-3)' } },
      h('span', { text: label, style: { minWidth: '104px', fontSize: '12.5px', color: 'var(--fg-muted)', fontWeight: '600' } }),
      h('code', { text: value || '-', style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '13.5px' } }),
      extra ? h('span.chip', { text: extra }) : null,
      h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(value) }),
    );

    const render = () => {
      rows.replaceChildren(); err.style.display = 'none';
      let n;
      try { n = parseBase(input.value, Number(s.base)); }
      catch (e) { err.textContent = e.message; err.style.display = ''; return; }
      if (n === null) return;
      const bits = n === 0n ? 1 : toBase(n < 0n ? -n : n, 2).length;
      rows.append(
        line(t('nb.binary'), toBase(n, 2), t('nb.bits', { n: bits })),
        line(t('nb.octal'), toBase(n, 8)),
        line(t('nb.decimal'), toBase(n, 10)),
        line(t('nb.hex'), toBase(n, 16).toUpperCase()),
        line(t('nb.baseN', { n: s.custom }), toBase(n, Math.min(36, Math.max(2, Number(s.custom) || 36)))),
        line(t('nb.bytesHex'), n >= 0n ? (toBase(n, 16).padStart(Math.ceil(toBase(n, 16).length / 2) * 2, '0').match(/../g) || []).join(' ') : t('nb.negative')),
      );
    };

    input.addEventListener('input', () => { s.input = input.value; render(); });
    baseSel.addEventListener('change', () => { s.base = Number(baseSel.value); render(); });
    customIn.addEventListener('input', () => { s.custom = Number(customIn.value) || 36; render(); });

    const wb = workbench({
      id: 'number-base',
      sections: [
        { id: 'input', label: t('wb.sec.input'), icon: 'hash', body: h('div.stack', {},
          field(t('nb.value'), input), field(t('nb.fromBase'), baseSel), field(t('nb.freeBase'), customIn), err) },
      ],
      stage: rows,
      stageScroll: 'scroll',
    });
    root.append(wb.el);
    render();
  },
};
