import { h, field, toast } from '../ui.js';
import { store } from '../store.js';
import { keepAwake, holdToReveal, buzz } from '../lib/table.js';
import { GAMES, gameById, presetFor, checkComposition, deal, campTally, MIN_PLAYERS, MAX_PLAYERS } from '../lib/roles.js';
import { t, num } from '../i18n.js';
import { workbench } from '../workbench.js';

/* Hidden roles, dealt by passing one device round the table.

   Two rules govern everything below, and both are about what does *not*
   happen:

   - **nothing is written down.** The deal lives in this closure and dies with
     the tab. Only the composition — how many wolves, how many seers — is
     persisted, because a composition is not a secret. Search this file for
     `store(` and you will find one call, holding numbers.
   - **a role is revealed by holding, never by tapping.** A button one taps is
     a button one taps by accident, and a role once seen cannot be unseen. The
     press is captured, and letting go — including a finger sliding off, and
     including the browser cancelling the pointer — hides it again at once. */

export default {
  id: 'secret-roles',
  mount(root) {
    const { s, save } = store('tool.secret-roles', { game: 'werewolf', players: 8, counts: null });
    if (!GAMES.some((g) => g.id === s.game)) s.game = 'werewolf';
    s.players = Math.min(Math.max(Math.round(Number(s.players) || 8), MIN_PLAYERS), MAX_PLAYERS);

    keepAwake(root);

    /* In memory only, and deliberately so. */
    let dealt = null;
    let cursor = 0;
    let phase = 'setup';       // setup | pass | reveal | done

    const counts = () => {
      const game = gameById(s.game);
      const stored = s.counts && typeof s.counts === 'object' && !Array.isArray(s.counts) ? s.counts : null;
      const base = presetFor(s.game, s.players);
      if (!stored) return base;
      const out = Object.create(null);
      for (const role of game.roles) {
        const v = Math.round(Number(stored[role.id]));
        out[role.id] = Number.isFinite(v) && v >= 0 ? Math.min(v, MAX_PLAYERS) : base[role.id];
      }
      return out;
    };

    let composition = counts();

    const setup = h('div.stack');
    const rolesBox = h('div.stack');
    const stage = h('div.wb-play.sr-play');
    const status = h('p.note');

    const paintStatus = () => {
      const check = checkComposition(composition, s.players);
      status.textContent = check.message;
      status.classList.toggle('warn', !check.ok);
      return check;
    };

    const paintSetup = () => {
      const game = gameById(s.game);
      setup.replaceChildren(
        field(t('sr.game'), gameSelect()),
        field(t('sr.players'), playersInput()),
        h('button.btn', {
          type: 'button', icon: 'refresh',
          onclick: () => { composition = presetFor(s.game, s.players); s.counts = composition; save(); paintSetup(); },
        }, t('sr.preset')),
      );
      rolesBox.replaceChildren(
        h('div.bg-roles', {}, ...game.roles.map((role) => {
          const input = h('input', { type: 'number', min: '0', max: String(MAX_PLAYERS), value: String(composition[role.id] ?? 0) });
          input.addEventListener('input', () => {
            const v = Math.max(0, Math.min(MAX_PLAYERS, Math.round(Number(input.value) || 0)));
            composition = { ...composition, [role.id]: v };
            s.counts = composition;
            save();
            paintStatus();
          });
          return h('div.bg-role', { class: `camp-${role.camp}` },
            h('span.bg-role-name', { text: t(`sr.role.${s.game}.${role.id}`) }),
            h('span.chip', { text: t(`sr.camp.${role.camp}`) }),
            input);
        })),
      );
      paintStatus();
    };

    const gameSelect = () => {
      const sel = h('select', {}, ...GAMES.map((g) => h('option', { value: g.id, text: t(`sr.game.${g.id}`), selected: g.id === s.game })));
      sel.addEventListener('change', () => {
        s.game = sel.value;
        composition = presetFor(s.game, s.players);
        s.counts = composition;
        save();
        paintSetup();
      });
      return sel;
    };

    const playersInput = () => {
      const input = h('input', { type: 'number', min: String(MIN_PLAYERS), max: String(MAX_PLAYERS), value: String(s.players) });
      input.addEventListener('input', () => {
        s.players = Math.min(Math.max(Math.round(Number(input.value) || MIN_PLAYERS), MIN_PLAYERS), MAX_PLAYERS);
        composition = presetFor(s.game, s.players);
        s.counts = composition;
        save();
        paintStatus();
      });
      return input;
    };

    function start() {
      try {
        dealt = deal(composition, s.players);
      } catch (e) { toast(e.message, 'err'); return; }
      cursor = 0;
      phase = 'pass';
      paintStage();
    }

    /* --------------------------------- Stage -------------------------------- */

    const paintStage = () => {
      if (phase === 'setup') { stage.replaceChildren(idle()); return; }

      if (phase === 'done') {
        stage.replaceChildren(
          h('div.bg-big', { text: t('sr.dealt', { n: num(dealt.length) }), style: { fontSize: 'clamp(22px, 6vw, 44px)' } }),
          h('p.note', { text: t('sr.doneHint') }),
          h('div.row', { style: { flexWrap: 'wrap' } },
            h('button.btn', { type: 'button', icon: 'eye', onclick: recap }, t('sr.recap')),
            h('button.btn.ghost', { type: 'button', icon: 'refresh', onclick: reset }, t('sr.again'))),
        );
        return;
      }

      /* The in-between screen. Without it a role stays on the glass while the
         device travels, which is the one way this game leaks. */
      if (phase === 'pass') {
        stage.replaceChildren(
          h('div.bg-pass', {},
            h('div.bg-big', { text: t('sr.passTo', { n: cursor + 1 }), style: { fontSize: 'clamp(24px, 7vw, 56px)' } }),
            h('p.note', { text: t('sr.passHint') }),
            h('button.btn.primary.bg-wide', { type: 'button', onclick: () => { phase = 'reveal'; paintStage(); } }, t('sr.ready'))),
        );
        return;
      }

      const roleId = dealt[cursor];
      const game = gameById(s.game);
      const role = game.roles.find((r) => r.id === roleId);
      const face = h('div.bg-card', {}, h('p.note', { text: t('sr.holdHint') }));
      const hold = h('button.bg-hold', { type: 'button', 'aria-label': t('sr.holdHint') }, face);

      holdToReveal(hold, {
        onStart: () => {
          buzz(20);
          face.replaceChildren(
            h('div.bg-big', { text: t(`sr.role.${s.game}.${roleId}`), style: { fontSize: 'clamp(26px, 8vw, 64px)' } }),
            h('span.chip', { text: t(`sr.camp.${role ? role.camp : 'village'}`) }),
          );
        },
        onEnd: () => {
          face.replaceChildren(h('p.note', { text: t('sr.holdHint') }));
        },
      });

      stage.replaceChildren(
        h('p.note', { text: t('sr.playerN', { n: cursor + 1, total: dealt.length }) }),
        hold,
        h('div.row', {}, h('button.btn.primary.bg-wide', {
          type: 'button',
          onclick: () => {
            cursor++;
            phase = cursor >= dealt.length ? 'done' : 'pass';
            paintStage();
          },
        }, cursor + 1 >= dealt.length ? t('sr.finish') : t('sr.next'))),
      );
    };

    const recap = () => {
      const tally = campTally(s.game, dealt);
      stage.replaceChildren(
        h('ol.bg-order', {}, ...dealt.map((id, i) => h('li', {
          text: `${t('sr.playerShort', { n: i + 1 })} : ${t(`sr.role.${s.game}.${id}`)}`,
        }))),
        h('div.row', { style: { flexWrap: 'wrap' } }, ...Object.entries(tally)
          .filter(([, n]) => n > 0)
          .map(([camp, n]) => h('span.chip', { text: `${t(`sr.camp.${camp}`)} : ${n}` }))),
        h('p.note', { text: t('sr.recapWarn') }),
        h('div.row', {}, h('button.btn.ghost', { type: 'button', icon: 'refresh', onclick: reset }, t('sr.again'))),
      );
    };

    function reset() {
      dealt = null;
      cursor = 0;
      phase = 'setup';
      stage.replaceChildren(idle());
      paintSetup();
    }

    /* Before the deal, the work area invites to deal. */
    function idle() {
      return h('button.wb-empty', { type: 'button', onclick: start },
        h('span.wb-empty-icon', { icon: 'play' }), h('span', { text: t('sr.deal') }));
    }

    const wb = workbench({
      id: 'secret-roles',
      sections: [
        { id: 'options', label: t('sr.game'), icon: 'settings', body: setup },
        { id: 'roles', label: t('sr.roles'), icon: 'smile', body: rolesBox },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.note', { text: t('sr.note') }) },
      ],
      actions: h('button.btn.primary.bg-wide', { type: 'button', icon: 'play', onclick: start }, t('sr.deal')),
      bar: status,
      stage,
    });
    root.append(wb.el);
    paintSetup();
    stage.replaceChildren(idle());
  },
};
