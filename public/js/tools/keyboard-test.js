/* Keyboard test: is that key dead, and what does the browser actually receive
   when it is pressed?

   Two questions, and the whole screen answers one or the other. The drawing
   answers the first: a cap lights up while a key is held, and keeps a discreet
   mark once released, so that sweeping the hundred and five keys leaves a map
   of the ones that never answered. The detail panel answers the second, and it
   puts `event.code` and `event.key` side by side because that difference is
   the reason a shortcut written for QWERTY lands on the wrong key in AZERTY:
   `code` is the position under the finger, `key` is the character the layout
   makes of it.

   Three decisions shape this file.

   Nothing is captured unless it is asked for. The switch is off by default,
   and even on it only swallows the closed list in `js/lib/keyboard-test.js`:
   Tab, Space, the arrows, the function keys. Escape is never taken, and it
   also switches the capture back off, so there is always a way out with the
   keyboard alone. What the page will never receive at all is not hidden
   either: the system and browser combinations are listed by name, with the
   ones that full screen gets back separated from the ones it does not.

   Composition is shown rather than smoothed over. A circumflex on an AZERTY
   board sends a `keydown` with no character, then a composition event: the
   panel says "dead key" and the composition events appear in the log, because
   a user hunting a broken key would otherwise conclude the key is broken.

   And a key that is never released still has to stop counting. Losing the
   focus while a key is held means its `keyup` never arrives, so the live set
   is purged on `blur` and whenever the page is hidden. The count of keys held
   at once, and above all the highest reached, is what tells how many
   simultaneous presses the hardware really transmits.

   Nothing leaves the tab: no network, no recording. The log lives in memory
   and is gone with the tool; only the four settings are kept. */

