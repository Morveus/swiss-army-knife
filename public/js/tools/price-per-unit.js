/* Comparateur de prix au kilo.

   La contrainte d'interface prime sur tout le reste : l'outil s'emploie
   debout dans un magasin, sur téléphone, en trois saisies. Une ligne tient
   donc sur une ligne — prix, quantité, unité — et la remise ne se déplie que
   si on en a besoin. Le classement se met à jour à la frappe.

   Le calcul est dans `lib/priceunit.js`. */

import { h, field } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { parseNum, MAX_INPUT_LENGTH } from '../lib/numparse.js';
import { comparePrices, unitPriceFormula, UNITS, DEALS, MAX_ITEMS } from '../lib/priceunit.js';
import { mathWorkbench, note } from '../math-ui.js';

const UNIT_KEYS = Object.keys(UNITS);

const money = (n) => (Number.isFinite(n) ? num(Number(n.toFixed(2))) : '-');

/** Une ligne relue depuis le stockage : chaque champ est repris un par un. */
const sanitizeRow = (row) => ({
  label: typeof row?.label === 'string' ? row.label.slice(0, 60) : '',
  price: typeof row?.price === 'string' ? row.price.slice(0, MAX_INPUT_LENGTH) : '',
  quantity: typeof row?.quantity === 'string' ? row.quantity.slice(0, MAX_INPUT_LENGTH) : '',
  unit: UNIT_KEYS.includes(row?.unit) ? row.unit : 'g',
  deal: DEALS.includes(row?.deal) ? row.deal : 'none',
  dealValue: typeof row?.dealValue === 'string' ? row.dealValue.slice(0, MAX_INPUT_LENGTH) : '',
});

const emptyRow = () => sanitizeRow({ unit: 'g' });

