import { h, field, toggleRow, segmented, toast } from '../ui.js';
import { store } from '../store.js';
import { keepAwake, holdToReveal, ticker, buzz, SOUNDS } from '../lib/table.js';
import {
  CATEGORIES, LEVELS, wordsFor, pairsFor, parseCustom,
  createPool, drawWord, passWord, remaining, DEFAULT_ROUND, MAX_ROUND,
} from '../lib/partywords.js';
import { randomInt } from '../lib/draw.js';
import { t, num, lang } from '../i18n.js';
import { workbench } from '../workbench.js';

/* Time's Up, Taboo, charades, drawing — and Undercover, which needs the
   pass-the-device mechanic of the secret roles rather than a shared screen.

   The reserve is the point: over one evening a word must not come round
   twice. It is a shuffled queue, so "42 words left" is a fact rather than an
   estimate, and refilling it is an explicit act. */

export default {
  id: 'party-words',
  mount(root) {
    const { s } = store('tool.party-words', {
      mode: 'words',
      cats: CATEGORIES.slice(),
      levels: [1, 2],
      custom: '',
      useCustom: false,
      round: DEFAULT_ROUND,
      players: 4,
    });
    if (!['words', 'pairs'].includes(s.mode)) s.mode = 'words';

    keepAwake(root);

    const stage = h('div.wb-play.is-center.pw-play');
    const meter = h('p.note');

    let pool = null;
    let current = null;
    let deadline = 0;
    let running = false;
    let beeped = false;

    /* Undercover state: who has already seen their word. Nothing persisted. */
    let pairing = null;
    let cursor = 0;
    let revealing = false;

    const entries = () => {
      const chosen = Array.isArray(s.cats) ? s.cats.filter((c) => CATEGORIES.includes(c)) : CATEGORIES;
      const levels = Array.isArray(s.levels) ? s.levels.map(Number).filter((l) => LEVELS.includes(l)) : LEVELS;
      const base = wordsFor({ lang: lang(), categories: chosen, levels });
      return s.useCustom ? [...base, ...parseCustom(s.custom)] : base;
    };

    const refill = () => {
      const list = entries();
      if (!list.length) { toast(t('pw.err.noCategory'), 'err'); return; }
      pool = createPool(list);
      current = null;
      paint();
    };

    const paintMeter = () => {
      meter.textContent = pool
        ? t('pw.remaining', { n: num(remaining(pool)), total: num(pool.size) })
        : t('pw.noPool');
    };

    /* --------------------------------- Words -------------------------------- */

    const next = () => {
      if (!pool) refill();
      if (!pool) return;
      try {
        const step = drawWord(pool);
        pool = step.pool;
        current = step.entry;
        deadline = performance.now() + Math.max(5, Number(s.round) || DEFAULT_ROUND) * 1000;
        running = true;
        beeped = false;
        buzz(20);
        paint();
      } catch (e) {
        current = null;
        running = false;
        toast(e.message, 'err');
        paint();
      }
    };

    const pass = () => {
      if (!pool || !current) return;
      pool = passWord(pool, current);
      next();
    };

    const clock = h('div.bg-big');

    const tick = () => {
      if (!running) return;
      const left = Math.max(0, deadline - performance.now());
      clock.textContent = (left / 1000).toFixed(left < 10000 ? 1 : 0);
      clock.classList.toggle('warn', left <= 10000);
      if (left <= 5000 && !beeped) { beeped = true; SOUNDS.warn(); }
      if (left <= 0) { running = false; SOUNDS.end(); buzz([80, 60, 160]); paint(); }
    };

    const wordsStage = () => {
      stage.replaceChildren(
        current
          ? h('div.stack.tight', {},
            h('div.bg-big', { text: current.word, style: { fontSize: 'clamp(28px, 9vw, 88px)' } }),
            h('span.chip', { text: t(`pw.cat.${current.category}`) }),
            h('span.chip', { text: t('pw.level', { n: current.level }) }))
          : h('p.note', { text: t('pw.startHint') }),
        clock,
        h('div.row', { style: { flexWrap: 'wrap' } },
          h('button.btn.primary.bg-wide', { type: 'button', icon: 'forward', onclick: next }, t('pw.next')),
          h('button.btn.bg-wide', { type: 'button', icon: 'refresh', onclick: pass }, t('pw.pass')),
          h('button.btn.ghost', { type: 'button', icon: 'trash', onclick: refill }, t('pw.reset'))),
      );
    };

    /* ------------------------------- Undercover ------------------------------ */

    const startPairs = () => {
      const pairs = pairsFor(lang());
      const [common, impostor] = pairs[randomInt(pairs.length)];
      const count = Math.min(Math.max(Math.round(Number(s.players) || 4), 3), 20);
      const words = Array.from({ length: count }, () => common);
      words[randomInt(count)] = impostor;
      pairing = words;
      cursor = 0;
      revealing = false;
      paint();
    };

    const pairsStage = () => {
      if (!pairing) {
        stage.replaceChildren(
          h('p.note', { text: t('pw.pairsHint') }),
          h('div.row', {}, h('button.btn.primary', { type: 'button', icon: 'play', onclick: startPairs }, t('pw.pairsStart'))),
        );
        return;
      }
      if (cursor >= pairing.length) {
        stage.replaceChildren(
          h('div.bg-big', { text: t('pw.pairsDone'), style: { fontSize: 'clamp(22px, 6vw, 44px)' } }),
          h('div.row', {}, h('button.btn.primary', { type: 'button', icon: 'refresh', onclick: startPairs }, t('pw.pairsAgain'))),
        );
        return;
      }
      if (!revealing) {
        stage.replaceChildren(
          h('div.bg-pass', {},
            h('div.bg-big', { text: t('pw.passTo', { n: cursor + 1 }), style: { fontSize: 'clamp(24px, 7vw, 56px)' } }),
            h('button.btn.primary.bg-wide', { type: 'button', onclick: () => { revealing = true; paint(); } }, t('pw.ready'))),
        );
        return;
      }
      const face = h('div.bg-card', {}, h('p.note', { text: t('pw.holdHint') }));
      const hold = h('button.bg-hold', { type: 'button', 'aria-label': t('pw.holdHint') }, face);
      holdToReveal(hold, {
        onStart: () => {
          buzz(20);
          face.replaceChildren(h('div.bg-big', { text: pairing[cursor], style: { fontSize: 'clamp(26px, 8vw, 64px)' } }));
        },
        onEnd: () => face.replaceChildren(h('p.note', { text: t('pw.holdHint') })),
      });
      stage.replaceChildren(
        h('p.note', { text: t('pw.playerN', { n: cursor + 1, total: pairing.length }) }),
        hold,
        h('div.row', {}, h('button.btn.primary.bg-wide', {
          type: 'button',
          onclick: () => { cursor++; revealing = false; paint(); },
        }, t('pw.next'))),
      );
    };

    function paint() {
      paintMeter();
      if (s.mode === 'words') wordsStage(); else pairsStage();
    }

    /* --------------------------------- Setup -------------------------------- */

    const catBox = h('div.row', { style: { flexWrap: 'wrap' } }, ...CATEGORIES.map((c) => {
      const on = () => (Array.isArray(s.cats) ? s.cats.includes(c) : true);
      const chip = h('button.btn.sm', { type: 'button', class: on() ? 'primary' : 'ghost', text: t(`pw.cat.${c}`) });
      chip.addEventListener('click', () => {
        const set = new Set(Array.isArray(s.cats) ? s.cats : CATEGORIES);
        if (set.has(c)) set.delete(c); else set.add(c);
        s.cats = [...set];
        chip.className = `btn sm ${set.has(c) ? 'primary' : 'ghost'}`;
        pool = null;
        paint();
      });
      return chip;
    }));

    const levelBox = h('div.row', { style: { flexWrap: 'wrap' } }, ...LEVELS.map((l) => {
      const chip = h('button.btn.sm', {
        type: 'button',
        class: (Array.isArray(s.levels) ? s.levels : LEVELS).includes(l) ? 'primary' : 'ghost',
        text: t(`pw.level.${l}`),
      });
      chip.addEventListener('click', () => {
        const set = new Set(Array.isArray(s.levels) ? s.levels : LEVELS);
        if (set.has(l)) set.delete(l); else set.add(l);
        s.levels = [...set];
        chip.className = `btn sm ${set.has(l) ? 'primary' : 'ghost'}`;
        pool = null;
        paint();
      });
      return chip;
    }));

    const roundInput = h('input', { type: 'number', min: '5', max: String(MAX_ROUND), value: String(s.round) });
    roundInput.addEventListener('input', () => { s.round = Number(roundInput.value) || DEFAULT_ROUND; });

    const playersInput = h('input', { type: 'number', min: '3', max: '20', value: String(s.players) });
    playersInput.addEventListener('input', () => { s.players = Number(playersInput.value) || 4; });

    const customInput = h('textarea', { rows: '4', spellcheck: 'false', value: s.custom, placeholder: t('pw.customPlaceholder') });
    customInput.addEventListener('input', () => { s.custom = customInput.value; pool = null; paintMeter(); });

    ticker(root, tick);

    const wb = workbench({
      id: 'party-words',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          segmented([
            { value: 'words', label: t('pw.mode.words') },
            { value: 'pairs', label: t('pw.mode.pairs') },
          ], s.mode, (v) => { s.mode = v; paint(); }),
          h('div.grid2', {},
            field(t('pw.round'), roundInput),
            field(t('pw.players'), playersInput)),
        ] },
        { id: 'words', label: t('pw.categories'), icon: 'filter', body: [
          field(t('pw.categories'), catBox),
          field(t('pw.levels'), levelBox),
          toggleRow(t('pw.useCustom'), s, 'useCustom', () => { pool = null; paintMeter(); }),
          field(t('pw.custom'), customInput, t('pw.customHint')),
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.note', { text: t('pw.note') }) },
      ],
      bar: meter,
      stage,
    });
    root.append(wb.el);

    paint();
  },
};
