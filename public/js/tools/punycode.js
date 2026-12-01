/* Punycode et noms de domaine internationalisés : ce module ne fait que
   brancher `lib/idn.js` sur le DOM.

   Deux règles gouvernent l'affichage. Tout passe par `h()` et `textContent`,
   donc rien de ce qui est collé n'est jamais interprété comme du balisage.
   Et le nom analysé n'est jamais rendu cliquable ni chargé : ni `href`, ni
   `src`, ni requête — un domaine sosie ne doit pas devenir un lien d'un
   simple passage dans l'outil. */

import { h, field, copy, toast } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import {
  analyzeDomain, rankedFindings, codePointLabel, MAX_INPUT, MAX_LABELS,
} from '../lib/idn.js';

/* Assez de caractères pour comprendre, pas de quoi noyer la page. */
const MAX_CHARS_SHOWN = 200;

const mono = { fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere' };
const dim = { color: 'var(--fg-dim)', fontSize: '12.5px' };

/** La couleur d'un niveau de risque, prise dans les variables du thème. */
const RISK_COLOR = {
  danger: 'var(--err, #d33)',
  caution: 'var(--warn, #b70)',
  info: 'var(--fg-dim)',
  safe: 'var(--ok, #2a2)',
};

const scriptName = (id) => t(`idn.script.${id}`);

/** Un constat en une phrase, dans la langue de l'interface. */
function findingText(f) {
  switch (f.kind) {
    case 'mixedScript':
      return t('idn.find.mixed', { scripts: (f.detail || '').split(' + ').map(scriptName).join(' + ') });
    case 'wholeScriptConfusable':
      return t('idn.find.whole', { look: f.detail });
    case 'confusable':
      return t('idn.find.confusable', { char: f.char, code: codePointLabel(f.cp), look: f.detail });
    case 'invisible':
      return t('idn.find.invisible', { code: codePointLabel(f.cp), kind: t(`idn.inv.${f.detail}`) });
    case 'bidi':
      return t('idn.find.bidi', { code: codePointLabel(f.cp) });
    case 'badPunycode':
      return t('idn.find.badPuny', { label: f.label });
    default:
      return t('idn.find.nonAscii', { label: f.label });
  }
}

const FINDING_RISK = {
  mixedScript: 'danger',
  wholeScriptConfusable: 'danger',
  invisible: 'danger',
  bidi: 'danger',
  confusable: 'caution',
  badPunycode: 'caution',
  nonAscii: 'info',
};

export default {
  id: 'punycode',
  mount(root) {
    const { s } = store('tool.punycode', { input: t('idn.sample') });

    let result = analyzeDomain('');

    const ta = h('textarea', {
      rows: '4', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off',
      maxlength: String(MAX_INPUT),
      placeholder: t('idn.placeholder'),
      value: typeof s.input === 'string' ? s.input : '',
    });
    ta.style.fontFamily = 'var(--font-mono)';

    const verdict = h('div.stack.tight');
    const forms = h('div.stack.tight');
    const findings = h('div.stack.tight');
    const labelTable = h('div');
    const charTable = h('div');
    const notes = h('p.wb-note');

    /* -------------------------- Les deux formes -------------------------- */

    const formRow = (label, value, hint) => h('div.stack.tight', { style: { gap: '2px' } },
      h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline' } },
        h('strong', { text: label }),
        h('button.btn.sm.ghost.icon', {
          type: 'button',
          icon: 'copy',
          title: t('ui.copy'),
          onclick: () => (value ? copy(value) : toast(t('idn.nothing'), 'err')),
        })),
      /* Volontairement un `code`, jamais un `a` : le nom ne doit pas devenir
         cliquable. */
      h('code', { text: value || '-', style: { ...mono, fontSize: '14px' } }),
      hint ? h('span', { text: hint, style: dim }) : null);

    const renderForms = () => {
      forms.replaceChildren(
        formRow(t('idn.unicodeForm'), result.unicode, t('idn.unicodeHint')),
        formRow(t('idn.asciiForm'), result.ascii, t('idn.asciiHint')),
      );
    };

    /* ------------------------------ Verdict ------------------------------ */

    const renderVerdict = () => {
      if (result.empty) {
        verdict.replaceChildren(h('div.empty', { text: t('idn.empty') }));
        return;
      }
      const color = RISK_COLOR[result.risk] || RISK_COLOR.info;
      verdict.replaceChildren(
        h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline' } },
          h('span.chip', { text: t(`idn.risk.${result.risk}`), style: { color, borderColor: color } }),
          h('span', { text: t(`idn.verdict.${result.risk}`), style: { fontWeight: '600' } })),
        h('p.note', {
          text: [
            t('idn.labelCount', { n: num(result.labels.length) }),
            result.scripts.length
              ? t('idn.scriptList', { scripts: result.scripts.map(scriptName).join(', ') })
              : '',
            result.ok ? '' : t(`idn.err.${result.reason}`),
          ].filter(Boolean).join(' '),
        }),
      );
    };

    /* ------------------------------ Constats ------------------------------ */

    const renderFindings = () => {
      const list = rankedFindings(result);
      if (!list.length) {
        findings.replaceChildren(h('div.empty', {
          text: result.empty ? t('idn.findingsIdle') : t('idn.findingsNone'),
        }));
        return;
      }
      findings.replaceChildren(...list.map((f) => {
        const color = RISK_COLOR[FINDING_RISK[f.kind] || 'info'];
        return h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline' } },
          h('span.chip', { text: t(`idn.kind.${f.kind}`), style: { color, borderColor: color } }),
          h('span', { text: findingText(f) }));
      }));
    };

    /* ----------------------------- Étiquettes ----------------------------- */

    const labelRow = (l) => h('tr', {},
      h('td.mono', { text: l.unicode || '-' }),
      h('td.mono', { text: l.ascii || '-' }),
      h('td', { text: l.scripts.length ? l.scripts.map(scriptName).join(', ') : '-', style: dim }),
      h('td', {}, h('span.chip', {
        text: t(`idn.risk.${l.risk}`),
        style: { color: RISK_COLOR[l.risk], borderColor: RISK_COLOR[l.risk] },
      })));

    const renderLabels = () => {
      if (!result.labels.length) {
        labelTable.replaceChildren(h('div.empty', { text: t('idn.labelsNone') }));
        return;
      }
      labelTable.replaceChildren(h('table.tbl', {},
        h('thead', {}, h('tr', {},
          h('th', { text: t('idn.colUnicode') }),
          h('th', { text: t('idn.colAscii') }),
          h('th', { text: t('idn.colScripts') }),
          h('th', { text: t('idn.colRisk') }))),
        h('tbody', {}, ...result.labels.map(labelRow))));
    };

    /* --------------------------- Points de code --------------------------- */

    /* Un caractère invisible ne se montre pas : on affiche son nom, pas lui. */
    const shownChar = (c) => (c.invisible || c.bidi ? t(`idn.inv.${c.invisible || 'bidi'}`) : c.char);

    const charRow = (c) => h('tr', {},
      h('td.mono', { text: shownChar(c) }),
      h('td.mono', { text: c.code }),
      h('td', { text: scriptName(c.script), style: dim }),
      h('td.mono', { text: c.confusable ? t('idn.looksLike', { look: c.confusable }) : '-' }));

    const renderChars = () => {
      const suspect = result.labels.flatMap((l) => l.chars)
        .filter((c) => !c.ascii || c.invisible || c.bidi || c.confusable);
      if (!suspect.length) {
        charTable.replaceChildren(h('div.empty', {
          text: result.empty ? t('idn.charsIdle') : t('idn.charsNone'),
        }));
        return;
      }
      const shown = suspect.slice(0, MAX_CHARS_SHOWN);
      charTable.replaceChildren(h('table.tbl', {},
        h('thead', {}, h('tr', {},
          h('th', { text: t('idn.colChar') }),
          h('th', { text: t('idn.colCode') }),
          h('th', { text: t('idn.colScript') }),
          h('th', { text: t('idn.colLookalike') }))),
        h('tbody', {}, ...shown.map(charRow))));
    };

    /* -------------------------------- Rendu -------------------------------- */

    const render = () => {
      result = analyzeDomain(ta.value);
      renderVerdict();
      renderForms();
      renderFindings();
      renderLabels();
      renderChars();
      notes.textContent = [
        result.truncated ? t('idn.truncated', { n: num(MAX_INPUT) }) : '',
        result.capped ? t('idn.capped', { n: num(MAX_LABELS) }) : '',
        t('idn.noResolve'),
      ].filter(Boolean).join(' ');
    };

    ta.addEventListener('input', () => { s.input = ta.value; render(); });

    const actions = [
      h('button.btn.sm', {
        type: 'button',
        icon: 'copy',
        onclick: () => (result.ascii ? copy(result.ascii) : toast(t('idn.nothing'), 'err')),
      }, t('idn.copyAscii')),
      h('button.btn.sm.ghost', {
        type: 'button',
        icon: 'copy',
        onclick: () => (result.unicode ? copy(result.unicode) : toast(t('idn.nothing'), 'err')),
      }, t('idn.copyUnicode')),
    ];
    const clearBtn = h('button.btn.sm.ghost', {
      type: 'button',
      icon: 'trash',
      onclick: () => { ta.value = ''; s.input = ''; render(); ta.focus(); },
    }, t('conv.clear'));

    const inputPanel = h('div.stack', {},
      field(t('idn.input'), ta, t('idn.inputHint')),
      h('div.row', { style: { flexWrap: 'wrap' } }, ...actions, clearBtn));

    const wb = workbench({
      id: 'punycode',
      sections: [
        { id: 'input', label: t('wb.sec.input'), icon: 'globe', body: inputPanel },
      ],
      stageScroll: 'scroll',
      stage: h('div.wb-flow', {},
        wbGroup(t('idn.result'), forms, verdict),
        wbGroup(t('idn.findings'), findings),
        wbGroup(t('idn.labels'), h('div', { style: { overflowX: 'auto' } }, labelTable)),
        wbGroup(t('idn.chars'), h('div', { style: { overflowX: 'auto' } }, charTable)),
        notes),
    });
    root.append(wb.el);
    render();
  },
};
