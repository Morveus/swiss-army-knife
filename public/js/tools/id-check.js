/* Validateurs d'identifiants : ce module ne fait que brancher `lib/idcheck.js`
   sur le DOM. Tout passe par `h()` et `textContent`, donc rien de ce qui est
   collé n'est jamais interprété comme du balisage.

   Une différence assumée avec les outils voisins : **rien n'est enregistré**.
   Un IBAN ou un NIR collé ici est une donnée personnelle, il n'a pas à
   survivre à la fermeture de l'onglet. Seul le validateur choisi — qui ne dit
   rien de personne — est persisté. */

import { h, field, copy } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { workbench, wbGroup } from '../workbench.js';
import {
  analyse, best, KINDS, TEST_CARDS, MAX_INPUT, VAT_CHECKED, VAT_FORMAT_ONLY,
} from '../lib/idcheck.js';

/* Champs affichés quand le résultat les porte, dans cet ordre : la lecture
   suit la découpe de l'identifiant, pas l'ordre d'écriture du code. */
const FIELDS = [
  'country', 'bank', 'branch', 'account', 'bban', 'ribKey',
  'network', 'siren', 'nic', 'body', 'prefix', 'isbn13',
  'sex', 'year', 'month', 'dept', 'commune', 'order',
];

/* Exemples : tous fabriqués ou publiés comme jeux d'essai. Aucun ne désigne
   un compte, une carte ou une personne. */
const SAMPLES = [
  { key: 'iban', value: 'FR14 2004 1010 0505 0001 3M02 606' },
  { key: 'card', value: '4242 4242 4242 4242' },
  { key: 'ean13', value: '4006381333931' },
  { key: 'isbn10', value: '0-8044-2957-X' },
  { key: 'siret', value: '552 100 554 00013' },
  { key: 'vat', value: 'FR40 303 265 045' },
  { key: 'nir', value: '1 84 12 76 451 089 46' },
];

