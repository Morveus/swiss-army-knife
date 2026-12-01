import { h, field, copy } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { workbench } from '../workbench.js';

// Pure structure: the letter and the octal value do not translate, the
// displayed label comes from the catalogue (`chmod.<key>`).
const WHO = [['u', 'owner'], ['g', 'group'], ['o', 'others']];
const PERM = [['r', 'read', 4], ['w', 'write', 2], ['x', 'exec', 1]];

export const toOctal = (bits) => WHO.map(([w]) => PERM.reduce((a, [p, , v]) => a + (bits[w + p] ? v : 0), 0)).join('');
export const toSymbolic = (bits) => WHO.map(([w]) => PERM.map(([p]) => (bits[w + p] ? p : '-')).join('')).join('');

export function fromOctal(text) {
  const clean = text.trim().replace(/^0o?/, '').padStart(3, '0');
  if (!/^[0-7]{3}$/.test(clean)) return null;
  const bits = {};
  WHO.forEach(([w], i) => { const d = Number(clean[i]); PERM.forEach(([p, , v]) => { bits[w + p] = !!(d & v); }); });
  return bits;
}

export default {
  id: 'chmod',
  mount(root) {
    const { s } = store('tool.chmod', { octal: '644' });
    let bits = fromOctal(s.octal) || fromOctal('644');
    const grid = h('div');
    const out = h('div.stack.tight');
    const octalInput = h('input', { type: 'text', maxlength: '4', value: s.octal });
    octalInput.style.fontFamily = 'var(--font-mono)';

    const line = (label, value) => h('div.row', { style: { gap: 'var(--sp-3)' } },
      h('span', { text: label, style: { minWidth: '160px', fontSize: '12.5px', color: 'var(--fg-muted)', fontWeight: '600' } }),
      h('code', { text: value, style: { flex: '1', fontSize: '14px' } }),
      h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(value) }));

    const render = () => {
      const oct = toOctal(bits);
      s.octal = oct;
      if (octalInput.value.replace(/^0o?/, '').padStart(3, '0') !== oct) octalInput.value = oct;
      const file = t('chmod.file');

      grid.replaceChildren(h('div.scroll-x', {}, h('table.tbl', {},
        h('thead', {}, h('tr', {}, h('th', { text: '' }), ...PERM.map(([, key]) => h('th', { text: t(`chmod.${key}`) })), h('th', { text: t('chmod.digit') }))),
        h('tbody', {}, ...WHO.map(([w, key]) => h('tr', {},
          h('td', { text: t(`chmod.${key}`) }),
          ...PERM.map(([p]) => h('td', {}, h('label.switch', {},
            h('input', { type: 'checkbox', checked: !!bits[w + p], onchange: (e) => { bits[w + p] = e.target.checked; render(); } }),
            h('span.track', {}, h('span.thumb'))))),
          h('td.mono', { text: String(PERM.reduce((a, [p, , v]) => a + (bits[w + p] ? v : 0), 0)) }),
        ))))));

      out.replaceChildren(
        line(t('chmod.octal'), oct),
        line(t('chmod.symbolic'), toSymbolic(bits)),
        line(t('chmod.command'), `chmod ${oct} ${file}`),
        line(t('chmod.symbolicCommand'), `chmod u=${PERM.filter(([p]) => bits['u' + p]).map(([p]) => p).join('') || '-'},g=${PERM.filter(([p]) => bits['g' + p]).map(([p]) => p).join('') || '-'},o=${PERM.filter(([p]) => bits['o' + p]).map(([p]) => p).join('') || '-'} ${file}`),
        line(t('chmod.lsDisplay'), `-${toSymbolic(bits)}`),
      );
    };

    octalInput.addEventListener('input', () => {
      const parsed = fromOctal(octalInput.value);
      if (parsed) { bits = parsed; render(); }
    });

    const wb = workbench({
      id: 'chmod',
      sections: [{
        id: 'input', label: t('wb.sec.input'), icon: 'lock',
        body: [
          field(t('chmod.octalNotation'), octalInput, t('chmod.octalHint')),
          h('div.row', {}, ...['600', '644', '664', '700', '755', '775', '777'].map((v) =>
            h('button.btn.sm.ghost', { type: 'button', text: v, onclick: () => { bits = fromOctal(v); render(); } }))),
        ],
      }],
      stage: h('div.stack', {},
        h('section.card', {}, h('div.card-body', {}, grid)),
        h('section.card', {}, h('div.card-body', {}, out))),
      stageScroll: 'scroll',
    });
    root.append(wb.el);
    render();
  },
};
