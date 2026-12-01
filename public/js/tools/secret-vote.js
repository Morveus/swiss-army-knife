import { h, field, segmented, toggleRow, toast, copy } from '../ui.js';
import { store } from '../store.js';
import { keepAwake, buzz } from '../lib/table.js';
import { newVote, castVote, tally, nextRound, rollCall, parseLines, MODES, MAX_OPTIONS, MAX_VOTERS } from '../lib/vote.js';
import { t, num } from '../i18n.js';
import { workbench } from '../workbench.js';

/* One device goes round, everyone votes, nothing leaks.

   The screen is wiped between two voters and never shows the previous vote —
   which is the reason the ballot screen is rebuilt from scratch each time
   rather than updated in place. Nothing is persisted: like the secret roles,
   a ballot dies with the tab. Only the question, the options and the list of
   voters are kept, since those are what everyone can see anyway. */

export default {
  id: 'secret-vote',
  mount(root) {
    const { s } = store('tool.secret-vote', {
      question: '',
      options: '',
      voters: '',
      mode: 'single',
      anonymous: true,
    });
    if (!MODES.includes(s.mode)) s.mode = 'single';

    keepAwake(root);

    const stage = h('div.wb-play.sv-play');
    /* In memory only. */
    let vote = null;
    let screen = 'setup';        // setup | pass | ballot | result

    const start = () => {
      try {
        vote = newVote({
          question: s.question,
          options: parseLines(s.options, MAX_OPTIONS),
          voters: parseLines(s.voters, MAX_VOTERS),
          mode: s.mode,
          anonymous: !!s.anonymous,
        });
      } catch (e) { toast(e.message, 'err'); return; }
      screen = 'pass';
      paint();
    };

    const paint = () => {
      if (screen === 'setup' || !vote) { stage.replaceChildren(idle()); return; }

      if (screen === 'pass') {
        stage.replaceChildren(h('div.bg-pass', {},
          h('p.note', { text: t('sv.round', { n: vote.round }) }),
          h('div.bg-big', { text: vote.voters[vote.cursor], style: { fontSize: 'clamp(26px, 8vw, 64px)' } }),
          h('p.note', { text: t('sv.passHint') }),
          h('button.btn.primary.bg-wide', { type: 'button', onclick: () => { screen = 'ballot'; paint(); } }, t('sv.ready'))));
        return;
      }

      if (screen === 'ballot') {
        /* Built from scratch, every time: nothing of the previous ballot is
           left on the glass, not even a highlighted button. */
        stage.replaceChildren(
          h('p.note', { text: vote.question }),
          h('div.bg-ballot', {}, ...vote.alive.map((i) => h('button.bg-choice', {
            type: 'button',
            text: vote.options[i],
            onclick: () => {
              try { vote = castVote(vote, i); } catch (e) { toast(e.message, 'err'); return; }
              buzz(25);
              screen = vote.done ? 'result' : 'pass';
              paint();
            },
          }))),
        );
        return;
      }

      const step = nextRound(vote);
      const count = step.count;
      stage.replaceChildren(
        h('div.stack.tight', {}, ...count.results.map((r) => h('div.row', {},
          h('strong', { text: r.name }),
          h('span.chip', { text: t('sv.votes', { n: num(r.votes) }), style: { marginLeft: 'auto' } }),
          h('span.bg-meter', { style: { width: `${count.cast ? Math.round((r.votes / count.cast) * 100) : 0}%` } })))),
        step.finished && step.winner !== null
          ? h('div.bg-big', { text: vote.options[step.winner], style: { fontSize: 'clamp(26px, 8vw, 64px)' } })
          : h('p.note.warn', { text: step.tieStuck || (step.finished && step.winner === null) ? t('sv.tie') : t('sv.needAnother') }),
        h('div.row', { style: { flexWrap: 'wrap' } },
          step.finished
            ? null
            : h('button.btn.primary', {
              type: 'button', icon: 'forward',
              onclick: () => { vote = step.state; screen = 'pass'; paint(); },
            }, t('sv.nextRound')),
          h('button.btn.ghost', { type: 'button', icon: 'refresh', onclick: start }, t('sv.restart')),
          h('button.btn.ghost', {
            type: 'button', icon: 'copy',
            onclick: () => copy(count.results.map((r) => `${r.name} : ${r.votes}`).join('\n')),
          }, t('ui.copy'))),
        vote.anonymous
          ? h('p.note', { text: t('sv.anonymousNote') })
          : h('ol.bg-order', {}, ...rollCall(vote).map((b) => h('li', { text: `${b.voter} → ${b.option}` }))),
      );
    };

    const questionInput = h('input', { type: 'text', maxlength: '60', value: s.question, placeholder: t('sv.questionPlaceholder') });
    questionInput.addEventListener('input', () => { s.question = questionInput.value; });
    const optionsInput = h('textarea', { rows: '4', spellcheck: 'false', value: s.options, placeholder: t('sv.optionsPlaceholder') });
    optionsInput.addEventListener('input', () => { s.options = optionsInput.value; });
    const votersInput = h('textarea', { rows: '4', spellcheck: 'false', value: s.voters, placeholder: t('sv.votersPlaceholder') });
    votersInput.addEventListener('input', () => { s.voters = votersInput.value; });

    /* Before the vote, the work area invites to open it. */
    function idle() {
      return h('button.wb-empty', { type: 'button', onclick: start },
        h('span.wb-empty-icon', { icon: 'play' }), h('span', { text: t('sv.start') }));
    }

    const wb = workbench({
      id: 'secret-vote',
      sections: [
        { id: 'input', label: t('wb.sec.input'), icon: 'checklist', body: [
          field(t('sv.question'), questionInput),
          field(t('sv.options'), optionsInput),
        ] },
        { id: 'players', label: t('wb.sec.players'), icon: 'smile', body: field(t('sv.voters'), votersInput) },
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          field(t('sv.mode'), segmented(MODES.map((m) => ({ value: m, label: t(`sv.mode.${m}`) })), s.mode, (v) => { s.mode = v; })),
          toggleRow(t('sv.anonymous'), s, 'anonymous'),
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.note', { text: t('sv.note') }) },
      ],
      actions: h('button.btn.primary.bg-wide', { type: 'button', icon: 'play', onclick: start }, t('sv.start')),
      stage,
    });
    root.append(wb.el);
    paint();
  },
};
