/* Cubic-bezier curves and CSS gradients, set by hand and read back as CSS.

   The tool never builds a stylesheet. What it produces is a CSS *value*, and
   that value reaches the preview through a typed style property:
   `box.style.backgroundImage = ...`, `dot.animate(..., { easing })`. No
   `<style>` element is created from a string, no `innerHTML` is written, and
   the CSP would refuse both anyway. The value shown to the user and the value
   handed to the preview are the same string, built by `js/lib/bezier-gradient.js`.

   The colours are read with `parseColor` from `js/lib/color.js`, the same one
   the Colours and Palette tools use, so a stop written `oklch(...)` or
   `rebeccapurple` still fills the native colour picker; `luminance` from the
   same file decides whether a swatch carries black or white text. */

import { h, field, copy, toast, segmented, output } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { parseColor, toHex, luminance } from '../lib/color.js';
import {
  LIMITS, CurveError, CURVE_PRESETS, GRADIENT_TYPES, RADIAL_SHAPES, RADIAL_EXTENTS,
  POSITIONS, COLOR_SPACES, POLAR_SPACES, HUE_MODES,
  clampCurve, makeEasing, curveSamples, formatCurve, matchPreset, parseCurve, transitionCss,
  defaultGradient, normalizeGradient, sortedStops, formatGradient, gradientCss, parseGradient,
  isSafeColor,
} from '../lib/bezier-gradient.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/* The editor's box. The unit square is 100 by 100 inside a taller viewBox, so
   that an overshooting handle (`ease-out-back` sits at y = 1.56) stays drawn
   instead of being clipped at the frame. */
const BOX = { w: 140, h: 240, x0: 20, y0: 170, side: 100 };
const Y_VIEW = { min: (BOX.y0 - BOX.h) / BOX.side, max: BOX.y0 / BOX.side };  // -0.7 .. 1.7

const px = (x) => BOX.x0 + x * BOX.side;
const py = (y) => BOX.y0 - y * BOX.side;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const round3 = (n) => Math.round(n * 1000) / 1000;

/** An SVG element: `createElementNS` and attributes, never markup.

    A `style` entry is applied through the CSSOM rather than written as a
    `style` attribute: the repository's CSP carries `style-src 'self'` without
    `'unsafe-inline'`, which drops inline style attributes on the floor. */
function svgEl(tag, attrs = {}, css = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) node.setAttribute(k, String(v));
  if (css) Object.assign(node.style, css);
  return node;
}

/** Where a pointer event lands, in the SVG's own coordinates. */
function svgPoint(svg, event) {
  const ctm = svg.getScreenCTM();
  if (!ctm) return { x: 0, y: 0 };
  const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(ctm.inverse());
  return { x: p.x, y: p.y };
}

/** Readable ink over a swatch, using the same luminance as the Colours tool. */
function ink(color) {
  const rgb = parseColor(color);
  return rgb && luminance(rgb) > 0.42 ? '#111827' : '#f8fafc';
}

/** The hex a native colour picker can hold, or null when it cannot hold it
    (a translucent or wide-gamut stop keeps its text form). */
function pickerHex(color) {
  const rgb = parseColor(color);
  return rgb ? toHex({ ...rgb, a: 1 }) : null;
}

