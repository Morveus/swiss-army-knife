import { h, field, segmented } from '../ui.js';
import { store } from '../store.js';
import { keepAwake, buzz, colorAt, ticker, SOUNDS } from '../lib/table.js';
import { decide, clampDelay, MIN_CONTACTS, MAX_CONTACTS, MODES, DEFAULT_DELAY } from '../lib/touchdraw.js';
import { t, num } from '../i18n.js';
import { workbench } from '../workbench.js';

/* Everyone puts a finger down, one is picked.

   Pointer events, not the historic touch events: `pointerdown` /
   `pointerup` / `pointercancel` give one identified stream per finger, work
   the same for a stylus, and — with `setPointerCapture` — keep a finger that
   slides attached to the surface it started on. The touch events would have
   needed a parallel bookkeeping of `changedTouches` for the same result.

   The countdown is drawn as a ring around each finger. Without it the three
   seconds of waiting read as a crash, and someone lifts their finger. */

const SVG = 'http://www.w3.org/2000/svg';
const RADIUS = 46;
const RING = 60;

export default {
  id: 'touch-draw',
  mount(root) {
    const { s } = store('tool.touch-draw', { mode: 'one', delay: DEFAULT_DELAY });
    if (!MODES.includes(s.mode)) s.mode = 'one';
    s.delay = clampDelay(s.delay);

    keepAwake(root);

    const surface = h('div.bg-surface', { role: 'application', 'aria-label': t('td.surfaceLabel') });
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('class', 'bg-surface-svg');
    svg.setAttribute('aria-hidden', 'true');
    surface.appendChild(svg);

    const hint = h('div.bg-hint', { text: t('td.hint', { n: MIN_CONTACTS }) });
    surface.appendChild(hint);

    const banner = h('div.bg-verdict');

    /* One entry per finger down. The pointer id is the key: it is what the
       browser guarantees stable for the whole life of a contact. */
    const contacts = new Map();
    let deadline = 0;
    let result = null;

    const rect = () => surface.getBoundingClientRect?.() ?? { left: 0, top: 0, width: 0, height: 0 };

    const point = (e) => {
      const box = rect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    };

    const label = (id) => {
      const c = contacts.get(id);
      return c ? t('td.finger', { n: c.seat + 1 }) : '';
    };

    const paint = () => {
      const now = performance.now();
      const nodes = [];
      const ready = contacts.size >= MIN_CONTACTS;
      const left = ready ? Math.max(0, deadline - now) : s.delay;
      const share = ready ? 1 - left / s.delay : 0;

      for (const [id, c] of contacts) {
        const won = result && (result.winner === id || (result.order && result.order.includes(id)));
        if (result && !won) continue;
        const g = document.createElementNS(SVG, 'g');
        const disc = document.createElementNS(SVG, 'circle');
        const grow = result ? (result.winner === id ? 1.7 : 1.2) : 1;
        disc.setAttribute('cx', String(c.x));
        disc.setAttribute('cy', String(c.y));
        disc.setAttribute('r', String(RADIUS * grow));
        disc.setAttribute('fill', colorAt(c.seat));
        disc.setAttribute('fill-opacity', result && result.winner !== id ? '0.55' : '0.9');
        g.appendChild(disc);

        if (!result) {
          /* The progress ring: a circle whose dash pattern is driven by the
             share of the countdown already elapsed. */
          const ring = document.createElementNS(SVG, 'circle');
          const circumference = 2 * Math.PI * RING;
          ring.setAttribute('cx', String(c.x));
          ring.setAttribute('cy', String(c.y));
          ring.setAttribute('r', String(RING));
          ring.setAttribute('fill', 'none');
          ring.setAttribute('stroke', colorAt(c.seat));
          ring.setAttribute('stroke-width', '6');
          ring.setAttribute('stroke-linecap', 'round');
          ring.setAttribute('stroke-dasharray', String(circumference));
          ring.setAttribute('stroke-dashoffset', String(circumference * (1 - share)));
          ring.setAttribute('transform', `rotate(-90 ${c.x} ${c.y})`);
          g.appendChild(ring);
        }

        const text = document.createElementNS(SVG, 'text');
        text.setAttribute('x', String(c.x));
        text.setAttribute('y', String(c.y + 8));
        text.setAttribute('text-anchor', 'middle');
        text.setAttribute('class', 'bg-surface-num');
        text.textContent = result && result.order && result.order.length > 1
          ? String(result.order.indexOf(id) + 1)
          : String(c.seat + 1);
        g.appendChild(text);
        nodes.push(g);
      }
      svg.replaceChildren(...nodes);

      const box = rect();
      svg.setAttribute('viewBox', `0 0 ${Math.max(1, box.width)} ${Math.max(1, box.height)}`);

      hint.hidden = contacts.size > 0 || !!result;

      if (ready && !result && left <= 0) fire();
    };

    const arm = () => {
      result = null;
      banner.replaceChildren();
      deadline = performance.now() + s.delay;
    };

    const fire = () => {
      try {
        result = decide([...contacts.keys()], s.mode);
      } catch (e) {
        banner.replaceChildren(h('div.out.err', { text: e.message }));
        deadline = performance.now() + s.delay;
        return;
      }
      buzz([40, 60, 120]);
      SOUNDS.win();
      if (s.mode === 'teams') {
        banner.replaceChildren(h('div.bg-teams', {}, ...result.teams.map((team, i) => h('div.bg-team', {},
          h('strong', { text: t('td.team', { n: i + 1 }) }),
          h('span', { text: team.map((id) => label(id)).join(' · ') })))));
      } else if (s.mode === 'order') {
        banner.replaceChildren(h('ol.bg-order', {}, ...result.order.map((id) => h('li', { text: label(id) }))));
      } else {
        banner.replaceChildren(h('div.bg-big', { text: label(result.winner), style: { fontSize: 'clamp(32px, 11vw, 96px)' } }));
      }
    };

    surface.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (result) { contacts.clear(); banner.replaceChildren(); result = null; }
      if (contacts.size >= MAX_CONTACTS) return;
      try { surface.setPointerCapture(e.pointerId); } catch { /* capture refused: the draw still works */ }
      const { x, y } = point(e);
      contacts.set(e.pointerId, { x, y, seat: contacts.size });
      buzz(15);
      arm();
    });

    surface.addEventListener('pointermove', (e) => {
      const c = contacts.get(e.pointerId);
      if (!c) return;
      const { x, y } = point(e);
      c.x = x; c.y = y;
    });

    const lift = (e) => {
      if (!contacts.has(e.pointerId)) return;
      contacts.delete(e.pointerId);
      /* Seats are renumbered so the colours stay 1, 2, 3 rather than leaving
         a hole where a finger was lifted. */
      let seat = 0;
      for (const c of contacts.values()) c.seat = seat++;
      if (!result) arm();
    };
    surface.addEventListener('pointerup', lift);
    surface.addEventListener('pointercancel', lift);
    surface.addEventListener('contextmenu', (e) => e.preventDefault());

    const delayInput = h('input', { type: 'range', min: '1000', max: '10000', step: '500', value: String(s.delay) });
    const delayValue = h('span.chip', { text: t('td.seconds', { n: num(s.delay / 1000) }) });
    delayInput.addEventListener('input', () => {
      s.delay = clampDelay(delayInput.value);
      delayValue.textContent = t('td.seconds', { n: num(s.delay / 1000) });
      arm();
    });

    const wb = workbench({
      id: 'touch-draw',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          field(t('td.mode'), segmented(MODES.map((m) => ({ value: m, label: t(`td.mode.${m}`) })), s.mode, (v) => {
            s.mode = v;
            result = null;
            banner.replaceChildren();
          })),
          field(t('td.delay'), h('div.row', {}, delayInput, delayValue)),
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.note', { text: t('td.note', { min: MIN_CONTACTS, max: MAX_CONTACTS }) }) },
      ],
      stage: h('div.wb-play.td-play', {}, h('div.wb-fill.td-fill', {}, surface), banner),
    });
    root.append(wb.el);

    ticker(root, paint);
  },
};
