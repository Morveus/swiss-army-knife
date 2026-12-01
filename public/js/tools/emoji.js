/* Sélecteur d'emoji : chercher par nom, copier le caractère, et récupérer ses
   écritures. Toute la logique est dans `lib/emoji.js` (pure) ; il ne reste ici
   que l'interface.

   Rien n'est une image : ce qui s'affiche est la police du système, agrandie.
   Le catalogue pèse quelque 125 ko et n'est importé qu'à l'ouverture de
   l'outil — la page d'accueil et les autres outils ne le voient jamais passer. */

import { h, copy, toast, debounce } from '../ui.js';
import { store } from '../store.js';
import { t, lang, num } from '../i18n.js';
import {
  EMOJI_META, MAX_RECENT, TONE_IDS,
  cachedEmoji, loadEmoji, pushRecent, representations, searchEmojis, withTone,
} from '../lib/emoji.js';
import { workbench, wbGroup } from '../workbench.js';

/* Combien de vignettes on pose au plus dans la grille. Au-delà, personne ne
   fait défiler : un compte affiché vaut mieux que 1900 boutons. */
const PAGE = 240;

/* Les cinq mains servent d'aperçu du teint : c'est plus lisible qu'un mot. */
const TONE_SAMPLE = ['✋🏻', '✋🏼', '✋🏽', '✋🏾', '✋🏿'];

const mono = { fontFamily: 'var(--font-mono)' };

/** Une ligne « écriture → valeur → copier ». */
const row = (label, value) => h('div.stack.tight', { style: { gap: '2px' } },
  h('span', { text: label, style: { fontSize: '12.5px', color: 'var(--fg-muted)', fontWeight: '600' } }),
  h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'nowrap' } },
    h('code', { text: value, style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '13.5px' } }),
    h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(value) })));

