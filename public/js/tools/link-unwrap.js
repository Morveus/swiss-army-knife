/* Décodeur de liens de protection : ce module ne fait que brancher
   `lib/link-unwrap.js` sur le DOM.

   Deux règles gouvernent l'affichage, et elles ne se négocient pas.

   L'adresse retrouvée n'est **jamais** rendue cliquable : ni `a href`, ni
   `img src`, ni préchargement — c'est un lien réputé hostile, et le seul
   geste offert est de le copier. Elle est affichée dans un `code`, comme le
   fait déjà l'analyseur de noms de domaine.

   Et tout passe par `h()` et `textContent` : rien de ce qui est collé n'est
   jamais interprété comme du balisage. */

import { h, field, copy, toast } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, tn, num } from '../i18n.js';
import { unwrapLink, MAX_INPUT } from '../lib/link-unwrap.js';
import { decomposeTable } from './url.js';

const mono = { fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere' };
const dim = { color: 'var(--fg-dim)', fontSize: '12.5px' };

const OK_COLOR = 'var(--ok, #2a2)';
const WARN_COLOR = 'var(--warn, #b70)';
const ERR_COLOR = 'var(--err, #d33)';

/* Un refus ne se vaut pas l'autre : « opaque » est le comportement normal de
   Mimecast, pas une panne. */
const REASON_COLOR = {
  opaque: WARN_COLOR,
  capped: WARN_COLOR,
  loop: WARN_COLOR,
};

export default {
  id: 'link-unwrap',
  mount(root) {
    const { s } = store('tool.link-unwrap', { input: t('unwrap.sample') });

    let result = unwrapLink('');

    const ta = h('textarea', {
      rows: '5', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off',
      maxlength: String(MAX_INPUT),
      placeholder: t('unwrap.placeholder'),
      value: typeof s.input === 'string' ? s.input : '',
    });
    ta.style.fontFamily = 'var(--font-mono)';

    const verdict = h('div.stack.tight');
    const chain = h('div');
    const dropped = h('div');
    const decompose = h('div');
    const notes = h('p.wb-note');

    /* -------------------------------- Verdict -------------------------------- */

    const renderVerdict = () => {
      if (result.empty) {
        verdict.replaceChildren(h('div.empty', { text: t('unwrap.empty') }));
        return;
      }
      if (result.reason === 'notUrl') {
        verdict.replaceChildren(h('div.empty', { text: t('unwrap.reason.notUrl') }));
        return;
      }

      const color = result.ok ? (result.safe ? OK_COLOR : ERR_COLOR)
        : (REASON_COLOR[result.reason] || ERR_COLOR);
      const headline = result.ok
        ? (result.wrapped ? t('unwrap.headline.unwrapped', { n: num(result.steps.length) }) : t('unwrap.headline.plain'))
        : t(`unwrap.reason.${result.reason}`);

      const lines = [
        h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline' } },
          h('span.chip', { text: t('unwrap.finalLabel'), style: { color, borderColor: color } }),
          h('span', { text: headline, style: { fontWeight: '600' } })),
        /* Volontairement un `code`, jamais un `a` : rien ne doit pouvoir être
           ouvert d'un clic distrait. */
        h('code', { text: result.final || '–', style: { ...mono, fontSize: '14px' } }),
      ];

      if (result.bad) {
        lines.push(h('p.note', { style: { color: ERR_COLOR } },
          t('unwrap.badValue', { value: result.bad })));
      }
      if (result.hint) {
        lines.push(h('p.note', { text: t('unwrap.hintDomain', { domain: result.hint }) }));
      }
      if (!result.safe && result.final) {
        lines.push(h('p.note', { style: { color: ERR_COLOR } },
          t('unwrap.unsafeScheme', { scheme: result.scheme || '–' })));
      }
      lines.push(h('p.note', { text: t('unwrap.notClickable') }));

      verdict.replaceChildren(...lines);
    };

    /* ------------------------------- Le chemin ------------------------------- */

    const stepRow = (step) => h('tr', {},
      h('td.mono', { text: String(step.n) }),
      h('td', {}, h('span.chip.accent', { text: t(`unwrap.gw.${step.gateway}`) })),
      h('td.mono', { text: step.to || step.from, style: mono }));

    const renderChain = () => {
      if (!result.steps.length) {
        chain.replaceChildren(h('div.empty', {
          text: result.empty ? t('unwrap.chainIdle') : t('unwrap.chainNone'),
        }));
        return;
      }
      chain.replaceChildren(h('table.tbl', {},
        h('thead', {}, h('tr', {},
          h('th', { text: t('unwrap.colStep') }),
          h('th', { text: t('unwrap.colGateway') }),
          h('th', { text: t('unwrap.colUrl') }))),
        h('tbody', {},
          h('tr', {},
            h('td.mono', { text: '0' }),
            h('td', {}, h('span.chip', { text: t('unwrap.origin') })),
            h('td.mono', { text: result.steps[0].from, style: mono })),
          ...result.steps.map(stepRow))));
    };

    /* --------------------------- Paramètres retirés --------------------------- */

    const dropRow = (d) => h('tr', {},
      h('td.mono', { text: d.name }),
      h('td', {}, h('span.chip', { text: t(`unwrap.gw.${d.gateway}`), style: dim })),
      h('td.mono', { text: d.value || '–', style: mono }),
      h('td', {}, d.personal
        ? h('span.chip', { text: t('unwrap.personal'), style: { color: WARN_COLOR, borderColor: WARN_COLOR } })
        : h('span', { text: '–', style: dim })));

    const renderDropped = () => {
      if (!result.dropped.length) {
        dropped.replaceChildren(h('div.empty', {
          text: result.empty ? t('unwrap.droppedIdle') : t('unwrap.droppedNone'),
        }));
        return;
      }
      dropped.replaceChildren(...[
        result.personalCount
          ? h('p.note', { style: { color: WARN_COLOR } }, tn('unwrap.personalNote', result.personalCount))
          : null,
        h('table.tbl', {},
          h('thead', {}, h('tr', {},
            h('th', { text: t('unwrap.colName') }),
            h('th', { text: t('unwrap.colGateway') }),
            h('th', { text: t('unwrap.colValue') }),
            h('th', { text: t('unwrap.colKind') }))),
          h('tbody', {}, ...result.dropped.map(dropRow))),
      ].filter(Boolean));
    };

    /* ------------------------------ Décomposition ------------------------------ */

    const renderDecompose = () => {
      const table = result.safe && result.final ? decomposeTable(result.final) : null;
      decompose.replaceChildren(table || h('div.empty', {
        text: result.empty ? t('unwrap.decomposeIdle') : t('unwrap.decomposeNone'),
      }));
    };

    /* --------------------------------- Rendu --------------------------------- */

    const render = () => {
      result = unwrapLink(ta.value);
      renderVerdict();
      renderChain();
      renderDropped();
      renderDecompose();
      notes.textContent = [
        result.truncated ? t('unwrap.truncated', { n: num(MAX_INPUT) }) : '',
        result.cleaned ? t('unwrap.cleaned') : '',
        t('unwrap.noNetwork'),
      ].filter(Boolean).join(' ');
    };

    ta.addEventListener('input', () => { s.input = ta.value; render(); });

    const actions = h('div.row', { style: { flexWrap: 'wrap' } },
      h('button.btn.sm', {
        type: 'button',
        icon: 'copy',
        onclick: () => (result.final ? copy(result.final) : toast(t('unwrap.nothing'), 'err')),
      }, t('unwrap.copyFinal')),
      h('button.btn.sm.ghost', {
        type: 'button',
        onclick: () => { ta.value = t('unwrap.sample'); s.input = ta.value; render(); },
      }, t('unwrap.loadSample')),
      h('button.btn.sm.ghost', {
        type: 'button',
        icon: 'trash',
        onclick: () => { ta.value = ''; s.input = ''; render(); ta.focus(); },
      }, t('conv.clear')),
    );

    const inputPanel = h('div.stack', {},
      field(t('unwrap.input'), ta, t('unwrap.inputHint')),
      actions);

    const wb = workbench({
      id: 'link-unwrap',
      sections: [
        { id: 'input', label: t('wb.sec.input'), icon: 'link', body: inputPanel },
      ],
      stageScroll: 'scroll',
      stage: h('div.wb-flow', {},
        wbGroup(t('unwrap.result'), verdict),
        wbGroup(t('unwrap.chain'), h('div', { style: { overflowX: 'auto' } }, chain)),
        wbGroup(t('unwrap.dropped'), h('div', { style: { overflowX: 'auto' } }, dropped)),
        wbGroup(t('unwrap.decompose'), h('div', { style: { overflowX: 'auto' } }, decompose)),
        notes),
    });
    root.append(wb.el);
    render();
  },
};
