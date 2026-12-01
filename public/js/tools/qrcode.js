import { h, field, download, toast, copy, switchBox } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { TYPES, fieldsOf, secretKeys, defaults, buildPayload, parsePayload, detectType } from '../lib/qr-payload.js';
import { qrSvg, svgToString, svgToPng } from '../lib/qr-svg.js';

/** A payload carrying a secret must not be written to storage — neither the
    field itself, nor the string that contains it once assembled. */
const holdsSecret = (text) => secretKeys(detectType(text)).length > 0;

export default {
  id: 'qrcode',
  mount(root) {
    const { s } = store('tool.qrcode', {
      text: 'https://swissarmy.morve.us', ec: 'M', margin: 4, fg: '#000000', bg: '#ffffff',
      type: 'text', values: {},
    });
    if (!TYPES.includes(s.type)) s.type = 'text';
    // Secrets live here, and only here: never in `s`, therefore never in
    // localStorage. Reloading the page loses them, which is the point.
    const secrets = {};

    const preview = h('div.wb-center');
    const info = h('div.row');
    const note = h('div.out.err', { hidden: true });
    const form = h('div.stack');
    const manualChip = h('span.chip', { text: t('qr.edited') });
    let currentSvg = null;
    let manual = false;

    const ta = h('textarea', { spellcheck: 'false', value: s.text, placeholder: t('qr.placeholder'), rows: '4' });
    const typeSel = h('select', {}, ...TYPES.map((v) => h('option', { value: v, text: t(`qr.type.${v}`), selected: s.type === v })));
    const ec = h('select', {}, ...['L', 'M', 'Q', 'H']
      .map((v) => h('option', { value: v, text: t(`qr.ec${v}`), selected: s.ec === v })));
    const margin = h('input', { type: 'number', min: '0', max: '16', value: String(s.margin) });
    const fg = h('input', { type: 'color', value: s.fg });
    const bg = h('input', { type: 'color', value: s.bg });

    /* Persisted values of a type, secrets excluded. `s.values` comes from
       storage: it is read key by key, never spread wholesale. */
    const stateOf = (type) => {
      const saved = s.values && typeof s.values === 'object' ? s.values[type] : null;
      const out = defaults(type);
      for (const f of fieldsOf(type)) {
        if (f.secret) { out[f.key] = secrets[`${type}.${f.key}`] ?? ''; continue; }
        const v = saved && typeof saved === 'object' ? saved[f.key] : undefined;
        if (v !== undefined && v !== null) out[f.key] = f.input === 'checkbox' ? !!v : String(v);
      }
      return out;
    };

    const remember = (type, key, value, secret) => {
      if (secret) { secrets[`${type}.${key}`] = value; return; }
      const all = { ...(s.values && typeof s.values === 'object' ? s.values : {}) };
      all[type] = { ...(all[type] && typeof all[type] === 'object' ? all[type] : {}), [key]: value };
      s.values = all;
    };

    const setNote = (msg) => { note.textContent = msg ?? ''; note.hidden = !msg; };

    /** Assembles the payload from the form and pours it into the text area. */
    const compose = () => {
      setNote('');
      const type = s.type;
      if (type === 'text') { manual = false; syncChip(); render(); return; }
      try {
        ta.value = buildPayload(type, stateOf(type));
        manual = false;
        persistText();
      } catch (e) {
        ta.value = '';
        setNote(e.message);
      }
      syncChip();
      render();
    };

    /** The string may be edited by hand; it is only persisted when harmless. */
    const persistText = () => { s.text = holdsSecret(ta.value) ? '' : ta.value; };

    const syncChip = () => { manualChip.hidden = !manual; };

    const controlFor = (type, f, values) => {
      const label = t(`qr.f.${f.key}`);
      if (f.input === 'checkbox') {
        return switchBox(label, !!values[f.key], (checked) => { remember(type, f.key, checked, f.secret); compose(); });
      }
      let el;
      if (f.input === 'select') {
        el = h('select', {}, ...f.options.map((o) => h('option', { value: o, text: t(`qr.opt.${o}`) || o, selected: values[f.key] === o })));
      } else if (f.input === 'textarea') {
        el = h('textarea', { spellcheck: 'false', rows: '3', value: values[f.key] });
      } else if (f.input === 'password') {
        el = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', value: values[f.key] });
      } else {
        el = h('input', { type: f.input === 'datetime-local' ? 'datetime-local' : 'text', spellcheck: 'false', value: values[f.key] });
      }
      const push = () => { remember(type, f.key, el.value, f.secret); compose(); };
      el.addEventListener('input', push);
      el.addEventListener('change', push);
      return field(label, el, f.secret ? t('qr.secretHint') : undefined);
    };

    /** Rebuilds the form for the current type. Nothing here is HTML. */
    const buildForm = () => {
      const type = s.type;
      form.replaceChildren();
      if (type === 'text') return;                 // the payload box *is* the form
      const values = stateOf(type);
      const rows = fieldsOf(type).map((f) => {
        const node = controlFor(type, f, values);
        return node.classList.contains('switch') ? h('div.field', {}, node) : node;
      });
      // Two columns for the long forms, a single one for the short ones.
      for (let i = 0; i < rows.length; i += 2) {
        form.appendChild(rows.length > 3 && rows[i + 1]
          ? h('div.grid2', {}, rows[i], rows[i + 1])
          : h('div.stack.tight', {}, rows[i], rows[i + 1] ?? null));
      }
    };

    const render = () => {
      preview.replaceChildren(); info.replaceChildren(); currentSvg = null;
      const text = ta.value;
      if (!text) { preview.appendChild(h('div.empty', { text: t('qr.empty') })); return; }
      try {
        const { svg, modules, size } = qrSvg(text, { ec: s.ec, margin: Math.min(16, Math.max(0, Number(s.margin) || 0)), fg: s.fg, bg: s.bg });
        svg.classList.add('wb-fit');
        svg.style.width = '100%'; svg.style.height = '100%'; svg.style.maxWidth = '560px'; svg.style.maxHeight = '100%';
        svg.style.borderRadius = 'var(--r-md)';
        currentSvg = svg;
        preview.appendChild(svg);
        info.append(h('span.chip.accent', { text: t('qr.modules', { n: modules }) }),
          h('span.chip', { text: t('qr.bytes', { n: num(new Blob([text]).size) }) }),
          h('span.chip', { text: t('qr.size', { n: size }) }));
      } catch (e) {
        preview.appendChild(h('div.out.err', { text: t('qr.tooLong', { msg: e.message }) }));
      }
    };

    /** Reads the hand-edited string back into the form: the same decoding the
        QR reader will use, which is what keeps the two directions honest. */
    const readBack = () => {
      let parsed;
      try { parsed = parsePayload(ta.value); }
      catch (e) { setNote(e.message); return; }
      s.type = parsed.type;
      typeSel.value = parsed.type;
      for (const f of fieldsOf(parsed.type)) remember(parsed.type, f.key, parsed.values[f.key], f.secret);
      buildForm();
      compose();
      toast(t('qr.readBack', { type: t(`qr.type.${parsed.type}`) }));
    };

    ta.addEventListener('input', () => {
      manual = s.type !== 'text';
      persistText();
      syncChip();
      render();
    });
    typeSel.addEventListener('change', () => {
      s.type = TYPES.includes(typeSel.value) ? typeSel.value : 'text';
      buildForm();
      compose();
    });
    for (const [el, key] of [[ec, 'ec'], [margin, 'margin'], [fg, 'fg'], [bg, 'bg']]) {
      el.addEventListener('input', () => { s[key] = el.type === 'number' ? Number(el.value) : el.value; render(); });
      el.addEventListener('change', () => { s[key] = el.type === 'number' ? Number(el.value) : el.value; render(); });
    }

    const svgText = () => svgToString(currentSvg);

    const savePng = () => {
      if (!currentSvg) return toast(t('qr.nothingToExport'), 'err');
      svgToPng(currentSvg)
        .then((blob) => download('qrcode.png', blob, 'image/png'))
        .catch(() => toast(t('qr.pngFailed'), 'err'));
    };

    const contentPanel = h('div.stack', {},
      field(t('qr.type'), typeSel),
      form,
      note,
      field(t('qr.content'), ta, t('qr.payloadHint')),
      h('div.row', { style: { flexWrap: 'wrap' } },
        h('button.btn.sm.ghost', { type: 'button', icon: 'refresh', onclick: readBack }, t('qr.readBackBtn')),
        h('button.btn.sm.ghost', { type: 'button', icon: 'copy', onclick: () => copy(ta.value) }, t('qr.copyPayload')),
        manualChip,
      ));
    const stylePanel = h('div.stack', {},
      wbGroup(null, h('div.grid2', {}, field(t('qr.ec'), ec), field(t('qr.margin'), margin))),
      wbGroup(null, h('div.grid2', {}, field(t('qr.fg'), fg), field(t('qr.bg'), bg))));

    const wb = workbench({
      id: 'qrcode',
      sections: [
        { id: 'input', label: t('wb.sec.input'), icon: 'qr', body: contentPanel },
        { id: 'style', label: t('wb.sec.style'), icon: 'palette', body: stylePanel },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'download', onclick: () => currentSvg ? download('qrcode.svg', svgText(), 'image/svg+xml') : toast(t('qr.nothingToExport'), 'err') }, 'SVG'),
        h('button.btn', { type: 'button', icon: 'image', onclick: savePng }, t('qr.png')),
        h('button.btn.ghost', { type: 'button', icon: 'copy', onclick: () => copy(svgText(), t('qr.svgCopied')) }, t('qr.copySvg')),
      ],
      bar: info,
      stage: preview,
    });
    root.append(wb.el);

    buildForm();
    syncChip();
    if (s.type === 'text') render(); else compose();
  },
};
