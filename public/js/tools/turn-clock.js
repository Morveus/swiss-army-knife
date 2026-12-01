import { h, field, segmented, copy } from '../ui.js';
import { store } from '../store.js';
import { keepAwake, colorAt, ticker, clockText, clockPrecise, SOUNDS } from '../lib/table.js';
import {
  createMatch, advance, pause, resume, reverse, seat, summary, readout,
  MODES, MIN_PLAYERS, MAX_PLAYERS, WARN_MS, WARN_SOUND_MS,
} from '../lib/turnclock.js';
import { t, num } from '../i18n.js';
import { workbench } from '../workbench.js';

/* One band per player. Tapping the running band stops that player's clock and
   starts the next one's — the gesture of a chess clock, spread over as many
   seats as the table has.

   The accounting is in `lib/turnclock.js` and takes the instant as an
   argument; this file only reads `performance.now()` and paints. That split is
   what makes a whole game testable without waiting for one. */

export default {
  id: 'turn-clock',
  mount(root) {
    const { s } = store('tool.turn-clock', {
      names: 'Alice\nBob\nCamille\nDaniel',
      mode: 'cumulative',
      budgetMin: 15,
      turnSec: 60,
    });
    if (!MODES.includes(s.mode)) s.mode = 'cumulative';

    keepAwake(root);

    const bands = h('div.bg-bands');
    const bar = h('div.row');
    const report = h('div.stack.tight');

    let match = null;
    /* Warnings fire once per turn, not once per frame: a beep repeated sixty
       times a second is the fastest way to make a table switch the sound off. */
    let warned = new Set();

    const players = () => String(s.names || '')
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(0, MAX_PLAYERS);

    const now = () => performance.now();

    const start = () => {
      const list = players();
      try {
        match = createMatch({
          players: list,
          mode: s.mode,
          budgetMs: Math.round(Number(s.budgetMin) * 60000),
          turnMs: Math.round(Number(s.turnSec) * 1000),
          now: now(),
        });
      } catch (e) {
        bands.replaceChildren(h('div.out.err', { text: e.message }));
        match = null;
        return;
      }
      warned = new Set();
      report.replaceChildren();
      build();
    };

    /* Before the first start, the work area invites to start. */
    const idle = () => h('button.wb-empty', { type: 'button', onclick: start },
      h('span.wb-empty-icon', { icon: 'play' }), h('span', { text: t('tc.start') }),
      h('span.wb-empty-hint', { text: t('tc.note') }));

    const cells = [];

    const build = () => {
      cells.length = 0;
      if (!match) { bands.replaceChildren(idle()); return; }
      bands.replaceChildren(...match.players.map((p, i) => {
        const value = h('span.bg-band-time');
        const name = h('span.bg-band-name', { text: p.name });
        const band = h('button.bg-band', {
          type: 'button',
          style: { borderColor: colorAt(i) },
          onclick: () => {
            if (!match) return;
            /* A tap on the running band passes the turn on; a tap on another
               band hands the seat straight to that player, because a table
               does not always play in the order it sat down. */
            match = i === match.current ? advance(match, now()) : seat(match, i, now());
            warned = new Set();
            paint();
          },
        }, name, value);
        cells.push({ band, value });
        return band;
      }));
      paintBar();
      paint();
    };

    const paint = () => {
      if (!match) return;
      const stamp = now();
      match.players.forEach((p, i) => {
        const cell = cells[i];
        if (!cell) return;
        const r = readout(match, i, stamp);
        const shown = r.remaining === null ? r.elapsed : r.remaining;
        cell.value.textContent = (r.remaining !== null && Math.abs(shown) < 10000)
          ? clockPrecise(Math.abs(shown))
          : `${shown < 0 ? '−' : ''}${clockText(Math.abs(shown))}`;
        cell.band.classList.toggle('live', r.running);
        cell.band.classList.toggle('over', r.over);
        cell.band.classList.toggle('warn', r.remaining !== null && r.remaining > 0 && r.remaining <= WARN_MS);
        /* The visual warning comes first and the sound after: a noisy table
           needs the colour, a quiet one would rather not be beeped at at all
           until it really matters. */
        if (r.running && r.remaining !== null && !match.paused) {
          if (r.remaining <= WARN_SOUND_MS && r.remaining > 0 && !warned.has('soon')) { warned.add('soon'); SOUNDS.warn(); }
          if (r.remaining <= 0 && !warned.has('over')) { warned.add('over'); SOUNDS.end(); }
        }
      });
    };

    const paintBar = () => {
      if (!match) { bar.replaceChildren(); return; }
      bar.replaceChildren(
        h('button.btn', {
          type: 'button', icon: match.paused ? 'play' : 'pause',
          onclick: () => { match = match.paused ? resume(match, now()) : pause(match, now()); paint(); paintBar(); },
        }, match.paused ? t('tc.resume') : t('tc.pause')),
        h('button.btn', {
          type: 'button', icon: 'forward',
          onclick: () => { match = advance(match, now(), { skip: true }); warned = new Set(); paint(); },
        }, t('tc.skip')),
        h('button.btn', {
          type: 'button', icon: 'refresh',
          onclick: () => { match = reverse(match); paintBar(); },
        }, match.direction >= 0 ? t('tc.reverseCw') : t('tc.reverseCcw')),
        h('button.btn.ghost', { type: 'button', icon: 'checklist', onclick: showReport }, t('tc.report')),
        h('button.btn.ghost', { type: 'button', icon: 'stop', onclick: start }, t('tc.restart')),
      );
    };

    const showReport = () => {
      if (!match) return;
      const sum = summary(match, now());
      const lines = sum.players
        .slice()
        .sort((a, b) => b.totalMs - a.totalMs)
        .map((p) => `${p.name} : ${clockText(p.totalMs)} · ${t('tc.turns', { n: num(p.turns) })} · ${t('tc.longest', { time: clockText(p.longestMs) })}`);
      report.replaceChildren(
        h('div.bg-big', { text: clockText(sum.totalMs), style: { fontSize: 'clamp(26px, 7vw, 56px)' } }),
        h('p.note', { text: t('tc.totalLabel') }),
        ...lines.map((line) => h('code', { text: line, style: { fontSize: '13.5px' } })),
        h('div.row', {}, h('button.btn.sm.ghost', { type: 'button', icon: 'copy', onclick: () => copy(lines.join('\n')) }, t('ui.copy'))),
      );
    };

    const nameInput = h('textarea', { rows: '4', spellcheck: 'false', value: s.names, placeholder: t('tc.namesPlaceholder') });
    nameInput.addEventListener('input', () => { s.names = nameInput.value; });

    const budget = h('input', { type: 'number', min: '1', max: '360', value: String(s.budgetMin) });
    budget.addEventListener('input', () => { s.budgetMin = Number(budget.value) || 15; });
    const perTurn = h('input', { type: 'number', min: '5', max: '3600', value: String(s.turnSec) });
    perTurn.addEventListener('input', () => { s.turnSec = Number(perTurn.value) || 60; });

    ticker(root, paint);

    const wb = workbench({
      id: 'turn-clock',
      sections: [
        { id: 'players', label: t('wb.sec.players'), icon: 'smile', body: field(t('tc.names'), nameInput, t('tc.namesHint', { min: MIN_PLAYERS, max: MAX_PLAYERS })) },
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          field(t('tc.mode'), segmented(MODES.map((m) => ({ value: m, label: t(`tc.mode.${m}`) })), s.mode, (v) => { s.mode = v; })),
          h('div.grid2', {}, field(t('tc.budget'), budget), field(t('tc.perTurn'), perTurn)),
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.note', { text: t('tc.note') }) },
      ],
      actions: h('button.btn.primary.bg-wide', { type: 'button', icon: 'play', onclick: start }, t('tc.start')),
      stage: h('div.wb-play.tc-play', {}, bar, h('div.wb-fill.tc-fill', {}, bands), report),
    });
    root.append(wb.el);
    bands.replaceChildren(idle());
  },
};
