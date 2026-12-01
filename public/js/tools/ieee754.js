import { h, field, copy, segmented, toast } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { workbench } from '../workbench.js';
import {
  FORMATS, FORMAT_IDS, fmtOf, toRaw, rawToBits, rawToHex, groupHex, groupBits,
  hexToRaw, bitsToRaw, toggleBit, decompose, exactValue, ulpDecimal,
  parseDecimal, exactError, relativeError, shortestRoundTrip,
} from '../lib/ieee754.js';
import {
  WIDTHS, BASES, OPS, widthOf, parsePattern, format, bitsOf, hexOf,
  toggleBit as toggleIntBit, group, apply, isShiftOp, popcount, MIN, MAX, read,
} from '../lib/bitops.js';

/* Two views of the same thing: a bit pattern read as a float, and a bit
   pattern read as an integer. They share the bit grid, which is the only
   place in the application where clicking a single bit changes a value. */

const errText = (code) => t(`bits.err.${code}`) || t('bits.err.decimal');

/** One clickable bit. The region drives the colour, the theme drives the ink. */
function bitButton(value, index, region, onclick) {
  return h(`button.bit.${region}`, {
    type: 'button', text: value, title: t('bits.bitTitle', { n: index }),
    dataset: { on: value === '1' ? '1' : '0' },
    'aria-label': t('bits.bitTitle', { n: index }),
    onclick: () => onclick(index),
  });
}

function bitGrid(bits, regionOf, onclick) {
  const grid = h('div.bit-grid');
  const total = bits.length;
  for (let i = 0; i < total; i++) {
    grid.appendChild(bitButton(bits[i], i, regionOf(i), onclick));
    if ((total - 1 - i) % 8 === 0 && i < total - 1) grid.appendChild(h('span.bit-gap'));
  }
  return grid;
}

function row(label, value, extra) {
  return h('div.bit-row', {},
    h('span.bit-key', { text: label }),
    h('code.bit-val', { text: value === null || value === undefined || value === '' ? '-' : String(value) }),
    extra || null,
  );
}

function copyRow(label, value, extra) {
  const r = row(label, value, extra);
  r.appendChild(h('button.btn.sm.ghost.icon', {
    type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(String(value ?? '')),
  }));
  return r;
}

/* ------------------------------- float view ------------------------------- */

