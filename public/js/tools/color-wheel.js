/* The colour wheel, the way Adobe Color draws it: a base colour on a wheel,
   and a palette that follows it under a harmony rule.

   All the colour work is in `js/lib/color-wheel.js`, pure and tested; this
   file only draws and listens. The wheel is painted once into a canvas
   (pixel by pixel, through the same hue mapping as the palette, so that a
   handle always sits on its own colour), and the handles live in an SVG
   laid over it. Colours reach the page through typed style properties and
   SVG `fill` attributes: no markup is ever built from a string.

   Every change goes through `live()` while a gesture is under way (a drag,
   a slider) and `settle()` when it ends, so that one gesture is one step in
   the undo history, however many frames it took. */

import { h, copy, segmented, download } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { luminance } from '../lib/color.js';
import {
  RULES, WHEELS, COLOR_MODES, EXPORT_FORMATS, CVD_TYPES, LIMITS, MODE_CHANNELS,
  wheelToRgb, rgbToWheel, rgbToHex, hexToRgb, colorValues, valuesToRgb, formatColor,
  ruleColors, hasSpread, normalizePalette, createPalette, paletteColors, paletteRgb,
  applyRule, moveColor, setBrightness, setBase, toggleLock, setSpread, setWheel,
  addColor, duplicateColor, removeColor, moveItem, shuffle, simulateCvd, exportPalette,
} from '../lib/color-wheel.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const SIZE = 320;                 // the wheel's side, in CSS pixels
const R = SIZE / 2 - 6;           // its radius, leaving room for the base handle's ring
const C = SIZE / 2;

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) node.setAttribute(k, String(v));
  return node;
}

/** Readable ink over a swatch. */
const ink = (rgb) => (luminance(rgb) > 0.42 ? '#111827' : '#f8fafc');

/** Wheel coordinates (angle counter-clockwise from three o'clock, saturation
    as the distance from the centre) to SVG coordinates, and back. */
const toXY = (c, radius = R) => {
  const a = (c.h * Math.PI) / 180;
  return { x: C + Math.cos(a) * c.s * radius, y: C - Math.sin(a) * c.s * radius };
};
function fromXY(x, y) {
  const dx = x - C, dy = C - y;
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  return { h: deg < 0 ? deg + 360 : deg, s: Math.min(1, Math.hypot(dx, dy) / R) };
}

function svgPoint(svg, event) {
  const ctm = svg.getScreenCTM();
  if (!ctm) return { x: C, y: C };
  const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(ctm.inverse());
  return { x: p.x, y: p.y };
}

