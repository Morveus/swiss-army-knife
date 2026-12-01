/* Unit converter. The interface holds no arithmetic: everything comes from
   `lib/units.js`, which is where the ratios, the affine scales and the parser
   live. Here there is only a family, a source unit, a value — persisted as
   they are typed — and the whole family recomputed at every keystroke.

   The list is short enough (nineteen units at most) that rebuilding it on each
   input costs nothing measurable, so there is no incremental update to get
   wrong. Everything is built with `createElement` and `textContent`. */

import { h, field, copy, toast } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { workbench } from '../workbench.js';
import {
  FAMILIES, DEFAULT_FAMILY, MAX_INPUT,
  convertAll, parseNumber, formatValue, familyById, familyName, unitByKey,
  unitKey, unitName, searchUnits, UnitError,
} from '../lib/units.js';

/** A family read back from storage may be anything: it is checked, not trusted. */
const safeFamily = (id) => (familyById(id) ? String(id) : DEFAULT_FAMILY);

/** Likewise for the source unit, which must belong to the family in force.
    Failing that, the family's usual unit — a metre, not a nanometre. */
function safeUnit(familyId, key) {
  const found = unitByKey(key);
  if (found && found.family.id === familyId) return found.key;
  return unitKey(familyId, familyById(familyId).pick);
}

