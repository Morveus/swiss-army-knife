/* Testeur de manette : est-elle vue, répond-elle, et surtout dérive-t-elle ?

   Toute l'arithmétique vit dans `js/lib/gamepad.js`. Ce module n'est que ce
   qu'aucun test ne peut couvrir : sonder la Gamepad API à chaque image,
   dessiner, et tout éteindre en partant.

   Trois décisions dictent l'interface :

   - **Une liste vide n'est pas une panne.** La Gamepad API ne révèle une
     manette qu'après une interaction avec elle : branchée mais jamais touchée,
     elle n'existe pas pour la page. L'écran demande donc « appuie sur un
     bouton » au lieu d'afficher un vide qui ressemble à un diagnostic.
   - **Il n'y a pas d'événement de mouvement.** Rien ne prévient qu'un stick a
     bougé : on interroge `navigator.getGamepads()` dans la boucle
     `requestAnimationFrame`, et on l'arrête sur `sak:unmount`, sinon la boucle
     survit à l'outil.
   - **Hors mapping standard, la silhouette ment.** L'ordre des axes et des
     boutons est alors arbitraire. La silhouette disparaît au profit d'une
     grille d'index bruts, et les axes numérotés sont affichés dans tous les
     cas, avec le décodage d'une croix directionnelle quand il y en a une. */

import { h, field, toast } from '../ui.js';
import { store } from '../store.js';
import { workbench, wbGroup } from '../workbench.js';
import { t, num } from '../i18n.js';
import {
  DURATIONS, REST_MS, STANDARD_AXES, STICKS, SWEEP_TURNS, TRIGGERS,
  buttonName, buttonSpot, createRange, createSeen, createStickState,
  createTrigger, driftLevel, effectParams, feedRange, feedSeen, feedStick,
  feedTrigger, hatDirection, isStandard, neverPressed, normalizeSettings,
  padKey, percent, pickEffect, pressedCount, radius, rangeReport, readPads,
  resetStick, resetTrigger, restProgress, round, sweepCoverage, sweepDone,
  sweepProgress, sweepTurns,
} from '../lib/gamepad.js';

/** Côté d'un canvas de stick, en pixels CSS. */
const STICK_SIZE = 200;

