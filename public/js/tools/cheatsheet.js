/* Aides-mémoire Git et expressions régulières : les deux antisèches qu'on va
   chercher ailleurs plusieurs fois par semaine, ici et hors ligne.

   Le contenu vit dans `lib/cheatsheet.js` et ses fichiers de données, chargés
   à la demande dans la seule langue affichée. Il ne reste ici que l'affichage
   et la recherche, qui porte d'un seul tenant sur les deux fiches.

   Rien n'est compilé : l'outil « Expressions régulières » est à côté pour
   essayer un motif, et un lien y renvoie plutôt que d'embarquer un second
   testeur. */

import { h, field, copy, debounce } from '../ui.js';
import { store } from '../store.js';
import { t, tn, lang } from '../i18n.js';
import { workbench } from '../workbench.js';
import { SHEETS, MAX_QUERY, loadSheet, filterSheets, copyText } from '../lib/cheatsheet.js';

const muted = { fontSize: '12.5px', color: 'var(--fg-muted)' };

const copyButton = (value) => h('button.btn.sm.ghost.icon', {
  type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(value),
});

/** Une ligne de l'aide-mémoire Git : la commande, ce qu'elle fait, ce qu'elle
    détruit, comment en revenir. */
function gitRow(entry) {
  return h('div.stack.tight', { style: { padding: 'var(--sp-3) 0', borderTop: '1px solid var(--border-soft)' } },
    h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'flex-start' } },
      h('code', { text: entry.cmd, style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '13.5px' } }),
      copyButton(entry.cmd)),
    h('div', { text: entry.what, style: muted }),
    entry.destroys ? h('div.row', { style: { gap: 'var(--sp-2)' } },
      h('span.chip.danger', { text: t('cheatsheet.destroys') }),
      h('span', { text: entry.destroys, style: muted })) : null,
    entry.back ? h('div.row', { style: { gap: 'var(--sp-2)' } },
      h('span.chip.ok', { text: t('cheatsheet.back') }),
      h('span', { text: entry.back, style: muted })) : null);
}

/** Une ligne de l'aide-mémoire des expressions régulières : le jeton, ce qu'il
    veut dire, et un exemple minimal. */
function regexRow(entry) {
  const pattern = `/${entry.pattern}/${entry.flags || ''}`;
  return h('div.stack.tight', { style: { padding: 'var(--sp-3) 0', borderTop: '1px solid var(--border-soft)' } },
    h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'flex-start' } },
      h('code', { text: entry.token, style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '13.5px' } }),
      copyButton(entry.pattern)),
    h('div', { text: entry.what, style: muted }),
    h('div.row', { style: { gap: 'var(--sp-2)' } },
      h('code', { text: pattern, style: { fontSize: '12.5px' } }),
      h('span', { text: t('cheatsheet.on'), style: muted }),
      h('code', { text: JSON.stringify(entry.subject), style: { fontSize: '12.5px' } }),
      h('span', { text: '→', style: muted }),
      h('code', { text: JSON.stringify(entry.match), style: { fontSize: '12.5px' } })));
}

export default {
  id: 'cheatsheet',
  mount(root) {
    const { s } = store('tool.cheatsheet', { q: '', sheet: 'all' });
    if (s.sheet !== 'all' && !SHEETS.includes(s.sheet)) s.sheet = 'all';

    const results = h('div.stack');
    let sheets = [];

    const render = () => {
      const wanted = sheets.filter((sh) => s.sheet === 'all' || sh.sheet === s.sheet);
      const { groups, count } = filterSheets(wanted, s.q);

      if (!count) {
        results.replaceChildren(h('div.empty', { text: t('cheatsheet.noResult') }));
        return;
      }

      const cards = [];
      let currentSheet = null;
      for (const group of groups) {
        if (group.sheet !== currentSheet) {
          currentSheet = group.sheet;
          cards.push(h('div.row', { style: { gap: 'var(--sp-2)', marginTop: 'var(--sp-2)' } },
            h('strong', { text: t(`cheatsheet.sheet.${currentSheet}`) }),
            currentSheet === 'regex'
              ? h('a.btn.sm.ghost', { href: '#/regex', icon: 'filter' }, t('cheatsheet.tryIt'))
              : null));
        }
        const rows = group.entries.map((e) => (e.sheet === 'regex' ? regexRow(e) : gitRow(e)));
        cards.push(h('section.card', {},
          h('header.card-head', {}, t(`cheatsheet.group.${group.sheet}.${group.id}`),
            h('span.chip', { text: String(group.entries.length), style: { marginLeft: 'var(--sp-2)' } })),
          h('div.card-body', {}, ...rows)));
      }
      cards.push(h('div', { text: tn('cheatsheet.lines', count, { n: count }), style: muted }));
      results.replaceChildren(...cards);
    };

    const search = h('input', {
      type: 'search', value: s.q, maxlength: String(MAX_QUERY),
      placeholder: t('cheatsheet.searchPlaceholder'), spellcheck: 'false',
    });
    const onType = debounce(() => { s.q = search.value; render(); }, 120);
    search.addEventListener('input', onType);

    const tabs = h('div.seg', { role: 'group' });
    const tabIds = ['all', ...SHEETS];
    const paint = () => {
      for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.sheet === s.sheet));
    };
    for (const id of tabIds) {
      tabs.appendChild(h('button', {
        type: 'button', dataset: { sheet: id },
        text: id === 'all' ? t('cheatsheet.all') : t(`cheatsheet.sheet.${id}`),
        onclick: () => { s.sheet = id; paint(); render(); },
      }));
    }
    paint();

    const wb = workbench({
      id: 'cheatsheet',
      sections: [
        { id: 'input', label: t('cheatsheet.search'), icon: 'search', body: [
          field(t('cheatsheet.search'), search, t('cheatsheet.searchHint')),
          tabs,
          // L'autre référence du couteau suisse : ce qui se cherche en table
          // plutôt qu'en intention.
          h('div.row', {}, h('a.btn.sm.ghost', { href: '#/ref-tables', icon: 'checklist' }, t('cheatsheet.refTables'))),
        ] },
      ],
      stage: results,
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    results.appendChild(h('div.empty', { text: t('app.loading') }));

    // Les deux fiches, dans la langue affichée seulement. Un changement de
    // langue remonte l'outil (main.js), donc rien à réécouter ici.
    Promise.all(SHEETS.map((id) => loadSheet(id, lang())))
      .then((loaded) => { sheets = loaded; render(); })
      .catch((e) => results.replaceChildren(h('div.out.err', { text: e.message })));
  },
};
