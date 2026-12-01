import { h, copy, download, toast } from '../ui.js';
import { store } from '../store.js';
import { keepAwake } from '../lib/table.js';
import {
  TEMPLATES, templateById, newGame, sanitizeGame, sheet, toCsv, toText,
  cellValue, playerName, quickValues, removePlayer, MAX_PLAYERS, MAX_ROUNDS, MAX_GAMES,
} from '../lib/scorepad.js';
import { t } from '../i18n.js';
import { workbench } from '../workbench.js';

/* The score pad, and the only tool of the family that outlives the tab.

   Three things are worth pointing at:

   - the entry goes through the keypad of the tool, not the keyboard of the
     system. A device lying flat between four people has no keyboard, and the
     one the system raises hides half the sheet the moment it appears. The
     keypad lives in a modal `<dialog>`: under a Yahtzee sheet of seventeen
     lines, a keypad placed after the table was off screen on a phone, and a
     tap on a cell looked like it did nothing.
   - the sheet is a grid whose header, first column and total row stay put
     while it scrolls: on a phone in portrait the names and the totals remain
     in view, on a tablet in landscape the standings sit beside the sheet.
   - nothing is ever typed into a total. Totals are recomputed from the cells
     on every paint, which is the whole reason the tool exists. */

export default {
  id: 'scorepad',
  mount(root) {
    const { s, save } = store('tool.scorepad', { games: [], current: 0, template: 'simple' });
    if (!Array.isArray(s.games)) s.games = [];

    /* The stored games have been through a `localStorage` and are read back as
       hostile input: anything unreadable is dropped, never repaired. */
    let games = s.games.map(sanitizeGame).filter(Boolean).slice(0, MAX_GAMES);
    let index = Number.isInteger(s.current) && s.current >= 0 && s.current < games.length ? s.current : 0;
    if (!games.length) { games = [newGame({ template: s.template, players: ['', ''], at: Date.now() })]; index = 0; }

    keepAwake(root);

    const table = h('div.sp-grid', { role: 'grid' });
    const podium = h('div.stack.tight');
    const gamesList = h('div.stack.tight');
    const dialog = h('dialog.sp-dialog', { 'aria-label': t('sp.dialog') });

    let editing = null;      // { row, player } of the cell the keypad writes to
    let buffer = '';
    let history = [];        // the last edits, for the undo

    const game = () => games[index];

    const persist = () => {
      s.games = games;
      s.current = index;
      save();
    };

    /* --------------------------------- Sheet -------------------------------- */

    const paint = () => {
      const g = game();
      const { lines, totals, ranking } = sheet(g);
      table.style.setProperty('--sp-cols', String(g.players.length));

      const head = h('div.bg-row.head', { role: 'row' },
        h('span.bg-cell.label', { text: templateById(g.template).kind === 'fixed' ? '' : t('sp.round.short') }),
        ...g.players.map((p, i) => {
          const input = h('input.bg-name', {
            type: 'text', maxlength: '24', value: p, 'aria-label': t('sp.playerDefault', { n: i + 1 }),
          });
          input.addEventListener('input', () => {
            const copyNames = Array.from(g.players);
            copyNames[i] = playerName(input.value, i);
            g.players = copyNames;
            persist();
            paintPodium();
          });
          return h('span.bg-cell', {}, input);
        }));

      const body = lines.map((line) => h('div.bg-row', {
        role: 'row',
        class: line.kind === 'entry' ? '' : 'derived',
      },
      h('span.bg-cell.label', line.hint ? { class: 'has-hint' } : null,
        h('span.sp-label', { text: line.label }),
        line.hint ? h('small.sp-hint', { text: line.hint }) : null),
      ...line.cells.map((value, p) => {
        if (line.kind !== 'entry') return h('span.bg-cell.derived', { text: String(value) });
        const active = editing && editing.row === line.index && editing.player === p;
        return h('button.bg-cell.entry', {
          type: 'button',
          class: [active ? 'active' : '', value === null ? 'blank' : ''],
          text: value === null ? '·' : String(value),
          'aria-label': `${g.players[p]}, ${line.label}`,
          onclick: () => openPad(line.index, p),
        });
      })));

      const totalRow = h('div.bg-row.total', { role: 'row' },
        h('span.bg-cell.label', { text: t('sp.total') }),
        ...totals.map((v) => h('span.bg-cell.derived', { text: String(v) })));

      table.replaceChildren(head, ...body, totalRow);
      roundBtn.hidden = templateById(g.template).kind === 'fixed';
      paintPodium(ranking);
      paintSeats();
    };

    const paintPodium = (ranking = sheet(game()).ranking) => {
      podium.replaceChildren(...ranking.map((r) => h('div.row', {},
        h('span.chip.accent', { text: `${r.rank}` }),
        h('strong', { text: r.name }),
        h('span.bg-big.sp-score', { text: String(r.total) }))));
    };

    /* --------------------------------- Keypad ------------------------------- */

    const rowLabel = (rowIndex) => {
      const g = game();
      const id = g.rows[rowIndex]?.id;
      return sheet(g).lines.find((l) => l.kind === 'entry' && l.id === id)?.label ?? '';
    };

    const openPad = (row, player) => {
      editing = { row, player };
      buffer = '';
      paint();
      paintPad();
      if (!dialog.open) {
        dialog.showModal();
        document.addEventListener('keydown', onKey);
      }
    };

    const closePad = () => {
      if (dialog.open) dialog.close();
    };

    /* `close` fires for the button, the Escape key and a tap on the backdrop
       alike: the state is cleaned up here, once. */
    dialog.addEventListener('close', () => {
      document.removeEventListener('keydown', onKey);
      editing = null;
      buffer = '';
      paint();
    });
    // A tap outside the panel lands on the <dialog> itself, i.e. its backdrop.
    dialog.addEventListener('click', (e) => { if (e.target === dialog) closePad(); });

    const commit = (value) => {
      if (!editing) return;
      const g = game();
      const row = g.rows[editing.row];
      if (!row) return;
      history.push({ row: editing.row, player: editing.player, was: row.cells[editing.player] });
      if (history.length > 200) history.shift();
      row.cells[editing.player] = value;
      persist();
      buffer = '';
    };

    /* The next cell in reading order: the next player of the same round, then
       the first player of the next one. Only offered on free sheets, where a
       round is scored for everybody at once; a Yahtzee player picks the line. */
    const nextCell = () => {
      const g = game();
      if (editing.player + 1 < g.players.length) return { row: editing.row, player: editing.player + 1 };
      if (editing.row + 1 < g.rows.length) return { row: editing.row + 1, player: 0 };
      return null;
    };

    const typed = () => (buffer === '' || buffer === '-' ? null : cellValue(buffer));

    const digit = (d) => {
      if (buffer.replace('-', '').length >= 6) return;
      buffer = buffer === '0' ? d : buffer === '-0' ? `-${d}` : buffer + d;
      paintPad();
    };
    const sign = () => { buffer = buffer.startsWith('-') ? buffer.slice(1) : `-${buffer}`; paintPad(); };
    const erase = () => { buffer = buffer.slice(0, -1); paintPad(); };
    const validate = () => { commit(typed()); closePad(); };
    const validateNext = () => {
      commit(typed());
      const next = nextCell();
      if (next) openPad(next.row, next.player); else closePad();
    };

    /* A physical keyboard works too. The listener sits on the document while
       the pad is open, not on the <dialog>: every key repaints the panel,
       and the focus falls out of it with the button it was on. */
    const onKey = (e) => {
      if (!dialog.open || e.target instanceof HTMLInputElement) return;
      if (/^[0-9]$/.test(e.key)) { digit(e.key); e.preventDefault(); }
      else if (e.key === '-') { sign(); e.preventDefault(); }
      else if (e.key === 'Backspace') { erase(); e.preventDefault(); }
      else if (e.key === 'Enter') { validate(); e.preventDefault(); }
    };

    const key = (label, onclick, cls = '', extra = {}) => h(`button.bg-key${cls ? `.${cls.split(' ').join('.')}` : ''}`, { type: 'button', onclick, ...extra }, label);

    const paintPad = () => {
      if (!editing) return;
      const g = game();
      const row = g.rows[editing.row];
      if (!row) return;
      const current = row.cells[editing.player];
      const free = templateById(g.template).kind !== 'fixed';
      const quick = quickValues(g.template, row.id);

      const digits = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => key(d, () => digit(d)));

      dialog.replaceChildren(h('div.sp-panel', {},
        h('div.sp-panel-head', {},
          h('div.sp-target', {},
            h('strong', { text: g.players[editing.player] }),
            h('span', { text: rowLabel(editing.row) })),
          h('button.btn.ghost.icon.sm', { type: 'button', icon: 'x', title: t('sp.close'), 'aria-label': t('sp.close'), onclick: closePad })),
        h('output.sp-display', { class: buffer ? '' : 'placeholder' },
          buffer || (current === null ? '0' : String(current))),
        quick.length ? h('div.sp-quick', { role: 'group', 'aria-label': t('sp.quick') },
          /* A zero on a Yahtzee line is a scratched box, the rule of the
             game: it says so on the key, so nobody wonders what to write. */
          ...quick.map((v) => key(v === 0 ? t('sp.scratch') : String(v), () => { commit(v); closePad(); }, v === 0 ? 'zero' : ''))) : null,
        h('div.sp-keys', {},
          h('div.sp-digits', {},
            ...digits,
            key('±', sign),
            key('0', () => digit('0')),
            key('⌫', erase, '', { 'aria-label': t('sp.erase') })),
          h('div.sp-actions', {},
            key(t('sp.set'), validate, 'primary'),
            free ? key(t('sp.next'), validateNext, 'primary soft') : null,
            /* `+` and `-` accumulate into the cell rather than replacing it: a
               round scored in three chunks is scored in three taps. */
            key(t('sp.plus'), () => { commit(cellValue((current ?? 0) + (Number(buffer) || 0))); closePad(); }),
            key(t('sp.minus'), () => { commit(cellValue((current ?? 0) - (Number(buffer) || 0))); closePad(); }),
            key(t('sp.clear'), () => { commit(null); closePad(); }))),
      ));
    };

    /* --------------------------------- Actions ------------------------------ */

    const addRound = () => {
      const g = game();
      if (g.rows.length >= MAX_ROUNDS) { toast(t('sp.err.maxRounds', { n: MAX_ROUNDS }), 'err'); return; }
      if (templateById(g.template).kind === 'fixed') { toast(t('sp.err.fixed'), 'err'); return; }
      g.rows.push({ id: `r${g.rows.length + 1}`, cells: g.players.map(() => null) });
      persist();
      paint();
    };

    /* Adding and removing a seat both ask first: the buttons sit a thumb away
       from the sheet, and a column added or lost by mistake in the middle of a
       game is exactly the kind of slip the tool is there to avoid. */
    const addPlayer = () => {
      const g = game();
      if (g.players.length >= MAX_PLAYERS) { toast(t('sp.err.maxPlayers', { n: MAX_PLAYERS }), 'err'); return; }
      if (!confirm(t('sp.confirmAdd', { n: g.players.length + 1 }))) return;
      g.players = [...g.players, playerName('', g.players.length)];
      for (const row of g.rows) row.cells.push(null);
      persist();
      paint();
    };

    const dropPlayer = (i) => {
      const g = game();
      if (g.players.length <= 1) { toast(t('sp.err.lastPlayer'), 'err'); return; }
      const scored = g.rows.some((r) => r.cells[i] !== null);
      if (!confirm(t(scored ? 'sp.confirmRemoveScored' : 'sp.confirmRemove', { name: g.players[i] }))) return;
      if (!removePlayer(g, i)) return;
      history = [];          // the undo entries point at columns that moved
      persist();
      paint();
    };

    const undo = () => {
      const last = history.pop();
      if (!last) { toast(t('sp.nothingToUndo'), 'err'); return; }
      const g = game();
      if (g.rows[last.row]) g.rows[last.row].cells[last.player] = last.was;
      persist();
      paint();
    };

    /* --------------------------------- Games -------------------------------- */

    const templateSelect = h('select', {}, ...TEMPLATES.map((tpl) => h('option', {
      value: tpl.id, text: t(`sp.tpl.${tpl.id}`), selected: s.template === tpl.id,
    })));
    templateSelect.addEventListener('change', () => { s.template = templateSelect.value; });

    const newSheet = () => {
      if (games.length >= MAX_GAMES) games = games.slice(0, MAX_GAMES - 1);
      const players = game().players.slice();
      games = [newGame({ template: s.template, players, at: Date.now() }), ...games];
      index = 0;
      history = [];
      editing = null;
      persist();
      paintGames();
      paint();
    };

    const paintGames = () => {
      gamesList.replaceChildren(...games.map((g, i) => {
        const when = g.at ? new Date(g.at) : null;
        let stamp = '';
        try { stamp = when ? when.toLocaleString() : ''; } catch { stamp = ''; }
        const nameInput = h('input', { type: 'text', maxlength: '24', value: g.name, placeholder: t(`sp.tpl.${g.template}`) });
        nameInput.addEventListener('input', () => { g.name = nameInput.value.slice(0, 24); persist(); });
        return h('div', { class: i === index ? 'bg-game current' : 'bg-game' },
          h('div.row', {},
            h('button.btn.sm', { type: 'button', onclick: () => { index = i; history = []; editing = null; persist(); paintGames(); paint(); } }, i === index ? '●' : '○'),
            nameInput,
            h('button.btn.sm.ghost.icon', {
              type: 'button', icon: 'trash', title: t('sp.deleteGame'), 'aria-label': t('sp.deleteGame'),
              onclick: () => {
                if (!confirm(t('sp.confirmDeleteGame'))) return;
                games = games.filter((_, k) => k !== i);
                if (!games.length) games = [newGame({ template: s.template, players: ['', ''], at: Date.now() })];
                index = Math.min(index, games.length - 1);
                persist();
                paintGames();
                paint();
              },
            })),
          h('div.row.sp-game-meta', {},
            h('span.chip', { text: t(`sp.tpl.${g.template}`) }),
            h('span.chip', { text: stamp })));
      }));
    };

    /* The players' seats: renaming happens in the header of the sheet, the
       removal here, away from the cells, where a stray tap cannot reach it. */
    const seats = h('div.sp-seats');
    const paintSeats = () => {
      const g = game();
      seats.replaceChildren(...g.players.map((p, i) => h('span.chip.sp-seat', {},
        h('span', { text: p }),
        g.players.length > 1 ? h('button.btn.sm.ghost.icon', {
          type: 'button', icon: 'x', title: t('sp.removePlayer', { name: p }),
          'aria-label': t('sp.removePlayer', { name: p }), onclick: () => dropPlayer(i),
        }) : null)));
    };

    const roundBtn = h('button.btn.sm', { type: 'button', icon: 'plus', title: t('sp.addRound'), onclick: addRound }, t('sp.addRoundShort'));

    const wb = workbench({
      id: 'scorepad',
      railWidth: 320,
      sections: [
        { id: 'standings', label: t('sp.standings'), icon: 'star', body: podium },
        { id: 'players', label: t('wb.sec.players'), icon: 'smile', body: seats },
        { id: 'games', label: t('sp.games'), icon: 'archive', body: [
          h('div.sp-toolbar-new', {},
            templateSelect,
            h('button.btn.primary', { type: 'button', icon: 'plus', onclick: newSheet }, t('sp.newGame'))),
          gamesList,
          h('div.row', { style: { flexWrap: 'wrap' } },
            h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(toText(game())) }, t('sp.copyText')),
            h('button.btn.sm', { type: 'button', icon: 'download', onclick: () => download(t('sp.csvName'), toCsv(game()), 'text/csv') }, t('sp.exportCsv'))),
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.note', { text: t('sp.note') }) },
      ],
      bar: h('div.sp-toolbar', {},
        h('div.sp-toolbar-edit', {},
          h('button.btn.sm', { type: 'button', icon: 'plus', title: t('sp.addPlayer'), onclick: addPlayer }, t('sp.addPlayerShort')),
          roundBtn,
          h('button.btn.sm.ghost', { type: 'button', icon: 'refresh', title: t('sp.undo'), onclick: undo }, t('sp.undoShort')))),
      stage: h('div.sp-sheet-wrap.wb-print', {}, table),
    });
    root.append(h('div.sp-shell', {}, wb.el, dialog));
    root.addEventListener('sak:unmount', closePad);

    paintGames();
    paint();
  },
};