import { h, field, toast, copy, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { workbench, wbGroup } from '../workbench.js';
import { t } from '../i18n.js';
import {
  DEFAULTS, LAYOUTS, LOCKS, LOG_MAX,
  guessLayout, heldModifiers, keyShape, layoutBlocks, layoutSize,
  logText, normalizeSettings, onControl, pushLog, readKey, recoverable, shouldPrevent, tally,
} from '../lib/keyboard-test.js';

/** How many lines of the log are drawn. The whole log is copied, but drawing
    five hundred nodes on every keystroke would cost more than it shows. */
const LOG_SHOWN = 50;

export default {
  id: 'keyboard-test',
  mount(root) {
    const { s } = store('tool.keyboard-test', { ...DEFAULTS });
    // A stored preference is an input like any other: validated before it
    // decides anything, and written back clean.
    Object.assign(s, normalizeSettings(s));
    if (!s.touched) {
      s.layout = guessLayout({
        platform: globalThis.navigator?.platform,
        language: globalThis.navigator?.language,
      });
      s.touched = true;
    }

    /* -------------------------------- state ------------------------------ */
    const down = new Set();       // codes currently held
    const seen = new Set();       // codes that have answered at least once
    let counts = { live: 0, max: 0 };
    let log = [];
    let last = null;              // the last event read
    let composing = null;         // the text being composed, or null
    let compositions = 0;
    let deadSeen = false;
    let offBoard = new Set();     // codes the current template does not draw
    let started = null;           // timestamp of the first event, for the clock
    let locked = false;           // the keyboard lock is held
    let mounted = true;
    const caps = new Map();       // code -> the drawn cap

    /* --------------------------------- DOM ------------------------------- */
    const board = h('div.kbd-board', { role: 'group', 'aria-label': t('kbd.boardLabel') });

    const liveOut = h('strong.kbd-count', { text: '0' });
    const maxOut = h('strong.kbd-count.max', { text: '0' });
    const seenOut = h('strong.kbd-count', { text: '0' });
    const seenTotal = h('span.kbd-label');

    const codeOut = h('code.kbd-value.big', { text: '-' });
    const keyOut = h('code.kbd-value.big', { text: '-' });
    const keyNote = h('span.kbd-label');
    const keyCodeOut = h('code.kbd-value', { text: '-' });
    const locationOut = h('code.kbd-value', { text: '-' });
    const repeatChip = h('span.chip');
    const modRow = h('div.row.kbd-facts');
    const lockRow = h('div.row.kbd-facts');
    const offChip = h('span.chip.warn', { hidden: true });
    const deadChip = h('span.chip.warn', { hidden: true });

    const compChip = h('span.chip', { text: t('kbd.compNone') });
    const compOut = h('code.kbd-value', { text: '-' });

    const logBox = h('pre.kbd-log', { tabindex: '0', 'aria-label': t('kbd.logLabel') });
    const logCount = h('span.kbd-label');

    const layoutSel = h('select', {
      'aria-label': t('kbd.layout'),
      onchange: (e) => {
        s.layout = LAYOUTS.includes(e.target.value) ? e.target.value : 'ansi';
        s.touched = true;
        drawBoard();
      },
    }, ...LAYOUTS.map((id) => h('option', {
      value: id, selected: s.layout === id, text: t(`kbd.layout.${id}`),
    })));

    const fsBtn = h('button.btn.ghost', {
      type: 'button', icon: 'monitor', onclick: () => toggleFullscreen(),
    }, t('kbd.fullscreen'));

    const lockChip = h('span.chip', { text: t('kbd.klock.off') });

    const resetBtn = h('button.btn', {
      type: 'button', icon: 'refresh', onclick: () => { reset(); toast(t('kbd.resetDone')); },
    }, t('kbd.reset'));

    const copyBtn = h('button.btn.ghost', {
      type: 'button', icon: 'copy',
      onclick: () => (log.length ? copy(logText(log)) : toast(t('kbd.logEmpty'), 'err')),
    }, t('kbd.copyLog'));

    const clearBtn = h('button.btn.ghost', {
      type: 'button', icon: 'trash', onclick: () => { log = []; drawLog(); },
    }, t('kbd.clearLog'));

    /* ------------------------------- the board --------------------------- */
    function drawBoard() {
      caps.clear();
      const blocks = layoutBlocks(s.layout);
      board.replaceChildren(...blocks.map((block) => h(`div.kbd-block.kbd-${block.id}`, {},
        ...block.rows.map((row) => h('div.kbd-row', {}, ...row.map(capNode))))));
      seenTotal.textContent = t('kbd.seenOf', { n: layoutSize(s.layout) });
      // The marks survive the change of template: the same key is the same
      // key, whichever drawing is on screen.
      for (const code of seen) mark(code);
      for (const code of down) mark(code);
      refreshOffBoard();
    }

    function capNode(cap) {
      if (cap.gap) return h('span.kbd-gap', { style: { flexBasis: `calc(var(--kbd-u) * ${cap.w})` } });
      const legend = cap.cap
        ? h('span.kbd-legend', { text: t(`kbd.cap.${cap.cap}`) })
        : h('span.kbd-legend', {}, cap.alt ? h('span.kbd-alt', { text: cap.alt }) : null, h('span', { text: cap.glyph ?? '' }));
      const node = h('span.kbd-cap', {
        dataset: { code: cap.code, state: '' },
        style: { flexBasis: `calc(var(--kbd-u) * ${cap.w})` },
        title: cap.code,
      }, legend, h('span.kbd-produced'));
      caps.set(cap.code, node);
      return node;
    }

    function mark(code) {
      const node = caps.get(code);
      if (!node) return;
      node.dataset.state = down.has(code) ? 'down' : (seen.has(code) ? 'seen' : '');
    }

    /** The character a position actually produced, printed under its legend:
        the fastest way to see that `KeyQ` types an A. */
    function showProduced(snap) {
      const node = snap.code === null ? null : caps.get(snap.code);
      if (!node || !s.showKeys) return;
      const shape = keyShape(snap.key);
      const produced = node.childNodes[node.childNodes.length - 1];
      if (!produced) return;
      produced.textContent = shape === 'char' ? snap.key : (shape === 'dead' ? t('kbd.deadShort') : '');
    }

    function clearProduced() {
      for (const node of caps.values()) {
        const produced = node.childNodes[node.childNodes.length - 1];
        if (produced) produced.textContent = '';
      }
    }

    function refreshOffBoard() {
      const stray = [...offBoard].filter((code) => !caps.has(code));
      offBoard = new Set(stray);
      offChip.hidden = stray.length === 0;
      if (stray.length) offChip.textContent = t('kbd.offBoard', { list: stray.slice(0, 6).join(', ') });
    }

    /* ------------------------------- readouts ---------------------------- */
    function refresh() {
      liveOut.textContent = String(counts.live);
      maxOut.textContent = String(counts.max);
      seenOut.textContent = String(seen.size);

      if (!last) return;
      codeOut.textContent = last.code ?? t('kbd.nothing');
      const shape = keyShape(last.key);
      keyOut.textContent = shape === 'space' ? t('kbd.spaceChar')
        : (shape === 'none' ? t('kbd.nothing') : last.key);
      keyNote.textContent = t(`kbd.shape.${shape}`);
      keyCodeOut.textContent = last.keyCode === null ? t('kbd.nothing') : String(last.keyCode);
      locationOut.textContent = t(`kbd.location.${last.location}`);
      repeatChip.textContent = last.repeat ? t('kbd.repeatYes') : t('kbd.repeatNo');
      repeatChip.className = last.repeat ? 'chip warn' : 'chip';

      const held = heldModifiers(last);
      modRow.replaceChildren(...['Control', 'Shift', 'Alt', 'Meta'].map((name) => h('span.chip', {
        class: held.includes(name) ? 'ok' : '',
        text: t(`kbd.mod.${name.toLowerCase()}`),
      })));

      lockRow.replaceChildren(...LOCKS.map((name) => {
        const state = last[name === 'CapsLock' ? 'caps' : (name === 'NumLock' ? 'num' : 'scroll')];
        return h('span.chip', {
          class: state === true ? 'ok' : (state === null ? 'warn' : ''),
          text: t(`kbd.lock.${name.toLowerCase()}`, {
            state: t(state === null ? 'kbd.lockState.unknown' : (state ? 'kbd.lockState.on' : 'kbd.lockState.off')),
          }),
        });
      }));

      deadChip.hidden = !deadSeen;
      deadChip.textContent = t('kbd.deadSeen');
    }

    function drawLog() {
      const shown = log.slice(-LOG_SHOWN);
      logBox.textContent = shown.length ? logText(shown) : t('kbd.logEmpty');
      logCount.textContent = t('kbd.logCount', { n: log.length, max: LOG_MAX });
    }

    /* -------------------------------- events ----------------------------- */
    function note(entry) {
      if (!s.logging) return;
      if (started === null) started = entry.at;
      log = pushLog(log, { ...entry, elapsed: Math.max(0, entry.at - started) });
      drawLog();
    }

    function onKeyDown(ev) {
      if (!mounted) return;
      const snap = readKey(ev, clock());
      if (!onControl(ev?.target) && shouldPrevent(snap, s.capture)) ev.preventDefault?.();
      // Escape is never swallowed, and it is also the way out of the capture:
      // with Tab taken, it has to stay possible to leave with the keyboard.
      if (snap.code === 'Escape' && s.capture) {
        s.capture = false;
        captureToggle();
        toast(t('kbd.captureOff'));
      }
      last = snap;
      if (snap.code !== null) {
        if (!snap.repeat) down.add(snap.code);
        seen.add(snap.code);
        if (!caps.has(snap.code)) offBoard.add(snap.code);
        mark(snap.code);
        showProduced(snap);
      }
      if (keyShape(snap.key) === 'dead') deadSeen = true;
      counts = tally(counts, down.size);
      note(snap);
      refreshOffBoard();
      refresh();
    }

    function onKeyUp(ev) {
      if (!mounted) return;
      const snap = readKey(ev, clock());
      if (!onControl(ev?.target) && shouldPrevent(snap, s.capture)) ev.preventDefault?.();
      last = snap;
      if (snap.code !== null) {
        down.delete(snap.code);
        seen.add(snap.code);
        mark(snap.code);
      }
      counts = tally(counts, down.size);
      note(snap);
      refresh();
    }

    /** A key held while the focus leaves never sends its `keyup`: the live set
        would stay stuck on it, and the count would lie for the rest of the
        session. Losing the focus therefore releases everything. */
    function purge() {
      if (!down.size) return;
      const held = [...down];
      down.clear();
      for (const code of held) mark(code);
      counts = tally(counts, 0);
      refresh();
    }

    const clock = () => (globalThis.performance?.now ? performance.now() : Date.now());

    function onComposition(ev) {
      if (!mounted) return;
      const at = clock();
      const data = typeof ev?.data === 'string' ? ev.data.slice(0, 64) : '';
      composing = ev?.type === 'compositionend' ? null : data;
      if (ev?.type === 'compositionend') compositions += 1;
      compChip.textContent = t(`kbd.comp.${ev?.type === 'compositionend' ? 'end' : (ev?.type === 'compositionupdate' ? 'update' : 'start')}`, { n: compositions });
      compChip.className = composing === null ? 'chip' : 'chip ok';
      compOut.textContent = data === '' ? t('kbd.nothing') : data;
      if (s.logging) {
        if (started === null) started = at;
        log = pushLog(log, {
          type: String(ev?.type ?? 'composition'), code: null, key: data === '' ? null : data,
          keyCode: null, location: 'standard', repeat: false, elapsed: Math.max(0, at - started),
        });
        drawLog();
      }
    }

    /* ------------------------------- capture ----------------------------- */
    const captureRow = toggleRow(t('kbd.capture'), s, 'capture', () => captureToggle());
    const captureInput = captureRow.childNodes[0];

    function captureToggle() {
      if (captureInput) captureInput.checked = s.capture === true;
    }

    /* ----------------------------- full screen --------------------------- */
    async function toggleFullscreen() {
      const doc = globalThis.document;
      if (doc?.fullscreenElement === root) { doc.exitFullscreen?.(); return; }
      if (!root.requestFullscreen) { toast(t('kbd.errNoFullscreen'), 'err'); return; }
      try { await root.requestFullscreen(); } catch { toast(t('kbd.errNoFullscreen'), 'err'); }
    }

    async function lockKeys() {
      const kb = globalThis.navigator?.keyboard;
      if (!kb?.lock) { lockChip.textContent = t('kbd.klock.none'); lockChip.className = 'chip warn'; return; }
      try {
        await kb.lock();
        locked = true;
        lockChip.textContent = t('kbd.klock.on');
        lockChip.className = 'chip ok';
      } catch {
        lockChip.textContent = t('kbd.klock.refused');
        lockChip.className = 'chip warn';
      }
    }

    function unlockKeys() {
      if (locked) { try { globalThis.navigator?.keyboard?.unlock?.(); } catch { /* already gone */ } }
      locked = false;
      lockChip.textContent = t('kbd.klock.off');
      lockChip.className = 'chip';
    }

    const onFsChange = () => {
      const on = globalThis.document?.fullscreenElement === root;
      root.dataset.fs = on ? '1' : '';
      fsBtn.textContent = on ? t('kbd.fullscreenExit') : t('kbd.fullscreen');
      if (on) lockKeys(); else unlockKeys();
      purge();
    };

    /* -------------------------------- reset ------------------------------ */
    function reset() {
      down.clear();
      seen.clear();
      offBoard = new Set();
      counts = { live: 0, max: 0 };
      log = [];
      last = null;
      started = null;
      deadSeen = false;
      compositions = 0;
      composing = null;
      codeOut.textContent = '-';
      keyOut.textContent = '-';
      keyNote.textContent = '';
      keyCodeOut.textContent = '-';
      locationOut.textContent = '-';
      compChip.textContent = t('kbd.compNone');
      compChip.className = 'chip';
      compOut.textContent = '-';
      clearProduced();
      drawBoard();
      drawLog();
      refresh();
    }

    /* ------------------------------ listening ---------------------------- */
    // The listeners sit on the window: a key has to be reported whatever holds
    // the focus inside the page, and the capture policy decides on its own
    // what may be swallowed. Under Node, where the tests mount this module,
    // `addEventListener` simply does not exist and the tool draws itself
    // without ever hearing a key.
    const win = globalThis.addEventListener ? globalThis : null;
    win?.addEventListener('keydown', onKeyDown);
    win?.addEventListener('keyup', onKeyUp);
    win?.addEventListener('blur', purge);
    win?.addEventListener('compositionstart', onComposition);
    win?.addEventListener('compositionupdate', onComposition);
    win?.addEventListener('compositionend', onComposition);
    globalThis.document?.addEventListener?.('fullscreenchange', onFsChange);
    globalThis.document?.addEventListener?.('visibilitychange', purge);

    root.addEventListener('sak:unmount', () => {
      mounted = false;
      win?.removeEventListener('keydown', onKeyDown);
      win?.removeEventListener('keyup', onKeyUp);
      win?.removeEventListener('blur', purge);
      win?.removeEventListener('compositionstart', onComposition);
      win?.removeEventListener('compositionupdate', onComposition);
      win?.removeEventListener('compositionend', onComposition);
      globalThis.document?.removeEventListener?.('fullscreenchange', onFsChange);
      globalThis.document?.removeEventListener?.('visibilitychange', purge);
      unlockKeys();
      if (globalThis.document?.fullscreenElement === root) globalThis.document.exitFullscreen?.();
    });

    /* -------------------------------- layout ----------------------------- */
    const detail = (label, value, note) => h('div.kbd-cell', {},
      h('span.kbd-label', { text: label }), value, note ?? null);

    const shortcutList = (lock) => h('ul.kbd-shortcuts', {}, ...recoverable(lock).map((sc) => h('li', {},
      h('code.kbd-value', { text: sc.combo }),
      h('span.kbd-label', { text: t(`kbd.scope.${sc.scope}`) }))));

    const wb = workbench({
      id: 'keyboard-test',
      sections: [
        { id: 'event', label: t('kbd.secEvent'), icon: 'keyboard', body: [h('div.wb-group-title', { text: t('kbd.eventTitle') }), 
          h('div.kbd-grid', {},
            detail(t('kbd.code'), codeOut, h('span.kbd-label', { text: t('kbd.codeHint') })),
            detail(t('kbd.key'), keyOut, keyNote),
            detail(t('kbd.keyCode'), keyCodeOut, h('span.kbd-label', { text: t('kbd.keyCodeHint') })),
            detail(t('kbd.location'), locationOut, h('span.kbd-label', { text: t('kbd.locationHint') }))),
          h('div.row.kbd-facts', {}, repeatChip, deadChip),
          modRow,
          lockRow,
          h('p', { text: t('kbd.codeKeyNote') }),
          wbGroup(t('kbd.compTitle'),
            h('div.row.kbd-facts', {}, compChip, compOut),
            h('p', { text: t('kbd.compNote') }))] },
        { id: 'history', label: t('wb.sec.history'), icon: 'clock', body: [h('div.wb-group-title', { text: t('kbd.logTitle') }), 
          h('div.row', {}, copyBtn, clearBtn, logCount),
          logBox,
          h('p', { text: t('kbd.logNote') })] },
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [h('div.wb-group-title', { text: t('kbd.optionsTitle') }), 
          field(t('kbd.layout'), layoutSel),
          h('p', { text: t('kbd.layoutHint') }),
          h('div.stack.tight', {},
            captureRow,
            toggleRow(t('kbd.logging'), s, 'logging'),
            toggleRow(t('kbd.showKeys'), s, 'showKeys', (on) => { if (!on) clearProduced(); })),
          h('p', { text: t('kbd.captureNote') })] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p', { text: t('kbd.intro') }),
          wbGroup(t('kbd.reachTitle'),
            h('p', { text: t('kbd.reachIntro') }),
            h('h4.kbd-sub', { text: t('kbd.reachLock') }),
            shortcutList(true),
            h('h4.kbd-sub', { text: t('kbd.reachNever') }),
            shortcutList(false),
            h('p', { text: t('kbd.reachNote') })),
          h('p', { text: t('kbd.note') })] },
      ],
      actions: [resetBtn, fsBtn],
      stage: h('div.stack.kbd-stage', {},
        h('div.wb-group-title', { text: t('kbd.boardTitle') }),
        board,
        h('div.row.kbd-facts', {},
          h('span.chip.kbd-key-down', { text: t('kbd.legendDown') }),
          h('span.chip.kbd-key-seen', { text: t('kbd.legendSeen') }),
          h('span.chip', { text: t('kbd.legendNever') }),
          offChip),
        h('div.row.kbd-counters', {},
          h('div.stack.tight', {}, liveOut, h('span.kbd-label', { text: t('kbd.live') })),
          h('div.stack.tight', {}, maxOut, h('span.kbd-label', { text: t('kbd.max') })),
          h('div.stack.tight', {}, seenOut, seenTotal)),
        h('p.wb-note', { text: t('kbd.rolloverHint') })),
      stageScroll: 'scroll',
      bar: lockChip,
    });
    root.append(wb.el);

    drawBoard();
    drawLog();
    refresh();
  },
};
