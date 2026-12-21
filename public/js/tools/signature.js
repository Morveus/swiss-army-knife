import { h, download, toast, segmented } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { t } from '../i18n.js';
import { canvasToBlob } from '../image-canvas.js';
import { resolution, sample, sheet } from '../lib/ballpoint.js';

const blue = '#16389f', black = '#191922';
const label = (key) => t('signature.' + key);

// Keep strokes through a remount (language, favourites), never in storage.
const strokes = [];
let paper, color = blue, size = 1;

export default {
  id: 'signature',
  mount(root) {
    const canvas = h('canvas', { tabindex: '0', 'aria-label': label('pad'), 'aria-describedby': 'signature-help' });
    const ctx = canvas.getContext('2d');
    const prompt = h('span.signature-prompt', { text: label('prompt') });
    const cursor = h('span.signature-cursor', { hidden: true });
    const pad = h('div.signature-pad', {}, canvas, prompt, cursor);
    const stage = h('div.signature-stage', {}, pad);
    const status = h('span.wb-note', { role: 'status' });
    let ink, frame, live, busy = false;

    const picker = h('input', { type: 'color', value: color, title: label('custom'),
      'aria-label': label('custom'), oninput: () => choose(picker.value) });
    const preset = (name, value) => h('button.btn', { type: 'button', onclick: () => choose(value) },
      h('span.signature-dot', { style: { backgroundColor: value } }), label(name));
    const presets = [preset('blue', blue), preset('black', black)];
    const custom = h('label.signature-custom', { title: label('custom') }, picker);
    const swatches = h('div.signature-inks', { role: 'group', 'aria-label': label('ink') }, presets, custom);
    function choose(value) {
      color = picker.value = value;
      presets.forEach((b, i) => b.setAttribute('aria-pressed', String(value === [blue, black][i])));
      custom.classList.toggle('selected', value !== blue && value !== black);
      paperTint();
    }
    // Pale inks need a contrasting preview. The paper never enters the PNG.
    function paperTint() {
      const pale = (hex) => {
        const [r, g, b] = hex.slice(1).match(/../g).map((v) => parseInt(v, 16));
        return 0.21 * r + 0.72 * g + 0.07 * b > 195;
      };
      pad.classList.toggle('tinted', pale(color) || strokes.some((s) => pale(s.color)));
    }
    choose(color);
    const tips = segmented([0.72, 1, 1.45].map((value, i) => ({
      value, label: label(['fine', 'medium', 'bold'][i]),
    })), size, (v) => { size = v; });
    tips.setAttribute('aria-label', label('tip'));

    const button = (text, icon, onclick) => h('button.btn', { type: 'button', icon, onclick }, text);
    const undo = button(label('undo'), 'undo', () => remove(1));
    const clear = button(label('clear'), 'trash', () => remove(strokes.length));
    const save = button(label('save'), 'download', () => exportInk(false));
    save.classList.add('primary');
    const copy = button(t('ui.copy'), 'copy', () => exportInk(true));
    copy.hidden = !navigator.clipboard?.write || typeof ClipboardItem !== 'function';

    const wb = workbench({
      id: 'signature',
      sections: [{ id: 'ink', label: label('ink'), body: [
        wbGroup(label('ink'), swatches),
        wbGroup(label('tip'), tips),
        h('div.signature-edit', {}, undo, clear),
        h('p#signature-help.wb-note', { text: label('help') }),
        h('p.wb-note', { text: label('local') }),
      ] }],
      stage, actions: [status, save, copy],
    });
    wb.el.classList.add('signature');
    root.append(wb.el);

    function update() {
      const empty = strokes.length === 0;
      prompt.hidden = !empty;
      undo.disabled = clear.disabled = empty || !!live;
      save.disabled = copy.disabled = empty || !!live || busy;
      const rect = ink?.crop();
      status.textContent = rect && !live ? t('signature.output', { w: rect.width, h: rect.height }) : label('transparent');
    }

    function paint() {
      frame = 0;
      ink.flush((image, x, y, w, h) => ctx.putImageData(image, 0, 0, x, y, w, h));
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(paint);
    }
    function replay() {
      ink.reset();
      for (const stroke of strokes) {
        const pen = ink.pen(stroke);
        stroke.points.forEach(pen.add);
        pen.finish();
      }
      schedule();
    }
    function fit() {
      const w = stage.clientWidth, h = stage.clientHeight;
      if (!w || !h) return;
      // Once marked, the sheet scales uniformly instead of stretching the
      // signature or resampling the ink when the viewport changes.
      if (!strokes.length) paper = { w, h, scale: resolution(w, h, window.devicePixelRatio || 1) };
      const zoom = Math.min(w / paper.w, h / paper.h);
      pad.style.width = paper.w * zoom + 'px';
      pad.style.height = paper.h * zoom + 'px';
      const width = Math.round(paper.w * paper.scale), height = Math.round(paper.h * paper.scale);
      if (!ink || canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        ink = sheet(ctx.createImageData(width, height), paper.scale);
        replay();
      }
      update();
    }
    wb.onFit(fit);
    update();

    function remove(count) {
      if (live || !count) return;
      strokes.splice(-count);
      paperTint();
      replay();
      if (!strokes.length) fit();
      update();
    }

    function add(e) {
      const { points } = live.stroke;
      const point = sample(points.at(-1), e);
      points.push(point);
      live.pen.add(point);
      schedule();
    }
    function begin(id) {
      const stroke = { color, size, seed: Math.floor(Math.random() * 0x7fffffff), points: [] };
      strokes.push(stroke);
      live = { id, stroke, pen: ink.pen(stroke) };
      update();
    }
    function finish() {
      live.pen.finish();
      live = null;
      schedule();
      update();
    }
    function pointer(e, box) {
      const x = (e.clientX - box.left) * paper.w / box.width;
      const y = (e.clientY - box.top) * paper.h / box.height;
      add({ x, y, time: e.timeStamp, type: e.pointerType, pressure: e.pressure, tiltX: e.tiltX, tiltY: e.tiltY });
    }
    canvas.addEventListener('pointerdown', (e) => {
      if (!ink || live || e.button !== 0 || !e.isPrimary) return;
      e.preventDefault();
      canvas.focus({ preventScroll: true });
      cursor.hidden = true;
      try { canvas.setPointerCapture(e.pointerId); } catch { /* The pointer has already left the device. */ }
      begin(e.pointerId);
      pointer(e, canvas.getBoundingClientRect());
    });
    canvas.addEventListener('pointermove', (e) => {
      if (live?.id !== e.pointerId) return;
      const raw = e.getCoalescedEvents?.();
      const box = canvas.getBoundingClientRect();
      for (const point of raw?.length ? raw : [e]) pointer(point, box);
    });
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      canvas.addEventListener(event, (e) => {
        if (live?.id !== e.pointerId) return;
        if (event === 'pointerup') pointer(e, canvas.getBoundingClientRect());
        finish();
      });
    }
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    // Keyboard drawing. Space lowers or lifts the pen, arrows move it.
    let x = 0.5, y = 0.5;
    canvas.addEventListener('keydown', (e) => {
      if (!ink || (live && live.id !== 'keys')) return;
      const dir = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!dir && e.key !== ' ') return;
      e.preventDefault();
      if (dir) {
        const step = e.shiftKey ? 10 : 2;
        x = Math.max(0, Math.min(1, x + dir[0] * step / paper.w));
        y = Math.max(0, Math.min(1, y + dir[1] * step / paper.h));
      } else if (!e.repeat) {
        if (live) finish();
        else begin('keys');
      }
      cursor.hidden = false;
      cursor.style.left = x * 100 + '%';
      cursor.style.top = y * 100 + '%';
      if (live) add({ x: x * paper.w, y: y * paper.h, time: e.timeStamp });
    });
    canvas.addEventListener('blur', () => {
      cursor.hidden = true;
      if (live?.id === 'keys') finish();
    });
    function shortcut(e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey && !e.target.closest('input, textarea, [contenteditable]')) {
        e.preventDefault();
        remove(1);
      }
    }
    document.addEventListener('keydown', shortcut);
    root.addEventListener('sak:unmount', () => {
      document.removeEventListener('keydown', shortcut);
      if (live) finish();
      cancelAnimationFrame(frame);
      canvas.width = 0;
      ink = null;
    });

    async function exportInk(toClipboard) {
      const rect = ink.crop();
      if (!rect || busy || live) return;
      busy = true;
      update();
      const out = h('canvas', { width: rect.width, height: rect.height });
      try {
        cancelAnimationFrame(frame);
        paint();
        out.getContext('2d').drawImage(canvas, -rect.x, -rect.y);
        const png = canvasToBlob(out, 'image/png');
        if (toClipboard) {
          try {
            await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
            toast(t('ui.copied'));
          } catch {
            await png.catch(() => {});
            toast(t('ui.copyRefused'), 'err');
          }
        } else download('signature.png', await png, 'image/png');
      } catch {
        toast(label('error'), 'err');
      } finally {
        out.width = 0;
        busy = false;
        update();
      }
    }
  },
};
