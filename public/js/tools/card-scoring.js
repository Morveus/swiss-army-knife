import { h, field, segmented, toggleRow, copy } from '../ui.js';
import { store } from '../store.js';
import { keepAwake } from '../lib/table.js';
import {
  CONTRACTS, THRESHOLDS, HANDFULS, scoreTarot, scoreBelote,
  TAROT_TOTAL, BELOTE_CARDS, MIN_BID, MAX_BID,
} from '../lib/cardscore.js';
import { t, num } from '../i18n.js';
import { workbench } from '../workbench.js';

/* Nobody counts tarot correctly, and half a table counts belote wrong.

   The tool follows the Maths utiles habit: the answer comes with the formula,
   values substituted, one line at a time. Knowing that the attack is 41 points
   up settles nothing on its own; seeing `(25 + 16 + 10) × 2 + 20` is what ends
   the argument. */

export default {
  id: 'card-scoring',
  mount(root) {
    const { s } = store('tool.card-scoring', {
      game: 'tarot',
      contract: 'garde',
      points: 45,
      bouts: 1,
      petit: 'none',
      handful: 'none',
      slam: 'none',
      seats: 4,
      partner: false,
      beloteMode: 'classic',
      takerPoints: 90,
      lastTrick: 'taker',
      beloteSide: 'none',
      announcements: 0,
      defenceAnnouncements: 0,
      capot: false,
      bid: 100,
      coinche: 'none',
    });
    if (!['tarot', 'belote'].includes(s.game)) s.game = 'tarot';

    keepAwake(root);

    const panel = h('div.stack');
    const out = h('div.stack.tight');
    let lastText = '';

    const numberInput = (key, min, max, step = 1) => {
      const i = h('input', { type: 'number', min: String(min), max: String(max), step: String(step), value: String(s[key]) });
      i.addEventListener('input', () => { s[key] = Number(i.value); run(); });
      return i;
    };

    const select = (key, options) => {
      const sel = h('select', {}, ...options.map(([value, label]) => h('option', { value, text: label, selected: String(s[key]) === String(value) })));
      sel.addEventListener('change', () => { s[key] = sel.value; run(); });
      return sel;
    };

    const showSteps = (steps, headline, lines) => {
      lastText = [headline, ...lines].join('\n');
      out.replaceChildren(
        h('div.bg-big', { text: headline, style: { fontSize: 'clamp(22px, 6vw, 52px)' } }),
        h('div.stack.tight', {}, ...steps.map((step) => h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline' } },
          h('span.chip', { text: t(step.key) }),
          h('code', { text: `${step.expr} = ${num(step.value)}`, style: { fontSize: '14px' } })))),
        h('div.stack.tight', {}, ...lines.map((line) => h('code', { text: line, style: { fontSize: '14px' } }))),
      );
    };

    const showError = (e) => {
      lastText = '';
      out.replaceChildren(h('div.out.err', { text: e.message }));
    };

    /* --------------------------------- Tarot -------------------------------- */

    const tarotPanel = () => h('div.stack', {},
      h('div.grid2', {},
        field(t('cs.contract'), select('contract', CONTRACTS.map((c) => [c.id, t(`cs.contract.${c.id}`)]))),
        field(t('cs.bouts'), select('bouts', [0, 1, 2, 3].map((b) => [String(b), t('cs.boutsN', { n: b, target: THRESHOLDS[b] })]))),
        field(t('cs.points'), numberInput('points', 0, TAROT_TOTAL, 0.5)),
      ),
      h('div.grid2', {},
        field(t('cs.petit'), select('petit', [['none', t('cs.side.none')], ['attack', t('cs.side.attack')], ['defence', t('cs.side.defence')]])),
        field(t('cs.handful'), select('handful', Object.keys(HANDFULS).map((k) => [k, t(`cs.handful.${k}`)]))),
        field(t('cs.slam'), select('slam', [
          ['none', t('cs.slam.none')], ['announcedMade', t('cs.slam.announcedMade')],
          ['silentMade', t('cs.slam.silentMade')], ['announcedFailed', t('cs.slam.announcedFailed')]])),
      ),
      h('div.grid2', {},
        field(t('cs.seats'), select('seats', [['3', '3'], ['4', '4'], ['5', '5']])),
        toggleRow(t('cs.partner'), s, 'partner', run),
      ),
      h('p.note', { text: t('cs.tarotNote') }),
    );

    const runTarot = () => {
      const r = scoreTarot({
        contract: s.contract, points: s.points, bouts: Number(s.bouts),
        petitAuBout: s.petit, handful: s.handful, slam: s.slam,
        players: Number(s.seats), withPartner: !!s.partner,
      });
      const headline = r.made
        ? t('cs.made', { n: num(Math.abs(r.gap)) })
        : t('cs.failed', { n: num(Math.abs(r.gap)) });
      const lines = [
        t('cs.line.taker', { n: num(r.seats.taker) }),
        r.seats.partner !== null ? t('cs.line.partner', { n: num(r.seats.partner) }) : null,
        t('cs.line.defender', { n: num(r.seats.defender), count: r.defenders }),
      ].filter(Boolean);
      showSteps(r.steps, `${headline} · ${r.attack > 0 ? '+' : ''}${num(r.attack)}`, lines);
    };

    /* -------------------------------- Belote -------------------------------- */

    const belotePanel = () => h('div.stack', {},
      h('div.grid2', {},
        field(t('cs.beloteMode'), segmented([
          { value: 'classic', label: t('cs.belote.classic') },
          { value: 'coinche', label: t('cs.belote.coinche') },
        ], s.beloteMode, (v) => { s.beloteMode = v; show(); })),
        field(t('cs.takerPoints'), numberInput('takerPoints', 0, BELOTE_CARDS)),
        field(t('cs.lastTrick'), select('lastTrick', [['taker', t('cs.side.attack')], ['defence', t('cs.side.defence')]])),
      ),
      h('div.grid2', {},
        field(t('cs.beloteSide'), select('beloteSide', [['none', t('cs.side.none')], ['taker', t('cs.side.attack')], ['defence', t('cs.side.defence')]])),
        field(t('cs.announcements'), numberInput('announcements', 0, 500)),
        field(t('cs.defenceAnnouncements'), numberInput('defenceAnnouncements', 0, 500)),
      ),
      s.beloteMode === 'coinche'
        ? h('div.grid2', {},
          field(t('cs.bid'), numberInput('bid', MIN_BID, MAX_BID, 10)),
          field(t('cs.coinche'), select('coinche', [['none', t('cs.coinche.none')], ['coinche', t('cs.coinche.coinche')], ['surcoinche', t('cs.coinche.surcoinche')]])))
        : null,
      h('div.row', {}, toggleRow(t('cs.capot'), s, 'capot', run)),
      h('p.note', { text: s.beloteMode === 'coinche' ? t('cs.coincheNote') : t('cs.classicNote') }),
    );

    const runBelote = () => {
      const r = scoreBelote({
        mode: s.beloteMode, takerPoints: s.takerPoints, lastTrick: s.lastTrick,
        beloteSide: s.beloteSide, announcements: s.announcements,
        defenceAnnouncements: s.defenceAnnouncements, capot: !!s.capot,
        bid: s.bid, coinche: s.coinche,
      });
      const headline = r.litige ? t('cs.litige') : r.made ? t('cs.beloteMade') : t('cs.beloteFailed');
      const lines = [
        t('cs.line.takerSide', { n: num(r.taker) }),
        t('cs.line.defenceSide', { n: num(r.defence) }),
        r.litige ? t('cs.line.held', { n: num(r.held) }) : null,
      ].filter(Boolean);
      showSteps(r.steps, headline, lines);
    };

    function run() {
      try { (s.game === 'tarot' ? runTarot : runBelote)(); } catch (e) { showError(e); }
    }

    function show() {
      panel.replaceChildren(s.game === 'tarot' ? tarotPanel() : belotePanel());
      run();
    }

    const wb = workbench({
      id: 'card-scoring',
      railWidth: 340,
      sections: [
        { id: 'input', label: t('wb.sec.input'), icon: 'calculator', body: [
          segmented([
            { value: 'tarot', label: t('cs.game.tarot') },
            { value: 'belote', label: t('cs.game.belote') },
          ], s.game, (v) => { s.game = v; show(); }),
          panel,
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.note', { text: t('cs.scorepadNote') }) },
      ],
      actions: h('button.btn', { type: 'button', icon: 'copy', onclick: () => copy(lastText) }, t('cs.copy')),
      stage: out,
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    show();
  },
};