export default {
  id: 'price-per-unit',
  mount(root) {
    const { s, save } = store('tool.price-per-unit', {
      rows: [
        { label: '', price: '1.20', quantity: '250', unit: 'g', deal: 'none', dealValue: '' },
        { label: '', price: '2.10', quantity: '500', unit: 'g', deal: 'none', dealValue: '' },
        { label: '', price: '4.50', quantity: '1', unit: 'kg', deal: 'none', dealValue: '' },
      ],
    });
    // Ce qui sort du stockage a pu être trafiqué : on le relit champ par champ,
    // et on borne le nombre de lignes avant toute chose.
    s.rows = (Array.isArray(s.rows) ? s.rows : []).slice(0, MAX_ITEMS).map(sanitizeRow);
    if (!s.rows.length) s.rows = [emptyRow(), emptyRow()];

    let render = () => {};
    const rowsHost = h('div.stack');
    const results = h('div.stack');

    const smallInput = (row, key, placeholder, { flex = '1', width = '70px' } = {}) => {
      const el = h('input', {
        type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off',
        maxlength: String(MAX_INPUT_LENGTH), placeholder, value: row[key],
      });
      el.style.fontVariantNumeric = 'tabular-nums';
      el.style.flex = flex;
      el.style.minWidth = width;
      el.addEventListener('input', () => { row[key] = el.value; save(); renderResults(); });
      return el;
    };

    const unitSelect = (row) => {
      const el = h('select', {}, ...UNIT_KEYS.map((u) => h('option', { value: u, text: t(`ppu.unit.${u}`) })));
      el.value = row.unit;
      el.addEventListener('change', () => {
        row.unit = UNIT_KEYS.includes(el.value) ? el.value : 'g';
        save(); renderResults();
      });
      return el;
    };

    const dealSelect = (row, onchange) => {
      const el = h('select', {}, ...DEALS.map((d) => h('option', { value: d, text: t(`ppu.deal.${d}`) })));
      el.value = row.deal;
      el.addEventListener('change', () => {
        row.deal = DEALS.includes(el.value) ? el.value : 'none';
        save(); onchange();
      });
      return el;
    };

    const rowNode = (row, index) => {
      const dealValueWrap = h('div', { style: { flex: '1', minWidth: '90px' } });
      const syncDeal = () => {
        dealValueWrap.replaceChildren();
        if (row.deal === 'percent') {
          dealValueWrap.appendChild(field(t('ppu.dealValue'), smallInput(row, 'dealValue', '25')));
        }
        renderResults();
      };
      const node = h('section.card', {}, h('div.card-body.stack', { style: { gap: 'var(--sp-2)' } },
        h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'flex-end', flexWrap: 'wrap' } },
          h('div', { style: { flex: '1.2', minWidth: '90px' } },
            field(t('ppu.price'), smallInput(row, 'price', '1.20'))),
          h('div', { style: { flex: '1.2', minWidth: '90px' } },
            field(t('ppu.quantity'), smallInput(row, 'quantity', '250'))),
          h('div', { style: { flex: '1', minWidth: '90px' } },
            field(t('ppu.unit'), unitSelect(row))),
          h('button.btn.sm.ghost.icon', {
            type: 'button', icon: 'trash', title: t('ppu.remove'),
            onclick: () => {
              s.rows.splice(index, 1);
              if (!s.rows.length) s.rows.push(emptyRow());
              save(); render();
            },
          }),
        ),
        h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'flex-end', flexWrap: 'wrap' } },
          h('div', { style: { flex: '1.4', minWidth: '140px' } },
            field(t('ppu.deal'), dealSelect(row, syncDeal))),
          dealValueWrap,
        ),
      ));
      if (row.deal === 'percent') {
        dealValueWrap.appendChild(field(t('ppu.dealValue'), smallInput(row, 'dealValue', '25')));
      }
      return node;
    };

    const renderResults = () => {
      results.replaceChildren();
      const entries = s.rows.map((row) => ({
        label: row.label,
        price: parseNum(row.price),
        quantity: parseNum(row.quantity),
        unit: row.unit,
        deal: row.deal,
        dealValue: parseNum(row.dealValue),
      }));
      const r = comparePrices(entries);
      if (!r.ok) {
        results.appendChild(h('p.note', { text: t(`ppu.err.${r.reason}`) }));
        return;
      }
      const best = r.best;
      const big = h('div', {
        style: {
          fontSize: 'clamp(26px, 5.5vw, 42px)', fontWeight: '750', letterSpacing: '-.03em',
          fontVariantNumeric: 'tabular-nums',
        },
        text: best ? `${money(best.displayPrice)} / ${t(`ppu.unit.${best.displayUnit}`)}` : '-',
      });

      const table = h('table.tbl', {},
        h('thead', {}, h('tr', {},
          h('th', { text: t('ppu.col.rank') }),
          h('th', { text: t('ppu.col.format') }),
          h('th', { text: t('ppu.col.unitPrice') }),
          h('th', { text: t('ppu.col.excess') }))),
        h('tbody', {}, ...r.rows.map((row, i) => h('tr', {},
          h('td.mono', { text: row.mismatched ? '-' : num(i + 1) }),
          h('td', {},
            h('span', { text: `${money(row.price)} / ${num(row.quantity)} ${t(`ppu.unit.${row.unit}`)}` }),
            row.deal !== 'none' ? h('span.chip.accent', { text: t(`ppu.deal.${row.deal}`) }) : null,
            row.mismatched ? h('span.chip.warn', { text: t('ppu.mismatched') }) : null),
          h('td.mono', { text: `${money(row.displayPrice)} / ${t(`ppu.unit.${row.displayUnit}`)}` }),
          h('td.mono', {
            text: row.excess === null ? '-'
              : row.isBest ? t('ppu.best')
                : `+ ${num(Number((row.excess * 100).toFixed(1)))} %`,
          }),
        ))));

      // `append` écrirait « null » pour un élément absent : on les retire.
      results.append(...[
        big,
        best
          ? h('code', {
            style: { display: 'block', fontSize: '13px', color: 'var(--fg-muted)', overflowWrap: 'anywhere' },
            text: unitPriceFormula(best, (n) => num(Number(n.toFixed(3)))),
          })
          : null,
        r.mixed ? h('span.chip.warn', { text: t('ppu.mixedFamilies') }) : null,
        h('div.scroll-x', {}, table),
      ].filter(Boolean));
    };

    render = () => {
      rowsHost.replaceChildren(...s.rows.map((row, i) => rowNode(row, i)));
      renderResults();
    };

    const wb = mathWorkbench('price-per-unit', {
      calcs: [{ id: 'input', label: t('ppu.resultTitle'), icon: 'calculator', inputs: [rowsHost], result: [results] }],
      actions: [
        h('button.btn.primary', {
          type: 'button',
          onclick: () => {
            if (s.rows.length >= MAX_ITEMS) return;
            s.rows.push(emptyRow());
            save(); render();
          },
        }, h('span', { icon: 'plus' }), t('ppu.add')),
        h('button.btn.ghost', {
          type: 'button', text: t('ppu.reset'),
          onclick: () => { s.rows = [emptyRow(), emptyRow()]; save(); render(); },
        }),
      ],
      help: [note(t('ppu.hint')), note(t('math.privacy'))],
    });
    root.append(wb.el);

    render();
  },
};
