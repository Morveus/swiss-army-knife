/* Générateur de `.gitignore` : on choisit des gabarits, on ajoute ses propres
   règles, on relit, on télécharge.

   Les gabarits sont embarqués dans le dépôt (`lib/gitignore/*.js`) et chargés
   à la demande, famille par famille : ouvrir l'outil ne télécharge que
   l'index, et rien n'est jamais demandé au réseau — le service en ligne
   habituel n'est pas contacté, il est remplacé.

   Toute la logique (recherche, fusion, déduplication, bornes de lecture) vit
   dans `lib/gitignore.js`, qui est pur et testé. Il ne reste ici que
   l'affichage, construit à `createElement` et `textContent` : rien de ce qui
   est saisi n'est interprété comme du balisage. */

import { h, field, copy, download, debounce, toast } from '../ui.js';
import { store } from '../store.js';
import { t, tn } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';
import {
  GROUPS, LIMITS, FILENAME, INDEX, searchTemplates, sanitizeSelection,
  groupsNeeded, templateById, loadGroup, buildGitignore,
} from '../lib/gitignore.js';

const muted = { fontSize: '12.5px', color: 'var(--fg-muted)' };

export default {
  id: 'gitignore',
  mount(root) {
    const { s } = store('tool.gitignore', { q: '', group: 'all', ids: [], custom: '' });
    // Ce qui revient du stockage est relu comme une entrée quelconque : il se
    // modifie à la main, et une famille inconnue ferait échouer un `import()`.
    if (s.group !== 'all' && !GROUPS.includes(s.group)) s.group = 'all';
    s.ids = sanitizeSelection(s.ids);
    if (typeof s.custom !== 'string') s.custom = '';
    if (typeof s.q !== 'string') s.q = '';

    /** Familles déjà chargées : `Map<famille, Map<id, règles>>`. */
    const loaded = new Map();
    const pending = new Set();

    const list = h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)' } });
    const summary = h('div', { style: muted });
    const out = h('div.out', { dataset: { empty: t('gitignore.empty') } });

    /* ------------------------------ Sélection ------------------------------ */

    const selected = () => new Set(s.ids);

    const toggle = (id) => {
      const set = selected();
      if (set.has(id)) set.delete(id);
      else if (set.size >= LIMITS.templates) { toast(t('gitignore.tooMany', { n: LIMITS.templates })); return; }
      else set.add(id);
      s.ids = sanitizeSelection([...set]);
      paintList();
      ensureGroups();
    };

    const paintList = () => {
      const set = selected();
      const found = searchTemplates(s.q, { group: s.group });
      if (!found.length) {
        list.replaceChildren(h('div.empty', { text: t('gitignore.noMatch') }));
        return;
      }
      // Le gabarit retenu prend la teinte d'accent (`primary`), qui est une
      // variable de thème : correct en clair comme en sombre.
      list.replaceChildren(...found.map((entry) => h(set.has(entry.id) ? 'button.btn.sm.primary' : 'button.btn.sm', {
        type: 'button',
        'aria-pressed': String(set.has(entry.id)),
        text: entry.name,
        title: t(`gitignore.group.${entry.group}`),
        onclick: () => toggle(entry.id),
      })));
    };

    /* ------------------------------- Sortie ------------------------------- */

    const render = () => {
      const result = buildGitignore(s.ids, {
        loaded,
        custom: s.custom,
        header: [t('gitignore.headerLine'), t('gitignore.headerSource')],
        customTitle: t('gitignore.customTitle'),
      });

      if (!s.ids.length && !result.customCount) {
        out.textContent = '';
        summary.textContent = t('gitignore.pickSome');
        return result;
      }
      if (result.missing.length && pending.size) {
        out.textContent = '';
        summary.textContent = t('app.loading');
        return result;
      }

      out.textContent = result.text;
      const parts = [
        tn('gitignore.rules', result.rules, { n: result.rules }),
        tn('gitignore.templates', s.ids.length, { n: s.ids.length }),
      ];
      if (result.duplicates) parts.push(tn('gitignore.duplicates', result.duplicates, { n: result.duplicates }));
      if (result.truncated) parts.push(t('gitignore.truncated'));
      if (result.capped) parts.push(t('gitignore.capped'));
      summary.textContent = parts.join(' · ');
      return result;
    };

    /** Charge les familles que la sélection réclame, et rien de plus. */
    const ensureGroups = () => {
      for (const group of groupsNeeded(s.ids)) {
        if (loaded.has(group) || pending.has(group)) continue;
        pending.add(group);
        loadGroup(group).then((templates) => {
          loaded.set(group, templates);
        }).catch(() => {
          toast(t('gitignore.loadError'));
        }).then(() => {
          pending.delete(group);
          render();
        });
      }
      render();
    };

    /* ------------------------------ Commandes ------------------------------ */

    const search = h('input', {
      type: 'search', value: s.q, maxlength: String(LIMITS.query),
      placeholder: t('gitignore.searchPlaceholder'), spellcheck: 'false',
    });
    search.addEventListener('input', debounce(() => { s.q = search.value; paintList(); }, 120));

    const tabs = h('div.seg', { role: 'group' });
    const paintTabs = () => {
      for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.group === s.group));
    };
    for (const id of ['all', ...GROUPS]) {
      tabs.appendChild(h('button', {
        type: 'button', dataset: { group: id },
        text: id === 'all' ? t('gitignore.allGroups') : t(`gitignore.group.${id}`),
        onclick: () => { s.group = id; paintTabs(); paintList(); },
      }));
    }
    paintTabs();

    const custom = h('textarea', {
      rows: '5', spellcheck: 'false', maxlength: String(LIMITS.customChars),
      placeholder: t('gitignore.customPlaceholder'),
      'aria-label': t('gitignore.custom'),
      style: { minHeight: '110px', fontFamily: 'var(--font-mono)', fontSize: '13px' },
    });
    custom.value = s.custom;
    custom.addEventListener('input', debounce(() => { s.custom = custom.value; render(); }, 150));

    const clear = h('button.btn.sm.ghost', {
      type: 'button', icon: 'x',
      onclick: () => { s.ids = []; paintList(); render(); },
    }, t('gitignore.clear'));

    const copyBtn = h('button.btn.sm', {
      type: 'button', icon: 'copy',
      onclick: () => {
        const { text } = render();
        if (text) copy(text); else toast(t('gitignore.pickSome'));
      },
    }, t('ui.copy'));

    const downloadBtn = h('button.btn.sm.primary', {
      type: 'button', icon: 'download',
      onclick: () => {
        const { text } = render();
        // Le nom du fichier est une constante du module : rien de saisi
        // n'entre dans un nom de téléchargement.
        if (text) download(FILENAME, text, 'text/plain'); else toast(t('gitignore.pickSome'));
      },
    }, t('gitignore.download'));

    const wb = workbench({
      id: 'gitignore',
      sections: [
        { id: 'templates', label: t('gitignore.sec.templates'), icon: 'search', body: [
          field(t('gitignore.search'), search, t('gitignore.searchHint', { n: INDEX.length })),
          tabs,
          list,
          h('div.row', {}, clear),
        ] },
        { id: 'custom', label: t('gitignore.sec.custom'), icon: 'pen', body: [
          field(t('gitignore.custom'), custom),
          h('span.note', { text: t('gitignore.customHint') }),
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.wb-note', { text: t('gitignore.source') }) },
      ],
      actions: [copyBtn, downloadBtn],
      bar: [h('span.chip', { text: FILENAME }), summary],
      stage: wbPanes(wbPane(t('gitignore.preview'), out)),
    });
    root.append(wb.el);

    paintList();
    ensureGroups();
  },
};
