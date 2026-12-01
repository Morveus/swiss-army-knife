/* Normalisation d'adresses courriel : ce module ne fait que brancher
   `lib/email.js` sur le DOM. Tout passe par `h()` et `textContent`, donc rien
   de ce qui est collé n'est jamais interprété comme du balisage. */

import { h, copy, download, toast, toggleRow, segmented } from '../ui.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import {
  normalizeAll, PROVIDERS, NEUTRAL, MAX_INPUT, MAX_LINES,
} from '../lib/email.js';

/* Le tableau reste lisible et le rendu instantané : au-delà, l'affichage est
   tronqué, mais la copie et le téléchargement portent bien sur tout le lot. */
const MAX_ROWS = 300;
/* Assez de domaines pour reconnaître le fournisseur, pas de quoi noyer la table. */
const SHOWN_DOMAINS = 4;

const mono = { fontFamily: 'var(--font-mono)', fontSize: '12.5px', overflowWrap: 'anywhere' };

/** Les règles appliquées, en une phrase — c'est ce qui explique le résultat. */
const ruleText = (item) => {
  const parts = item.rules.map((r) => t(`mail.rule.${r}`));
  if (item.tag) parts.push(t('mail.tagged', { tag: item.tag }));
  return parts.length ? parts.join(', ') : t('mail.ruleNone');
};

/** Un champ CSV : tout est cité, les guillemets sont doublés (RFC 4180). */
const csvCell = (value) => `"${String(value).split('"').join('""')}"`;

const toCsv = (result) => [
  [t('mail.colInput'), t('mail.colCanonical'), t('mail.colProvider'), t('mail.colRules')].map(csvCell).join(','),
  ...result.items.map((item) => (item.ok
    ? [item.input, item.canonical, t(`mail.provider.${item.provider}`), ruleText(item)]
    : [item.input, '', '', t(`mail.bad.${item.reason}`)]).map(csvCell).join(',')),
].join('\r\n');

