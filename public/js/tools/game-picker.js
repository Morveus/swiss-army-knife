import { h, field, copy, download, toast } from '../ui.js';
import { store } from '../store.js';
import { keepAwake, buzz, SOUNDS } from '../lib/table.js';
import {
  sanitizeGame, sanitizeLibrary, importLibrary, exportLibrary,
  filterGames, pick, allTags, daysSince, byFreshness, MAX_GAMES, MAX_MINUTES, MAX_SEATS,
} from '../lib/gamepicker.js';
import { t, num } from '../i18n.js';
import { workbench } from '../workbench.js';

/* The shelf, filtered by who turned up and how long there is.

   The library is the one list of this family worth keeping: it describes a
   shelf, not a hand. It exports and re-imports as JSON so it survives a change
   of device — an imported file is read field by field and anything unreadable
   is dropped, never patched up. */

export default {
  id: 'game-picker',
  mount(root) {
    const { s, save } = store('tool.game-picker', {
      games: [], players: 4, minutes: 90, tag: '',
    });

    let games = sanitizeLibrary(s.games) || [];

    keepAwake(root);

    const list = h('div.stack.tight');
    const result = h('div.stack.tight');
    const tagSelect = h('select');

    const persist = () => { s.games = games; save(); };

    /* -------------------------------- Library ------------------------------- */

    const rowFor = (game, i) => {
      const text = (key, min, max, type = 'number') => {
        const input = h('input', { type, min: String(min), max: String(max), value: String(game[key]) });
        input.addEventListener('input', () => {
          const next = sanitizeGame({ ...game, [key]: type === 'number' ? Number(input.value) : input.value });
          if (next) { games[i] = next; persist(); }
        });
        return input;
      };
      const name = h('input', { type: 'text', maxlength: '60', value: game.name });
      name.addEventListener('input', () => {
        const next = sanitizeGame({ ...game, name: name.value });
        if (next) { games[i] = next; persist(); }
      });
      const tags = h('input', { type: 'text', maxlength: '120', value: game.tags.join(', '), placeholder: t('gp.tagsPlaceholder') });
      tags.addEventListener('input', () => {
        const next = sanitizeGame({ ...game, tags: tags.value.split(',').map((x) => x.trim()).filter(Boolean) });
        if (next) { games[i] = next; persist(); paintTags(); }
      });

      const since = daysSince(game, Date.now());
      return h('div.bg-shelf-row', {},
        name,
        text('min', 1, MAX_SEATS),
        text('max', 1, MAX_SEATS),
        text('minutes', 1, MAX_MINUTES),
        text('rating', 0, 5),
        tags,
        h('button.btn.sm', {
          type: 'button', title: t('gp.markPlayed'),
          onclick: () => { games[i] = { ...game, playedAt: Date.now() }; persist(); paintList(); },
        }, since === null ? t('gp.never') : t('gp.daysAgo', { n: num(since) })),
        h('button.btn.sm.ghost.icon', {
          type: 'button', icon: 'trash', title: t('gp.remove'),
          onclick: () => { games = games.filter((_, k) => k !== i); persist(); paintList(); paintTags(); },
        }));
    };

    const paintList = () => {
      list.replaceChildren(
        h('div.bg-shelf-row.head', {},
          h('span', { text: t('gp.name') }), h('span', { text: t('gp.min') }), h('span', { text: t('gp.max') }),
          h('span', { text: t('gp.minutes') }), h('span', { text: t('gp.rating') }), h('span', { text: t('gp.tags') }),
          h('span', { text: t('gp.played') }), h('span', { text: '' })),
        ...byFreshness(games, Date.now()).map((g) => rowFor(g, games.indexOf(g))),
      );
    };

    const paintTags = () => {
      const tags = allTags(games);
      tagSelect.replaceChildren(
        h('option', { value: '', text: t('gp.anyTag'), selected: !s.tag }),
        ...tags.map((tag) => h('option', { value: tag, text: tag, selected: s.tag === tag })),
      );
    };

    const add = () => {
      if (games.length >= MAX_GAMES) { toast(t('gp.err.full', { n: MAX_GAMES }), 'err'); return; }
      games = [...games, { name: t('gp.newGame'), min: 2, max: 4, minutes: 45, rating: 0, tags: [], playedAt: 0 }];
      persist();
      paintList();
    };

    /* --------------------------------- Picking ------------------------------ */

    const shortlist = () => filterGames(games, { players: s.players, minutes: s.minutes, tag: s.tag });

    const paintShortlist = () => {
      const kept = shortlist();
      result.replaceChildren(
        h('p.note', { text: t('gp.kept', { n: num(kept.length), total: num(games.length) }) }),
        h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-1)' } }, ...kept.slice(0, 40).map((g) => h('span.chip', { text: g.name }))),
      );
    };

    const drawOne = () => {
      const kept = shortlist();
      if (!kept.length) { toast(t('gp.err.noneLeft'), 'err'); return; }
      const chosen = pick(kept);
      buzz([30, 50, 90]);
      SOUNDS.win();
      result.replaceChildren(
        h('div.bg-big', { text: chosen.name, style: { fontSize: 'clamp(26px, 8vw, 72px)' } }),
        h('p.note', { text: t('gp.detail', { min: chosen.min, max: chosen.max, minutes: chosen.minutes }) }),
        h('div.row', {}, h('button.btn', {
          type: 'button', icon: 'check',
          onclick: () => {
            const i = games.findIndex((g) => g.name === chosen.name);
            if (i >= 0) { games[i] = { ...games[i], playedAt: Date.now() }; persist(); paintList(); }
            toast(t('gp.marked', { name: chosen.name }));
          },
        }, t('gp.markPlayed'))),
      );
    };

    /* Successive elimination: the shortlist is shown and each tap strikes one
       game off, until a single one is left standing. */
    const eliminate = () => {
      let pool = shortlist();
      if (pool.length < 2) { toast(t('gp.err.noneLeft'), 'err'); return; }
      const paint = () => {
        if (pool.length === 1) {
          result.replaceChildren(h('div.bg-big', { text: pool[0].name, style: { fontSize: 'clamp(26px, 8vw, 72px)' } }));
          SOUNDS.win();
          return;
        }
        result.replaceChildren(
          h('p.note', { text: t('gp.eliminateHint', { n: num(pool.length) }) }),
          h('div.bg-ballot', {}, ...pool.map((g) => h('button.bg-choice', {
            type: 'button', text: g.name,
            onclick: () => { pool = pool.filter((x) => x !== g); buzz(20); paint(); },
          }))),
        );
      };
      paint();
    };

    /* --------------------------------- Files -------------------------------- */

    const fileInput = h('input', { type: 'file', accept: 'application/json,.json', style: { display: 'none' } });
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      try {
        const imported = importLibrary(await file.text());
        games = imported.slice(0, MAX_GAMES);
        persist();
        paintList();
        paintTags();
        toast(t('gp.imported', { n: imported.length }));
      } catch (e) { toast(e.message, 'err'); }
      fileInput.value = '';
    });

    const numberInput = (key, min, max, onchange) => {
      const i = h('input', { type: 'number', min: String(min), max: String(max), value: String(s[key]) });
      i.addEventListener('input', () => { s[key] = Number(i.value) || min; onchange?.(); });
      return i;
    };

    tagSelect.addEventListener('change', () => { s.tag = tagSelect.value; paintShortlist(); });

    const wb = workbench({
      id: 'game-picker',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'filter', body: [
          h('div.grid2', {},
            field(t('gp.playersHere'), numberInput('players', 1, MAX_SEATS, paintShortlist)),
            field(t('gp.timeAvailable'), numberInput('minutes', 1, MAX_MINUTES, paintShortlist))),
          field(t('gp.tag'), tagSelect),
          h('button.btn.ghost', { type: 'button', icon: 'search', onclick: paintShortlist }, t('gp.shortlist')),
        ] },
        { id: 'file', label: t('wb.sec.file'), icon: 'file', body: [
          h('button.btn', { type: 'button', icon: 'download', onclick: () => download(t('gp.fileName'), exportLibrary(games), 'application/json') }, t('gp.export')),
          h('button.btn', { type: 'button', icon: 'upload', onclick: () => fileInput.click() }, t('gp.import')),
          h('button.btn.ghost', { type: 'button', icon: 'copy', onclick: () => copy(exportLibrary(games)) }, t('ui.copy')),
          fileInput,
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.note', { text: t('gp.note') }) },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'dice', onclick: drawOne }, t('gp.draw')),
        h('button.btn', { type: 'button', icon: 'filter', onclick: eliminate }, t('gp.eliminate')),
      ],
      stage: h('div.stack', {},
        result,
        h('section.card', {},
          h('header.card-head', {}, t('gp.library'),
            h('button.btn.sm', { type: 'button', icon: 'plus', style: { marginLeft: 'auto' }, onclick: add }, t('gp.add'))),
          h('div.card-body.scroll-x', {}, list))),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    paintList();
    paintTags();
    paintShortlist();
  },
};
