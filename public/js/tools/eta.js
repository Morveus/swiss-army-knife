/* Calculateur d'heure de fin : « est-ce que j'attends, ou est-ce que je vais
   dormir ? »

   Trois façons de poser la même question, choisies par le sélecteur du haut :
   un débit connu, un avancement observé depuis une heure de départ, ou une
   heure de fin voulue dont on déduit la cadence à tenir. Toute l'arithmétique
   est dans `lib/eta.js` ; il ne reste ici que la mise en mots et l'affichage.

   L'affichage se rafraîchit chaque seconde, parce que « maintenant » bouge :
   en mode avancement, la cadence observée se dilue tant qu'aucun élément
   nouveau n'est déclaré, et l'heure de fin recule d'elle-même. C'est le
   comportement voulu — un traitement qui piétine doit se voir. */

import { h, field, segmented, copy } from '../ui.js';
import { store } from '../store.js';
import { t, tn, num, locale } from '../i18n.js';
import { workbench, wbGroup } from '../workbench.js';
import {
  RATE_UNITS, MIN_SPEED, MAX_SPEED,
  parseQuantity, rateToPerMs, perMsToRate, bestRateUnit, observedRate,
  project, rateForTarget, breakdown, dayOffset, parseLocalDateTime, toLocalDateTime,
} from '../lib/eta.js';

const MODES = ['rate', 'progress', 'target'];

/** Une cadence mise en mots : « 12,4 par minute ». */
function rateLabel(perMs, unit = null) {
  if (!Number.isFinite(perMs) || perMs <= 0) return t('eta.rateNone');
  const u = unit || bestRateUnit(perMs);
  const value = perMsToRate(perMs, u);
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return t('eta.ratePer', { n: value.toLocaleString(locale(), { maximumFractionDigits: digits }), unit: t(`eta.per.${u}`) });
}

/** Une durée mise en mots, deux termes au plus : « 3 h 07 min ». */
function durationLabel(ms) {
  const b = breakdown(ms);
  if (b.total <= 0) return t('eta.instant');
  const parts = [];
  if (b.days) parts.push(tn('eta.unit.day', b.days));
  if (b.hours) parts.push(tn('eta.unit.hour', b.hours));
  if (b.minutes && parts.length < 2) parts.push(tn('eta.unit.minute', b.minutes));
  if (b.seconds && !b.days && !b.hours && parts.length < 2) parts.push(tn('eta.unit.second', b.seconds));
  return parts.slice(0, 2).join(' ') || tn('eta.unit.second', b.total);
}

