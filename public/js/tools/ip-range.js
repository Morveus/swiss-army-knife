/* Plage IPv4 ↔ blocs CIDR.

   Trois usages du même calcul : décomposer une plage en blocs alignés
   minimaux, détailler un bloc, et agréger une liste collée. Toute la logique
   vit dans `lib/iprange.js` (pure, testée) ; il ne reste ici que l'interface.

   L'affichage est bâti par `createElement` / `textContent` (aucun `innerHTML`)
   et tout ce qui est saisi passe par le parseur borné de la bibliothèque. */

import { h, field, copy, output, segmented } from '../ui.js';
import { store } from '../store.js';
import { t, tn, num } from '../i18n.js';
import {
  MAX_ENTRIES, cidrToRange, formatBlock, formatIp, mergeRanges, parseCidrBlock,
  parseIp, parseList, pasteForms, rangeToCidrs, totalOf, FORM_IDS,
} from '../lib/iprange.js';
import { workbench } from '../workbench.js';

const mono = { fontFamily: 'var(--font-mono)' };

const row = (label, value, extra) => h('div.row', { style: { gap: 'var(--sp-3)' } },
  h('span', { text: label, style: { minWidth: '170px', fontSize: '12.5px', color: 'var(--fg-muted)', fontWeight: '600' } }),
  h('code', { text: value, style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '13.5px' } }),
  extra ? h('span.chip', { text: extra }) : null,
  h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(value) }));

/** La liste des blocs, chacun avec sa taille, suivie du total. */
function blockList(blocks) {
  const wrap = h('div.stack.tight');
  for (const b of blocks) {
    const text = formatBlock(b);
    wrap.appendChild(h('div.row', { style: { gap: 'var(--sp-2)' } },
      h('code', { text, style: { flex: '1', overflowWrap: 'anywhere', fontSize: '14px' } }),
      h('span.chip', { text: tn('iprange.addresses', b.count) }),
      h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(text) })));
  }
  wrap.appendChild(h('div.row', { style: { gap: 'var(--sp-2)' } },
    h('span.chip.accent', { text: tn('iprange.blockCount', blocks.length) }),
    h('span.chip', { text: tn('iprange.total', totalOf(blocks)) })));
  return wrap;
}

/** Le bloc « formes prêtes à coller », partagé par les trois modes. */
function formsPanel(s, getBlocks) {
  const out = output(t('iprange.formsPlaceholder'));
  out.style.whiteSpace = 'pre-wrap';
  const render = () => {
    const blocks = getBlocks();
    if (!blocks.length) { out.set(''); return; }
    out.set(pasteForms(blocks)[s.form] ?? '');
  };
  const picker = segmented(FORM_IDS.map((id) => ({ value: id, label: t(`iprange.form.${id}`) })), s.form,
    (v) => { s.form = v; render(); });
  const panel = h('div.stack.tight', {},
    h('div.row', { style: { gap: 'var(--sp-2)' } },
      picker,
      h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(out.textContent) })),
    out);
  panel.render = render;
  return panel;
}