/** Paints the wheel at full brightness, through the wheel's hue mapping. */
function paintWheel(canvas, wheel) {
  // Peinte en double définition : la roue grandit avec la zone de travail.
  const n = SIZE * 2;
  canvas.width = n; canvas.height = n;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const img = ctx.createImageData(n, n);
  const scale = SIZE / n;
  for (let py = 0; py < n; py++) {
    for (let px = 0; px < n; px++) {
      const x = (px + 0.5) * scale, y = (py + 0.5) * scale;
      const dist = Math.hypot(x - C, y - C);
      if (dist > R + 1) continue;
      const { h, s } = fromXY(x, y);
      const rgb = wheelToRgb({ h, s, b: 1 }, wheel);
      const o = (py * n + px) * 4;
      img.data[o] = rgb.r; img.data[o + 1] = rgb.g; img.data[o + 2] = rgb.b;
      img.data[o + 3] = Math.round(255 * Math.max(0, Math.min(1, R + 1 - dist)));   // anti-aliased rim
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** A rule's small diagram: its dots on a circle, as in Adobe's picker. */
function ruleIcon(rule) {
  const svg = svgEl('svg', { viewBox: '0 0 40 40', width: 36, height: 36, 'aria-hidden': 'true' });
  svg.appendChild(svgEl('circle', { cx: 20, cy: 20, r: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, opacity: 0.3 }));
  const dots = rule === 'custom'
    ? [{ h: 60, s: 0.8 }, { h: 160, s: 0.45 }, { h: 250, s: 0.9 }, { h: 320, s: 0.3 }, { h: 90, s: 0.2 }]
    : ruleColors(rule, { h: 90, s: 0.85, b: 0.85 }).map((c) => ({ h: c.h, s: Math.max(0.15, c.s) }));
  for (const d of dots) {
    const a = (d.h * Math.PI) / 180;
    const x = 20 + Math.cos(a) * d.s * 16, y = 20 - Math.sin(a) * d.s * 16;
    svg.appendChild(svgEl('line', { x1: 20, y1: 20, x2: x, y2: y, stroke: 'currentColor', 'stroke-width': 1.2, opacity: 0.55 }));
    svg.appendChild(svgEl('circle', { cx: x, cy: y, r: 3, fill: 'currentColor' }));
  }
  return svg;
}

export default {
  id: 'color-wheel',
  mount(root) {
    const { s } = store('tool.color-wheel', { palette: null, mode: 'rgb', format: 'hex', selected: 2 });
    let state = normalizePalette(s.palette ?? createPalette());
    let selected = Math.min(Math.max(0, Number(s.selected) || 0), state.items.length - 1);
    const undo = [], redo = [];
    let pending = null;          // the state a gesture under way started from

    /* ------------------------------ state flow ----------------------------- */

    const persist = () => { s.palette = state; s.selected = selected; };
    function live(next) {
      if (next === state) return;
      if (!pending) pending = state;
      state = next;
      persist(); render();
    }
    function settle() {
      if (pending && pending !== state) {
        undo.push(pending); if (undo.length > LIMITS.history) undo.shift();
        redo.length = 0;
      }
      pending = null;
      render();
    }
    const commit = (next) => { live(next); settle(); };
    function travel(from, to) {
      if (!from.length) return;
      to.push(state);
      const wheelBefore = state.wheel;
      state = from.pop();
      selected = Math.min(selected, state.items.length - 1);
      persist();
      if (state.wheel !== wheelBefore) paintWheel(canvas, state.wheel);
      render();
    }

    /* -------------------------------- toolbar ------------------------------ */

    const ruleTitle = h('span.cw-rule-name');
    const ruleHint = h('p.hint.cw-rule-hint');
    const ruleButtons = RULES.map((rule) => h('button.cw-rule', {
      type: 'button', title: t(`cw.rule.${rule}`), 'aria-label': t(`cw.rule.${rule}`),
      onclick: () => {
        const next = applyRule(state, rule);
        if (selected >= next.items.length) selected = next.items.length - 1;
        commit(next);
      },
    }, ruleIcon(rule)));
    const ruleBar = h('div.cw-rules', { role: 'group', 'aria-label': t('cw.rules') }, ...ruleButtons);

    const undoBtn = h('button.btn.sm.ghost.icon', { type: 'button', icon: 'undo', title: t('cw.undo'), 'aria-label': t('cw.undo'), onclick: () => travel(undo, redo) });
    const redoBtn = h('button.btn.sm.ghost.icon', { type: 'button', icon: 'redo', title: t('cw.redo'), 'aria-label': t('cw.redo'), onclick: () => travel(redo, undo) });
    const shuffleBtn = h('button.btn.sm', { type: 'button', onclick: () => commit(shuffle(state)) }, h('span', { icon: 'shuffle' }), t('cw.shuffle'));

    const wheelSeg = segmented(WHEELS.map((w) => ({ value: w, label: t(`cw.wheel.${w}`) })), state.wheel, (w) => {
      commit(setWheel(state, w));
      paintWheel(canvas, state.wheel);
    });

    const spreadInput = h('input', { type: 'range', min: 0, max: 90, step: 1, 'aria-label': t('cw.spread') });
    const spreadOut = h('output.cw-spread-value');
    spreadInput.addEventListener('input', () => live(setSpread(state, Number(spreadInput.value))));
    spreadInput.addEventListener('change', settle);
    const spreadBox = h('label.cw-spread', {}, h('span', { text: t('cw.spread') }), spreadInput, spreadOut);

    /* --------------------------------- wheel ------------------------------- */

    const canvas = h('canvas.cw-canvas', { width: SIZE, height: SIZE, 'aria-hidden': 'true' });
    const svg = svgEl('svg', { viewBox: `0 0 ${SIZE} ${SIZE}`, class: 'cw-overlay', role: 'group', 'aria-label': t('cw.wheelLabel') });
    const lines = svgEl('g');
    const handles = svgEl('g');
    svg.append(lines, handles);
    const wheelBox = h('div.cw-wheel', {}, canvas, svg);

    let drag = null;
    function startDrag(index, e) {
      if (state.items[index]?.locked) return;
      e.preventDefault();
      selected = index;
      drag = { index, id: e.pointerId };
      svg.setPointerCapture(e.pointerId);
      render();
    }
    svg.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const p = svgPoint(svg, e);
      const c = paletteColors(state)[drag.index];
      live(moveColor(state, drag.index, { ...fromXY(p.x, p.y), b: c.b }));
    });
    const endDrag = (e) => { if (drag && e.pointerId === drag.id) { drag = null; settle(); } };
    svg.addEventListener('pointerup', endDrag);
    svg.addEventListener('pointercancel', endDrag);

    function handleKeys(index, e) {
      const c = paletteColors(state)[index];
      const step = e.shiftKey ? 10 : 2;
      const moves = {
        ArrowLeft: { h: c.h + step }, ArrowRight: { h: c.h - step },
        ArrowUp: { s: Math.min(1, c.s + step / 100) }, ArrowDown: { s: Math.max(0, c.s - step / 100) },
      };
      if (!moves[e.key]) return;
      e.preventDefault();
      selected = index;
      commit(moveColor(state, index, { ...c, ...moves[e.key] }));
    }

    function renderWheel(colors, rgb) {
      const focused = handles.contains(document.activeElement) ? Number(document.activeElement.getAttribute('data-i')) : -1;
      lines.replaceChildren(); handles.replaceChildren();
      // The base is drawn last, so that it stays on top of the handles it drives.
      const order = colors.map((_, i) => i).filter((i) => i !== state.baseIndex).concat(state.baseIndex);
      for (const i of order) {
        const { x, y } = toXY(colors[i]);
        const isBase = i === state.baseIndex, locked = state.items[i].locked;
        lines.appendChild(svgEl('line', { x1: C, y1: C, x2: x, y2: y, class: 'cw-spoke' }));
        const g = svgEl('g', {
          class: `cw-handle${isBase ? ' is-base' : ''}${i === selected ? ' is-selected' : ''}${locked ? ' is-locked' : ''}`,
          tabindex: 0, role: 'slider', 'data-i': i,
          'aria-label': isBase ? t('cw.handleBase') : t('cw.handle', { n: i + 1 }),
          'aria-valuetext': rgbToHex(rgb[i]),
          transform: `translate(${x.toFixed(2)} ${y.toFixed(2)})`,
        });
        if (isBase) g.appendChild(svgEl('circle', { r: 17, class: 'cw-handle-ring' }));
        g.appendChild(svgEl('circle', { r: isBase ? 12 : 11, fill: rgbToHex(rgb[i]), class: 'cw-handle-dot' }));
        if (isBase) g.appendChild(svgEl('circle', { r: 4, class: 'cw-handle-core' }));
        g.addEventListener('pointerdown', (e) => startDrag(i, e));
        g.addEventListener('keydown', (e) => handleKeys(i, e));
        g.addEventListener('focus', () => { if (selected !== i) { selected = i; persist(); renderList(); renderEditor(); } });
        handles.appendChild(g);
      }
      if (drag) handles.querySelector('.is-selected')?.classList.add('is-dragging');
      if (focused >= 0) handles.querySelector(`[data-i="${focused}"]`)?.focus();
    }

    /* -------------------------------- palette ------------------------------ */

    const strip = h('div.cw-strip', { role: 'list', 'aria-label': t('cw.palette') });
    const list = h('div.cw-list');
    const addBtn = h('button.btn.sm', {
      type: 'button',
      onclick: () => { const next = addColor(state); selected = next.items.length - 1; commit(next); },
    }, h('span', { icon: 'plus' }), t('cw.add'));

    let rows = [];
    function buildRows() {
      rows = state.items.map((_, i) => {
        const band = h('div.cw-band');
        const hexText = h('code.cw-hex');
        const iconBtn = (icon, label, onclick) => h('button.btn.sm.ghost.icon.cw-act', { type: 'button', icon, title: label, 'aria-label': label, onclick });
        const baseBtn = iconBtn('target', t('cw.setBase'), () => { selected = i; commit(setBase(state, i)); if (state.rule !== 'custom') selected = state.baseIndex; render(); });
        const copyBtn = iconBtn('copy', t('cw.copyHex'), () => copy(rgbToHex(paletteRgb(state)[i])));
        const lockBtn = iconBtn('unlock', t('cw.lock'), () => commit(toggleLock(state, i)));
        const dupBtn = iconBtn('duplicate', t('cw.duplicate'), () => { selected = i + 1; commit(duplicateColor(state, i)); });
        const delBtn = iconBtn('trash', t('cw.remove'), () => { const next = removeColor(state, i); selected = Math.min(selected, next.items.length - 1); commit(next); });
        const grip = iconBtn('grip', t('cw.reorder'), null);
        grip.classList.add('cw-grip');
        grip.addEventListener('keydown', (e) => {
          const to = e.key === 'ArrowUp' ? i - 1 : e.key === 'ArrowDown' ? i + 1 : null;
          if (to === null || to < 0 || to >= state.items.length) return;
          e.preventDefault();
          if (selected === i) selected = to;
          commit(moveItem(state, i, to));
          rows[to]?.grip.focus();
        });
        grip.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          grip.setPointerCapture(e.pointerId);
          let target = i;
          const move = (ev) => {
            const y = ev.clientY;
            target = rows.findIndex((r) => { const b = r.row.getBoundingClientRect(); return y < b.top + b.height; });
            if (target < 0) target = rows.length - 1;
            rows.forEach((r, k) => r.row.classList.toggle('is-drop', k === target && k !== i));
          };
          const up = () => {
            grip.removeEventListener('pointermove', move);
            grip.removeEventListener('pointerup', up);
            grip.removeEventListener('pointercancel', up);
            rows.forEach((r) => r.row.classList.remove('is-drop'));
            if (target !== i) { if (selected === i) selected = target; commit(moveItem(state, i, target)); }
          };
          grip.addEventListener('pointermove', move);
          grip.addEventListener('pointerup', up);
          grip.addEventListener('pointercancel', up);
        });
        const bright = h('input', { type: 'range', min: 0, max: 100, step: 1, 'aria-label': t('cw.brightnessOf', { n: i + 1 }) });
        bright.addEventListener('input', () => live(setBrightness(state, i, Number(bright.value) / 100)));
        bright.addEventListener('change', settle);
        band.addEventListener('click', (e) => {
          if (e.target.closest('button')) return;
          selected = i; persist(); render();
        });
        band.append(hexText, h('div.cw-actions', {}, baseBtn, copyBtn, lockBtn, dupBtn, delBtn, grip));
        const row = h('div.cw-row', {}, band, h('label.cw-bright', {}, h('span', { icon: 'sun', title: t('cw.brightness') }), bright));
        return { row, band, hexText, baseBtn, lockBtn, dupBtn, delBtn, grip, bright };
      });
      list.replaceChildren(...rows.map((r) => r.row));
    }

    function renderList() {
      if (rows.length !== state.items.length) buildRows();
      const colors = paletteColors(state), rgb = paletteRgb(state);
      const full = state.items.length >= LIMITS.maxColors, last = state.items.length <= LIMITS.minColors;
      rows.forEach((r, i) => {
        const hex = rgbToHex(rgb[i]), isBase = i === state.baseIndex, locked = state.items[i].locked;
        r.band.style.background = hex;
        r.band.style.color = ink(rgb[i]);
        r.hexText.textContent = hex;
        r.row.classList.toggle('is-selected', i === selected);
        r.baseBtn.setAttribute('aria-pressed', String(isBase));
        r.baseBtn.title = isBase ? t('cw.isBase') : t('cw.setBase');
        r.lockBtn.disabled = isBase;
        r.lockBtn.setAttribute('aria-pressed', String(locked));
        r.lockBtn.title = locked ? t('cw.unlock') : t('cw.lock');
        r.lockBtn.setAttribute('aria-label', r.lockBtn.title);
        if (r.lockIcon !== locked) { r.lockBtn.replaceChildren(); r.lockBtn.append(h('span', { icon: locked ? 'lock' : 'unlock' })); r.lockIcon = locked; }
        r.dupBtn.disabled = full;
        r.delBtn.disabled = last;
        r.bright.disabled = locked;
        if (document.activeElement !== r.bright || !pending) r.bright.value = String(Math.round(colors[i].b * 100));
      });
      addBtn.disabled = state.items.length >= LIMITS.maxColors;
      strip.replaceChildren(...rgb.map((c, i) => h('button.cw-swatch', {
        type: 'button', role: 'listitem', title: rgbToHex(c), 'aria-label': rgbToHex(c),
        class: i === selected ? 'is-selected' : null,
        style: { background: rgbToHex(c) },
        onclick: () => { selected = i; persist(); render(); },
      })));
    }

    /* ------------------------------ the editor ----------------------------- */

    const editor = h('div.stack.tight');
    const modeSeg = segmented(COLOR_MODES.map((m) => ({ value: m, label: m.toUpperCase() })), s.mode, (m) => { s.mode = m; editorKey = ''; renderEditor(); });
    let editorKey = '';
    let fields = null;

    /** Edits the selected colour from RGB, keeping its hue when it turns grey
        (a grey has no hue, and its handle should not jump to red). */
    function editRgb(rgb) {
      const c = paletteColors(state)[selected];
      const w = rgbToWheel(rgb, state.wheel);
      live(moveColor(state, selected, w.s === 0 || w.b === 0 ? { ...w, h: c.h } : w));
    }

    function renderEditor() {
      const mode = COLOR_MODES.includes(s.mode) ? s.mode : 'rgb';
      const rgb = paletteRgb(state)[selected];
      const locked = state.items[selected]?.locked;
      const key = `${mode}/${selected}/${state.items.length}`;
      if (key !== editorKey) {
        editorKey = key;
        const hex = h('input', { type: 'text', spellcheck: 'false', autocomplete: 'off', maxlength: 7, 'aria-label': 'HEX' });
        hex.addEventListener('input', () => { const c = hexToRgb(hex.value); hex.classList.toggle('invalid', !c); if (c) editRgb(c); });
        hex.addEventListener('change', () => { settle(); hex.classList.remove('invalid'); });
        const channels = MODE_CHANNELS[mode].map(([ch, min, max]) => {
          const input = h('input', { type: 'number', min, max, step: mode === 'lab' ? 0.1 : 1, inputmode: 'decimal', 'aria-label': `${mode.toUpperCase()} ${ch}` });
          input.addEventListener('input', () => {
            const values = Object.fromEntries(fields.channels.map((f) => [f.ch, f.input.value]));
            if (fields.channels.some((f) => f.input.value === '' || !Number.isFinite(Number(f.input.value)))) return;
            editRgb(valuesToRgb(values, mode));
          });
          input.addEventListener('change', settle);
          return { ch, input, node: h('label.field.cw-channel', {}, ch.toUpperCase(), input) };
        });
        fields = { hex, channels };
        editor.replaceChildren(
          h('div.cw-editor-swatch'),
          h('div.cw-values', {},
            h('label.field.cw-channel.cw-hexfield', {}, 'HEX', hex),
            ...channels.map((c) => c.node)),
          h('div.row', {},
            h('button.btn.sm', { type: 'button', onclick: () => copy(rgbToHex(paletteRgb(state)[selected])) }, h('span', { icon: 'copy' }), t('cw.copyHex')),
            h('button.btn.sm', { type: 'button', onclick: () => copy(formatColor(paletteRgb(state)[selected], s.mode)) }, h('span', { icon: 'copy' }), t('cw.copyMode', { mode: mode.toUpperCase() }))),
        );
      }
      editor.firstChild.style.background = rgbToHex(rgb);
      editor.firstChild.style.color = ink(rgb);
      editor.firstChild.textContent = state.items[selected] && selected === state.baseIndex ? t('cw.isBase') : t('cw.handle', { n: selected + 1 });
      const active = document.activeElement;
      if (active !== fields.hex) { fields.hex.value = rgbToHex(rgb); fields.hex.classList.remove('invalid'); }
      const values = colorValues(rgb, mode);
      for (const f of fields.channels) {
        if (active !== f.input) f.input.value = String(values[f.ch]);
        f.input.disabled = !!locked;
      }
      fields.hex.disabled = !!locked;
    }

    /* ------------------------- colour vision, export ----------------------- */

    const cvdBox = h('div.stack.tight');
    function renderCvd(rgb) {
      cvdBox.replaceChildren(...CVD_TYPES.map((type) => h('div.cw-cvd-row', {},
        h('span.cw-cvd-name', { text: t(`cw.cvd.${type}`) }),
        h('div.cw-cvd-strip', {}, ...rgb.map((c) => {
          const sim = simulateCvd(c, type);
          return h('span.cw-cvd-swatch', { title: rgbToHex(sim), style: { background: rgbToHex(sim) } });
        })))));
    }

    const exportOut = h('pre.out.cw-export');
    const formatSeg = segmented(EXPORT_FORMATS.map((f) => ({ value: f, label: t(`cw.format.${f}`) })), s.format, (f) => { s.format = f; render(); });
    const exportText = () => exportPalette(paletteRgb(state), EXPORT_FORMATS.includes(s.format) ? s.format : 'hex');
    const EXT = { hex: 'txt', css: 'css', scss: 'scss', json: 'json' };

    /* -------------------------------- render ------------------------------- */

    function render() {
      selected = Math.min(Math.max(0, selected), state.items.length - 1);
      const colors = paletteColors(state), rgb = paletteRgb(state);
      ruleButtons.forEach((b, k) => b.setAttribute('aria-pressed', String(RULES[k] === state.rule)));
      ruleTitle.textContent = t(`cw.rule.${state.rule}`);
      ruleHint.textContent = t(`cw.ruleHint.${state.rule}`);
      for (const [k, b] of [...wheelSeg.children].entries()) b.setAttribute('aria-pressed', String(WHEELS[k] === state.wheel));
      spreadBox.hidden = !hasSpread(state.rule);
      if (!spreadBox.hidden) {
        spreadInput.max = String(state.rule === 'analogous' ? 60 : 90);
        if (document.activeElement !== spreadInput || !pending) spreadInput.value = String(state.spread);
        spreadOut.textContent = `${state.spread}°`;
      }
      undoBtn.disabled = !undo.length; redoBtn.disabled = !redo.length;
      renderWheel(colors, rgb);
      renderList();
      renderEditor();
      renderCvd(rgb);
      exportOut.textContent = exportText();
    }

    root.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z') return;
      if (e.target.closest('input, textarea')) return;
      e.preventDefault();
      if (e.shiftKey) travel(redo, undo); else travel(undo, redo);
    });

    /* ------------------------------- layout ------------------------------ */

    const harmonyPanel = h('div.stack', {},
      wbGroup(null, h('div.cw-head', {}, h('span', { text: t('cw.rules') }), ruleTitle), ruleBar, ruleHint),
      wbGroup(t('cw.wheelTitle'), wheelSeg, spreadBox));
    const colorsPanel = h('div.stack', {},
      list,
      h('div.stack.tight', {}, addBtn, h('p.wb-note', { text: t('cw.customNote') })));
    const selectedPanel = h('div.stack', {},
      wbGroup(null, h('div.row', {}, h('span.hint', { text: t('cw.mode') }), modeSeg)),
      editor);
    const a11yPanel = h('div.stack', {}, h('p.wb-note', { text: t('cw.cvdHint') }), cvdBox);
    const exportPanel = h('div.stack', {}, formatSeg, exportOut);
    const helpPanel = h('div.stack', {},
      h('p.wb-note', { text: t('cw.keyboardHint') }),
      h('p.wb-note', { text: t('cw.customNote') }));

    const wheelArea = h('div.cw-stage', {}, wheelBox, strip);
    const wb = workbench({
      id: 'color-wheel',
      railWidth: 340,
      sections: [
        { id: 'harmony', label: t('cw.sec.harmony'), icon: 'compass', body: harmonyPanel },
        { id: 'colors', label: t('cw.palette'), icon: 'palette', body: colorsPanel },
        { id: 'selected', label: t('cw.sec.selected'), icon: 'target', body: selectedPanel },
        { id: 'a11y', label: t('cw.sec.a11y'), icon: 'eye', body: a11yPanel },
        { id: 'export', label: t('wb.sec.export'), icon: 'download', body: exportPanel },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: helpPanel },
      ],
      actions: [
        h('button.btn', { type: 'button', onclick: () => copy(exportText()) }, h('span', { icon: 'copy' }), t('ui.copy')),
        h('button.btn.primary', {
          type: 'button',
          onclick: () => download(`palette.${EXT[s.format] ?? 'txt'}`, exportText(), 'text/plain;charset=utf-8'),
        }, h('span', { icon: 'download' }), t('cw.download')),
      ],
      bar: [undoBtn, redoBtn, shuffleBtn],
      stage: wheelArea,
    });
    // La roue prend le plus grand carré que laisse la zone, sous le nuancier.
    wb.onFit((w, hgt) => {
      const side = Math.max(160, Math.floor(Math.min(w - 32, hgt - strip.offsetHeight - 48)));
      wheelBox.style.width = `${side}px`;
    });
    root.append(wb.el);

    paintWheel(canvas, state.wheel);
    render();
  },
};
