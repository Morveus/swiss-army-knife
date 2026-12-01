import { h, field, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { keepAwake, buzz, colorAt, ticker, tone, VOICES, SOUNDS } from '../lib/table.js';
import { arbitrate, clampZones, clampCountdown, zoneName, MIN_ZONES, MAX_ZONES, MAX_COUNTDOWN } from '../lib/buzzer.js';
import { t, num } from '../i18n.js';
import { workbench, wbGroup } from '../workbench.js';

/* The screen becomes two to six buzzers.

   The one thing to get right is the arbitration, and it lives in
   `lib/buzzer.js`: the winner is decided on `event.timeStamp`, the instant the
   browser stamped on the pointer event, never on a `Date.now()` read inside
   the handler. Between two fingers on the same screen the gap is a few
   milliseconds, and the event loop is easily worth more than that. */

export default {
  id: 'buzzer',
  mount(root) {
    const { s } = store('tool.buzzer', {
      zones: 4, names: ['', '', '', '', '', ''], order: false, countdown: 0,
    });
    s.zones = clampZones(s.zones);
    s.countdown = clampCountdown(s.countdown);
    if (!Array.isArray(s.names)) s.names = ['', '', '', '', '', ''];

    keepAwake(root);

    const board = h('div.bg-board');
    const verdict = h('div.bg-verdict');
    const countdownBox = h('div.bg-countdown');

    let presses = [];
    let locked = false;
    let armed = true;
    let openAt = 0;

    const names = () => Array.from({ length: s.zones }, (_, i) => zoneName(s.names[i], i));

    const paintCountdown = () => {
      if (!openAt) { countdownBox.replaceChildren(); return; }
      const left = Math.max(0, openAt - performance.now());
      if (left <= 0) {
        openAt = 0;
        armed = true;
        countdownBox.replaceChildren(h('div.bg-big', { text: t('buz.go'), style: { fontSize: 'clamp(28px, 8vw, 64px)' } }));
        SOUNDS.tick();
        paint();
        return;
      }
      countdownBox.replaceChildren(h('div.bg-big', {
        text: String(Math.ceil(left / 1000)),
        style: { fontSize: 'clamp(40px, 12vw, 110px)' },
      }));
    };

    const paint = () => {
      const list = names();
      const result = arbitrate(presses);
      const winner = result.winner;
      const ranks = new Map(result.order.map((o) => [o.zone, o]));

      board.replaceChildren(...list.map((name, i) => {
        const hit = ranks.get(i);
        const dim = locked && winner !== null && winner !== i;
        const zone = h('button.bg-zone', {
          type: 'button',
          class: [dim ? 'dim' : '', winner === i ? 'won' : '', hit ? 'hit' : ''].filter(Boolean).join(' '),
          style: { background: colorAt(i) },
          'aria-label': name,
        },
        h('span.bg-zone-name', { text: name }),
        hit ? h('span.bg-zone-rank', { text: s.order || hit.rank === 1 ? `#${hit.rank}` : '' }) : null,
        hit && hit.delta > 0 ? h('span.bg-zone-delta', { text: t('buz.delta', { n: num(Math.round(hit.delta)) }) }) : null,
        hit && hit.tied ? h('span.bg-zone-delta', { text: t('buz.tied') }) : null);

        /* The timestamp is read off the event, not measured here. `pointerdown`
           carries the moment the browser saw the finger; whatever the tab was
           busy with between then and now does not shift it. */
        zone.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          if (!armed || (locked && !s.order)) return;
          if (presses.some((p) => p.zone === i)) return;
          presses.push({ zone: i, at: Number(e.timeStamp) });
          if (!locked) {
            locked = true;
            buzz([30, 40, 90]);
          }
          tone({ freq: VOICES[i % VOICES.length], ms: 220, type: 'square', gain: 0.2 });
          paint();
        });
        zone.addEventListener('contextmenu', (e) => e.preventDefault());
        return zone;
      }));

      if (!presses.length) {
        verdict.replaceChildren(h('p.note', { text: armed ? t('buz.waiting') : t('buz.wait') }));
        return;
      }
      /* `replaceChildren(null)` would write the word "null": filtered. */
      verdict.replaceChildren(...[
        result.tie
          ? h('div.bg-big', { text: t('buz.deadHeat', { names: result.tied.map((z) => list[z]).join(' · ') }), style: { fontSize: 'clamp(22px, 6vw, 52px)' } })
          : h('div.bg-big', { text: list[winner], style: { fontSize: 'clamp(30px, 10vw, 96px)' } }),
        s.order
          ? h('ol.bg-order', {}, ...result.order.map((o) => h('li', {
            text: `${list[o.zone]}${o.delta > 0 ? ` · ${t('buz.delta', { n: num(Math.round(o.delta)) })}` : ''}`,
          })))
          : null,
      ].filter(Boolean));
    };

    const rearm = () => {
      presses = [];
      locked = false;
      if (s.countdown > 0) {
        armed = false;
        openAt = performance.now() + s.countdown * 1000;
      } else {
        armed = true;
        openAt = 0;
        countdownBox.replaceChildren();
      }
      paint();
    };

    const zoneCount = h('input', { type: 'number', min: String(MIN_ZONES), max: String(MAX_ZONES), value: String(s.zones) });
    zoneCount.addEventListener('input', () => {
      s.zones = clampZones(zoneCount.value);
      rearm();
      paintNames();
    });

    const countdownInput = h('input', { type: 'number', min: '0', max: String(MAX_COUNTDOWN), value: String(s.countdown) });
    countdownInput.addEventListener('input', () => { s.countdown = clampCountdown(countdownInput.value); });

    const nameBox = h('div.grid2');
    const paintNames = () => {
      nameBox.replaceChildren(...Array.from({ length: s.zones }, (_, i) => {
        const input = h('input', { type: 'text', maxlength: '24', value: s.names[i] || '', placeholder: zoneName('', i) });
        input.addEventListener('input', () => {
          const copy = Array.from(s.names);
          copy[i] = input.value;
          s.names = copy;
          paint();
        });
        return field(t('buz.zone', { n: i + 1 }), input);
      }));
    };

    ticker(root, paintCountdown);

    const wb = workbench({
      id: 'buzzer',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          field(t('buz.zones'), zoneCount),
          field(t('buz.countdown'), countdownInput, t('buz.countdownHint')),
          toggleRow(t('buz.fullOrder'), s, 'order', paint),
        ] },
        { id: 'players', label: t('wb.sec.players'), icon: 'smile', body: nameBox },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.note', { text: t('buz.note') }) },
      ],
      actions: h('button.btn.primary.bg-wide', { type: 'button', icon: 'refresh', onclick: rearm }, t('buz.rearm')),
      stage: h('div.wb-play.bz-play', {}, countdownBox, h('div.wb-fill.bz-fill', {}, board), verdict),
    });
    root.append(wb.el);

    paintNames();
    paint();
  },
};
