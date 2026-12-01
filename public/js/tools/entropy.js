/* Entropy of a pasted content. The measurement itself is in `lib/entropy.js`;
   what is left here is the interface.

   Like the other text tools, the content is written to the `localStorage` as
   it is typed — which is why nothing here invites pasting a live secret: the
   HMAC key and the JWT secret are the two fields of the application that stay
   in memory, and they stay there. */

import { h, bytes as fmtBytes } from '../ui.js';
import { store } from '../store.js';
import { analyse, level } from '../lib/entropy.js';
import { t, num, locale } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';

const UNITS = ['chars', 'bytes'];

const NAMED = { ' ': '␣', '\n': '\\n', '\t': '\\t', '\r': '\\r' };

/**
 * A symbol, made readable. Bytes show as two hex digits, spaces and line
 * breaks get a visible stand-in, and any other control character falls back on
 * its code point — nothing invisible ever ends up in a table cell.
 */
export function formatSymbol(symbol) {
  if (typeof symbol === 'number') return symbol.toString(16).padStart(2, '0');
  const s = String(symbol);
  if (NAMED[s]) return NAMED[s];
  const code = s.codePointAt(0);
  const control = code < 0x20 || (code >= 0x7f && code <= 0x9f);
  return control ? `U+${code.toString(16).toUpperCase().padStart(4, '0')}` : s;
}

/** A number with decimals, in the language of the interface. */
const dec = (n, digits = 2) => n.toLocaleString(locale(), {
  minimumFractionDigits: digits, maximumFractionDigits: digits,
});

const pct = (ratio) => `${dec(ratio * 100, 1)} %`;

// Beyond that, the table stops being read and starts being scrolled.
const TOP = 24;

export default {
  id: 'entropy',
  mount(root) {
    const { s } = store('tool.entropy', { input: '', unit: 'chars' });
    // A tampered storage must not decide what we measure.
    if (!UNITS.includes(s.unit)) s.unit = 'chars';

    const grid = h('div.grid2');
    const dist = h('div');
    const ta = h('textarea', { class: 'tall', spellcheck: 'false', placeholder: t('ent.placeholder'), value: s.input });

    const tile = (label, value, hint) => h('div.card', {}, h('div.card-body', { style: { padding: 'var(--sp-3) var(--sp-4)' } },
      h('div', { text: value, style: { fontSize: '22px', fontWeight: '700', letterSpacing: '-.02em' } }),
      h('div', { text: label, style: { fontSize: '12px', color: 'var(--fg-dim)' } }),
      hint ? h('div', { text: hint, style: { fontSize: '11.5px', color: 'var(--fg-dim)', opacity: '.8' } }) : null));

    const bar = (share, max) => h('div', {
      style: {
        height: '6px', borderRadius: 'var(--r-pill)', background: 'var(--surface-2)',
        flex: '1', minWidth: '60px', overflow: 'hidden',
      },
    }, h('div', {
      style: {
        height: '100%', borderRadius: 'var(--r-pill)', background: 'var(--accent)',
        width: `${max > 0 ? (share / max) * 100 : 0}%`,
      },
    }));

    const render = () => {
      const a = analyse(ta.value, s.unit);
      const perLabel = s.unit === 'bytes' ? t('ent.perByte') : t('ent.perChar');
      const lenLabel = s.unit === 'bytes' ? t('ent.bytes') : t('ent.chars');
      grid.replaceChildren(
        tile(perLabel, dec(a.perSymbol, 3), t('ent.outOf', { n: dec(a.maxPerSymbol, 3) })),
        tile(t('ent.total'), t('ent.bits', { n: num(Math.round(a.totalBits)) })),
        tile(t('ent.uniformity'), pct(a.uniformity), t(`ent.verdict.${level(a.uniformity)}`)),
        tile(t('ent.distinct'), num(a.distinct)),
        tile(lenLabel, num(a.length)),
        tile(t('ent.minSize'), fmtBytes(a.minBytes)),
      );

      if (!a.table.length) { dist.replaceChildren(h('div.empty', { text: t('ent.empty') })); return; }
      const max = a.table[0].share;
      const rows = a.table.slice(0, TOP).map((r) => h('div.row', { style: { gap: 'var(--sp-3)', flexWrap: 'nowrap' } },
        h('code', {
          text: formatSymbol(r.symbol),
          style: { minWidth: '58px', textAlign: 'center', fontSize: '12.5px', overflowWrap: 'anywhere' },
        }),
        bar(r.share, max),
        h('span', { text: pct(r.share), style: { minWidth: '64px', textAlign: 'right', fontSize: '12px', color: 'var(--fg-dim)' } }),
        h('span', { text: num(r.count), style: { minWidth: '52px', textAlign: 'right', fontSize: '12px', color: 'var(--fg-dim)' } }),
      ));
      if (a.table.length > TOP) {
        rows.push(h('div', { text: t('ent.more', { n: num(a.table.length - TOP) }), style: { fontSize: '12px', color: 'var(--fg-dim)' } }));
      }
      dist.replaceChildren(h('div.stack.tight', {}, ...rows));
    };

    ta.addEventListener('input', () => { s.input = ta.value; render(); });

    const unitSel = h('div.seg', {}, ...UNITS.map((u) =>
      h('button', {
        type: 'button', text: u === 'bytes' ? t('ent.unitBytes') : t('ent.unitChars'),
        'aria-pressed': String(s.unit === u),
        onclick: (e) => {
          s.unit = u;
          for (const b of e.target.parentElement.children) b.setAttribute('aria-pressed', String(b === e.target));
          render();
        },
      })));

    const wb = workbench({
      id: 'entropy',
      sections: [
        { id: 'details', label: t('wb.sec.details'), icon: 'sigma', body: h('div.stack', {}, unitSel, grid) },
        { id: 'dist', label: t('ent.distribution'), icon: 'activity', body: dist },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.wb-note', { text: t('ent.note') }) },
      ],
      stage: wbPanes(wbPane(t('ent.text'), ta)),
    });
    root.append(wb.el);
    render();
  },
};