function floatView(s) {
  const decIn = h('input', { type: 'text', spellcheck: 'false', autocomplete: 'off', value: s.dec, placeholder: t('bits.decPlaceholder') });
  const hexIn = h('input', { type: 'text', spellcheck: 'false', autocomplete: 'off' });
  const bitsIn = h('input', { type: 'text', spellcheck: 'false', autocomplete: 'off' });
  const err = h('div.out.err', { style: { display: 'none' } });
  const gridHost = h('div.stack.tight');
  const rows = h('div.stack.tight');

  let fmt = fmtOf(s.fmt);
  let raw = 0n;
  let exact = null;                 // the typed decimal, as an exact rational

  const fail = (code) => { err.textContent = errText(code); err.style.display = ''; };
  const ok = () => { err.style.display = 'none'; err.textContent = ''; };

  /** Re-reads the decimal field: it is the only entry that can be inexact. */
  const fromDecimal = () => {
    s.dec = decIn.value;
    let parsed;
    try { parsed = parseDecimal(decIn.value); }
    catch { fail('decimal'); return; }
    if (parsed === null) { fail('empty'); return; }
    ok();
    raw = toRaw(parsed.value, fmt);
    exact = parsed.exact;
    s.raw = rawToHex(raw, fmt);
    render();
  };

  /** Any other entry gives a pattern: the decimal field follows it exactly. */
  const setRaw = (next) => {
    raw = next;
    s.raw = rawToHex(raw, fmt);
    const shown = shortestRoundTrip(decompose(raw, fmt));
    decIn.value = shown;
    s.dec = shown;
    try { exact = parseDecimal(shown)?.exact ?? null; } catch { exact = null; }
    ok();
    render();
  };

  hexIn.addEventListener('change', () => {
    try {
      const next = hexToRaw(hexIn.value, fmt);
      if (next === null) { fail('empty'); return; }
      setRaw(next);
    } catch (e) { fail(e.message === 'tooLong' ? 'hexTooLong' : 'hex'); }
  });
  bitsIn.addEventListener('change', () => {
    try {
      const next = bitsToRaw(bitsIn.value, fmt);
      if (next === null) { fail('empty'); return; }
      setRaw(next);
    } catch (e) { fail(e.message === 'tooLong' ? 'bitsTooLong' : 'bits'); }
  });
  decIn.addEventListener('input', fromDecimal);

  const regionOf = (i) => (i === 0 ? 'sign' : (i <= fmt.expBits ? 'exp' : 'mant'));

  const render = () => {
    const parts = decompose(raw, fmt);
    const hex = rawToHex(raw, fmt);
    const bits = rawToBits(raw, fmt);
    hexIn.value = groupHex(hex);
    bitsIn.value = groupBits(bits);

    gridHost.replaceChildren(
      bitGrid(bits, regionOf, (i) => setRaw(toggleBit(raw, i, fmt))),
      h('div.bit-legend', {},
        h('span.bit-tag.sign', { text: t('bits.legend.sign') }),
        h('span.bit-tag.exp', { text: t('bits.legend.exp', { n: fmt.expBits }) }),
        h('span.bit-tag.mant', { text: t('bits.legend.mant', { n: fmt.mantBits }) }),
        h('span.bit-note', { text: t('bits.clickHint') }),
      ),
    );

    const kindKey = parts.negativeZero ? 'negativeZero' : parts.kind;
    const chipClass = parts.kind === 'nan' || parts.kind === 'infinity' ? 'chip.warn'
      : parts.kind === 'subnormal' ? 'chip.accent' : 'chip';
    const exactStr = exactValue(parts);
    const errStr = exactError(parts, exact);
    const rel = relativeError(errStr, parts);

    rows.replaceChildren(
      row(t('bits.row.class'), '', h(`span.${chipClass}`, { text: t(`bits.kind.${kindKey}`) })),
      row(t('bits.row.sign'), `${parts.sign} · ${t(parts.sign ? 'bits.sign.neg' : 'bits.sign.pos')}`),
      row(t('bits.row.expField'), parts.kind === 'nan' || parts.kind === 'infinity'
        ? `${parts.expField} (${t('bits.reserved')})`
        : `${parts.expField} − ${fmt.bias} = ${parts.unbiasedExp ?? 0}`),
      row(t('bits.row.mantField'), `0x${parts.mantField.toString(16)} (${parts.mantField.toString(10)})`),
      parts.kind === 'nan'
        ? row(t('bits.row.nanKind'), t(parts.quietNaN ? 'bits.quiet' : 'bits.signaling'), h('span.chip', { text: t('bits.payload', { n: `0x${parts.nanPayload.toString(16)}` }) }))
        : null,
      copyRow(t('bits.row.stored'), shortestRoundTrip(parts)),
      exactStr !== null ? copyRow(t('bits.row.exact'), exactStr) : null,
      exactStr !== null ? row(t('bits.row.ulp'), ulpDecimal(parts)) : null,
      errStr !== null ? row(t('bits.row.absError'), errStr, errStr === '0' ? h('span.chip.ok', { text: t('bits.exactHit') }) : null) : null,
      rel ? row(t('bits.row.relError'), rel.toExponential(3)) : null,
    );
  };

  const presets = [
    { key: 'zeroNeg', value: '-0' },
    { key: 'tenth', value: '0.1' },
    { key: 'third', value: '0.3333333333333333' },
    { key: 'inf', value: 'Infinity' },
    { key: 'nan', value: 'NaN' },
  ];

  const formatSeg = segmented(FORMAT_IDS.map((id) => ({ value: id, label: t(`bits.fmt.${id}`) })), s.fmt, (id) => {
    s.fmt = id; fmt = fmtOf(id);
    fromDecimal();
  });

  const menu = h('div.stack', {},
    formatSeg,
    field(t('bits.decimal'), decIn),
    field(t('bits.hexBytes'), hexIn),
    field(t('bits.bitsLabel'), bitsIn),
    err,
    h('div.row', { style: { gap: '6px' } }, ...presets.map((p) => h('button.btn.sm.ghost', {
      type: 'button', text: t(`bits.preset.${p.key}`), onclick: () => { decIn.value = p.value; fromDecimal(); },
    }))),
  );
  const stage = h('div.stack', {}, gridHost, rows);

  // Restores the stored pattern, or falls back to the decimal field.
  try {
    const restored = hexToRaw(s.raw, fmt);
    if (restored !== null && shortestRoundTrip(decompose(restored, fmt)) === String(s.dec)) {
      raw = restored;
      exact = parseDecimal(s.dec)?.exact ?? null;
      render();
    } else fromDecimal();
  } catch { fromDecimal(); }

  return { menu, stage };
}

