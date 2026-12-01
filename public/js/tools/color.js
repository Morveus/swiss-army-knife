import { h, field, copy } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { parseColor, toHex, rgbToHsl, hslToRgb, rgbToHsv, rgbToCmyk, contrast } from '../lib/color.js';
import { t } from '../i18n.js';

const fmtRatio = (r) => `${r.toFixed(2)}:1`;

export default {
  id: 'color',
  mount(root) {
    const { s } = store('tool.color', { value: '#7c5cff', bg: '#0d0f16' });
    const swatch = h('div', { style: { minHeight: '92px', flex: '0 0 auto', borderRadius: 'var(--r-lg)', border: '1px solid var(--border)' } });
    const values = h('div.stack.tight');
    const shades = h('div.row', { style: { flexWrap: 'wrap' } });
    const contrastBox = h('div.stack.tight');

    const input = h('input', { type: 'text', spellcheck: 'false', value: s.value, placeholder: t('color.placeholder') });
    const picker = h('input', { type: 'color', value: '#7c5cff' });
    const bgInput = h('input', { type: 'text', spellcheck: 'false', value: s.bg, placeholder: t('color.bgPlaceholder') });
    const bgPicker = h('input', { type: 'color', value: '#0d0f16' });

    const line = (label, value) => h('div.row', { style: { gap: 'var(--sp-3)' } },
      h('span', { text: label, style: { minWidth: '82px', fontSize: '12.5px', color: 'var(--fg-muted)', fontWeight: '600' } }),
      h('code', { text: value, style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere' } }),
      h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(value) }));

    const render = () => {
      const c = parseColor(input.value);
      values.replaceChildren(); shades.replaceChildren(); contrastBox.replaceChildren();
      if (!c) { swatch.style.background = 'repeating-linear-gradient(45deg, var(--surface-2) 0 8px, var(--surface-3) 8px 16px)'; values.appendChild(h('div.out.err', { text: t('color.notRecognized') })); return; }
      const hex = toHex(c), hsl = rgbToHsl(c), hsv = rgbToHsv(c), cmyk = rgbToCmyk(c);
      swatch.style.background = hex;
      try { picker.value = hex.slice(0, 7); } catch { /* value not representable */ }
      values.append(
        line('HEX', hex),
        line('RGB', `rgb(${c.r} ${c.g} ${c.b}${c.a < 1 ? ` / ${c.a}` : ''})`),
        line('HSL', `hsl(${hsl.h} ${hsl.s}% ${hsl.l}%)`),
        line('HSV', `hsv(${hsv.h} ${hsv.s}% ${hsv.v}%)`),
        line(t('color.cmyk'), `cmyk(${cmyk.c}% ${cmyk.m}% ${cmyk.y}% ${cmyk.k}%)`),
      );

      for (const l of [95, 85, 72, 60, 50, 40, 30, 20, 12]) {
        const sh = toHex({ ...hslToRgb({ h: hsl.h, s: hsl.s, l }), a: 1 });
        shades.appendChild(h('button', {
          type: 'button', title: t('color.clickCopy', { hex: sh }), onclick: () => copy(sh),
          style: { width: '48px', height: '48px', background: sh, border: '1px solid var(--border)', borderRadius: 'var(--r-md)', cursor: 'pointer' },
        }));
      }

      const bg = parseColor(bgInput.value) || { r: 255, g: 255, b: 255, a: 1 };
      try { bgPicker.value = toHex(bg).slice(0, 7); } catch { /* same */ }
      const ratio = contrast(c, bg);
      const badge = (label, min) => h('span.chip', { class: ratio >= min ? 'ok' : 'danger', text: `${label} ${ratio >= min ? '✓' : '✗'}` });
      contrastBox.append(
        h('div', {
          text: t('color.sample'),
          style: { padding: 'var(--sp-4)', borderRadius: 'var(--r-md)', background: toHex(bg), color: toHex(c), fontSize: '18px', fontWeight: '600', border: '1px solid var(--border)' },
        }),
        h('div.row', {},
          h('span.chip.accent', { text: t('color.contrast', { ratio: fmtRatio(ratio) }) }),
          badge(t('color.aaNormal'), 4.5), badge(t('color.aaLarge'), 3),
          badge(t('color.aaaNormal'), 7), badge(t('color.aaaLarge'), 4.5)),
      );
    };

    input.addEventListener('input', () => { s.value = input.value; render(); });
    picker.addEventListener('input', () => { input.value = picker.value; s.value = picker.value; render(); });
    bgInput.addEventListener('input', () => { s.bg = bgInput.value; render(); });
    bgPicker.addEventListener('input', () => { bgInput.value = bgPicker.value; s.bg = bgPicker.value; render(); });

    const colorPanel = h('div.stack', {},
      h('div.row', {}, picker, h('div', { style: { flex: '1' } }, field(t('color.color'), input))));
    const contrastPanel = h('div.stack', {},
      h('div.row', {}, bgPicker, h('div', { style: { flex: '1' } }, field(t('color.bg'), bgInput))));

    const wb = workbench({
      id: 'color',
      sections: [
        { id: 'input', label: t('wb.sec.input'), icon: 'palette', body: colorPanel },
        { id: 'contrast', label: t('color.secContrast'), icon: 'eye', body: contrastPanel },
      ],
      stageScroll: 'scroll',
      stage: h('div.wb-flow', {},
        swatch,
        wbGroup(null, values),
        wbGroup(t('color.shades'), shades),
        wbGroup(t('color.wcag'), contrastBox)),
    });
    root.append(wb.el);
    render();
  },
};
