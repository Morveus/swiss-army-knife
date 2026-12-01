/* Tables de référence du développeur : statuts HTTP, types MIME, signaux
   POSIX, codes de sortie, ports bien connus, table ASCII et codes de touches.
   Sept tables qu'on va chercher ailleurs dix fois par semaine, ici et hors
   ligne, derrière une seule recherche.

   Le contenu vit dans `lib/reftables.js` et ses fichiers de données, chargés à
   la demande dans la seule langue affichée. Il ne reste ici que l'affichage et
   la recherche, qui porte d'un seul tenant sur les sept tables.

   Chaque cellule est posée en `textContent` : rien de ce qui est affiché ne
   passe par du HTML, données du dépôt comprises. */

import { h, field, copy, debounce } from '../ui.js';
import { store } from '../store.js';
import { t, tn, lang } from '../i18n.js';
import { workbench } from '../workbench.js';
import { TABLES, COLUMNS, MONO, MAX_QUERY, loadTable, filterTables, copyText } from '../lib/reftables.js';

const muted = { fontSize: '12.5px', color: 'var(--fg-muted)' };

/** Les tables qui méritent un avertissement : un numéro qui n'est pas
    portable, une convention qui n'est pas une norme. */
const NOTES = ['signal', 'exit', 'port', 'key'];

/** Là où une table rejoint un outil du couteau suisse. Les adresses sont
    écrites en dur ici : rien qui vienne d'une donnée n'entre dans un `href`. */
const LINKS = {
  http: { href: '#/curl-to-fetch', icon: 'terminal', label: 'reftables.link.curl' },
  ascii: { href: '#/html-entities', icon: 'code', label: 'reftables.link.entities' },
};

const cell = (name, value) => h('td', {
  text: String(value ?? '-'),
  class: MONO.has(name) ? 'mono' : null,
  style: name === 'what' || name === 'use' ? muted : null,
});

/** Un groupe de lignes, en tableau : un en-tête traduit par colonne, et une
    dernière colonne pour le bouton de copie. */
function groupTable(group) {
  const cols = COLUMNS[group.table];
  const head = h('tr', {}, ...cols.map((name) => h('th', { text: t(`reftables.col.${group.table}.${name}`) })),
    h('th', { text: '', style: { width: '1%' } }));
  const body = group.rows.map((row) => h('tr', {},
    ...cols.map((name) => cell(name, row[name])),
    h('td', { style: { width: '1%' } }, h('button.btn.sm.ghost.icon', {
      type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(copyText(row)),
    }))));
  return h('div', { style: { overflowX: 'auto' } },
    h('table.tbl', {}, h('thead', {}, head), h('tbody', {}, ...body)));
}

export default {
  id: 'ref-tables',
  mount(root) {
    const { s } = store('tool.ref-tables', { q: '', table: 'all' });
    if (s.table !== 'all' && !TABLES.includes(s.table)) s.table = 'all';

    const results = h('div.stack');
    let tables = [];

    const render = () => {
      const wanted = tables.filter((tb) => s.table === 'all' || tb.table === s.table);
      const { groups, count } = filterTables(wanted, s.q);

      if (!count) {
        results.replaceChildren(h('div.empty', { text: t('reftables.noResult') }));
        return;
      }

      const cards = [];
      let current = null;
      for (const group of groups) {
        if (group.table !== current) {
          current = group.table;
          const link = LINKS[current];
          cards.push(h('div.stack.tight', { style: { marginTop: 'var(--sp-2)' } },
            h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'center' } },
              h('strong', { text: t(`reftables.table.${current}`) }),
              link ? h('a.btn.sm.ghost', { href: link.href, icon: link.icon }, t(link.label)) : null),
            NOTES.includes(current) ? h('div', { text: t(`reftables.note.${current}`), style: muted }) : null));
        }
        cards.push(h('section.card', {},
          h('header.card-head', {}, t(`reftables.group.${group.table}.${group.id}`),
            h('span.chip', { text: String(group.rows.length), style: { marginLeft: 'var(--sp-2)' } })),
          h('div.card-body', {}, groupTable(group))));
      }
      cards.push(h('div', { text: tn('reftables.lines', count, { n: count }), style: muted }));
      results.replaceChildren(...cards);
    };

    const search = h('input', {
      type: 'search', value: s.q, maxlength: String(MAX_QUERY),
      placeholder: t('reftables.searchPlaceholder'), spellcheck: 'false',
    });
    const onType = debounce(() => { s.q = search.value; render(); }, 120);
    search.addEventListener('input', onType);

    const tabs = h('div.seg', { role: 'group' });
    const paint = () => {
      for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.table === s.table));
    };
    for (const id of ['all', ...TABLES]) {
      tabs.appendChild(h('button', {
        type: 'button', dataset: { table: id },
        text: id === 'all' ? t('reftables.all') : t(`reftables.table.${id}`),
        onclick: () => { s.table = id; paint(); render(); },
      }));
    }
    paint();

    const wb = workbench({
      id: 'ref-tables',
      sections: [
        { id: 'input', label: t('reftables.search'), icon: 'search', body: [
          field(t('reftables.search'), search, t('reftables.searchHint')),
          tabs,
        ] },
      ],
      stage: results,
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    results.appendChild(h('div.empty', { text: t('app.loading') }));

    // Les sept tables, dans la langue affichée seulement. Un changement de
    // langue remonte l'outil (main.js), donc rien à réécouter ici.
    Promise.all(TABLES.map((id) => loadTable(id, lang())))
      .then((loaded) => { tables = loaded; render(); })
      .catch((e) => results.replaceChildren(h('div.out.err', { text: e.message })));
  },
};