/* -------------------------------- int view -------------------------------- */

function intView(s) {
  const err = h('div.out.err', { style: { display: 'none' } });
  const aIn = h('input', { type: 'text', spellcheck: 'false', autocomplete: 'off', value: s.a });
  const bIn = h('input', { type: 'text', spellcheck: 'false', autocomplete: 'off', value: s.b });
  const baseSel = h('select', {}, ...BASES.map((b) => h('option', { value: String(b), text: t(`bits.base.${b}`), selected: Number(s.base) === b })));
  const opSel = h('select', {}, ...OPS.map((o) => h('option', { value: o, text: t(`bits.op.${o}`), selected: s.op === o })));
  const bField = field(t('bits.opB'), bIn);
  const aGrid = h('div.stack.tight');
  const rGrid = h('div.stack.tight');
  const rows = h('div.stack.tight');

  const fail = (code, params) => { err.textContent = t(`bits.err.${code}`, params); err.style.display = ''; };

  const width = () => widthOf(s.width);
  const signed = () => !!s.signed;
  const base = () => Number(s.base) || 16;

  const render = () => {
    err.style.display = 'none';
    const w = width();
    bField.style.display = s.op === 'not' ? 'none' : '';
    bIn.placeholder = isShiftOp(s.op) ? t('bits.amountPlaceholder', { n: w }) : t('bits.opBPlaceholder');

    let a;
    try { a = parsePattern(aIn.value, base(), w, signed()); }
    catch (e) {
      fail(e.message === 'range' ? 'range' : e.message === 'digit' ? 'digit' : 'empty',
        { min: MIN(w, signed()).toString(), max: MAX(w, signed()).toString(), base: base() });
      aGrid.replaceChildren(); rGrid.replaceChildren(); rows.replaceChildren();
      return;
    }
    if (a === null) { aGrid.replaceChildren(); rGrid.replaceChildren(); rows.replaceChildren(); return; }

    let b = 0n;
    if (s.op !== 'not') {
      if (isShiftOp(s.op)) {
        const n = Number(String(bIn.value).trim());
        if (!Number.isFinite(n) || n < 0) { fail('amount', { n: w }); return; }
        b = BigInt(Math.min(Math.trunc(n), w));
      } else {
        try {
          const parsed = parsePattern(bIn.value, base(), w, signed());
          b = parsed === null ? 0n : parsed;
        } catch (e) {
          fail(e.message === 'range' ? 'range' : e.message === 'digit' ? 'digit' : 'empty',
            { min: MIN(w, signed()).toString(), max: MAX(w, signed()).toString(), base: base() });
          return;
        }
      }
    }

    const result = apply(s.op, a, b, w);
    const bitsA = bitsOf(a, w);
    const bitsR = bitsOf(result, w);

    aGrid.replaceChildren(
      h('div.bit-caption', { text: t('bits.gridA') }),
      bitGrid(bitsA, () => 'int', (i) => {
        const next = toggleIntBit(a, i, w);
        aIn.value = format(next, base(), w, signed());
        s.a = aIn.value;
        render();
      }),
    );
    rGrid.replaceChildren(
      h('div.bit-caption', { text: t('bits.gridR') }),
      bitGrid(bitsR, () => 'int.ro', () => toast(t('bits.resultReadOnly'))),
    );

    const v = read(result, w, signed());
    rows.replaceChildren(
      copyRow(t('bits.base.10'), v.toString(10), h('span.chip', { text: t(signed() ? 'bits.signed' : 'bits.unsigned') })),
      copyRow(t('bits.base.16'), `0x${hexOf(result, w)}`),
      copyRow(t('bits.base.8'), `0o${format(result, 8, w, false)}`),
      copyRow(t('bits.base.2'), group(bitsR, 8)),
      row(t('bits.popcount'), t('bits.popcountVal', { n: num(popcount(result, w)), total: w })),
    );
  };

  aIn.addEventListener('input', () => { s.a = aIn.value; render(); });
  bIn.addEventListener('input', () => { s.b = bIn.value; render(); });
  baseSel.addEventListener('change', () => { s.base = Number(baseSel.value); render(); });
  opSel.addEventListener('change', () => { s.op = opSel.value; render(); });

  const widthSeg = segmented(WIDTHS.map((w) => ({ value: w, label: t('bits.widthN', { n: w }) })), width(), (w) => { s.width = w; render(); });
  const signSeg = segmented(
    [{ value: false, label: t('bits.unsigned') }, { value: true, label: t('bits.signed') }],
    signed(), (v) => { s.signed = v; render(); },
  );

  const menu = h('div.stack', {},
    widthSeg, signSeg,
    h('div.grid2', {},
      field(t('bits.opA'), aIn),
      field(t('bits.inBase'), baseSel),
      field(t('bits.operation'), opSel),
      bField,
    ),
    err,
  );
  const stage = h('div.stack', {}, aGrid, rGrid, rows);
  render();
  return { menu, stage };
}

