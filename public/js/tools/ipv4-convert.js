/* Conversion d'une adresse IPv4 : cinq écritures de la même valeur, chacune
   saisissable, les quatre autres suivant la frappe. Toute la logique est dans
   `lib/ipv4.js` (pure et testée) ; il ne reste ici que l'interface.

   Le champ en cours de frappe n'est jamais réécrit : remplacer sa valeur par
   la forme canonique déplacerait le curseur au bout à chaque touche. */

import { h, field, copy } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { workbench } from '../workbench.js';
import { FORMATS, MAX_INPUT, convert, formatIpv4 } from '../lib/ipv4.js';

const PLACEHOLDERS = {
  dotted: '192.168.1.1',
  decimal: '3232235777',
  hex: '0xC0A80101',
  octal: '0o30052000401',
  binary: '11000000.10101000.00000001.00000001',
};

const EXAMPLES = ['192.168.1.1', '10.0.33.42', '127.0.0.1', '169.254.10.5', '8.8.8.8', '224.0.0.251'];

export default {
  id: 'ipv4-convert',
  mount(root) {
    const { s } = store('tool.ipv4-convert', { input: '192.168.1.1', format: 'dotted' });
    if (!FORMATS.includes(s.format)) s.format = 'dotted';

    const err = h('div.out.err', { style: { display: 'none' } });
    const rows = h('div.stack.tight');
    const inputs = new Map();

    const line = (label, value, extra) => h('div.row', { style: { gap: 'var(--sp-3)' } },
      h('span', { text: label, style: { minWidth: '150px', fontSize: '12.5px', color: 'var(--fg-muted)', fontWeight: '600' } }),
      h('code', { text: value, style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '13.5px' } }),
      extra ? h('span.chip', { text: extra }) : null,
      h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(value) }));

    /** `typing` est le champ qu'on ne réécrit pas ; null quand tout est réécrit. */
    const render = (typing) => {
      rows.replaceChildren();
      let out;
      try { out = convert(s.input, s.format); }
      catch (e) {
        err.textContent = e.message;
        err.style.display = '';
        for (const [id, el] of inputs) if (id !== typing) el.value = '';
        return;
      }
      err.style.display = 'none';
      for (const [id, el] of inputs) if (id !== typing) el.value = out.forms[id];

      rows.append(
        line(t('ipv4.kind'), out.kind === 'public' ? t('ipv4.kind.public') : `${t(`ipv4.kind.${out.kind}`)} · ${out.block}`,
          t(out.global ? 'ipv4.routable' : 'ipv4.notRoutable')),
        line(t('ipv4.mapped'), out.mapped),
        line(t('ipv4.mappedHextets'), out.mappedHextets),
        line(t('ipv4.arpa'), out.arpa),
      );
    };

    const fields = FORMATS.map((id) => {
      const el = h('input', {
        type: 'text', spellcheck: 'false', autocomplete: 'off', maxlength: String(MAX_INPUT),
        placeholder: PLACEHOLDERS[id],
      });
      el.style.fontFamily = 'var(--font-mono)';
      el.addEventListener('input', () => { s.input = el.value; s.format = id; render(id); });
      inputs.set(id, el);
      return field(t(`ipv4.form.${id}`), el, t(`ipv4.hint.${id}`));
    });

    const pick = (value) => { s.input = value; s.format = 'dotted'; render(null); };

    const wb = workbench({
      id: 'ipv4-convert',
      railWidth: 340,
      sections: [{
        id: 'input', label: t('wb.sec.input'), icon: 'network',
        body: [
          h('div.row', {}, ...EXAMPLES.map((v) =>
            h('button.btn.sm.ghost', { type: 'button', text: v, onclick: () => pick(v) }))),
          ...fields,
        ],
      }],
      stage: h('div.stack', {}, err, h('section.card', {}, h('div.card-body', {}, rows))),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    // Une valeur reprise du stockage peut avoir été écrite dans un format qui
    // n'est plus celui du champ : on la relit avant de peupler quoi que ce soit.
    try { s.input = formatIpv4(convert(s.input, s.format).value, s.format); } catch { /* laissée telle quelle, l'erreur s'affichera */ }
    inputs.get(s.format).value = s.input;
    render(s.format);
  },
};