export default {
  id: 'gamepad-test',
  mount(root) {
    const { s } = store('tool.gamepad-test', {});
    Object.assign(s, normalizeSettings(s));

    const scope = globalThis;
    const supported = typeof scope.navigator?.getGamepads === 'function';

    let mounted = true;
    let raf = 0;
    let selected = null;          // la clé de la manette affichée
    let lastKeys = '';            // pour ne reconstruire les onglets qu'au besoin
    let lastLayoutKey = '';       // pour ne reconstruire la silhouette qu'au besoin
    let rumbleTimer = 0;

    /** Un état de mesure par manette, gardé tant que la manette reste branchée. */
    const states = new Map();

    function stateFor(pad) {
      const key = padKey(pad);
      let state = states.get(key);
      if (!state) {
        state = {
          sticks: STICKS.map(() => createStickState()),
          range: createRange(pad.axes.length),
          seen: createSeen(pad.buttons.length),
          triggers: TRIGGERS.map(() => createTrigger()),
        };
        states.set(key, state);
      }
      return state;
    }

    /* -------------------------------- DOM ------------------------------- */
    const status = h('div.row');
    const say = (text, kind = '') => status.replaceChildren(h('span.chip', { class: kind, text }));

    const waiting = h('div.gp-waiting', { role: 'status' },
      h('strong', { text: t('gp.waitTitle') }),
      h('p', { text: t('gp.waitBody') }));

    const unsupported = h('div.sens-blocker', { role: 'alert', hidden: supported },
      h('strong', { text: t('gp.noApiTitle') }),
      h('p', { text: t('gp.noApiBody') }));

    const tabs = h('div.gp-tabs', { role: 'tablist' });

    /* --- identité --- */
    const idOut = h('code.gp-id', { text: '-' });
    const mappingOut = h('span.chip', { text: '-' });
    const portOut = h('strong', { text: '-' });
    const axesOut = h('strong', { text: '-' });
    const buttonsOut = h('strong', { text: '-' });
    const stampOut = h('strong', { text: '-' });

    /* --- sticks --- */
    const stickViews = STICKS.map((stick, i) => {
      const canvas = h('canvas.gp-stick', {
        width: STICK_SIZE, height: STICK_SIZE,
        role: 'img', 'aria-label': t(`gp.stickAlt.${stick.key}`),
      });
      const xy = h('span.gp-xy', { text: '-' });
      const rOut = h('span.gp-xy', { text: '-' });
      const clickChip = h('span.chip', { text: t('gp.clickIdle') });
      const driftValue = h('strong.gp-drift', { text: '-' });
      const driftChip = h('span.chip', { text: t('gp.driftWaiting') });
      const driftBar = h('div.gp-bar', {}, h('div.gp-bar-fill'));
      const sweepChip = h('span.chip', { text: '-' });
      const sweepBar = h('div.gp-bar', {}, h('div.gp-bar-fill'));
      const axisRows = h('div.stack.tight');
      const resetBtn = h('button.btn.sm', {
        type: 'button', icon: 'refresh', onclick: () => resetStickState(i),
      }, t('gp.reset'));
      return {
        stick, canvas, xy, rOut, clickChip, driftValue, driftChip, driftBar,
        sweepChip, sweepBar, axisRows, resetBtn,
        node: h('div.gp-stick-card', {},
          h('h4.sens-sub', { text: t(`gp.stick.${stick.key}`) }),
          canvas,
          h('div.gp-line', {}, h('span', { text: t('gp.position') }), xy),
          h('div.gp-line', {}, h('span', { text: t('gp.radius') }), rOut),
          h('div.row', {}, clickChip),
          h('h4.sens-sub', { text: t('gp.deadzoneTitle') }),
          h('div.gp-line', {}, driftValue, driftChip),
          driftBar,
          h('h4.sens-sub', { text: t('gp.travelTitle') }),
          h('div.row', {}, sweepChip),
          sweepBar,
          axisRows,
          h('div.row', {}, resetBtn)),
      };
    });

    /* --- gâchettes --- */
    const triggerViews = TRIGGERS.map((trigger) => {
      const bar = h('div.gp-bar.gp-bar-lg', {}, h('div.gp-bar-fill'));
      const value = h('strong.gp-xy', { text: '-' });
      const restOut = h('span.chip', { text: '-' });
      const thresholdOut = h('span.chip', { text: '-' });
      return {
        trigger, bar, value, restOut, thresholdOut,
        node: h('div.stack.tight', {},
          h('div.gp-line', {},
            h('span', { text: t(`gp.trigger.${trigger.key}`, { i: num(trigger.button) }) }), value),
          bar,
          h('div.row', {}, restOut, thresholdOut)),
      };
    });
    const triggerNote = h('p.sens-note', { text: t('gp.triggerNote') });

    /* --- boutons --- */
    const silhouette = h('div.gp-pad', { role: 'img', 'aria-label': t('gp.padAlt') });
    const buttonGrid = h('div.gp-grid');
    const buttonSummary = h('div.row');
    const buttonNodes = [];

    /* --- axes bruts --- */
    const rawAxes = h('div.stack.tight');

    /* --- vibration --- */
    const strongRange = h('input', {
      type: 'range', min: '0', max: '1', step: '0.05', value: String(s.strong),
    });
    const weakRange = h('input', {
      type: 'range', min: '0', max: '1', step: '0.05', value: String(s.weak),
    });
    const strongOut = h('span.chip', { text: `${num(Math.round(s.strong * 100))} %` });
    const weakOut = h('span.chip', { text: `${num(Math.round(s.weak * 100))} %` });
    const durationSel = h('select.sel', {},
      ...DURATIONS.map((ms) => h('option', { value: String(ms), selected: ms === s.duration },
        t('gp.durationOption', { n: num(ms) }))));
    const rumbleBtn = h('button.btn.primary', { type: 'button', icon: 'play', onclick: () => rumble() },
      t('gp.rumbleTest'));
    const rumbleStop = h('button.btn', { type: 'button', icon: 'stop', onclick: () => stopRumble(true) },
      t('gp.rumbleStop'));
    const rumbleState = h('span.chip', { text: '-' });

    /* --------------------------- interactions --------------------------- */
    /* La remise à zéro d'un stick ne touche que ses deux axes : l'autre stick a
       peut-être une mesure en cours, et la jeter serait une perte silencieuse. */
    function resetStickState(i) {
      const pad = current();
      if (!pad) return;
      const state = stateFor(pad);
      resetStick(state.sticks[i]);
      for (const axis of [STICKS[i].x, STICKS[i].y]) {
        if (state.range.min[axis] !== undefined) { state.range.min[axis] = 0; state.range.max[axis] = 0; }
      }
      toast(t('gp.resetDone'));
    }

    strongRange.addEventListener('input', () => {
      s.strong = normalizeSettings({ ...s, strong: Number(strongRange.value) }).strong;
      strongOut.textContent = `${num(Math.round(s.strong * 100))} %`;
    });
    weakRange.addEventListener('input', () => {
      s.weak = normalizeSettings({ ...s, weak: Number(weakRange.value) }).weak;
      weakOut.textContent = `${num(Math.round(s.weak * 100))} %`;
    });
    durationSel.addEventListener('change', () => {
      s.duration = normalizeSettings({ ...s, duration: Number(durationSel.value) }).duration;
      durationSel.value = String(s.duration);
    });

    /** L'objet `Gamepad` vivant du port affiché, jamais gardé d'une image à l'autre. */
    function liveGamepad() {
      if (!supported) return null;
      const pad = current();
      if (!pad) return null;
      for (const raw of scope.navigator.getGamepads() || []) {
        if (raw && raw.connected !== false && raw.index === pad.index) return raw;
      }
      return null;
    }

    function rumble() {
      const raw = liveGamepad();
      const actuator = raw?.vibrationActuator;
      if (!actuator || typeof actuator.playEffect !== 'function') {
        toast(t('gp.rumbleMissing'), 'err');
        return;
      }
      const params = effectParams(s.strong, s.weak, s.duration);
      const effect = pickEffect(current()?.vibration);
      let promise = null;
      try { promise = actuator.playEffect(effect, params); } catch { promise = null; }
      if (!promise) { setRumbleState('gp.rumbleRefused', 'err'); return; }
      setRumbleState('gp.rumblePlaying', 'accent');
      if (rumbleTimer) clearTimeout(rumbleTimer);
      rumbleTimer = setTimeout(() => {
        rumbleTimer = 0;
        if (mounted) setRumbleState('gp.rumbleIdle');
      }, params.duration + 60);
      Promise.resolve(promise).catch(() => {
        if (mounted) setRumbleState('gp.rumbleRefused', 'err');
      });
    }

    function stopRumble(announce) {
      if (rumbleTimer) { clearTimeout(rumbleTimer); rumbleTimer = 0; }
      const actuator = liveGamepad()?.vibrationActuator;
      try { actuator?.reset?.(); } catch { /* déjà à l'arrêt */ }
      try { actuator?.playEffect?.('dual-rumble', effectParams(0, 0, 50)); } catch { /* idem */ }
      if (announce && mounted) setRumbleState('gp.rumbleIdle');
    }

    function setRumbleState(key, kind = '') {
      rumbleState.textContent = t(key);
      rumbleState.className = `chip ${kind}`;
    }

    /* ------------------------------ la boucle ---------------------------- */
    let pads = [];

    function current() {
      if (!pads.length) return null;
      return pads.find((p) => padKey(p) === selected) || pads[0];
    }

    function poll() {
      if (!mounted) return;
      pads = supported ? readPads(scope.navigator.getGamepads()) : [];
      const keys = pads.map(padKey).join('|');
      if (keys !== lastKeys) {
        lastKeys = keys;
        for (const key of [...states.keys()]) if (!pads.some((p) => padKey(p) === key)) states.delete(key);
        if (!pads.some((p) => padKey(p) === selected)) selected = pads.length ? padKey(pads[0]) : null;
        renderTabs();
      }
      const pad = current();
      if (pad) measure(pad, scope.performance?.now?.() ?? Date.now());
      render(pad);
      raf = scope.requestAnimationFrame(poll);
    }

    function measure(pad, now) {
      const state = stateFor(pad);
      STICKS.forEach((stick, i) => {
        if (pad.axes.length <= stick.y) return;
        feedStick(state.sticks[i], pad.axes[stick.x], pad.axes[stick.y], now);
      });
      feedRange(state.range, pad.axes);
      feedSeen(state.seen, pad.buttons);
      TRIGGERS.forEach((trigger, i) => {
        const button = pad.buttons[trigger.button];
        if (button) feedTrigger(state.triggers[i], button.value, button.pressed);
      });
    }

    /* -------------------------------- rendu ------------------------------ */
    function renderTabs() {
      tabs.replaceChildren(...pads.map((pad) => {
        const key = padKey(pad);
        return h('button.btn.sm', {
          type: 'button', role: 'tab',
          class: key === selected ? 'primary' : '',
          'aria-selected': key === selected ? 'true' : 'false',
          onclick: () => { selected = key; renderTabs(); },
        }, t('gp.tab', { i: num(pad.index) }));
      }));
      tabs.hidden = pads.length < 2;
    }

    function render(pad) {
      waiting.hidden = !supported || Boolean(pad);
      body.hidden = !pad;
      if (!pad) {
        say(supported ? t('gp.none') : t('gp.noApiShort'), supported ? 'warn' : 'danger');
        return;
      }
      const state = stateFor(pad);
      say(t('gp.reading', { i: num(pad.index) }), 'ok');
      renderIdentity(pad);
      renderSticks(pad, state);
      renderTriggers(pad, state);
      renderButtons(pad, state);
      renderRawAxes(pad, state);
      renderRumble(pad);
    }

    function renderIdentity(pad) {
      idOut.textContent = pad.id || t('gp.idUnknown');
      mappingOut.textContent = isStandard(pad)
        ? t('gp.mappingStandard')
        : t('gp.mappingOther', { v: pad.rawMapping || t('gp.mappingEmpty') });
      mappingOut.className = `chip ${isStandard(pad) ? 'ok' : 'warn'}`;
      portOut.textContent = num(pad.index);
      axesOut.textContent = num(pad.axes.length);
      buttonsOut.textContent = num(pad.buttons.length);
      stampOut.textContent = num(round(pad.timestamp, 0) ?? 0);
    }

    function renderSticks(pad, state) {
      stickViews.forEach((view, i) => {
        const { stick } = view;
        const present = pad.axes.length > stick.y;
        view.node.hidden = !present;
        if (!present) return;
        const x = pad.axes[stick.x];
        const y = pad.axes[stick.y];
        const st = state.sticks[i];
        view.xy.textContent = `X ${fmt(x)}  Y ${fmt(y)}`;
        view.rOut.textContent = fmt(radius(x, y));

        const click = pad.buttons[stick.button];
        view.clickChip.textContent = click
          ? t(click.pressed ? 'gp.clickDown' : 'gp.clickIdle')
          : t('gp.clickMissing');
        view.clickChip.className = `chip ${click?.pressed ? 'ok' : ''}`;

        const now = scope.performance?.now?.() ?? Date.now();
        const measured = st.rest.measured;
        const pct = measured === null ? null : percent(measured);
        view.driftValue.textContent = pct === null ? '-' : `${num(pct)} %`;
        if (pct === null) {
          const progress = restProgress(st.rest, now);
          view.driftChip.textContent = st.rest.since === null
            ? t('gp.driftWaiting')
            : t('gp.driftCounting', { n: num(Math.max(0, Math.ceil((REST_MS * (1 - progress)) / 1000))) });
          view.driftChip.className = 'chip';
          view.driftBar.firstChild.style.width = `${(progress * 100).toFixed(1)}%`;
        } else {
          const level = driftLevel(pct);
          view.driftChip.textContent = t(`gp.drift.${level}`);
          view.driftChip.className = `chip ${{ clean: 'ok', slight: '', worn: 'warn', bad: 'danger' }[level] || ''}`;
          view.driftBar.firstChild.style.width = `${Math.min(100, pct * 4).toFixed(1)}%`;
        }

        const turns = sweepTurns(st.sweep);
        view.sweepChip.textContent = sweepDone(st.sweep)
          ? t('gp.sweepDone')
          : t('gp.sweepProgress', {
            n: num(round(turns, 1) ?? 0), total: num(SWEEP_TURNS),
            pct: num(Math.round(sweepCoverage(st.sweep) * 100)),
          });
        view.sweepChip.className = `chip ${sweepDone(st.sweep) ? 'ok' : ''}`;
        view.sweepBar.firstChild.style.width = `${(sweepProgress(st.sweep) * 100).toFixed(1)}%`;

        view.axisRows.replaceChildren(...[stick.x, stick.y].map((axis) => {
          const report = rangeReport(state.range, axis);
          const label = isStandard(pad) ? t(`gp.axis.${STANDARD_AXES[axis]}`) : t('gp.axisRaw', { i: num(axis) });
          if (!report) return h('div.gp-line', {}, h('span', { text: label }), h('span.gp-xy', { text: '-' }));
          return h('div.gp-line', {},
            h('span', { text: label }),
            h('span.gp-xy', { text: `${fmt(report.min)} - ${fmt(report.max)}` }),
            h('span.chip', {
              class: report.complete ? 'ok' : 'warn',
              text: report.complete ? t('gp.travelFull') : t('gp.travelShort'),
            }));
        }));

        drawStick(view.canvas, st, x, y, measured);
      });
    }

    function renderTriggers(pad, state) {
      triggerViews.forEach((view, i) => {
        const button = pad.buttons[view.trigger.button];
        view.node.hidden = !button;
        if (!button) return;
        const tr = state.triggers[i];
        view.value.textContent = fmt(button.value);
        view.bar.firstChild.style.width = `${(button.value * 100).toFixed(1)}%`;
        view.bar.classList.toggle('on', button.pressed);
        view.restOut.textContent = tr.rest === null
          ? t('gp.triggerRestUnknown')
          : t('gp.triggerRest', { v: fmt(tr.rest) });
        view.restOut.className = `chip ${tr.rest !== null && tr.rest > 0.05 ? 'warn' : ''}`;
        view.thresholdOut.textContent = tr.pressAt === null
          ? t('gp.triggerNeverPressed')
          : t('gp.triggerThreshold', { v: fmt(tr.pressAt) });
        view.thresholdOut.className = `chip ${tr.pressAt === null ? '' : 'ok'}`;
      });
      triggerNote.hidden = !pad.buttons[TRIGGERS[0].button];
    }

    function renderButtons(pad, state) {
      const standard = isStandard(pad);
      const layoutKey = `${standard ? 's' : 'r'}:${pad.buttons.length}`;
      if (layoutKey !== lastLayoutKey) {
        lastLayoutKey = layoutKey;
        buttonNodes.length = 0;
        silhouette.replaceChildren();
        buttonGrid.replaceChildren();
        for (let i = 0; i < pad.buttons.length; i += 1) {
          const name = standard ? buttonName(i) : null;
          const label = name ? t(`gp.button.${name}`) : t('gp.buttonRaw', { i: num(i) });
          const node = h('div.gp-key', { title: `${label} (${i})` },
            h('span.gp-key-name', { text: label }),
            h('span.gp-key-index', { text: String(i) }));
          buttonNodes.push(node);
          const spot = standard ? buttonSpot(i) : null;
          if (spot) {
            node.classList.add('gp-key-spot');
            node.style.left = `${spot.x}%`;
            node.style.top = `${spot.y}%`;
            silhouette.appendChild(node);
          } else {
            buttonGrid.appendChild(node);
          }
        }
        silhouette.hidden = !standard;
        buttonGrid.hidden = standard && pad.buttons.length <= 17;
      }
      pad.buttons.forEach((button, i) => {
        const node = buttonNodes[i];
        if (!node) return;
        node.classList.toggle('on', button.pressed);
        node.classList.toggle('touched', !button.pressed && button.touched);
        node.classList.toggle('never', !state.seen[i]);
      });
      const missing = neverPressed(state.seen);
      buttonSummary.replaceChildren(
        h('span.chip', {
          class: missing.length ? 'warn' : 'ok',
          text: missing.length
            ? t('gp.neverPressed', { n: num(missing.length), list: missing.join(', ') })
            : t('gp.allPressed', { n: num(pressedCount(state.seen)) }),
        }),
        h('button.btn.sm', {
          type: 'button', icon: 'refresh',
          onclick: () => {
            state.seen.fill(false);
            for (const trigger of state.triggers) resetTrigger(trigger);
            toast(t('gp.resetDone'));
          },
        }, t('gp.reset')));
    }

    function renderRawAxes(pad, state) {
      rawAxes.replaceChildren(...pad.axes.map((value, i) => {
        const hat = hatDirection(value);
        const report = rangeReport(state.range, i);
        const width = `${(Math.min(1, Math.abs(value)) * 50).toFixed(1)}%`;
        const bar = h('div.gp-axis-bar', {},
          h('div.gp-axis-fill', { style: { width, [value < 0 ? 'right' : 'left']: '50%' } }));
        return h('div.gp-axis', {},
          h('span.gp-axis-name', {
            text: isStandard(pad) && STANDARD_AXES[i]
              ? t('gp.axisNamed', { i: num(i), name: t(`gp.axis.${STANDARD_AXES[i]}`) })
              : t('gp.axisRaw', { i: num(i) }),
          }),
          bar,
          h('span.gp-xy', { text: fmt(value) }),
          hat ? h('span.chip', { text: t(`gp.hat.${hat}`) }) : null,
          report ? h('span.chip', { text: `${fmt(report.min)} / ${fmt(report.max)}` }) : null);
      }));
    }

    function renderRumble(pad) {
      const available = pad.vibration.available;
      rumbleBtn.disabled = !available;
      rumbleStop.disabled = !available;
      rumbleMissing.hidden = available;
      if (!available) {
        rumbleState.textContent = t('gp.rumbleUnavailable');
        rumbleState.className = 'chip';
      } else if (!rumbleTimer && rumbleState.textContent !== t('gp.rumbleRefused')) {
        if (rumbleState.textContent !== t('gp.rumblePlaying')) {
          rumbleState.textContent = t('gp.rumbleIdle');
        }
      }
      rumbleEffects.textContent = available
        ? t('gp.rumbleEffects', { list: pad.vibration.effects.join(', ') })
        : '';
      rumbleEffects.hidden = !available;
    }

    const fmt = (value) => {
      const n = round(value, 3);
      return n === null ? '-' : num(n);
    };

    /* ------------------------------ dessin ------------------------------- */
    function colors(node) {
      const css = getComputedStyle(node);
      const get = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
      return {
        accent: get('--accent', '#7c6cf3'),
        ok: get('--ok', '#2fbf82'),
        warn: get('--warn', '#f0a92a'),
        line: get('--border', '#444'),
        dim: get('--fg-dim', '#888'),
      };
    }

    function drawStick(canvas, state, x, y, measured) {
      const g = canvas.getContext?.('2d');
      if (!g) return;
      const { width, height } = canvas;
      const c = colors(canvas);
      const cx = width / 2;
      const cy = height / 2;
      const r = Math.min(cx, cy) - 6;
      g.clearRect(0, 0, width, height);

      g.strokeStyle = c.line;
      g.lineWidth = 1;
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.moveTo(cx - r, cy); g.lineTo(cx + r, cy);
      g.moveTo(cx, cy - r); g.lineTo(cx, cy + r);
      g.stroke();

      // Le cercle de dérive mesurée : ce qu'un stick sain réduit à un point.
      if (measured !== null && measured > 0) {
        g.strokeStyle = c.warn;
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(cx, cy, Math.max(2, measured * r), 0, Math.PI * 2);
        g.stroke();
      }

      const points = s.trace ? state.trace.points : [];
      if (points.length > 1) {
        const last = points[points.length - 1].t;
        const span = Math.max(1, state.trace.windowMs);
        for (let i = 1; i < points.length; i += 1) {
          const age = (last - points[i].t) / span;
          g.strokeStyle = c.accent;
          g.globalAlpha = Math.max(0.05, 1 - age);
          g.lineWidth = 1.5;
          g.beginPath();
          g.moveTo(cx + points[i - 1].x * r, cy + points[i - 1].y * r);
          g.lineTo(cx + points[i].x * r, cy + points[i].y * r);
          g.stroke();
        }
        g.globalAlpha = 1;
      }

      g.fillStyle = c.ok;
      g.beginPath();
      g.arc(cx + (x || 0) * r, cy + (y || 0) * r, 5, 0, Math.PI * 2);
      g.fill();
    }

    /* ------------------------------ câblage ------------------------------ */
    const onConnect = (e) => { toast(t('gp.connected', { i: num(e?.gamepad?.index ?? 0) })); };
    const onDisconnect = (e) => {
      const index = e?.gamepad?.index ?? 0;
      states.delete(padKey({ index, id: e?.gamepad?.id || '' }));
      toast(t('gp.disconnected', { i: num(index) }), 'err');
    };
    scope.addEventListener('gamepadconnected', onConnect);
    scope.addEventListener('gamepaddisconnected', onDisconnect);

    root.addEventListener('sak:unmount', () => {
      mounted = false;
      stopRumble(false);
      if (raf) { scope.cancelAnimationFrame(raf); raf = 0; }
      scope.removeEventListener('gamepadconnected', onConnect);
      scope.removeEventListener('gamepaddisconnected', onDisconnect);
      states.clear();
    });

    /* ------------------------------ layout ------------------------------- */
    const rumbleMissing = h('p.sens-warn', { hidden: true, text: t('gp.rumbleMissingNote') });
    const rumbleEffects = h('p.sens-note', { hidden: true });
    const traceToggle = h('input', { type: 'checkbox', checked: s.trace !== false });
    traceToggle.addEventListener('change', () => { s.trace = traceToggle.checked; });

    const body = h('div.stack', { hidden: true },
      wbGroup(t('gp.sticksTitle'),
        h('p.sens-note', { text: t('gp.sticksHint') }),
        h('div.gp-sticks', {}, ...stickViews.map((v) => v.node))),
      wbGroup(t('gp.triggersTitle'),
        ...triggerViews.map((v) => v.node),
        triggerNote),
      wbGroup(t('gp.buttonsTitle'),
        h('p.sens-note', { text: t('gp.buttonsHint') }),
        silhouette,
        buttonGrid,
        buttonSummary),
    );

    const wb = workbench({
      id: 'gamepad-test',
      sections: [
        { id: 'pad', label: t('gp.secPad'), icon: 'gamepad', body: [h('div.wb-group-title', { text: t('gp.identityTitle') }), 
          h('div.gp-line', {}, h('span', { text: t('gp.idLabel') }), idOut),
          h('div.row', {}, mappingOut),
          h('div.gp-line', {}, h('span', { text: t('gp.port') }), portOut),
          h('div.gp-line', {}, h('span', { text: t('gp.axesCount') }), axesOut),
          h('div.gp-line', {}, h('span', { text: t('gp.buttonsCount') }), buttonsOut),
          h('div.gp-line', {}, h('span', { text: t('gp.timestamp') }), stampOut),
          h('p.sens-note', { text: t('gp.identityNote') }),
          wbGroup(t('gp.sticksTitle'),
            h('label.gp-toggle', {}, traceToggle, t('gp.traceToggle')),
            h('p.sens-note', { text: t('gp.deadzoneNote') }))] },
        { id: 'axes', label: t('gp.secAxes'), icon: 'activity', body: [h('div.wb-group-title', { text: t('gp.axesTitle') }), 
          h('p.sens-note', { text: t('gp.axesHint') }),
          rawAxes] },
        { id: 'rumble', label: t('gp.secRumble'), icon: 'radio', body: [h('div.wb-group-title', { text: t('gp.rumbleTitle') }), 
          rumbleMissing,
          field(t('gp.strong'), h('div.row', {}, strongRange, strongOut)),
          field(t('gp.weak'), h('div.row', {}, weakRange, weakOut)),
          field(t('gp.duration'), durationSel),
          h('div.row', {}, rumbleBtn, rumbleStop, rumbleState),
          rumbleEffects,
          h('p.sens-note', { text: t('gp.rumbleNote') })] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p', { text: t('gp.intro') }),
          h('p', { text: t('gp.footer') })] },
      ],
      stage: h('div.stack', {}, unsupported, waiting, body),
      stageScroll: 'scroll',
      bar: [status, tabs],
    });
    root.append(wb.el);

    renderTabs();
    if (supported) { say(t('gp.none'), 'warn'); poll(); }
    else { say(t('gp.noApiShort'), 'danger'); waiting.hidden = true; }
  },
};