/* ---------------------------------- tool ---------------------------------- */

export default {
  id: 'ieee754',
  mount(root) {
    const { s } = store('tool.ieee754', {
      tab: 'float', fmt: 'binary64', dec: '0.1', raw: '',
      width: 32, signed: false, a: 'ff', b: '4', base: 16, op: 'and',
    });
    if (!FORMATS[s.fmt]) s.fmt = 'binary64';
    if (!OPS.includes(s.op)) s.op = 'and';
    if (!BASES.includes(Number(s.base))) s.base = 16;
    if (!WIDTHS.includes(Number(s.width))) s.width = 32;

    // Les deux lectures du motif sont deux menus ; le menu ouvert choisit la
    // vue de droite. L'aide garde la dernière vue.
    const views = {};
    const view = (tab) => (views[tab] ??= tab === 'int' ? intView(s) : floatView(s));
    const stage = h('div.stack');
    const show = (tab) => {
      s.tab = tab;
      stage.replaceChildren(view(tab).stage);
    };
    const wb = workbench({
      id: 'ieee754',
      sections: [
        { id: 'float', label: t('bits.tab.float'), icon: 'binary', body: () => view('float').menu },
        { id: 'int', label: t('bits.tab.int'), icon: 'hash', body: () => view('int').menu },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: () => [h('p', { text: t('bits.floatNote') }), h('p', { text: t('bits.intNote') })] },
      ],
      stage,
      stageScroll: 'scroll',
      onSelect: (id) => { if (id === 'float' || id === 'int') show(id); },
    });
    const tab = s.tab === 'int' ? 'int' : 'float';
    if (wb.current !== tab) wb.select(tab);
    root.append(wb.el);
  },
};