/** L'heure de fin, et la date seulement quand elle déborde du jour. */
function endLabel(nowMs, endMs) {
  const d = new Date(endMs);
  const clock = d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  const offset = dayOffset(nowMs, endMs);
  if (offset === 0) return { clock, day: t('eta.today') };
  if (offset === 1) return { clock, day: t('eta.tomorrow') };
  return { clock, day: d.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' }) };
}

export default {
  id: 'eta',
  mount(root) {
    const { s } = store('tool.eta', {
      mode: 'rate',
      total: '5000',
      done: '0',
      unitLabel: '',
      rate: '12',
      rateUnit: 'minute',
      startedAt: '',
      targetAt: '',
      speed: 100,
    });

    // Ce qui sort du stockage peut avoir été trafiqué : les valeurs à choix
    // fermé sont ramenées dans leur domaine avant de servir à quoi que ce soit.
    if (!MODES.includes(s.mode)) s.mode = 'rate';
    if (!RATE_UNITS.includes(s.rateUnit)) s.rateUnit = 'minute';
    for (const key of ['total', 'done', 'unitLabel', 'rate', 'startedAt', 'targetAt']) {
      s[key] = typeof s[key] === 'string' ? s[key].slice(0, 40) : '';
    }
    const storedSpeed = Number(s.speed);
    s.speed = Number.isFinite(storedSpeed) ? Math.min(Math.max(storedSpeed, MIN_SPEED * 100), MAX_SPEED * 100) : 100;

    /* ------------------------------ Saisie ------------------------------ */
    const numberInput = (key, placeholder, opts = {}) => {
      const el = h('input', {
        type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off',
        maxlength: '32', placeholder, value: s[key],
      });
      el.style.fontVariantNumeric = 'tabular-nums';
      el.addEventListener('input', () => { s[key] = el.value; render(); });
      if (opts.onEnter) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') opts.onEnter(); });
      return el;
    };

    const totalInput = numberInput('total', '5000');
    const doneInput = numberInput('done', '0');
    const rateInput = numberInput('rate', '12');

    const unitLabelInput = h('input', {
      type: 'text', maxlength: '24', autocomplete: 'off', placeholder: t('eta.unitLabelPlaceholder'), value: s.unitLabel,
    });
    unitLabelInput.addEventListener('input', () => { s.unitLabel = unitLabelInput.value; render(); });

    const rateUnitSelect = h('select', {}, ...RATE_UNITS.map((u) =>
      h('option', { value: u, selected: u === s.rateUnit, text: t(`eta.per.${u}`) })));
    rateUnitSelect.addEventListener('change', () => { s.rateUnit = rateUnitSelect.value; render(); });

    const startInput = h('input', { type: 'datetime-local', value: s.startedAt });
    startInput.addEventListener('input', () => { s.startedAt = startInput.value; render(); });

    const targetInput = h('input', { type: 'datetime-local', value: s.targetAt });
    targetInput.addEventListener('input', () => { s.targetAt = targetInput.value; render(); });

    const setStartNow = () => { startInput.value = toLocalDateTime(Date.now()); s.startedAt = startInput.value; render(); };
    const shiftTarget = (hours) => {
      const base = parseLocalDateTime(s.targetAt) ?? Date.now();
      targetInput.value = toLocalDateTime(base + hours * 3600000);
      s.targetAt = targetInput.value;
      render();
    };

    const speedRange = h('input', {
      type: 'range', min: String(MIN_SPEED * 100), max: String(MAX_SPEED * 100), step: '5', value: String(s.speed),
      style: { flex: '1', minWidth: '160px' },
    });
    speedRange.addEventListener('input', () => { s.speed = Number(speedRange.value); render(); });
    const speedChip = h('span.chip');
    const speedReset = h('button.btn.sm.ghost', { type: 'button', icon: 'refresh', onclick: () => { speedRange.value = '100'; s.speed = 100; render(); } }, t('eta.speedReset'));

    /* ----------------------------- Affichage ----------------------------- */
    const bigTime = h('div', {
      style: {
        fontSize: 'clamp(40px, 11vw, 92px)', fontWeight: '750', letterSpacing: '-.04em',
        lineHeight: '1.02', fontVariantNumeric: 'tabular-nums',
      },
    });
    const dayLine = h('div', { style: { fontSize: '15px', color: 'var(--fg-muted)', fontWeight: '600' } });
    const remainLine = h('div', { style: { fontSize: '17px', color: 'var(--fg)', fontWeight: '600' } });
    const chips = h('div.row');
    const note = h('p', { style: { fontSize: '13px', color: 'var(--fg-dim)', margin: '0' } });

    const barFill = h('div', {
      style: { height: '100%', width: '0%', background: 'var(--accent)', borderRadius: 'var(--r-pill)', transition: 'width 240ms' },
    });
    const bar = h('div', {
      role: 'presentation',
      style: { height: '8px', background: 'var(--surface-3)', borderRadius: 'var(--r-pill)', overflow: 'hidden' },
    }, barFill);

    const copyBtnEl = h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(summary) });
    let summary = '';

    // Chaque bloc est montré ou caché selon le mode. Le sélecteur d'unité sert
    // deux fois — à saisir un débit, et à choisir dans quelle unité l'afficher
    // en mode inverse — donc il vit à part plutôt que dans le bloc « débit ».
    const rateBlock = h('div', { style: { flex: '1', minWidth: '160px' } }, field(t('eta.rate'), rateInput));
    const unitBlock = field(t('eta.rateUnit'), rateUnitSelect);

    const progressBlock = h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end', flex: '1', minWidth: '260px' } },
      h('div', { style: { flex: '1', minWidth: '200px' } }, field(t('eta.startedAt'), startInput, t('eta.startedAtHint'))),
      h('button.btn.sm', { type: 'button', icon: 'clock', onclick: setStartNow }, t('eta.startNow')));

    const targetBlock = h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end', flex: '1', minWidth: '260px' } },
      h('div', { style: { flex: '1', minWidth: '200px' } }, field(t('eta.targetAt'), targetInput, t('eta.targetAtHint'))),
      h('button.btn.sm', { type: 'button', onclick: () => shiftTarget(1) }, t('eta.plusHour')),
      h('button.btn.sm', { type: 'button', onclick: () => shiftTarget(-1) }, t('eta.minusHour')));

    const inputRow = h('div.stack', {}, rateBlock, progressBlock, targetBlock, unitBlock);

    // Un groupe du menu à lui seul : caché en mode « objectif », il emporte son filet.
    const speedBlock = h('div.wb-group', {},
      h('span', { text: t('eta.speed'), style: { fontSize: '12.5px', color: 'var(--fg-muted)', fontWeight: '600' } }),
      h('div.row', { style: { gap: 'var(--sp-2)' } }, speedRange, speedChip),
      h('div.row', {}, speedReset));

    const modeSeg = segmented(MODES.map((m) => ({ value: m, label: t(`eta.mode.${m}`) })), s.mode, (m) => { s.mode = m; render(); });

    /* ------------------------------ Rendu ------------------------------ */
    const things = (n) => {
      const label = s.unitLabel.trim();
      return label ? `${num(n)} ${label}` : tn('eta.items', n);
    };

    const render = () => {
      const now = Date.now();
      const mode = MODES.includes(s.mode) ? s.mode : 'rate';

      // En mode inverse, l'heure de départ reste offerte : c'est elle qui donne
      // la cadence déjà tenue, donc la comparaison avec celle qu'il faudrait.
      progressBlock.style.display = mode === 'rate' ? 'none' : '';
      rateBlock.style.display = mode === 'rate' ? '' : 'none';
      targetBlock.style.display = mode === 'target' ? '' : 'none';
      unitBlock.style.display = mode === 'progress' ? 'none' : '';
      speedBlock.style.display = mode === 'target' ? 'none' : '';

      const total = parseQuantity(s.total);
      const done = parseQuantity(s.done) ?? 0;
      chips.replaceChildren();
      note.textContent = '';

      if (total === null || total <= 0) {
        bigTime.textContent = '-';
        dayLine.textContent = '';
        remainLine.textContent = t('eta.needTotal');
        barFill.style.width = '0%';
        summary = '';
        return;
      }

      const percent = Math.min(100, (done / total) * 100);
      barFill.style.width = `${percent.toFixed(2)}%`;
      chips.appendChild(h('span.chip', { text: t('eta.progress', { pct: percent.toLocaleString(locale(), { maximumFractionDigits: 1 }), done: things(Math.min(done, total)), total: things(total) }) }));

      if (mode === 'target') return renderTarget(now, total, done);
      return renderForward(now, mode, total, done);
    };

    const renderForward = (now, mode, total, done) => {
      let basePerMs = 0;
      let observed = null;

      if (mode === 'rate') {
        basePerMs = rateToPerMs(parseQuantity(s.rate) ?? 0, s.rateUnit);
      } else {
        const startedAt = parseLocalDateTime(s.startedAt);
        if (startedAt === null) {
          bigTime.textContent = '-';
          dayLine.textContent = '';
          remainLine.textContent = t('eta.needStart');
          summary = '';
          return;
        }
        observed = observedRate({ done, startedAt, now });
        basePerMs = observed ?? 0;
        const elapsed = now - startedAt;
        chips.appendChild(h('span.chip', {
          text: elapsed > 0 ? t('eta.elapsed', { d: durationLabel(elapsed) }) : t('eta.startInFuture'),
        }));
      }

      const speed = s.speed / 100;
      speedChip.textContent = `×${speed.toLocaleString(locale(), { maximumFractionDigits: 2 })}`;
      const p = project({ total, done, ratePerMs: basePerMs, now, speed });

      // Une cadence n'a plus rien à dire une fois le lot terminé.
      if (p.status !== 'finished') {
        chips.appendChild(h('span.chip.accent', { text: rateLabel(p.ratePerMs || basePerMs * speed, mode === 'rate' ? s.rateUnit : null) }));
        if (mode === 'progress' && observed) {
          chips.appendChild(h('span.chip', { text: t('eta.observed', { rate: rateLabel(observed) }) }));
        }
      }

      if (p.status === 'finished') {
        bigTime.textContent = t('eta.doneNow');
        dayLine.textContent = '';
        remainLine.textContent = done > total ? t('eta.overshot', { n: things(done - total) }) : t('eta.nothingLeft');
        summary = remainLine.textContent;
        return;
      }
      if (p.status === 'stalled' || p.status === 'invalid') {
        bigTime.textContent = '∞';
        dayLine.textContent = '';
        remainLine.textContent = mode === 'rate' ? t('eta.needRate') : t('eta.noProgressYet');
        summary = '';
        return;
      }
      if (p.status === 'beyond') {
        bigTime.textContent = '∞';
        dayLine.textContent = '';
        remainLine.textContent = t('eta.beyond');
        summary = '';
        return;
      }

      const end = endLabel(now, p.endAt);
      bigTime.textContent = end.clock;
      dayLine.textContent = end.day;
      remainLine.textContent = t('eta.remaining', { d: durationLabel(p.remainingMs), n: things(p.remaining) });

      // L'effet d'un changement de rythme se lit en écart, pas en heure : c'est
      // « une heure de plus », pas « 23:41 », qui fait décider.
      if (Math.abs(speed - 1) > 0.001) {
        const ref = project({ total, done, ratePerMs: basePerMs, now, speed: 1 });
        if (ref.status === 'ok') {
          const delta = p.remainingMs - ref.remainingMs;
          note.textContent = delta === 0 ? '' : t(delta < 0 ? 'eta.sooner' : 'eta.later', { d: durationLabel(Math.abs(delta)) });
        }
      }

      summary = t('eta.summary', { time: end.clock, day: end.day, d: durationLabel(p.remainingMs) });
    };

    const renderTarget = (now, total, done) => {
      const targetAt = parseLocalDateTime(s.targetAt);
      if (targetAt === null) {
        bigTime.textContent = '-';
        dayLine.textContent = '';
        remainLine.textContent = t('eta.needTarget');
        summary = '';
        return;
      }
      const r = rateForTarget({ total, done, now, targetAt });
      if (r.status === 'finished') {
        bigTime.textContent = t('eta.doneNow');
        dayLine.textContent = '';
        remainLine.textContent = t('eta.nothingLeft');
        summary = '';
        return;
      }
      if (r.status === 'past') {
        bigTime.textContent = '-';
        dayLine.textContent = '';
        remainLine.textContent = t('eta.targetPast');
        summary = '';
        return;
      }
      if (r.status !== 'ok') {
        bigTime.textContent = '-';
        dayLine.textContent = '';
        remainLine.textContent = t('eta.needTarget');
        summary = '';
        return;
      }

      const unit = RATE_UNITS.includes(s.rateUnit) ? s.rateUnit : bestRateUnit(r.ratePerMs);
      const value = perMsToRate(r.ratePerMs, unit);
      bigTime.textContent = value.toLocaleString(locale(), { maximumFractionDigits: value >= 100 ? 0 : 2 });
      dayLine.textContent = t('eta.per.' + unit);
      remainLine.textContent = t('eta.targetWindow', { d: durationLabel(r.windowMs), n: things(r.remaining) });
      // Pas de pastille de cadence ici : le grand nombre la dit déjà.

      // Ce qu'on tient déjà, quand il y a de quoi le savoir : c'est la
      // comparaison des deux cadences qui dit si l'objectif est atteignable.
      const startedAt = parseLocalDateTime(s.startedAt);
      const observed = startedAt === null ? null : observedRate({ done, startedAt, now });
      if (observed) {
        const ratio = r.ratePerMs / observed;
        chips.appendChild(h(ratio > 1.001 ? 'span.chip.warn' : 'span.chip.ok', {
          text: t(ratio > 1.001 ? 'eta.needFaster' : 'eta.onTrack', { x: ratio.toLocaleString(locale(), { maximumFractionDigits: 2 }) }),
        }));
      }

      summary = t('eta.targetSummary', { rate: rateLabel(r.ratePerMs, unit), d: durationLabel(r.windowMs) });
    };

    /* ------------------------------ Montage ------------------------------ */
    const wb = workbench({
      id: 'eta',
      railWidth: 330,
      sections: [
        {
          id: 'input', label: t('wb.sec.input'), icon: 'timer',
          body: [
            modeSeg,
            wbGroup(null,
              field(t('eta.total'), totalInput),
              field(t('eta.done'), doneInput),
              field(t('eta.unitLabel'), unitLabelInput)),
            wbGroup(null, inputRow),
            speedBlock,
          ],
        },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p', { text: t('eta.hint') }) },
      ],
      stage: h('div.stack', {},
        h('div.row', { style: { justifyContent: 'space-between', alignItems: 'flex-start' } },
          h('div.stack.tight', { style: { gap: '2px' } }, bigTime, dayLine),
          copyBtnEl),
        remainLine, bar, chips, note),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    // Le rendu est refait chaque seconde : « maintenant » avance, donc l'heure
    // de fin et la cadence observée aussi.
    const timer = setInterval(render, 1000);
    root.addEventListener('sak:unmount', () => clearInterval(timer));

    if (!s.startedAt) setStartNow();
    render();
  },
};

export { rateLabel, durationLabel, endLabel };