const mono = { fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere' };

const kindLabel = (r) => t(`idc.kind.${r.kind}`);

export default {
  id: 'id-check',
  mount(root) {
    // Seul le validateur choisi est persisté : la saisie, elle, reste en mémoire.
    const { s } = store('tool.id-check', { kind: 'auto' });
    if (!KINDS.includes(s.kind)) s.kind = 'auto';

    let report = analyse('', s.kind);

    const input = h('input', {
      type: 'text', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off',
      maxlength: String(MAX_INPUT), placeholder: t('idc.placeholder'),
    });
    input.style.fontFamily = 'var(--font-mono)';

    const picker = h('select', {},
      ...KINDS.map((k) => h('option', { value: k, text: t(`idc.kind.${k}`), selected: k === s.kind })));

    const verdict = h('div.stack.tight');
    const details = h('div');
    const others = h('div.stack.tight');

    /* ------------------------------ Rendu ------------------------------ */

    /* « Forme valide », jamais « valide » tout court : l'outil vérifie une
       somme de contrôle, il n'atteste l'existence de rien. */
    const chip = (r) => h('span.chip', {
      class: r.ok ? 'ok' : 'danger',
      text: r.ok ? t('idc.formOk') : t('idc.formBad'),
    });

    const fieldRows = (r) => FIELDS.filter((k) => r[k] !== undefined && r[k] !== null && r[k] !== '')
      .map((k) => h('tr', {},
        h('td', { text: t(`idc.f.${k}`), style: { color: 'var(--fg-dim)' } }),
        h('td.mono', { text: k === 'network' ? t(`idc.net.${r[k]}`) : String(r[k]), style: mono })));

    /** L'explication du calcul : c'est elle qui rend un refus utile. */
    const explanation = (r) => {
      if (r.ok || !r.explain) return null;
      const { rule, expected, given } = r.explain;
      return h('div.stack.tight', {},
        h('p', { text: t(`idc.rule.${rule}`), style: { margin: '0' } }),
        h('p.note', {
          text: t('idc.expectedGiven', { expected: String(expected ?? '-'), given: String(given ?? '-') }),
        }));
    };

    const renderVerdict = () => {
      verdict.replaceChildren();
      details.replaceChildren();
      others.replaceChildren();

      if (report.empty) {
        verdict.append(h('div.empty', { text: t('idc.empty') }));
        others.append(h('p.note', { text: t('idc.othersNone') }));
        return;
      }
      if (report.reason === 'charset') {
        verdict.append(h('div.empty', { text: t('idc.badCharset') }));
        return;
      }
      const r = best(report);
      if (!r) {
        verdict.append(h('div.empty', { text: t('idc.noneApply') }));
        others.append(h('p.note', { text: t('idc.othersNone') }));
        return;
      }

      verdict.append(
        h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'center', flexWrap: 'wrap' } },
          chip(r),
          h('strong', { text: kindLabel(r) }),
          r.test ? h('span.chip', { text: t('idc.testCard') }) : null,
          h('button.btn.sm.ghost.icon', {
            type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(r.value),
          })),
        h('code', { text: r.formatted || r.value, style: { ...mono, fontSize: '15px' } }),
        r.ok ? null : h('p', { text: t(`idc.bad.${r.reason}`), style: { margin: '0' } }),
        r.note ? h('p.note', { text: t(`idc.note.${r.note}`) }) : null,
        explanation(r),
        report.truncated ? h('p.note', { text: t('idc.truncated', { n: num(MAX_INPUT) }) }) : null,
      );

      const rows = fieldRows(r);
      if (rows.length) {
        details.append(h('table.tbl', {}, h('tbody', {}, ...rows)));
      } else {
        details.append(h('div.empty', { text: t('idc.noFields') }));
      }

      const rest = report.results.slice(1);
      if (!rest.length) {
        others.append(h('p.note', { text: t('idc.othersNone') }));
        return;
      }
      others.append(
        h('p.note', { text: t('idc.othersHint') }),
        ...rest.map((x) => h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'center' } },
          chip(x),
          h('span', { text: kindLabel(x) }),
          x.ok ? null : h('span.note', { text: t(`idc.bad.${x.reason}`) }))),
      );
    };

    const render = () => {
      report = analyse(input.value, s.kind);
      renderVerdict();
    };

    input.addEventListener('input', render);
    picker.addEventListener('change', () => {
      s.kind = KINDS.includes(picker.value) ? picker.value : 'auto';
      render();
    });

    const actions = h('div.row', { style: { flexWrap: 'wrap' } },
      ...SAMPLES.map((sample) => h('button.btn.sm.ghost', {
        type: 'button',
        onclick: () => { input.value = sample.value; render(); input.focus(); },
      }, t(`idc.sample.${sample.key}`))),
      h('button.btn.sm.ghost', {
        type: 'button', icon: 'trash',
        onclick: () => { input.value = ''; render(); input.focus(); },
      }, t('conv.clear')),
    );

    /* --------------------- Références (cartes, TVA) --------------------- */

    const testTable = h('table.tbl', {},
      h('thead', {}, h('tr', {},
        h('th', { text: t('idc.colNumber') }),
        h('th', { text: t('idc.colNetwork') }),
        h('th', { text: '' }))),
      h('tbody', {}, ...TEST_CARDS.map((c) => h('tr', {},
        h('td.mono', { text: c.number, style: mono }),
        h('td', { text: t(`idc.net.${c.network}`) }),
        h('td', {}, h('button.btn.sm.ghost', {
          type: 'button',
          onclick: () => { input.value = c.number; render(); },
        }, t('idc.use')))))));

    const vatTable = h('div.stack.tight', {},
      h('p', { text: t('idc.vatChecked', { list: VAT_CHECKED.join(', ') }), style: { margin: '0' } }),
      h('p.note', { text: t('idc.vatFormatOnlyList', { list: VAT_FORMAT_ONLY.join(', ') }) }));

    /* ------------------------------- Vue ------------------------------- */

    const wb = workbench({
      id: 'id-check',
      railWidth: 340,
      sections: [
        { id: 'input', label: t('wb.sec.input'), icon: 'type', body: [
          field(t('idc.input'), input, t('idc.inputHint')),
          field(t('idc.kindLabel'), picker, t('idc.kindHint')),
          actions,
        ] },
        { id: 'cards', label: t('idc.testCardsShort'), icon: 'checklist', body: [
          h('p.note', { text: t('idc.testCardsHint') }),
          h('div', { style: { overflowX: 'auto' } }, testTable),
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          wbGroup(t('idc.vatCoverage'), vatTable),
          wbGroup(null, h('p.note', { text: t('idc.disclaimer') }), h('p.note', { text: t('idc.privacy') })),
        ] },
      ],
      stage: h('div.stack', {},
        h('label.field', {}, t('idc.result'), verdict),
        details,
        wbGroup(t('idc.others'), others)),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    render();
  },
};
