import { h, toast, download, copyBtn } from '../ui.js';
import { store } from '../store.js';
import { t, tn } from '../i18n.js';
import { workbench } from '../workbench.js';
import {
  sanitizeSession, resetState, elapsedOf, toggleState, pauseState, startState, lapState,
  lapRows, lapStats, formatDuration, lapsToText, MAX_LAPS,
} from '../lib/stopwatch.js';

/** Splits `mm:ss` from `.cc` so the hundredths can be shown smaller. */
const splitCentis = (text) => {
  const dot = text.lastIndexOf('.');
  return dot < 0 ? [text, ''] : [text.slice(0, dot), text.slice(dot)];
};

export default {
  id: 'stopwatch',
  mount(root) {
    const { s, save, flush } = store('tool.stopwatch', resetState());

    // Whatever storage handed back is treated as hostile: rebuilt field by field.
    const restored = sanitizeSession({ running: s.running, startedAt: s.startedAt, accumulated: s.accumulated, laps: s.laps });
    let state = restored;
    const persist = () => {
      s.running = state.running;
      s.startedAt = state.startedAt;
      s.accumulated = state.accumulated;
      s.laps = state.laps;
      save();
    };
    persist();

    /* ------------------------------ Display ------------------------------ */
    const big = h('span', { style: { fontVariantNumeric: 'tabular-nums' } });
    const centis = h('span', { style: { fontVariantNumeric: 'tabular-nums', fontSize: '.46em', color: 'var(--fg-muted)' } });
    const clock = h('div', {
      role: 'timer', 'aria-live': 'off',
      style: {
        fontSize: 'clamp(52px, 15vw, 132px)', fontWeight: '750', letterSpacing: '-.04em',
        lineHeight: '1', display: 'flex', alignItems: 'baseline', justifyContent: 'center', gap: '.02em',
      },
    }, big, centis);

    const statusChip = h('span.chip');
    const lapChip = h('span.chip.accent');
    const avgChip = h('span.chip');

    // Both icons are built once and one of the two is hidden: rewriting the
    // label must not take the icon down with it, and the only HTML sink in the
    // application lives in ui.js.
    const playIcon = h('span', { icon: 'play' });
    const pauseIcon = h('span', { icon: 'pause' });
    const startLabel = h('span');
    const startBtn = h('button.btn.primary', { type: 'button', onclick: () => toggle() }, playIcon, pauseIcon, startLabel);
    const lapBtn = h('button.btn', { type: 'button', icon: 'counter', onclick: () => takeLap() }, t('stopwatch.lap'));
    const resetBtn = h('button.btn.ghost.danger', { type: 'button', icon: 'refresh', onclick: () => doReset() }, t('stopwatch.reset'));

    const tbody = h('div.stack.tight');
    const empty = h('p', { style: { fontSize: '13px', color: 'var(--fg-dim)' }, text: t('stopwatch.noLap') });

    const currentRows = () => lapRows(state.laps, elapsedOf(state, Date.now()), state.laps.length > 0);
    const exportText = () => lapsToText(currentRows(), { lap: t('stopwatch.colLap'), split: t('stopwatch.colSplit'), total: t('stopwatch.colTotal') });

    const copy = copyBtn(exportText, { label: t('stopwatch.copyLaps'), small: true });
    const dl = h('button.btn.sm.ghost', { type: 'button', icon: 'download', onclick: () => {
      if (!state.laps.length) return toast(t('stopwatch.noLap'), 'err');
      download('laps.txt', exportText(), 'text/plain;charset=utf-8');
    } }, t('stopwatch.exportLaps'));

    /* ------------------------------- Actions ------------------------------ */
    const toggle = () => { state = toggleState(state, Date.now()); persist(); render(); };
    const takeLap = () => {
      if (!state.running) return;
      if (state.laps.length >= MAX_LAPS) return toast(t('stopwatch.lapLimit', { n: String(MAX_LAPS) }), 'err');
      const before = state.laps.length;
      state = lapState(state, Date.now());
      if (state.laps.length > before) { persist(); render(); }
    };
    const doReset = () => {
      if (!state.running && !state.accumulated && !state.laps.length) return;
      state = resetState();
      persist(); flush(); render();
      toast(t('stopwatch.resetDone'));
    };

    /* ----------------------------- Keyboard ----------------------------- */
    const typing = (el) => !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
      const k = e.key.toLowerCase();
      if (e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); toggle(); }
      else if (k === 'l') { e.preventDefault(); takeLap(); }
      // Reset only once stopped: a single keystroke must not wipe a
      // measurement under way. The button, itself, always resets.
      else if (k === 'r' && !state.running) { e.preventDefault(); doReset(); }
      else if (e.key === 'Escape' && state.running) { e.preventDefault(); state = pauseState(state, Date.now()); persist(); render(); }
      else if (k === 's' && !state.running) { e.preventDefault(); state = startState(state, Date.now()); persist(); render(); }
    };
    document.addEventListener('keydown', onKey);

    /* ------------------------------ Rendering ---------------------------- */
    const renderLaps = () => {
      const rows = currentRows();
      const stats = lapStats(rows);
      lapChip.textContent = tn('stopwatch.laps', stats.count);
      avgChip.textContent = stats.count ? t('stopwatch.average', { d: formatDuration(stats.average) }) : t('stopwatch.noAverage');

      if (!rows.length) { tbody.replaceChildren(empty); return; }

      const header = h('div.row', { style: { gap: 'var(--sp-3)', fontSize: '12px', color: 'var(--fg-dim)', fontWeight: '650', padding: '0 var(--sp-3)' } },
        h('span', { style: { width: '40px' }, text: t('stopwatch.colLap') }),
        h('span', { style: { flex: '1' }, text: t('stopwatch.colSplit') }),
        h('span', { style: { flex: '1' }, text: t('stopwatch.colTotal') }),
        h('span', { style: { width: '76px' } }),
      );

      // Most recent first: that is the row you look at while the clock runs.
      const lines = [...rows].reverse().map((r) => {
        const isBest = r.n === stats.best, isWorst = r.n === stats.worst;
        const tint = isBest ? 'var(--ok)' : isWorst ? 'var(--danger)' : 'var(--fg)';
        return h('div.row', {
          style: {
            gap: 'var(--sp-3)', padding: 'var(--sp-2) var(--sp-3)', borderRadius: 'var(--r-md)',
            background: r.current ? 'var(--surface-2)' : 'transparent',
            fontVariantNumeric: 'tabular-nums',
          },
        },
          h('span', { style: { width: '40px', color: 'var(--fg-muted)' }, text: String(r.n) }),
          h('span', { style: { flex: '1', fontWeight: '650', color: tint }, text: formatDuration(r.split) }),
          h('span', { style: { flex: '1', color: 'var(--fg-muted)' }, text: formatDuration(r.at) }),
          h('span', { style: { width: '76px', textAlign: 'right' } },
            r.current ? h('span.chip', { text: t('stopwatch.currentLap') })
              : isBest ? h('span.chip.accent', { text: t('stopwatch.best') })
                : isWorst ? h('span.chip', { text: t('stopwatch.worst') }) : null),
        );
      });
      tbody.replaceChildren(header, ...lines);
    };

    const render = () => {
      startLabel.textContent = state.running ? t('stopwatch.pause') : (state.accumulated ? t('stopwatch.resume') : t('stopwatch.start'));
      playIcon.style.display = state.running ? 'none' : '';
      pauseIcon.style.display = state.running ? '' : 'none';
      startBtn.classList.toggle('danger', state.running);
      lapBtn.disabled = !state.running;
      statusChip.textContent = state.running ? t('stopwatch.running') : (state.accumulated || state.laps.length ? t('stopwatch.paused') : t('stopwatch.ready'));
      renderLaps();
      paint();
    };

    // The clock is read at every frame; nothing is accumulated here, so a tab
    // that stopped receiving frames shows the right time as soon as it returns.
    const paint = () => {
      const [head, tail] = splitCentis(formatDuration(elapsedOf(state, Date.now())));
      big.textContent = head;
      centis.textContent = tail;
    };

    let raf = null;
    const loop = () => { paint(); if (state.running) renderCurrent(); raf = requestAnimationFrame(loop); };
    let lastCurrent = -1;
    const renderCurrent = () => {
      // Only the running lap moves: refresh the table at 10 Hz, not at 60.
      const tenth = Math.floor(elapsedOf(state, Date.now()) / 100);
      if (tenth !== lastCurrent && state.laps.length) { lastCurrent = tenth; renderLaps(); }
    };
    raf = requestAnimationFrame(loop);

    root.addEventListener('sak:unmount', () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('keydown', onKey);
      flush();
    });

    const wb = workbench({
      id: 'stopwatch',
      sections: [
        { id: 'laps', label: t('stopwatch.lapsTitle'), icon: 'checklist', body: [
          h('div.row', { style: { justifyContent: 'flex-end' } }, copy, dl),
          tbody,
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.note', { text: t('stopwatch.hint') }) },
      ],
      stage: h('div.wb-play.is-center', { style: { alignItems: 'center', textAlign: 'center', gap: 'var(--sp-4)' } },
        clock,
        h('div.row', { style: { justifyContent: 'center', flexWrap: 'wrap' } }, statusChip, lapChip, avgChip),
        h('div.row', { style: { justifyContent: 'center', flexWrap: 'wrap' } }, startBtn, lapBtn, resetBtn)),
    });
    root.append(wb.el);
    render();
  },
};
