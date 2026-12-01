import { h, field, toggleRow, copy } from '../ui.js';
import { store } from '../store.js';
import { keepAwake, colorAt } from '../lib/table.js';
import { parsePlayers, proposals, MAX_PLAYERS, MAX_TEAMS } from '../lib/teams.js';
import { t, num } from '../i18n.js';
import { workbench } from '../workbench.js';

/* Balanced teams, not merely shuffled ones.

   The draw tool already makes random groups. Here every player carries a
   level, some pairs must play together and some must not, and the search
   minimises the gap between the sides' average levels.

   The constraints are typed as plain lines — `Alice + Bob`, `Alice - Chloé` —
   because a table will not fill in a matrix. A contradiction between them is
   said in as many words rather than resolved by quietly dropping one. */

export default {
  id: 'teams',
  mount(root) {
    const { s } = store('tool.teams', {
      players: 'Alice 3\nBob 2\nCamille 1\nDaniel 2\nÉlise 3\nFarid 1',
      constraints: '',
      teams: 2,
      extraFirst: true,
    });

    keepAwake(root);

    const out = h('div.stack');

    const readPlayers = () => parsePlayers(s.players);

    /* `Alice + Bob` keeps them together, `Alice - Bob` keeps them apart. The
       names are matched case-insensitively against the roster; a name that
       matches nothing is reported rather than ignored. */
    const readConstraints = (players) => {
      const index = new Map(players.map((p, i) => [p.name.toLowerCase(), i]));
      const together = [];
      const apart = [];
      const unknown = [];
      for (const line of String(s.constraints || '').split(/\r?\n/).slice(0, 200)) {
        const m = /^\s*(.+?)\s*([+-])\s*(.+?)\s*$/.exec(line);
        if (!m) continue;
        const a = index.get(m[1].trim().toLowerCase());
        const b = index.get(m[3].trim().toLowerCase());
        if (a === undefined) { unknown.push(m[1].trim()); continue; }
        if (b === undefined) { unknown.push(m[3].trim()); continue; }
        if (a === b) continue;
        (m[2] === '+' ? together : apart).push([a, b]);
      }
      return { together, apart, unknown };
    };

    const run = () => {
      const players = readPlayers();
      if (players.length < 2) { out.replaceChildren(h('div.out.err', { text: t('tm.err.tooFew') })); return; }
      const { together, apart, unknown } = readConstraints(players);
      const results = proposals(players, {
        teams: s.teams, together, apart, extraFirst: !!s.extraFirst,
      });

      if (!results[0].ok) {
        out.replaceChildren(...[
          h('div.out.err', { text: results[0].reason }),
          unknown.length ? h('p.note.warn', { text: t('tm.unknown', { names: unknown.join(', ') }) }) : null,
        ].filter(Boolean));
        return;
      }

      /* `replaceChildren(null)` would write the word "null": filtered. */
      out.replaceChildren(...[
        unknown.length ? h('p.note.warn', { text: t('tm.unknown', { names: unknown.join(', ') }) }) : null,
        ...results.map((r, k) => h('section.card', {},
          h('header.card-head', {}, t('tm.proposal', { n: k + 1 }),
            h('span.chip', { text: t('tm.spread', { n: r.spread.toFixed(2) }), style: { marginLeft: 'auto' } }),
            h('button.btn.sm.ghost.icon', {
              type: 'button', icon: 'copy', title: t('ui.copy'),
              onclick: () => copy(r.teams.map((team, i) => `${t('tm.team', { n: i + 1 })}: ${team.members.map((p) => p.name).join(', ')}`).join('\n')),
            })),
          h('div.card-body', {},
            h('div.grid2', {}, ...r.teams.map((team, i) => h('div.bg-team', { style: { borderColor: colorAt(i) } },
              h('div.row', {},
                h('strong', { text: t('tm.team', { n: i + 1 }) }),
                h('span.chip', { text: t('tm.average', { n: num(Math.round(team.average * 100) / 100) }), style: { marginLeft: 'auto' } })),
              ...team.members.map((p) => h('div.row', {},
                h('span', { text: p.name }),
                h('span.chip', { text: String(p.level), style: { marginLeft: 'auto' } }))))))))),
      ].filter(Boolean));
    };

    const playersInput = h('textarea', { rows: '8', spellcheck: 'false', value: s.players, placeholder: t('tm.playersPlaceholder') });
    playersInput.addEventListener('input', () => { s.players = playersInput.value; });

    const constraintsInput = h('textarea', { rows: '4', spellcheck: 'false', value: s.constraints, placeholder: t('tm.constraintsPlaceholder') });
    constraintsInput.addEventListener('input', () => { s.constraints = constraintsInput.value; });

    const teamsInput = h('input', { type: 'number', min: '2', max: String(MAX_TEAMS), value: String(s.teams) });
    teamsInput.addEventListener('input', () => { s.teams = Math.min(Math.max(Number(teamsInput.value) || 2, 2), MAX_TEAMS); });

    const wb = workbench({
      id: 'teams',
      sections: [
        { id: 'players', label: t('wb.sec.players'), icon: 'smile', body: field(t('tm.players'), playersInput, t('tm.playersHint', { n: MAX_PLAYERS })) },
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          field(t('tm.teams'), teamsInput),
          toggleRow(t('tm.extraFirst'), s, 'extraFirst'),
          field(t('tm.constraints'), constraintsInput, t('tm.constraintsHint')),
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.note', { text: t('tm.note') }) },
      ],
      actions: h('button.btn.primary', { type: 'button', icon: 'network', onclick: run }, t('tm.make')),
      stage: out,
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    run();
  },
};