export default {
  id: 'ip-range',
  mount(root) {
    const { s } = store('tool.ip-range', {
      mode: 'range', first: '192.168.1.10', last: '192.168.3.200',
      cidr: '10.0.33.0/22', list: '10.0.0.0/24\n10.0.1.0/24\n10.0.1.128 - 10.0.2.55\n192.168.4.0/23',
      form: 'list',
    });
    if (!['range', 'cidr', 'merge'].includes(s.mode)) s.mode = 'range';
    if (!FORM_IDS.includes(s.form)) s.form = 'list';

    /* ----------------------------- Plage → CIDR ----------------------------- */

    let rangeBlocks = [];
    const firstInput = h('input', { type: 'text', spellcheck: 'false', value: s.first, placeholder: '192.168.1.10', style: mono });
    const lastInput = h('input', { type: 'text', spellcheck: 'false', value: s.last, placeholder: '192.168.3.200', style: mono });
    const rangeOut = h('div.stack.tight');
    const rangeForms = formsPanel(s, () => rangeBlocks);

    const renderRange = () => {
      rangeOut.replaceChildren();
      rangeBlocks = [];
      try {
        const a = parseIp(firstInput.value);
        const b = parseIp(lastInput.value);
        rangeBlocks = rangeToCidrs(a, b);
        rangeOut.appendChild(blockList(rangeBlocks));
      } catch (e) {
        rangeOut.appendChild(h('div.out.err', { text: e.message }));
      }
      rangeForms.render();
    };

    const preset = (a, b) => h('button.btn.sm.ghost', {
      type: 'button', text: `${a} – ${b}`,
      onclick: () => { firstInput.value = a; lastInput.value = b; s.first = a; s.last = b; renderRange(); },
    });

    firstInput.addEventListener('input', () => { s.first = firstInput.value; renderRange(); });
    lastInput.addEventListener('input', () => { s.last = lastInput.value; renderRange(); });

    const rangeInputs = [
      field(t('iprange.first'), firstInput),
      field(t('iprange.last'), lastInput),
      h('div.row', {},
        preset('192.168.1.10', '192.168.3.200'),
        preset('10.0.0.5', '10.0.0.9'),
        preset('0.0.0.0', '255.255.255.255'),
        preset('172.16.0.1', '172.16.0.1')),
    ];
    const rangePane = h('div.stack', {},
      h('section.card', {}, h('div.card-body', {}, rangeOut)),
      rangeForms);

    /* ----------------------------- CIDR → plage ----------------------------- */

    let cidrBlocks = [];
    const cidrInput = h('input', { type: 'text', spellcheck: 'false', value: s.cidr, placeholder: '10.0.33.0/22', style: mono });
    const cidrOut = h('div.stack.tight');
    const cidrForms = formsPanel(s, () => cidrBlocks);

    const renderCidr = () => {
      cidrOut.replaceChildren();
      cidrBlocks = [];
      let block;
      try { block = parseCidrBlock(cidrInput.value); }
      catch (e) { cidrOut.appendChild(h('div.out.err', { text: e.message })); cidrForms.render(); return; }
      const n = cidrToRange(block);
      cidrBlocks = [{ base: n.base, prefix: n.prefix, count: n.count }];
      if (!block.aligned) {
        cidrOut.appendChild(h('div.row', {}, h('span.chip', { text: t('iprange.realigned', { block: formatBlock(n) }) })));
      }
      cidrOut.append(
        row(t('iprange.block'), formatBlock(n)),
        row(t('iprange.first'), formatIp(n.first)),
        row(t('iprange.last'), formatIp(n.last)),
        row(t('iprange.rangeForm'), `${formatIp(n.first)} - ${formatIp(n.last)}`),
        row(t('iprange.count'), num(n.count), tn('iprange.usable', n.usable)),
        row(t('iprange.mask'), formatIp(n.mask), `/${n.prefix}`),
        row(t('iprange.wildcard'), formatIp(n.wildcard)),
        row(t('iprange.usableRange'), `${formatIp(n.usableFirst)} - ${formatIp(n.usableLast)}`),
      );
      cidrForms.render();
    };
    cidrInput.addEventListener('input', () => { s.cidr = cidrInput.value; renderCidr(); });

    const cidrInputs = [
      field(t('iprange.cidrInput'), cidrInput, t('iprange.cidrHint')),
      h('div.row', {}, ...['10.0.33.0/22', '192.168.1.0/24', '0.0.0.0/0', '203.0.113.7/31', '198.51.100.42/32'].map((v) =>
        h('button.btn.sm.ghost', { type: 'button', text: v, onclick: () => { cidrInput.value = v; s.cidr = v; renderCidr(); } }))),
    ];
    const cidrPane = h('div.stack', {},
      h('section.card', {}, h('div.card-body', {}, cidrOut)),
      cidrForms);

    /* -------------------------------- Fusion -------------------------------- */

    let mergeBlocks = [];
    const listInput = h('textarea', { rows: '7', spellcheck: 'false', placeholder: t('iprange.listPlaceholder'), style: mono });
    listInput.value = s.list;
    const mergeOut = h('div.stack.tight');
    const mergeForms = formsPanel(s, () => mergeBlocks);

    const renderMerge = () => {
      mergeOut.replaceChildren();
      mergeBlocks = [];
      let parsed;
      try { parsed = parseList(listInput.value); }
      catch (e) { mergeOut.appendChild(h('div.out.err', { text: e.message })); mergeForms.render(); return; }

      for (const err of parsed.errors) {
        mergeOut.appendChild(h('div.out.err', { text: `${err.source} · ${err.message}` }));
      }
      if (!parsed.entries.length) { mergeForms.render(); return; }

      const { merged, overlaps } = mergeRanges(parsed.entries);
      for (const o of overlaps) {
        mergeOut.appendChild(h('div.row', {},
          h('span.chip.accent', { text: t('iprange.overlap', { a: o.a.label, b: o.b.label }) })));
      }
      for (const m of merged) {
        const blocks = rangeToCidrs(m.first, m.last);
        mergeBlocks.push(...blocks);
        mergeOut.appendChild(h('div.stack.tight', {},
          h('div.row', { style: { gap: 'var(--sp-2)' } },
            h('code', { text: `${formatIp(m.first)} – ${formatIp(m.last)}`, style: { flex: '1', overflowWrap: 'anywhere', fontSize: '14px' } }),
            h('span.chip', { text: tn('iprange.addresses', m.count) }),
            h('span.chip', { text: tn('iprange.from', m.sources.length) })),
          h('div.row', {}, ...blocks.map((b) => h('span.chip', { text: formatBlock(b) })))));
      }
      mergeOut.appendChild(h('div.row', { style: { gap: 'var(--sp-2)' } },
        h('span.chip.accent', { text: tn('iprange.mergedCount', merged.length) }),
        h('span.chip', { text: tn('iprange.blockCount', mergeBlocks.length) }),
        h('span.chip', { text: tn('iprange.total', totalOf(mergeBlocks)) })));
      mergeForms.render();
    };
    listInput.addEventListener('input', () => { s.list = listInput.value; renderMerge(); });

    const mergeInputs = [field(t('iprange.list'), listInput, t('iprange.listHint', { max: num(MAX_ENTRIES) }))];
    const mergePane = h('div.stack', {},
      h('section.card', {}, h('div.card-body', {}, mergeOut)),
      mergeForms);

    /* -------------------------------- Montage -------------------------------- */

    // Chaque mode est un menu : ses saisies à gauche, ses blocs à droite.
    const panes = { range: rangePane, cidr: cidrPane, merge: mergePane };
    const inputs = { range: rangeInputs, cidr: cidrInputs, merge: mergeInputs };
    const icons = { range: 'ruler', cidr: 'network', merge: 'filter' };
    const holder = h('div');
    const show = (mode) => {
      s.mode = mode;
      holder.replaceChildren(panes[mode]);
      ({ range: renderRange, cidr: renderCidr, merge: renderMerge })[mode]();
    };

    const wb = workbench({
      id: 'ip-range',
      sections: ['range', 'cidr', 'merge'].map((id) => ({ id, label: t(`iprange.mode.${id}`), icon: icons[id], body: inputs[id] })),
      tab: s.mode,
      onSelect: show,
      stage: holder,
      stageScroll: 'scroll',
    });
    root.append(wb.el);
  },
};
