import { h, field, copy, download, toast, switchBox, segmented } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import {
  LIMITS, PRESETS, PRESET_GROUPS, presetById, FONT_STACKS, fontStackById,
  render as renderPlaceholder, fileName, defaultLabel, clampDim, clampFont,
} from '../lib/placeholder.js';

const NS = 'http://www.w3.org/2000/svg';

/** The same image as `buildSvg`, but built node by node. The string version
    exists to be copied; this one exists to be displayed, and it never goes
    through an HTML sink. */
function svgNode(o) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('xmlns', NS);
  svg.setAttribute('width', String(o.width));
  svg.setAttribute('height', String(o.height));
  svg.setAttribute('viewBox', `0 0 ${o.width} ${o.height}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', o.text);

  const title = document.createElementNS(NS, 'title');
  title.textContent = o.text;
  svg.appendChild(title);

  const rect = document.createElementNS(NS, 'rect');
  rect.setAttribute('width', String(o.width));
  rect.setAttribute('height', String(o.height));
  rect.setAttribute('fill', o.background);
  svg.appendChild(rect);

  if (o.showText && o.text) {
    const text = document.createElementNS(NS, 'text');
    text.setAttribute('x', String(o.width / 2));
    text.setAttribute('y', String(o.height / 2));
    text.setAttribute('fill', o.color);
    text.setAttribute('font-family', o.fontFamily);
    text.setAttribute('font-size', String(o.fontSize));
    text.setAttribute('font-weight', '600');
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('dominant-baseline', 'central');
    text.textContent = o.text;
    svg.appendChild(text);
  }
  return svg;
}

export default {
  id: 'placeholder',
  mount(root) {
    const { s } = store('tool.placeholder', {
      width: 600, height: 400, background: '#cccccc', color: '#333333',
      text: '', showText: true, font: 'sans', autoSize: true, fontSize: 48,
      preset: 'custom',
    });

    /* ------------------------------ Controls ------------------------------ */
    const width = h('input', { type: 'number', min: String(LIMITS.minDim), max: String(LIMITS.maxDim), value: String(s.width) });
    const height = h('input', { type: 'number', min: String(LIMITS.minDim), max: String(LIMITS.maxDim), value: String(s.height) });
    const bg = h('input', { type: 'color', value: s.background });
    const bgText = h('input', { type: 'text', spellcheck: 'false', value: s.background, placeholder: '#cccccc' });
    const fg = h('input', { type: 'color', value: s.color });
    const fgText = h('input', { type: 'text', spellcheck: 'false', value: s.color, placeholder: '#333333' });
    const label = h('input', { type: 'text', spellcheck: 'false', value: s.text, maxlength: String(LIMITS.maxText), placeholder: defaultLabel(s.width, s.height) });
    const fontSize = h('input', { type: 'number', min: String(LIMITS.minFont), max: String(LIMITS.maxFont), value: String(s.fontSize), disabled: s.autoSize });

    const font = h('select', {}, ...FONT_STACKS.map((f) =>
      h('option', { value: f.id, text: t(`ph.font.${f.id}`), selected: s.font === f.id })));

    const preset = h('select', {}, h('option', { value: 'custom', text: t('ph.preset.custom'), selected: s.preset === 'custom' }));
    for (const group of PRESET_GROUPS) {
      const og = h('optgroup', { label: t(`ph.group.${group}`) });
      for (const p of PRESETS.filter((x) => x.group === group)) {
        og.appendChild(h('option', { value: p.id, text: `${t(`ph.preset.${p.id}`)} · ${p.w}×${p.h}`, selected: s.preset === p.id }));
      }
      preset.appendChild(og);
    }

    /* ------------------------------ Outputs ------------------------------- */
    // The work area shows one view at a time: fitted to the area, or at real size (scrolling).
    const fitted = h('div', { style: { position: 'absolute', inset: '0', display: 'grid', placeItems: 'center', padding: 'var(--sp-3)', overflow: 'hidden' } });
    const actual = h('div', { style: { position: 'absolute', inset: '0', display: 'none', overflow: 'auto', placeItems: 'start', justifyContent: 'safe center', padding: 'var(--sp-3)' } });
    const chips = h('div.row', { style: { flexWrap: 'wrap' } });
    const outSvg = h('div.out', { style: { maxHeight: '220px', overflow: 'auto' } });
    const outUri = h('div.out', { style: { maxHeight: '120px', overflow: 'auto', overflowWrap: 'anywhere' } });
    const outTag = h('div.out', { style: { maxHeight: '120px', overflow: 'auto', overflowWrap: 'anywhere' } });
    const scaleChip = h('span.chip');

    let current = null;

    const updateScale = () => {
      if (!current) return;
      const aw = fitted.clientWidth - 2 * 12;
      const ah = fitted.clientHeight - 2 * 12;
      const ratio = aw > 0 && ah > 0 ? Math.min(1, aw / current.width, ah / current.height) : 1;
      scaleChip.textContent = t('ph.scale', { n: Math.round(ratio * 100) });
    };

    const draw = () => {
      const options = {
        width: s.width, height: s.height, background: s.background, color: s.color,
        text: s.text, showText: s.showText, fontFamily: fontStackById(s.font),
        autoFontSize: s.autoSize, fontSize: s.fontSize,
      };
      current = renderPlaceholder(options);

      const small = svgNode(current);
      small.setAttribute('width', '100%');
      small.setAttribute('height', '100%');
      small.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      small.style.maxWidth = `${current.width}px`;
      small.style.maxHeight = `${current.height}px`;
      small.style.borderRadius = 'var(--r-md)';
      fitted.replaceChildren(small);

      const full = svgNode(current);
      full.style.flex = '0 0 auto';
      actual.replaceChildren(full);

      chips.replaceChildren(
        h('span.chip.accent', { text: t('ph.dimensions', { w: current.width, h: current.height }) }),
        h('span.chip', { text: t('ph.weight', { n: num(current.bytes) }) }),
        h('span.chip', { text: t('ph.fontSizeChip', { n: current.fontSize }) }),
        scaleChip,
      );
      outSvg.textContent = current.svg;
      outUri.textContent = current.cssUrl;
      outTag.textContent = current.imgTag;
      label.placeholder = defaultLabel(current.width, current.height);
      fontSize.disabled = !!s.autoSize;
      if (s.autoSize) fontSize.value = String(current.fontSize);
      updateScale();
    };

    /* ------------------------------- Wiring ------------------------------- */
    const setDims = (w, hgt) => {
      s.width = clampDim(w, s.width);
      s.height = clampDim(hgt, s.height);
      width.value = String(s.width);
      height.value = String(s.height);
      draw();
    };

    for (const [el, key] of [[width, 'width'], [height, 'height']]) {
      el.addEventListener('input', () => {
        s[key] = clampDim(el.value, s[key]);
        s.preset = 'custom'; preset.value = 'custom';
        draw();
      });
      el.addEventListener('blur', () => { el.value = String(s[key]); });
    }

    preset.addEventListener('change', () => {
      s.preset = preset.value;
      const p = presetById(preset.value);
      if (p) setDims(p.w, p.h); else draw();
    });

    const pair = (picker, text, key) => {
      picker.addEventListener('input', () => { s[key] = picker.value; text.value = picker.value; draw(); });
      text.addEventListener('input', () => {
        s[key] = text.value;
        try { picker.value = text.value; } catch { /* not a value the picker can show */ }
        draw();
      });
    };
    pair(bg, bgText, 'background');
    pair(fg, fgText, 'color');

    label.addEventListener('input', () => { s.text = label.value; draw(); });
    font.addEventListener('change', () => { s.font = font.value; draw(); });
    fontSize.addEventListener('input', () => { s.fontSize = clampFont(fontSize.value, s.fontSize); draw(); });

    const swap = h('button.btn.ghost', {
      type: 'button', icon: 'refresh', title: t('ph.swap'),
      onclick: () => { s.preset = 'custom'; preset.value = 'custom'; setDims(s.height, s.width); },
    }, t('ph.swap'));

    const outRow = (title, node, getter) => wbGroup(null,
      h('div.row', { style: { justifyContent: 'space-between' } },
        h('span.wb-group-title', { text: title }),
        h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(getter()) })),
      node);

    const viewSeg = segmented([
      { value: 'fitted', label: t('ph.fitted') },
      { value: 'actual', label: t('ph.actual') },
    ], 'fitted', (v) => {
      fitted.style.display = v === 'fitted' ? 'grid' : 'none';
      actual.style.display = v === 'actual' ? 'grid' : 'none';
    });

    const wb = workbench({
      id: 'placeholder',
      sections: [
        { id: 'image', label: t('wb.sec.image'), icon: 'image', body: h('div.stack', {},
          field(t('ph.preset'), preset),
          h('div.grid2', {}, field(t('ph.width'), width), field(t('ph.height'), height)),
          h('div.row', {}, swap)) },
        { id: 'style', label: t('wb.sec.style'), icon: 'palette', body: h('div.stack', {},
          h('div.row', {}, bg, h('div', { style: { flex: '1' } }, field(t('ph.background'), bgText))),
          h('div.row', {}, fg, h('div', { style: { flex: '1' } }, field(t('ph.color'), fgText))),
          field(t('ph.text'), label, t('ph.textHint')),
          switchBox(t('ph.showText'), s.showText, (v) => { s.showText = v; draw(); }),
          h('div.grid2', {}, field(t('ph.font'), font), field(t('ph.fontSize'), fontSize)),
          switchBox(t('ph.autoSize'), s.autoSize, (v) => { s.autoSize = v; draw(); })) },
        { id: 'export', label: t('wb.sec.export'), icon: 'code', body: h('div.stack', {},
          outRow(t('ph.svgCode'), outSvg, () => current?.svg),
          outRow(t('ph.dataUri'), outUri, () => current?.cssUrl),
          outRow(t('ph.imgTag'), outTag, () => current?.imgTag)) },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'download', onclick: () => (current ? download(fileName(current), current.svg, 'image/svg+xml') : toast(t('ph.nothing'), 'err')) }, t('ph.download')),
        h('button.btn.ghost', { type: 'button', icon: 'copy', onclick: () => copy(current?.svg, t('ph.svgCopied')) }, t('ph.copySvg')),
      ],
      bar: [viewSeg, chips],
      stage: h('div', { style: { position: 'absolute', inset: '0' } }, fitted, actual),
    });
    wb.onFit(updateScale);
    root.append(wb.el);

    if (typeof ResizeObserver === 'function') new ResizeObserver(updateScale).observe(fitted);
    draw();
  },
};
