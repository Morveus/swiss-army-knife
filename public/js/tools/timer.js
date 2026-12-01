import { h, field, toast, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { uuidV4 } from './uuid.js';
import { t, tn } from '../i18n.js';
import { workbench } from '../workbench.js';

const mmss = (s) => `${Math.floor(Math.abs(s) / 60)}:${String(Math.floor(Math.abs(s) % 60)).padStart(2, '0')}`;

/** Tiny beep generator, created on the first user gesture. */
function audio() {
  let ctx = null;
  return {
    beep(freq, ms, gain = 0.16) {
      try {
        ctx ||= new (window.AudioContext || window.webkitAudioContext)();
        if (ctx.state === 'suspended') ctx.resume();
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sine'; o.frequency.value = freq;
        const t = ctx.currentTime;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
        o.connect(g); g.connect(ctx.destination);
        o.start(t); o.stop(t + ms / 1000 + 0.02);
      } catch { /* no audio available */ }
    },
  };
}

export default {
  id: 'timer',
  mount(root) {
    const { s, save } = store('tool.timer', {
      steps: [
        { id: uuidV4(), name: t('timer.prep'), seconds: 10 },
        { id: uuidV4(), name: t('timer.effort'), seconds: 30 },
        { id: uuidV4(), name: t('timer.rest'), seconds: 60 },
      ],
      sound: true, wakeLock: true, loop: false,
    });
    const snd = audio();
    const list = h('div.stack.tight');
    const summary = h('div.row');

    const render = () => {
      list.replaceChildren(...s.steps.map((step, i) => {
        const name = h('input', { type: 'text', value: step.name, maxlength: '60' });
        name.addEventListener('input', () => { step.name = name.value; save(); });
        const min = h('input', { type: 'number', min: '0', max: '999', value: String(Math.floor(step.seconds / 60)), style: { width: '84px' } });
        const sec = h('input', { type: 'number', min: '0', max: '59', value: String(step.seconds % 60), style: { width: '84px' } });
        const upd = () => {
          step.seconds = Math.max(1, Math.min(99 * 3600, (Number(min.value) || 0) * 60 + (Number(sec.value) || 0)));
          save(); refreshSummary();
        };
        min.addEventListener('input', upd); sec.addEventListener('input', upd);

        const move = (delta) => {
          const j = i + delta;
          if (j < 0 || j >= s.steps.length) return;
          const arr = [...s.steps];
          [arr[i], arr[j]] = [arr[j], arr[i]];
          s.steps = arr; render();
        };

        return h('section.card', {}, h('div.card-body', {}, h('div.row', { style: { gap: 'var(--sp-3)' } },
          h('span.chip', { text: String(i + 1) }),
          h('div', { style: { flex: '1', minWidth: '180px' } }, field(t('timer.name'), name)),
          field(t('timer.minutes'), min), field(t('timer.seconds'), sec),
          h('div.row', { style: { marginLeft: 'auto' } },
            h('button.btn.sm.ghost.icon', { type: 'button', icon: 'chevron', title: t('timer.up'), style: { transform: 'rotate(-90deg)' }, onclick: () => move(-1) }),
            h('button.btn.sm.ghost.icon', { type: 'button', icon: 'chevron', title: t('timer.down'), style: { transform: 'rotate(90deg)' }, onclick: () => move(1) }),
            h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('timer.duplicate'), onclick: () => { s.steps = [...s.steps, { ...step, id: uuidV4() }]; render(); } }),
            h('button.btn.sm.ghost.icon', { type: 'button', icon: 'trash', title: t('timer.delete'), onclick: () => { s.steps = s.steps.filter((x) => x !== step); render(); } }),
          ),
        )));
      }));
      refreshSummary();
    };

    const refreshSummary = () => {
      const total = s.steps.reduce((a, x) => a + x.seconds, 0);
      summary.replaceChildren(
        h('span.chip.accent', { text: tn('timer.steps', s.steps.length) }),
        h('span.chip', { text: t('timer.totalDuration', { d: mmss(total) }) }),
      );
    };

    /* ------------------------------ Player ------------------------------ */
    const play = () => {
      if (!s.steps.length) return toast(t('timer.needStep'), 'err');
      let index = 0, remaining = s.steps[0].seconds, paused = false, lock = null, raf = null;
      let deadline = performance.now() + remaining * 1000;
      const lastBeep = { at: -1 };

      const label = h('div', { style: { fontSize: 'clamp(18px, 4vw, 26px)', fontWeight: '650', color: 'var(--fg-muted)' } });
      const time = h('div', { style: { fontSize: 'clamp(64px, 20vw, 168px)', fontWeight: '750', letterSpacing: '-.04em', fontVariantNumeric: 'tabular-nums', lineHeight: '1' } });
      const next = h('div', { style: { fontSize: '14px', color: 'var(--fg-dim)' } });
      const NS = 'http://www.w3.org/2000/svg';
      const ring = document.createElementNS(NS, 'circle');
      const track = document.createElementNS(NS, 'circle');
      for (const [c, stroke, w] of [[track, 'var(--surface-3)', 8], [ring, 'var(--accent)', 8]]) {
        c.setAttribute('cx', '130'); c.setAttribute('cy', '130'); c.setAttribute('r', '118');
        c.setAttribute('fill', 'none'); c.setAttribute('stroke', stroke); c.setAttribute('stroke-width', String(w)); c.setAttribute('stroke-linecap', 'round');
      }
      const C = 2 * Math.PI * 118;
      ring.setAttribute('stroke-dasharray', String(C));
      ring.setAttribute('transform', 'rotate(-90 130 130)');
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', '0 0 260 260');
      svg.style.width = 'min(76vw, 340px)'; svg.style.height = 'auto';
      svg.append(track, ring);

      const overlay = h('div.overlay', { style: { placeItems: 'center', paddingTop: '0' } });
      const stop = () => {
        cancelAnimationFrame(raf);
        lock?.release?.().catch(() => {});
        overlay.remove();
        document.removeEventListener('keydown', onKey);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') stop();
        if (e.key === ' ') { e.preventDefault(); togglePause(); }
      };
      const togglePause = () => {
        paused = !paused;
        if (!paused) deadline = performance.now() + remaining * 1000;
        pauseBtn.replaceChildren(document.createTextNode(paused ? t('timer.resume') : t('timer.pause')));
      };
      const advance = () => {
        index++;
        if (index >= s.steps.length) {
          if (s.loop) index = 0;
          else { if (s.sound) snd.beep(392, 700, 0.2); stop(); toast(t('timer.finished')); return false; }
        }
        remaining = s.steps[index].seconds;
        deadline = performance.now() + remaining * 1000;
        lastBeep.at = -1;
        return true;
      };

      const pauseBtn = h('button.btn', { type: 'button', onclick: togglePause }, t('timer.pause'));
      const panel = h('div.stack', { style: { alignItems: 'center', gap: 'var(--sp-4)', padding: 'var(--sp-5)', textAlign: 'center' } },
        label, h('div', { style: { position: 'relative', display: 'grid', placeItems: 'center' } }, svg,
          h('div', { style: { position: 'absolute', display: 'grid', placeItems: 'center' } }, time)),
        next,
        h('div.row', { style: { justifyContent: 'center' } },
          pauseBtn,
          h('button.btn', { type: 'button', icon: 'forward', onclick: () => { if (s.sound) snd.beep(880, 90); if (advance()) tick(); } }, t('timer.next')),
          h('button.btn.danger', { type: 'button', icon: 'stop', onclick: stop }, t('timer.stop')),
        ));
      overlay.appendChild(panel);
      overlay.addEventListener('click', (e) => { if (e.target === overlay) togglePause(); });
      document.body.appendChild(overlay);
      document.addEventListener('keydown', onKey);

      if (s.wakeLock && navigator.wakeLock) {
        navigator.wakeLock.request('screen').then((l) => { lock = l; }).catch(() => { /* refused: no consequence */ });
      }

      const tick = () => {
        const step = s.steps[index];
        if (!paused) remaining = Math.max(0, (deadline - performance.now()) / 1000);
        label.textContent = step.name || t('timer.stepN', { n: index + 1 });
        time.textContent = mmss(Math.ceil(remaining));
        next.textContent = index + 1 < s.steps.length
          ? t('timer.nextIs', { name: s.steps[index + 1].name, time: mmss(s.steps[index + 1].seconds) })
          : (s.loop ? t('timer.nextIs', { name: s.steps[0].name, time: mmss(s.steps[0].seconds) }) : t('timer.lastStep'));
        ring.setAttribute('stroke-dashoffset', String(C * (1 - remaining / step.seconds)));

        const whole = Math.ceil(remaining);
        if (s.sound && whole !== lastBeep.at && whole <= 3 && whole >= 1 && !paused) { lastBeep.at = whole; snd.beep(880, 90); }
        if (remaining <= 0 && !paused) {
          if (s.sound) snd.beep(523, 420, 0.18);
          if (!advance()) return;
        }
        raf = requestAnimationFrame(tick);
      };
      snd.beep(660, 80);
      tick();
    };

    /* The sequence plays full screen (the overlay above); the workbench holds
       the step editor, with the options on the left. */
    const wb = workbench({
      id: 'timer',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          toggleRow(t('timer.beeps'), s, 'sound'),
          toggleRow(t('timer.keepAwake'), s, 'wakeLock'),
          toggleRow(t('timer.loop'), s, 'loop'),
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.note', { text: t('timer.hint') }) },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'play', onclick: play }, t('timer.start')),
        h('button.btn', { type: 'button', icon: 'plus', onclick: () => { s.steps = [...s.steps, { id: uuidV4(), name: t('timer.stepN', { n: s.steps.length + 1 }), seconds: 30 }]; render(); } }, t('timer.addStep')),
      ],
      bar: summary,
      stage: list,
      stageScroll: 'scroll',
    });
    root.append(wb.el);
    render();
  },
};