export default {
  id: 'emoji',
  mount(root) {
    const { s, save } = store('tool.emoji', {
      query: '', group: '', tone: -1, selected: '', recent: [],
    });
    /* Ce qui remonte du `localStorage` est réputé quelconque : `pushRecent`
       avec une chaîne vide ne fait que rendre la liste nettoyée et bornée. */
    s.recent = pushRecent(s.recent, '', MAX_RECENT);
    if (!Number.isInteger(s.tone) || s.tone < -1 || s.tone >= TONE_IDS.length) s.tone = -1;
    if (typeof s.selected !== 'string') s.selected = '';
    if (typeof s.query !== 'string') s.query = '';
    if (typeof s.group !== 'string') s.group = '';

    /* --------------------------- Nom d'un emoji --------------------------- */

    /* Les deux noms sont dans les données : celui de la langue lue passe
       devant, l'autre reste accessible en infobulle. */
    const nameOf = (entry) => (entry ? entry.names[lang() === 'fr' ? 'fr' : 'en'] : '');
    const otherName = (entry) => (entry ? entry.names[lang() === 'fr' ? 'en' : 'fr'] : '');

    /* ------------------------------ La grille ------------------------------ */

    const grid = h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-1)' } });
    const gridInfo = h('div.row');

    /** Une vignette : le caractère, en grand, et rien d'autre à l'écran. */
    const cell = (entry) => {
      const char = withTone(entry, s.tone);
      return h('button.btn.ghost', {
        type: 'button',
        title: `${nameOf(entry)} · ${otherName(entry)}`,
        'aria-label': nameOf(entry),
        text: char,
        style: { fontSize: '22px', lineHeight: '1.2', padding: '4px 6px', minWidth: '40px' },
        onclick: () => pick(entry),
      });
    };

    const renderGrid = () => {
      const db = cachedEmoji();
      if (!db) { grid.replaceChildren(); gridInfo.replaceChildren(h('span.chip', { text: t('emoji.loading') })); return; }
      const hits = searchEmojis(db, { query: s.query, group: s.group, limit: 2000 });
      grid.replaceChildren(...hits.slice(0, PAGE).map(cell));
      gridInfo.replaceChildren(hits.length
        ? h('span.chip', {
          class: hits.length > PAGE ? 'warn' : 'ok',
          text: hits.length > PAGE
            ? t('emoji.shownOf', { shown: num(PAGE), total: num(hits.length) })
            : t('emoji.matches', { n: num(hits.length) }),
        })
        : h('span.chip', { text: t('emoji.noMatch') }));
    };

    /* ------------------------------ Le détail ------------------------------ */

    const bigChar = h('div', {
      style: { fontSize: '48px', lineHeight: '1.1', minWidth: '58px', textAlign: 'center' },
    });
    const detailHead = h('div.stack.tight');
    const toneRow = h('div.row', { style: { flexWrap: 'wrap' } });
    const forms = h('div.stack.tight');

    const selected = () => cachedEmoji()?.byChar.get(String(s.selected || '')) || null;

    const renderTones = () => {
      const entry = selected();
      toneRow.replaceChildren();
      if (!entry) return;
      if (!entry.tones) { toneRow.appendChild(h('span.chip', { text: t('emoji.noTone') })); return; }
      const button = (value, label, title) => h('button.btn.sm', {
        type: 'button', text: label, title,
        class: s.tone === value ? 'primary' : 'ghost',
        'aria-pressed': String(s.tone === value),
        onclick: () => { s.tone = value; renderDetail(); renderGrid(); },
      });
      toneRow.append(
        button(-1, '✋', t('emoji.tone.none')),
        ...TONE_IDS.map((id, i) => button(i, TONE_SAMPLE[i], t(`emoji.tone.${id}`))),
      );
    };

    const renderDetail = () => {
      const entry = selected();
      detailHead.replaceChildren();
      forms.replaceChildren();
      bigChar.hidden = !entry;
      if (!entry) {
        bigChar.textContent = '';
        detailHead.appendChild(h('div.out', { text: t('emoji.pickHint') }));
        renderTones();
        return;
      }

      const char = withTone(entry, s.tone);
      bigChar.textContent = char;

      detailHead.append(
        h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'wrap' } },
          h('strong', { text: nameOf(entry), style: { fontSize: '15px' } }),
          h('span.chip', { text: otherName(entry) })),
        h('div.row', { style: { flexWrap: 'wrap' } },
          h('span.chip.accent', { text: t(`emoji.group.${entry.group}`) }),
          entry.since ? h('span.chip', { text: t('emoji.since', { v: entry.since }) }) : null,
          entry.tones ? h('span.chip', { text: t('emoji.hasTone') }) : null),
        h('div.row', { style: { flexWrap: 'wrap' } },
          h('button.btn.primary', { type: 'button', icon: 'copy', onclick: () => copyChar(entry) }, t('emoji.copyChar')),
          h('button.btn.ghost.sm', {
            type: 'button', icon: 'search', title: t('emoji.searchAlike'),
            onclick: () => { s.query = nameOf(entry); queryInput.value = s.query; renderGrid(); },
          }, t('emoji.searchAlike'))),
      );

      const r = representations(char);
      forms.append(
        row(t('emoji.form.codePoints'), r.codePoints),
        row(t('emoji.form.html'), r.html),
        row(t('emoji.form.htmlDecimal'), r.htmlDecimal),
        row(t('emoji.form.css'), r.css),
        row(t('emoji.form.js'), r.js),
        row(t('emoji.form.utf16'), r.utf16),
      );
      renderTones();
    };

    /* ------------------------------- Récents ------------------------------- */

    const recentRow = h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-1)' } });

    const renderRecent = () => {
      const db = cachedEmoji();
      recentRow.replaceChildren(...(s.recent.length
        ? s.recent.map((char) => h('button.btn.ghost', {
          type: 'button',
          text: char,
          // Le récent est un caractère, teint compris : son nom se retrouve
          // par le catalogue quand il y est, sinon la vignette parle d'elle-même.
          title: nameOf(db?.byChar.get(char)) || char,
          style: { fontSize: '20px', padding: '4px 6px', minWidth: '38px' },
          onclick: () => copy(char, t('emoji.copied', { name: nameOf(db?.byChar.get(char)) || char })),
        }))
        : [h('span.chip', { text: t('emoji.noRecent') })]));
    };

    /** Copier, c'est aussi se souvenir : la liste vit sur l'appareil, et rien
        d'autre n'en sort. */
    const copyChar = (entry) => {
      const char = withTone(entry, s.tone);
      if (!char) return;
      copy(char, t('emoji.copied', { name: nameOf(entry) || char }));
      s.recent = pushRecent(s.recent, char, MAX_RECENT);
      save();
      renderRecent();
    };

    let wb = null;
    const pick = (entry) => {
      s.selected = entry.char;
      renderDetail();
      copyChar(entry);
      wb?.select('detail');
    };

    /* ------------------------------ Les filtres ------------------------------ */

    const queryInput = h('input', {
      type: 'search', spellcheck: 'false', value: s.query, placeholder: t('emoji.searchPlaceholder'),
      'aria-label': t('emoji.search'), title: t('emoji.searchHint'),
      style: { flex: '1 1 200px', minWidth: '0' },
    });
    const runSearch = debounce(() => renderGrid(), 140);
    queryInput.addEventListener('input', () => { s.query = queryInput.value; runSearch(); });

    const groupSelect = h('select', { 'aria-label': t('emoji.group'), style: { flex: '0 1 220px', minWidth: '0' } }, h('option', { value: '', text: t('emoji.allGroups'), selected: !s.group }));
    groupSelect.addEventListener('change', () => { s.group = groupSelect.value; renderGrid(); });

    const fillGroups = () => {
      const db = cachedEmoji();
      if (!db) return;
      groupSelect.replaceChildren(
        h('option', { value: '', text: t('emoji.allGroups'), selected: !s.group }),
        ...db.groups.map((g) => h('option', { value: g.id, text: t(`emoji.group.${g.id}`), selected: s.group === g.id })),
      );
      // Un groupe persisté qui n'existe plus (catalogue mis à jour) ne doit pas
      // laisser la grille vide sans explication : on retombe sur « tous ».
      if (s.group && !db.groups.some((g) => g.id === s.group)) { s.group = ''; groupSelect.value = ''; }
    };

    /* ---------------------------- Le chargement ---------------------------- */

    const dbInfo = h('div.row', { style: { flexWrap: 'wrap' } });
    let loading = false;

    const renderDbInfo = () => {
      const db = cachedEmoji();
      dbInfo.replaceChildren(
        h('span.chip', { class: db ? 'ok' : '', text: db ? t('emoji.dbReady') : (loading ? t('emoji.loading') : t('emoji.dbIdle')) }),
        h('span.chip', { text: t('emoji.dbVersion', { v: EMOJI_META.emojiVersion }) }),
        h('span.chip', { text: t('emoji.dbEntries', { n: num(EMOJI_META.entries) }) }),
        h('span.chip', { text: t('emoji.dbTones', { n: num(EMOJI_META.tones) }) }),
      );
    };

    /** Charge le catalogue une fois, puis redessine. Aucun appel réseau : le
        module de données est dans le dépôt, il est simplement importé tard. */
    const load = () => {
      if (cachedEmoji() || loading) return;
      loading = true;
      renderDbInfo();
      renderGrid();
      loadEmoji()
        .then(() => {
          loading = false;
          fillGroups();
          renderDbInfo();
          renderGrid();
          renderDetail();
          renderRecent();
        })
        .catch(() => {
          loading = false;
          renderDbInfo();
          grid.replaceChildren();
          gridInfo.replaceChildren(h('span.chip.danger', { text: t('emoji.dbFailed') }));
          toast(t('emoji.dbFailed'), 'err');
        });
    };

    /* --------------------------------- Vue --------------------------------- */

    wb = workbench({
      id: 'emoji',
      sections: [
        {
          id: 'detail', label: t('emoji.detailShort'), icon: 'smile',
          body: h('div.stack', {},
            h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'center', flexWrap: 'nowrap' } },
              bigChar,
              h('div.stack.tight', { style: { flex: '1', minWidth: '0' } }, detailHead)),
            wbGroup(t('emoji.tone'), toneRow, h('p.wb-note', { text: t('emoji.toneHint') })),
            wbGroup(null, forms)),
        },
        {
          id: 'recent', label: t('emoji.recentShort'), icon: 'clock',
          body: h('div.stack', {},
            recentRow,
            h('p.wb-note', { text: t('emoji.recentHint', { n: MAX_RECENT }) }),
            h('div.row', {}, h('button.btn.sm.ghost', {
              type: 'button', icon: 'trash',
              onclick: () => { s.recent = []; save(); renderRecent(); },
            }, t('emoji.clearRecent')))),
        },
        {
          id: 'database', label: t('emoji.databaseShort'), icon: 'archive',
          body: h('div.stack', {},
            dbInfo,
            h('p.wb-note', { text: t('emoji.searchHint') }),
            h('p.wb-note', { text: t('emoji.dbSource', { source: EMOJI_META.source }) }),
            h('p.wb-note', { text: t('emoji.dbLicense', { license: EMOJI_META.license }) }),
            h('p.wb-note', { text: t('emoji.dbDates', { emoji: EMOJI_META.emojiDate, cldr: EMOJI_META.cldrFetched }) }),
            h('p.wb-note', { text: t('emoji.dbUpdate') }),
            h('p.wb-note', { style: mono, text: t('emoji.dbNoImage') })),
        },
      ],
      bar: [queryInput, groupSelect, gridInfo],
      stage: grid,
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    renderDbInfo();
    renderDetail();
    renderRecent();
    load();
  },
};