export default {
  id: 'unit-convert',
  mount(root) {
    const { s } = store('tool.unit-convert', {
      family: DEFAULT_FAMILY,
      unit: '',
      value: '1',
      query: '',
    });

    s.family = safeFamily(s.family);
    s.unit = safeUnit(s.family, s.unit);

    /* -------------------------------- Controls ------------------------------- */

    const familySelect = h('select', { title: t('unitconv.family') });
    const unitSelect = h('select', { title: t('unitconv.from') });
    const valueInput = h('input', {
      type: 'text', spellcheck: 'false', autocomplete: 'off', inputmode: 'decimal',
      maxlength: String(MAX_INPUT), value: String(s.value ?? ''),
      placeholder: t('unitconv.valuePlaceholder'),
      style: { fontFamily: 'var(--font-mono)' },
    });
    const searchInput = h('input', {
      type: 'search', spellcheck: 'false', autocomplete: 'off',
      maxlength: '64', value: String(s.query ?? ''),
      placeholder: t('unitconv.searchPlaceholder'),
    });

    const baseChip = h('span.chip');
    const countChip = h('span.chip');
    const errBox = h('div.out.err', { style: { display: 'none' } });
    const rows = h('div.stack.tight');
    const searchWrap = h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)' } });
    const dataNote = h('div', {
      text: t('unitconv.dataNote'),
      style: { fontSize: '12.5px', color: 'var(--fg-muted)' },
    });

    /* -------------------------------- Rendering ------------------------------ */

    const fillFamilies = () => {
      familySelect.replaceChildren(...FAMILIES.map((f) => h('option', {
        value: f.id, text: familyName(f.id), selected: f.id === s.family,
      })));
    };

    const fillUnits = () => {
      const family = familyById(s.family);
      unitSelect.replaceChildren(...family.units.map((u) => {
        const key = unitKey(family.id, u.id);
        return h('option', {
          value: key, selected: key === s.unit,
          text: `${u.symbol} · ${unitName(family.id, u.id)}`,
        });
      }));
      baseChip.textContent = t('unitconv.base', { u: family.base });
      countChip.textContent = t('unitconv.count', { n: family.units.length });
      dataNote.style.display = family.id === 'data' ? '' : 'none';
    };

    /** One line per unit of the family: symbol, name, converted value, copy. */
    const renderRows = (results) => {
      rows.replaceChildren(...results.map(({ key, unit, value }) => {
        const text = formatValue(value);
        const isSource = key === s.unit;
        return h('div.row', {
          style: {
            gap: 'var(--sp-3)', alignItems: 'baseline', flexWrap: 'wrap',
            padding: 'var(--sp-2) 0', borderBottom: '1px solid var(--border)',
          },
        },
        h('button.btn.sm.ghost', {
          type: 'button', title: t('unitconv.pick'),
          style: { fontFamily: 'var(--font-mono)', fontWeight: '650', minWidth: '84px', justifyContent: 'flex-start' },
          onclick: () => { s.unit = key; fillUnits(); render(); },
        }, unit.symbol),
        h('span', {
          text: unitName(s.family, unit.id),
          style: { color: 'var(--fg-muted)', fontSize: '13px', flex: '1', minWidth: '120px' },
        }),
        unit.approx ? h('span', { text: t('unitconv.approx'), title: t('unitconv.approxTitle'), style: { color: 'var(--fg-muted)' } }) : null,
        isSource ? h('span.chip.accent', { text: t('unitconv.source') }) : null,
        h('code', {
          text, style: { fontWeight: '650', overflowWrap: 'anywhere', marginLeft: 'auto' },
        }),
        h('button.btn.sm.ghost.icon', {
          type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(text),
        }));
      }));
    };

    let table = [];

    const render = () => {
      try {
        const value = parseNumber(valueInput.value);
        table = convertAll(value, s.unit);
        errBox.style.display = 'none';
        renderRows(table);
      } catch (err) {
        table = [];
        rows.replaceChildren();
        // A `UnitError` already carries a translated message; anything else is
        // an internal failure and must not reach the page as a raw exception.
        errBox.textContent = err instanceof UnitError ? err.message : t('units.errNumber');
        errBox.style.display = '';
      }
    };

    /** Cross-family search: a chip switches the family and the source unit. */
    const renderSearch = () => {
      const q = searchInput.value.trim();
      if (!q) { searchWrap.replaceChildren(); return; }
      const found = searchUnits(q, { limit: 24 });
      if (!found.length) {
        searchWrap.replaceChildren(h('span', {
          text: t('unitconv.noMatch'), style: { color: 'var(--fg-muted)', fontSize: '13px' },
        }));
        return;
      }
      searchWrap.replaceChildren(...found.map(({ key, family, unit }) => h('button.btn.sm.ghost', {
        type: 'button', title: t('unitconv.pick'),
        onclick: () => {
          s.family = family.id;
          s.unit = key;
          fillFamilies();
          fillUnits();
          render();
        },
      }, `${unit.symbol} · ${familyName(family.id)}`)));
    };

    /* --------------------------------- Wiring -------------------------------- */

    familySelect.addEventListener('change', () => {
      s.family = safeFamily(familySelect.value);
      s.unit = safeUnit(s.family, '');
      fillUnits();
      render();
    });
    unitSelect.addEventListener('change', () => {
      s.unit = safeUnit(s.family, unitSelect.value);
      render();
    });
    valueInput.addEventListener('input', () => { s.value = valueInput.value; render(); });
    searchInput.addEventListener('input', () => { s.query = searchInput.value; renderSearch(); });

    const copyAll = h('button.btn', {
      type: 'button', icon: 'copy',
      onclick: () => {
        if (!table.length) { toast(t('ui.nothingToCopy'), 'err'); return; }
        copy(table.map(({ unit, value }) => `${formatValue(value)} ${unit.symbol}`).join('\n'));
      },
    }, t('unitconv.copyAll'));

    const wb = workbench({
      id: 'unit-convert',
      sections: [
        { id: 'input', label: t('wb.sec.input'), icon: 'ruler', body: [
          field(t('unitconv.value'), valueInput, t('unitconv.hint')),
          h('div.grid2', {},
            field(t('unitconv.family'), familySelect),
            field(t('unitconv.from'), unitSelect)),
          field(t('unitconv.search'), searchInput),
          searchWrap,
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.note', { text: t('unitconv.note') }) },
      ],
      actions: copyAll,
      bar: [baseChip, countChip],
      stage: h('div.stack', {}, errBox, rows, dataNote),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    fillFamilies();
    fillUnits();
    renderSearch();
    render();
  },
};