export default {
  id: 'bezier-gradient',
  mount(root) {
    const { s } = store('tool.bezier-gradient', {
      tab: 'curve',
      curve: [0.25, 0.1, 0.25, 1],
      duration: 900,
      property: 'transform',
      gradient: defaultGradient(),
    });

    let curve = clampCurve(s.curve);
    let gradient = normalizeGradient(s.gradient);
    let selected = 0;
    let animation = null;


    /* ============================== the curve ============================= */

    const svg = svgEl('svg', {
      viewBox: `0 0 ${BOX.w} ${BOX.h}`, width: '100%', role: 'application',
      'aria-label': t('bzg.editorLabel'),
    }, { maxWidth: '300px', height: 'auto', maxHeight: '46vh', touchAction: 'none', display: 'block', marginInline: 'auto' });

    const grid = svgEl('g');
    grid.appendChild(svgEl('rect', {
      x: px(0), y: py(1), width: BOX.side, height: BOX.side, rx: 4,
      fill: 'var(--surface-2)', stroke: 'var(--border-soft)', 'stroke-width': 1,
    }));
    for (let i = 1; i < 4; i++) {
      grid.appendChild(svgEl('line', {
        x1: px(0), x2: px(1), y1: py(i / 4), y2: py(i / 4),
        stroke: 'var(--border-soft)', 'stroke-width': 0.6, 'stroke-dasharray': '2 3',
      }));
      grid.appendChild(svgEl('line', {
        y1: py(0), y2: py(1), x1: px(i / 4), x2: px(i / 4),
        stroke: 'var(--border-soft)', 'stroke-width': 0.6, 'stroke-dasharray': '2 3',
      }));
    }
    grid.appendChild(svgEl('line', {
      x1: px(0), y1: py(0), x2: px(1), y2: py(1),
      stroke: 'var(--border)', 'stroke-width': 0.8, 'stroke-dasharray': '3 3',
    }));

    const legA = svgEl('line', { stroke: 'var(--accent)', 'stroke-width': 1.2, opacity: 0.55 });
    const legB = svgEl('line', { stroke: 'var(--accent)', 'stroke-width': 1.2, opacity: 0.55 });
    const path = svgEl('polyline', { fill: 'none', stroke: 'var(--accent)', 'stroke-width': 2.4, 'stroke-linecap': 'round' });

    const anchor = (x, y) => svgEl('circle', { cx: px(x), cy: py(y), r: 3.4, fill: 'var(--fg-dim)' });
    const anchorA = anchor(0, 0), anchorB = anchor(1, 1);

    /** A draggable control point, reachable with the keyboard as a slider. */
    function handle(index) {
      const node = svgEl('circle', {
        r: 7, fill: 'var(--accent)', stroke: 'var(--surface)', 'stroke-width': 2,
        tabindex: '0', role: 'slider', 'aria-label': t(`bzg.handle${index + 1}`),
      }, { cursor: 'grab', outlineOffset: '3px' });
      const move = (dx, dy) => {
        curve = clampCurve([
          index === 0 ? curve[0] + dx : curve[0], index === 0 ? curve[1] + dy : curve[1],
          index === 1 ? curve[2] + dx : curve[2], index === 1 ? curve[3] + dy : curve[3],
        ]);
        applyCurve();
      };
      node.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        node.setPointerCapture(e.pointerId);
        node.style.cursor = 'grabbing';
      });
      node.addEventListener('pointermove', (e) => {
        if (!node.hasPointerCapture(e.pointerId)) return;
        const p = svgPoint(svg, e);
        const x = clamp((p.x - BOX.x0) / BOX.side, 0, 1);
        const y = clamp((BOX.y0 - p.y) / BOX.side, Y_VIEW.min, Y_VIEW.max);
        curve = clampCurve([
          index === 0 ? x : curve[0], index === 0 ? y : curve[1],
          index === 1 ? x : curve[2], index === 1 ? y : curve[3],
        ]);
        applyCurve();
      });
      const release = (e) => {
        if (node.hasPointerCapture(e.pointerId)) node.releasePointerCapture(e.pointerId);
        node.style.cursor = 'grab';
      };
      node.addEventListener('pointerup', release);
      node.addEventListener('pointercancel', release);
      node.addEventListener('keydown', (e) => {
        const step = e.shiftKey ? 0.1 : 0.01;
        const by = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
        if (!by) return;
        e.preventDefault();
        move(by[0], by[1]);
      });
      return node;
    }
    const handleA = handle(0), handleB = handle(1);

    svg.append(grid, legA, legB, path, anchorA, anchorB, handleA, handleB);

    const curveOut = output(t('bzg.curvePlaceholder'));
    const transitionOut = output(t('bzg.curvePlaceholder'));
    const curveChip = h('span.chip.accent');
    const curveInput = h('input', {
      type: 'text', spellcheck: 'false', placeholder: 'cubic-bezier(0.4, 0, 0.2, 1)',
      style: { fontFamily: 'var(--font-mono)' },
    });
    const curveNote = h('div.row');

    const presetSel = h('select', {}, ...CURVE_PRESETS.map((p) => h('option', { value: p.id, text: t(`bzg.preset.${p.id}`) })));

    const durationInput = h('input', { type: 'range', min: '150', max: '3000', step: '50', value: String(s.duration) });
    const durationChip = h('span.chip');
    const propSel = h('select', {}, ...['transform', 'all', 'opacity', 'left', 'width'].map((p) => h('option', { value: p, text: p })));
    propSel.value = ['transform', 'all', 'opacity', 'left', 'width'].includes(s.property) ? s.property : 'transform';

    const runner = h('div', {
      style: {
        width: '38px', height: '38px', borderRadius: '50%', background: 'var(--accent)',
        boxShadow: '0 2px 10px hsl(0 0% 0% / .25)', willChange: 'transform',
      },
    });
    const track = h('div', {
      style: {
        position: 'relative', padding: 'var(--sp-3)', borderRadius: 'var(--r-md)',
        background: 'var(--surface-2)', border: '1px solid var(--border-soft)', overflow: 'hidden',
      },
    }, runner);

    const linearRunner = h('div', {
      style: { width: '38px', height: '38px', borderRadius: '50%', background: 'var(--border)', willChange: 'transform' },
    });
    const linearTrack = h('div', {
      style: {
        position: 'relative', padding: 'var(--sp-3)', borderRadius: 'var(--r-md)',
        background: 'var(--surface-2)', border: '1px solid var(--border-soft)', overflow: 'hidden',
      },
    }, linearRunner);

    /* The preview runs through the Web Animations API: the easing is passed as
       a value, the browser parses it, and nothing is injected anywhere. */
    function replay() {
      animation?.forEach((a) => a.cancel());
      const duration = Number(durationInput.value) || 900;
      const frames = [{ transform: 'translateX(0)' }, { transform: 'translateX(calc(100% - 38px))' }];
      const shared = { duration, iterations: Infinity, direction: 'alternate', fill: 'both' };
      animation = [
        runner.animate(frames, { ...shared, easing: formatCurve(curve) }),
        linearRunner.animate(frames, { ...shared, easing: 'linear' }),
      ];
    }

    function applyCurve(save = true) {
      const [x1, y1, x2, y2] = curve;
      legA.setAttribute('x1', px(0)); legA.setAttribute('y1', py(0));
      legA.setAttribute('x2', px(x1)); legA.setAttribute('y2', py(y1));
      legB.setAttribute('x1', px(1)); legB.setAttribute('y1', py(1));
      legB.setAttribute('x2', px(x2)); legB.setAttribute('y2', py(y2));
      handleA.setAttribute('cx', px(x1)); handleA.setAttribute('cy', py(y1));
      handleB.setAttribute('cx', px(x2)); handleB.setAttribute('cy', py(y2));
      for (const [node, x, y] of [[handleA, x1, y1], [handleB, x2, y2]]) {
        node.setAttribute('aria-valuetext', t('bzg.handleAt', { x: num(x), y: num(y) }));
      }
      path.setAttribute('points', curveSamples(curve, 96).map((p) => `${px(p.x)},${py(p.y)}`).join(' '));

      const css = formatCurve(curve);
      const preset = matchPreset(curve);
      curveOut.set(preset?.keyword ? `${preset.keyword}\n${css}` : css);
      transitionOut.set(transitionCss(curve, { duration: Number(durationInput.value), property: propSel.value }));
      curveChip.textContent = preset ? t(`bzg.preset.${preset.id}`) : t('bzg.custom');
      presetSel.value = preset ? preset.id : '';
      if (document.activeElement !== curveInput) curveInput.value = css;

      // The mid-course readout says plainly what the curve does to time.
      const ease = makeEasing(curve);
      const mid = Math.round(ease(0.5) * 100);
      curveNote.replaceChildren(
        h('span.chip', { text: t('bzg.atHalf', { pct: num(mid) }) }),
        h('span.chip', { text: t('bzg.atQuarter', { pct: num(Math.round(ease(0.25) * 100)) }) }),
      );

      if (save) { s.curve = curve; }
      replay();
    }

    curveInput.addEventListener('input', () => {
      const raw = curveInput.value.trim();
      if (!raw) { curveInput.setCustomValidity(''); return; }
      try {
        curve = parseCurve(raw);
        curveInput.setCustomValidity('');
        applyCurve();
      } catch (e) {
        curveInput.setCustomValidity(e instanceof CurveError ? t(`bzg.err.${e.code}`) : t('bzg.err.badCurve'));
      }
    });
    presetSel.addEventListener('change', () => {
      const preset = CURVE_PRESETS.find((p) => p.id === presetSel.value);
      if (!preset) return;
      curve = clampCurve(preset.p);
      applyCurve();
    });
    durationInput.addEventListener('input', () => {
      s.duration = Number(durationInput.value);
      durationChip.textContent = t('bzg.ms', { n: num(s.duration) });
      transitionOut.set(transitionCss(curve, { duration: s.duration, property: propSel.value }));
      replay();
    });
    propSel.addEventListener('change', () => {
      s.property = propSel.value;
      transitionOut.set(transitionCss(curve, { duration: Number(durationInput.value), property: propSel.value }));
    });

    const curvePanel = h('div.stack', {},
      wbGroup(null,
        field(t('bzg.presets'), presetSel),
        field(t('bzg.paste'), curveInput, t('bzg.pasteHint')),
        h('div.row', {}, curveChip),
        curveNote),
      wbGroup(t('bzg.preview'),
        h('div.stack.tight', {},
          field(t('bzg.duration'), durationInput),
          h('div.row', {}, durationChip)),
        field(t('bzg.property'), propSel)),
      h('p.wb-note', { text: t('bzg.editorHint') }));

    const curveView = h('div.wb-flow', {},
      wbGroup(t('bzg.curveEditor'), svg),
      wbGroup(t('bzg.preview'),
        track,
        h('p.wb-note', { text: t('bzg.linearRef') }),
        linearTrack),
      wbGroup(t('bzg.css'),
        h('div.row', {},
          h('div', { style: { flex: '1' } }, h('strong', { text: t('bzg.timingFunction') })),
          h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(formatCurve(curve)) }, t('ui.copy'))),
        curveOut,
        h('div.row', {},
          h('div', { style: { flex: '1' } }, h('strong', { text: t('bzg.transition') })),
          h('button.btn.sm', {
            type: 'button', icon: 'copy',
            onclick: () => copy(transitionCss(curve, { duration: Number(durationInput.value), property: propSel.value })),
          }, t('ui.copy'))),
        transitionOut));

    /* ============================= the gradient =========================== */

    const preview = h('div', {
      style: {
        height: 'min(320px, 38vh)', flex: 'none', borderRadius: 'var(--r-md)', border: '1px solid var(--border-soft)',
      },
    });
    const stopBar = h('div', {
      style: {
        position: 'relative', height: '30px', borderRadius: 'var(--r-md)', marginTop: 'var(--sp-4)',
        border: '1px solid var(--border-soft)', cursor: 'copy', touchAction: 'none',
      },
    });
    const stopList = h('div.stack.tight');
    const gradientOut = output(t('bzg.gradientPlaceholder'));
    const gradientInput = h('input', {
      type: 'text', spellcheck: 'false', placeholder: 'linear-gradient(90deg, #6366f1 0%, #ec4899 100%)',
      style: { fontFamily: 'var(--font-mono)' },
    });
    const importNote = h('div.row');

    const typeSeg = segmented(GRADIENT_TYPES.map((id) => ({ value: id, label: t(`bzg.type.${id}`) })), gradient.type, (v) => {
      gradient.type = v;
      applyGradient();
      renderControls();
    });
    const repeatBox = h('input', { type: 'checkbox', checked: gradient.repeating });
    repeatBox.addEventListener('change', () => { gradient.repeating = repeatBox.checked; applyGradient(); });

    const angleInput = h('input', { type: 'range', min: '0', max: '359', step: '1', value: String(gradient.angle) });
    const angleChip = h('span.chip');
    angleInput.addEventListener('input', () => {
      gradient.angle = Number(angleInput.value);
      angleChip.textContent = `${num(gradient.angle)} deg`;
      applyGradient();
    });

    const shapeSel = h('select', {}, ...RADIAL_SHAPES.map((v) => h('option', { value: v, text: t(`bzg.shape.${v}`) })));
    const extentSel = h('select', {}, ...RADIAL_EXTENTS.map((v) => h('option', { value: v, text: t(`bzg.extent.${v}`) })));
    const posSel = h('select', {}, ...POSITIONS.map((v) => h('option', { value: v, text: t(`bzg.pos.${v.replace(/ /g, '-')}`) })));
    const spaceSel = h('select', {}, ...COLOR_SPACES.map((v) => h('option', { value: v, text: v ? v : t('bzg.spaceDefault') })));
    const hueSel = h('select', {}, ...HUE_MODES.map((v) => h('option', { value: v, text: v ? t(`bzg.hue.${v}`) : t('bzg.hueDefault') })));

    for (const [sel, key] of [[shapeSel, 'shape'], [extentSel, 'extent'], [posSel, 'position'], [spaceSel, 'space'], [hueSel, 'hue']]) {
      sel.addEventListener('change', () => {
        gradient[key] = sel.value;
        gradient = normalizeGradient(gradient);
        applyGradient();
        renderControls();
      });
    }

    const geometryRow = h('div.grid2');
    const spaceRow = h('div.grid2', {}, field(t('bzg.space'), spaceSel, t('bzg.spaceHint')), field(t('bzg.hueMode'), hueSel));

    function renderControls() {
      shapeSel.value = gradient.shape;
      extentSel.value = gradient.extent;
      posSel.value = gradient.position;
      spaceSel.value = gradient.space;
      hueSel.value = gradient.hue;
      hueSel.disabled = !POLAR_SPACES.includes(gradient.space);
      repeatBox.checked = gradient.repeating;
      angleInput.value = String(gradient.angle);
      angleChip.textContent = `${num(gradient.angle)} deg`;
      for (const [i, b] of [...typeSeg.children].entries()) {
        b.setAttribute('aria-pressed', String(GRADIENT_TYPES[i] === gradient.type));
      }

      const parts = [];
      if (gradient.type !== 'radial') {
        parts.push(h('div.stack.tight', {}, field(t(gradient.type === 'conic' ? 'bzg.fromAngle' : 'bzg.angle'), angleInput), h('div.row', {}, angleChip)));
      }
      if (gradient.type === 'radial') parts.push(field(t('bzg.shape'), shapeSel), field(t('bzg.extent'), extentSel));
      if (gradient.type !== 'linear') parts.push(field(t('bzg.position'), posSel));
      geometryRow.replaceChildren(...parts);
    }

    /** One row per stop: swatch, free colour text, position, removal. */
    function renderStops() {
      const rows = gradient.stops.map((stop, i) => {
        const hex = pickerHex(stop.color);
        const swatch = h('input', {
          type: 'color', value: hex || '#000000', title: t('bzg.stopColor'),
          style: { width: '46px', height: '34px', padding: '2px', cursor: 'pointer' },
        });
        swatch.addEventListener('input', () => { stop.color = swatch.value; applyGradient(); renderStops(); });

        const text = h('input', {
          type: 'text', spellcheck: 'false', value: stop.color,
          style: { fontFamily: 'var(--font-mono)', flex: '1', minWidth: '0' },
        });
        text.addEventListener('input', () => {
          const v = text.value.trim();
          const ok = isSafeColor(v) && Boolean(parseColor(v));
          text.setCustomValidity(ok ? '' : t('bzg.err.badColor'));
          if (!ok) return;
          stop.color = v;
          applyGradient();
        });

        const pos = h('input', { type: 'number', min: '-100', max: '200', step: '0.5', value: String(stop.pos), style: { width: '84px' } });
        pos.addEventListener('input', () => {
          const n = Number(pos.value);
          if (!Number.isFinite(n)) return;
          stop.pos = clamp(round3(n), -100, 200);
          applyGradient();
        });

        const del = h('button.btn.sm.ghost.icon', {
          type: 'button', icon: 'trash', title: t('bzg.removeStop'),
          disabled: gradient.stops.length <= LIMITS.minStops,
          onclick: () => {
            if (gradient.stops.length <= LIMITS.minStops) return;
            gradient.stops.splice(i, 1);
            selected = Math.min(selected, gradient.stops.length - 1);
            applyGradient();
            renderStops();
          },
        });

        return h('div.row', {
          style: {
            gap: 'var(--sp-2)', alignItems: 'center', padding: 'var(--sp-2)', borderRadius: 'var(--r-md)',
            border: `1px solid ${i === selected ? 'var(--accent)' : 'var(--border-soft)'}`,
          },
          onpointerdown: () => { selected = i; renderStops(); },
        }, swatch, text, pos, h('span', { text: '%', style: { color: 'var(--fg-muted)', fontSize: '12px' } }), del);
      });

      const add = h('button.btn.sm', {
        type: 'button', icon: 'plus', disabled: gradient.stops.length >= LIMITS.stops,
        onclick: () => addStop(50),
      }, t('bzg.addStop'));

      stopList.replaceChildren(...rows, h('div.row', {}, add));
      renderHandles();
    }

    function addStop(pos) {
      if (gradient.stops.length >= LIMITS.stops) { toast(t('bzg.err.tooManyStops'), 'err'); return; }
      const at = clamp(round3(pos), 0, 100);
      const near = sortedStops(gradient).reduce((best, x) => (Math.abs(x.pos - at) < Math.abs(best.pos - at) ? x : best));
      gradient.stops.push({ color: near.color, pos: at });
      selected = gradient.stops.length - 1;
      applyGradient();
      renderStops();
    }

    /** The handles on the bar, one per stop, draggable and keyboard-driven. */
    function renderHandles() {
      const handles = gradient.stops.map((stop, i) => {
        const node = h('button', {
          type: 'button', role: 'slider', 'aria-label': t('bzg.stopAt', { n: num(i + 1), pct: num(stop.pos) }),
          'aria-valuenow': String(stop.pos), 'aria-valuemin': '-100', 'aria-valuemax': '200',
          title: `${stop.color} ${stop.pos}%`,
          style: {
            position: 'absolute', top: '-7px', left: `${clamp(stop.pos, 0, 100)}%`, transform: 'translateX(-50%)',
            width: '20px', height: '44px', padding: '0', borderRadius: 'var(--r-sm)',
            background: stop.color, color: ink(stop.color), cursor: 'grab', touchAction: 'none',
            border: `2px solid ${i === selected ? 'var(--accent)' : 'var(--surface)'}`,
            boxShadow: '0 1px 4px hsl(0 0% 0% / .3)',
          },
        });
        const setFromEvent = (e) => {
          const rect = stopBar.getBoundingClientRect();
          if (!rect.width) return;
          stop.pos = clamp(round3(((e.clientX - rect.left) / rect.width) * 100), 0, 100);
          node.style.left = `${stop.pos}%`;
          applyGradient(false);
        };
        node.addEventListener('pointerdown', (e) => {
          e.preventDefault(); e.stopPropagation();
          selected = i;
          node.setPointerCapture(e.pointerId);
          node.style.cursor = 'grabbing';
        });
        node.addEventListener('pointermove', (e) => { if (node.hasPointerCapture(e.pointerId)) setFromEvent(e); });
        const release = (e) => {
          if (!node.hasPointerCapture(e.pointerId)) return;
          node.releasePointerCapture(e.pointerId);
          node.style.cursor = 'grab';
          applyGradient();
          renderStops();
        };
        node.addEventListener('pointerup', release);
        node.addEventListener('pointercancel', release);
        node.addEventListener('keydown', (e) => {
          const step = e.shiftKey ? 10 : 1;
          const by = { ArrowLeft: -step, ArrowRight: step }[e.key];
          if (by === undefined) return;
          e.preventDefault();
          selected = i;
          stop.pos = clamp(round3(stop.pos + by), 0, 100);
          applyGradient();
          renderStops();
        });
        return node;
      });
      stopBar.replaceChildren(...handles);
    }

    stopBar.addEventListener('pointerdown', (e) => {
      if (e.target !== stopBar) return;
      const rect = stopBar.getBoundingClientRect();
      if (!rect.width) return;
      addStop(((e.clientX - rect.left) / rect.width) * 100);
    });

    function applyGradient(save = true) {
      const css = formatGradient(gradient);
      // Typed property, not a stylesheet: an unparsable value simply does not
      // take, which is how the browser tells us the CSS is wrong.
      preview.style.backgroundImage = '';
      preview.style.backgroundImage = css;
      const flat = formatGradient({ ...gradient, type: 'linear', angle: 90, repeating: false });
      stopBar.style.backgroundImage = flat;
      gradientOut.set(gradientCss(gradient));
      if (!preview.style.backgroundImage) {
        gradientOut.set(`${gradientCss(gradient)}\n${t('bzg.err.unsupported')}`, true);
      }
      if (save) s.gradient = gradient;
    }

    gradientInput.addEventListener('input', () => {
      const raw = gradientInput.value.trim();
      importNote.replaceChildren();
      if (!raw) { gradientInput.setCustomValidity(''); return; }
      try {
        const { model, unknown } = parseGradient(raw);
        gradient = model;
        selected = 0;
        gradientInput.setCustomValidity('');
        applyGradient();
        renderControls();
        renderStops();
        importNote.replaceChildren(unknown.length
          ? h('span.chip.warn', { text: t('bzg.ignored', { words: unknown.join(', ') }) })
          : h('span.chip.ok', { text: t('bzg.imported', { n: num(model.stops.length) }) }));
      } catch (e) {
        const code = e instanceof CurveError ? e.code : 'notGradient';
        gradientInput.setCustomValidity(t(`bzg.err.${code}`));
        importNote.replaceChildren(h('span.chip.danger', { text: t(`bzg.err.${code}`) }));
      }
    });

    const gradientPanel = h('div.stack', {},
      wbGroup(null,
        typeSeg,
        h('label.switch', {}, repeatBox, h('span.track', {}, h('span.thumb')), h('span', { text: t('bzg.repeating') }))),
      wbGroup(t('bzg.geometry'), geometryRow, spaceRow),
      wbGroup(null, field(t('bzg.import'), gradientInput, t('bzg.importHint')), importNote));
    const stopsPanel = h('div.stack', {}, stopList);

    const gradientView = h('div.wb-flow', {},
      wbGroup(t('bzg.gradientPreview'), preview, stopBar,
        h('p.wb-note', { text: t('bzg.barHint') })),
      wbGroup(t('bzg.css'),
        h('div.row', {},
          h('div', { style: { flex: '1' } }, h('strong', { text: t('bzg.background') })),
          h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(gradientCss(gradient)) }, t('ui.copy'))),
        gradientOut));

    /* ================================ shell =============================== */

    // Deux outils en un : la courbe, ou le dégradé (et ses arrêts). La zone de
    // travail suit le menu ouvert.
    const wb = workbench({
      id: 'bezier-gradient',
      railWidth: 340,
      sections: [
        { id: 'curve', label: t('bzg.tab.curve'), icon: 'activity', body: curvePanel },
        { id: 'gradient', label: t('bzg.tab.gradient'), icon: 'palette', body: gradientPanel },
        { id: 'stops', label: t('bzg.secStops'), icon: 'grip', body: stopsPanel },
      ],
      stageScroll: 'scroll',
      stage: h('div', {}, curveView, gradientView),
    });
    const follow = (id) => {
      s.tab = id === 'curve' ? 'curve' : 'gradient';
      curveView.hidden = s.tab !== 'curve';
      gradientView.hidden = s.tab !== 'gradient';
    };
    // Le mode mémorisé par l'outil l'emporte au premier affichage.
    if (s.tab === 'gradient' && wb.current === 'curve') wb.select('gradient');
    else if (s.tab !== 'gradient' && wb.current !== 'curve') wb.select('curve');
    follow(wb.current);
    wb.onSelect(follow);
    root.append(wb.el);

    durationChip.textContent = t('bzg.ms', { n: num(Number(durationInput.value)) });
    applyCurve(false);
    renderControls();
    renderStops();
    applyGradient(false);

    root.addEventListener('sak:unmount', () => { animation?.forEach((a) => a.cancel()); animation = null; });
  },
};
