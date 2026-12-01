import { h, field, toast } from '../ui.js';
import { store } from '../store.js';
import { uuidV4 } from './uuid.js';
import { t, num } from '../i18n.js';
import { workbench } from '../workbench.js';

const beep = (() => {
  let ctx = null;
  return (freq = 660) => {
    try {
      ctx ||= new (window.AudioContext || window.webkitAudioContext)();
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = freq; o.type = 'sine';
      g.gain.setValueAtTime(0.0001, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.09);
      o.connect(g); g.connect(ctx.destination);
      o.start(); o.stop(ctx.currentTime + 0.1);
    } catch { /* audio unavailable: the counter still works */ }
  };
})();

export default {
  id: 'tally',
  mount(root) {
    const { s, save } = store('tool.tally', {
      counters: [{ id: uuidV4(), name: t('tally.counter'), value: 0, step: 1, hue: 258 }],
      sound: true, haptics: true,
    });
    const list = h('div.grid2');

    const bump = (c, delta) => {
      c.value = Math.max(-1e9, Math.min(1e9, c.value + delta));
      save();
      if (s.sound) beep(delta > 0 ? 720 : 420);
      if (s.haptics && navigator.vibrate) navigator.vibrate(12);
      render();
    };

    const render = () => {
      list.replaceChildren(...s.counters.map((c) => {
        const name = h('input', { type: 'text', value: c.name, maxlength: '48', style: { border: 'none', background: 'transparent', fontWeight: '650', padding: '0', fontSize: '14px' } });
        name.addEventListener('input', () => { c.name = name.value; save(); });
        const step = h('input', { type: 'number', min: '1', max: '1000', value: String(c.step), style: { width: '86px' } });
        step.addEventListener('input', () => { c.step = Math.max(1, Number(step.value) || 1); save(); });

        return h('section.card', { style: { borderColor: `hsl(${c.hue} 70% 55% / .35)` } },
          h('div.card-body.stack', {},
            h('div.row', {}, name,
              h('button.btn.sm.ghost.icon', { type: 'button', icon: 'palette', title: t('tally.changeHue'), onclick: () => { c.hue = (c.hue + 47) % 360; save(); render(); } }),
              h('button.btn.sm.ghost.icon', { type: 'button', icon: 'trash', title: t('tally.delete'), onclick: () => {
                s.counters = s.counters.filter((x) => x !== c); render();
              } })),
            h('button', {
              type: 'button', title: t('tally.clickToIncrement'),
              onclick: () => bump(c, c.step),
              style: {
                width: '100%', padding: 'var(--sp-5) 0', fontSize: 'clamp(40px, 9vw, 68px)', fontWeight: '750',
                letterSpacing: '-.03em', fontVariantNumeric: 'tabular-nums', cursor: 'pointer',
                color: `hsl(${c.hue} 72% 62%)`, background: `hsl(${c.hue} 72% 55% / .10)`,
                border: `1px solid hsl(${c.hue} 70% 55% / .28)`, borderRadius: 'var(--r-lg)',
              },
            }, String(c.value)),
            h('div.row', {},
              h('button.btn', { type: 'button', icon: 'minus', onclick: () => bump(c, -c.step) }, t('tally.remove')),
              h('button.btn.primary', { type: 'button', icon: 'plus', onclick: () => bump(c, c.step) }, t('tally.add')),
              h('div', { style: { marginLeft: 'auto' } }, field(t('tally.step'), step)),
              h('button.btn.sm.ghost', { type: 'button', icon: 'refresh', onclick: () => { c.value = 0; save(); render(); } }, t('tally.zero')),
            ),
          ));
      }));
      total.textContent = t('tally.total', { n: num(s.counters.reduce((a, c) => a + c.value, 0)) });
    };

    const total = h('span.chip.accent');
    const addCounter = () => {
      s.counters = [...s.counters, { id: uuidV4(), name: t('tally.counterN', { n: s.counters.length + 1 }), value: 0, step: 1, hue: (s.counters.length * 47 + 258) % 360 }];
      render();
    };

    const soundToggle = h('input', { type: 'checkbox', checked: s.sound, onchange: (e) => { s.sound = e.target.checked; } });
    const hapticToggle = h('input', { type: 'checkbox', checked: s.haptics, onchange: (e) => { s.haptics = e.target.checked; } });

    const wb = workbench({
      id: 'tally',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          h('label.switch', {}, soundToggle, h('span.track', {}, h('span.thumb')), t('tally.beep')),
          h('label.switch', {}, hapticToggle, h('span.track', {}, h('span.thumb')), t('tally.vibration')),
          h('button.btn.ghost.danger', { type: 'button', icon: 'refresh', onclick: () => {
            for (const c of s.counters) c.value = 0; save(); render(); toast(t('tally.resetDone'));
          } }, t('tally.resetAll')),
        ] },
      ],
      actions: h('button.btn.primary', { type: 'button', icon: 'plus', onclick: addCounter }, t('tally.newCounter')),
      bar: total,
      stage: list,
      stageScroll: 'scroll',
    });
    root.append(wb.el);
    render();
  },
};
