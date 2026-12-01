/* Générateur de préfixe IPv6 unique local (RFC 4193).
   Le calcul est dans `lib/ula.js` ; ce module ne fait que du DOM.

   Le voisin `cidr` lit un réseau existant, celui-ci en produit un : les deux
   gestes ne se mélangent pas, et rien n'est saisi ici qui vaille d'être
   persisté au-delà des réglages d'affichage. */

import { h, field, copy, download, toast, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { t, raw, num } from '../i18n.js';
import {
  MAX_EXAMPLES, MAX_PREFIXES, MAX_SUBNET_INDEX, SUBNET_COUNT,
  clampCount, generate, parseSubnetIndex, subnetsOf,
} from '../lib/ula.js';
import { workbench, wbGroup } from '../workbench.js';

/** Une ligne « libellé, valeur monospace, copie », comme chez `cidr`. */
const line = (label, value, extra) => h('div.row', { style: { gap: 'var(--sp-3)' } },
  h('span', { text: label, style: { minWidth: '150px', fontSize: '12.5px', color: 'var(--fg-muted)', fontWeight: '600' } }),
  h('code', { text: value, style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '13.5px' } }),
  extra ? h('span.chip', { text: extra }) : null,
  h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(value) }));

export default {
  id: 'ula',
  mount(root) {
    const { s } = store('tool.ula', { count: 3, start: '0', examples: 8, long: false });

    let prefixes = [];

    const count = h('input', { type: 'number', min: '1', max: String(MAX_PREFIXES), value: String(clampCount(s.count, MAX_PREFIXES, 3)) });
    const examples = h('input', { type: 'number', min: '1', max: String(MAX_EXAMPLES), value: String(clampCount(s.examples, MAX_EXAMPLES, 8)) });
    const start = h('input', { type: 'text', spellcheck: 'false', value: String(s.start ?? '0'), placeholder: '0' });
    start.style.fontFamily = 'var(--font-mono)';

    const list = h('div.stack.tight');
    const split = h('div.stack.tight');
    const splitHead = h('div.row');

    const renderSplit = () => {
      split.replaceChildren(); splitHead.replaceChildren();
      const first = prefixes[0];
      if (!first) return;
      let from;
      try { from = parseSubnetIndex(start.value); }
      catch (e) { split.appendChild(h('div.out.err', { text: e.message })); return; }
      splitHead.append(
        h('span.chip.accent', { text: t('ula.splitOf', { prefix: first.compressed }) }),
        h('span.chip', { text: t('ula.subnetCount', { n: num(SUBNET_COUNT) }) }));
      for (const sub of subnetsOf(first.id, from, clampCount(examples.value, MAX_EXAMPLES, 8))) {
        split.appendChild(line(`${t('ula.subnet')} ${sub.label}`, sub.compressed));
      }
    };

    const allText = () => prefixes.map((p) => (s.long ? p.long : p.compressed)).join('\n');

    const render = () => {
      list.replaceChildren();
      for (const p of prefixes) {
        list.append(
          line(t('ula.prefix'), p.compressed, t('ula.globalId', { id: p.globalId })),
          line(t('ula.longForm'), p.long));
      }
      renderSplit();
    };

    const regenerate = () => {
      prefixes = generate(clampCount(count.value, MAX_PREFIXES, 3));
      render();
    };

    count.addEventListener('input', () => { s.count = clampCount(count.value, MAX_PREFIXES, 3); regenerate(); });
    examples.addEventListener('input', () => { s.examples = clampCount(examples.value, MAX_EXAMPLES, 8); renderSplit(); });
    start.addEventListener('input', () => { s.start = start.value.slice(0, 8); renderSplit(); });

    const wb = workbench({
      id: 'ula',
      sections: [
        {
          id: 'options', label: t('wb.sec.options'), icon: 'settings',
          body: [
            field(t('ula.count'), count),
            field(t('ula.start'), start, t('ula.startHint', { max: MAX_SUBNET_INDEX.toString(16) })),
            field(t('ula.examples'), examples),
            toggleRow(t('ula.longExport'), s, 'long'),
          ],
        },
        {
          id: 'help', label: t('wb.sec.help'), icon: 'book',
          body: wbGroup(t('ula.rulesTitle'), ...raw('ula.rules').map((r) => h('p', { text: r }))),
        },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'refresh', onclick: regenerate }, t('ula.regenerate')),
        h('button.btn', { type: 'button', icon: 'copy', onclick: () => copy(allText(), t('ula.listCopied')) }, t('ula.copyAll')),
        h('button.btn.ghost', {
          type: 'button',
          icon: 'download',
          onclick: () => (prefixes.length ? download(t('ula.filename'), allText(), 'text/plain') : toast(t('ula.nothingToExport'), 'err')),
        }, t('ula.export')),
      ],
      stage: h('div.stack', {},
        h('section.card', {}, h('div.card-body', {}, list)),
        splitHead,
        h('section.card', {}, h('div.card-body', {}, split))),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    regenerate();
  },
};