export default {
  id: 'email-normalize',
  mount(root) {
    const { s } = store('tool.email-normalize', { input: t('mail.sample'), foldUnknown: false, view: 'result' });

    let result = normalizeAll('', {});

    const ta = h('textarea', {
      class: 'tall', spellcheck: 'false', autocapitalize: 'off', maxlength: String(MAX_INPUT),
      placeholder: t('mail.placeholder'),
      value: typeof s.input === 'string' ? s.input : '',
    });
    ta.style.fontFamily = 'var(--font-mono)';

    const stats = h('span.wb-note');
    const table = h('div');
    const groups = h('div.stack.tight');

    /* ------------------------------ Résultats ------------------------------ */

    const resultRow = (item) => (item.ok
      ? h('tr', {},
        h('td.mono', { text: item.input }),
        h('td.mono', {}, h('strong', { text: item.canonical })),
        h('td', { text: ruleText(item), style: { color: 'var(--fg-dim)', fontSize: '12.5px' } }))
      : h('tr', {},
        h('td.mono', { text: item.input }),
        h('td', {}, h('span.chip', { text: t(`mail.bad.${item.reason}`) })),
        h('td', { text: '-', style: { color: 'var(--fg-dim)' } })));

    const renderTable = () => {
      if (!result.items.length) {
        table.replaceChildren(h('div.empty', { text: t('mail.empty') }));
        return;
      }
      const shown = result.items.slice(0, MAX_ROWS);
      table.replaceChildren(h('table.tbl', {},
        h('thead', {}, h('tr', {},
          h('th', { text: t('mail.colInput') }),
          h('th', { text: t('mail.colCanonical') }),
          h('th', { text: t('mail.colRules') }))),
        h('tbody', {}, ...shown.map(resultRow))));
    };

    const renderGroups = () => {
      if (!result.groups.length) {
        groups.replaceChildren(h('div.empty', { text: t('mail.groupsNone') }));
        return;
      }
      groups.replaceChildren(...result.groups.slice(0, MAX_ROWS).map((group) => h('div.stack.tight', {
        style: { gap: '2px', paddingBottom: 'var(--sp-2)' },
      },
      h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline' } },
        h('code', { text: group.canonical, style: mono }),
        h('span.chip', { text: t('mail.groupSize', { n: num(group.members.length) }) }),
        h('button.btn.sm.ghost.icon', {
          type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(group.canonical),
        })),
      ...group.members.map((m) => h('span', {
        text: m.input,
        style: { ...mono, color: 'var(--fg-dim)', paddingLeft: 'var(--sp-3)' },
      })))));
    };

    const render = () => {
      result = normalizeAll(ta.value, { foldUnknownCase: !!s.foldUnknown });
      stats.textContent = [
        t('mail.stats', { total: num(result.total), valid: num(result.valid), rejected: num(result.rejected) }),
        result.valid ? t('mail.uniqueStats', { unique: num(result.unique), dup: num(result.duplicates) }) : '',
        result.truncated ? t('mail.truncated', { n: num(MAX_INPUT) }) : '',
        result.capped ? t('mail.capped', { n: num(MAX_LINES) }) : '',
        result.items.length > MAX_ROWS ? t('mail.shown', { n: num(MAX_ROWS) }) : '',
      ].filter(Boolean).join(' ');
      renderTable();
      renderGroups();
    };

    ta.addEventListener('input', () => { s.input = ta.value; render(); });

    const actions = [
      h('button.btn.primary', {
        type: 'button', icon: 'copy',
        onclick: () => (result.items.length ? copy(toCsv(result)) : toast(t('mail.nothing'), 'err')),
      }, t('mail.copy')),
      h('button.btn', {
        type: 'button', icon: 'download',
        onclick: () => (result.items.length
          ? download(t('mail.filename'), toCsv(result), 'text/csv;charset=utf-8')
          : toast(t('mail.nothing'), 'err')),
      }, t('mail.download')),
    ];
    const clearBtn = h('button.btn.sm.ghost', {
      type: 'button', icon: 'trash',
      onclick: () => { ta.value = ''; s.input = ''; render(); ta.focus(); },
    }, t('conv.clear'));

    /* --------------------------- Table des règles --------------------------- */

    const domainList = (provider) => {
      const shown = provider.domains.slice(0, SHOWN_DOMAINS).join(', ');
      const rest = provider.domains.length - SHOWN_DOMAINS;
      return rest > 0 ? `${shown}, ${t('mail.moreDomains', { n: num(rest) })}` : shown;
    };

    const yesNo = (on) => t(on ? 'mail.on' : 'mail.off');

    const providerRow = (provider) => h('tr', {},
      h('td', {}, h('strong', { text: t(`mail.provider.${provider.id}`) })),
      h('td.mono', { text: provider === NEUTRAL ? '-' : domainList(provider) }),
      h('td.mono', { text: provider.tag || t('mail.tagNone') }),
      h('td', { text: yesNo(provider.foldCase) }),
      h('td', { text: yesNo(provider.stripDots) }),
      h('td', { text: t(`mail.pnote.${provider.id}`), style: { color: 'var(--fg-dim)', fontSize: '12.5px' } }));

    const providerTable = h('table.tbl', {},
      h('thead', {}, h('tr', {},
        h('th', { text: t('mail.colProvider') }),
        h('th', { text: t('mail.colDomains') }),
        h('th', { text: t('mail.colTag') }),
        h('th', { text: t('mail.colCase') }),
        h('th', { text: t('mail.colDots') }),
        h('th', { text: t('mail.colNote') }))),
      h('tbody', {}, ...PROVIDERS.map(providerRow), providerRow(NEUTRAL)));

    /* --------------------------------- Vue --------------------------------- */

    // À droite, un volet de résultat à trois vues : les formes canoniques, les
    // doublons regroupés, et la table des règles de chaque fournisseur.
    const views = {
      result: h('div', {}, table),
      groups: h('div', {}, groups),
      providers: h('div', {}, providerTable),
    };
    const showView = (key) => {
      s.view = key in views ? key : 'result';
      for (const [k, node] of Object.entries(views)) node.hidden = k !== s.view;
    };
    const viewSeg = segmented([
      { value: 'result', label: t('mail.viewResult') },
      { value: 'groups', label: t('mail.viewGroups') },
      { value: 'providers', label: t('mail.viewProviders') },
    ], s.view in views ? s.view : 'result', showView);
    showView(s.view);

    const optionsPanel = h('div.stack', {},
      wbGroup(null, toggleRow(t('mail.foldUnknown'), s, 'foldUnknown', render), h('p.wb-note', { text: t('mail.foldUnknownHint') })));
    const helpPanel = h('div.stack', {},
      h('p.wb-note', { text: t('mail.inputHint') }),
      h('p.wb-note', { text: t('mail.note') }));

    const wb = workbench({
      id: 'email-normalize',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: optionsPanel },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: helpPanel },
      ],
      actions,
      bar: stats,
      stage: wbPanes(
        wbPane(t('mail.input'), ta, clearBtn),
        wbPane(null, h('div.wb-scroll', {}, views.result, views.groups, views.providers), viewSeg)),
    });
    // Le résultat a trois colonnes : il prend plus de place que la saisie.
    wb.el.querySelector('.wb-panes').style.setProperty('--wb-panes-cols', 'minmax(0, 2fr) minmax(0, 3fr)');
    root.append(wb.el);
    render();
  },
};
