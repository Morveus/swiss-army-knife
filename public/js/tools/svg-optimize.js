/* SVG optimiser, and data URI.

   Two rules govern this file:

   1. The optimised document is *never* inserted into the page. It reaches the
      preview through `img.src`, and a data URI in an `<img>` is a picture: no
      script of the document runs, no reference of the document is fetched.
      The only sink is `img.src`, and what goes in it is built by
      `toDataUri()`, whose output always starts with `data:image/svg+xml,` —
      checked again here, right before the assignment.
   2. Everything else is text. Chips, code, the URI: `textContent`, through
      `h()`. There is no `innerHTML` anywhere in this module.

   The optimiser itself lives in `lib/svg.js` and knows nothing of the DOM. */

import { h, output, copy, toast, download, bytes, debounce, segmented } from '../ui.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';
import { store } from '../store.js';
import { t, tn } from '../i18n.js';
import { analyse, LIMITS, SvgError } from '../lib/svg.js';

const TABS = ['svg', 'uri', 'css'];

const SAMPLE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" '
  + 'stroke="currentColor" stroke-width="2.000000" stroke-linecap="round">\n'
  + '  <!-- a heart, as an editor would write it -->\n'
  + '  <path id="unused" d="M 12.000000 20.500000 L 3.500000 12.000000 '
  + 'A 4.900000 4.900000 0 0 1 12.000000 6.500000 A 4.900000 4.900000 0 0 1 '
  + '20.500000 12.000000 Z" fill-opacity="1"/>\n</svg>\n';

/** The counts worth showing, in the order they are shown. */
const CLEANED = [
  ['comments', 'svgo.cutComments'],
  ['metadata', 'svgo.cutMetadata'],
  ['editorAttrs', 'svgo.cutEditorAttrs'],
  ['namespaces', 'svgo.cutNamespaces'],
  ['unusedIds', 'svgo.cutIds'],
  ['defaultAttrs', 'svgo.cutDefaults'],
  ['emptyNodes', 'svgo.cutEmpty'],
];

/** What was taken out for safety, which is reported apart and in red. */
const THREATS = [
  ['scripts', 'svgo.cutScripts'],
  ['events', 'svgo.cutEvents'],
  ['foreignObjects', 'svgo.cutForeign'],
  ['externals', 'svgo.cutExternals'],
];

export default {
  id: 'svg-optimize',
  mount(root) {
    const { s } = store('tool.svg-optimize', {
      input: '',
      tab: 'svg',
      precision: 2,
      minify: true,
      removeComments: true,
      removeMetadata: true,
      removeUnusedIds: true,
      removeDefaultAttrs: true,
      removeTitles: false,
      removeDimensions: false,
      view: 'code',
    });
    if (!TABS.includes(s.tab)) s.tab = 'svg';

    /* -------------------------------- DOM -------------------------------- */
    const fileInput = h('input', { type: 'file', accept: 'image/svg+xml,.svg', style: { display: 'none' } });
    const ta = h('textarea', { spellcheck: 'false', value: s.input, placeholder: t('svgo.placeholder') });
    ta.style.fontFamily = 'var(--font-mono)';
    const out = output(t('svgo.empty'));
    const sizes = h('div.row', { style: { flexWrap: 'wrap' } });
    const cleaned = h('div.row', { style: { flexWrap: 'wrap' } });
    const threats = h('div.row', { style: { flexWrap: 'wrap' } });

    const preview = h('img', {
      alt: t('svgo.previewAlt'),
      style: {
        width: '100%', flex: '1 1 auto', minHeight: '0', objectFit: 'contain', display: 'none',
        borderRadius: 'var(--r-md)', border: '1px solid var(--border-soft)',
        background: 'var(--surface-2)', padding: 'var(--sp-2)',
      },
    });
    const previewNote = h('p.hint', {
      style: { fontSize: '12px', color: 'var(--fg-dim)', margin: '0' },
      text: t('svgo.previewHint'),
    });

    /* ------------------------------- render ------------------------------- */
    const chip = (kind, key, n) => h(`span.chip${kind}`, { text: tn(key, n) });

    const render = () => {
      sizes.replaceChildren();
      cleaned.replaceChildren();
      threats.replaceChildren();
      preview.removeAttribute('src');

      const text = ta.value;
      if (!text.trim()) { out.set(''); return; }

      let res;
      try {
        res = analyse(text, {
          precision: s.precision,
          minify: !!s.minify,
          removeComments: !!s.removeComments,
          removeMetadata: !!s.removeMetadata,
          removeUnusedIds: !!s.removeUnusedIds,
          removeDefaultAttrs: !!s.removeDefaultAttrs,
          removeTitles: !!s.removeTitles,
          removeDimensions: !!s.removeDimensions,
        });
      } catch (e) {
        out.set(e && e.message ? e.message : String(e), true);
        sizes.appendChild(h('span.chip.danger', {
          text: e instanceof SvgError ? t('svgo.refused') : t('svgo.invalid'),
        }));
        return;
      }

      out.set(s.tab === 'svg' ? res.svg : (s.tab === 'uri' ? res.dataUri : `background-image: url("${res.dataUri}");`));

      const pct = Math.round(res.ratio * 1000) / 10;
      sizes.append(
        h('span.chip.ok', { text: t('svgo.valid') }),
        h('span.chip', { text: t('svgo.before', { n: bytes(res.before) }) }),
        h('span.chip', { text: t('svgo.after', { n: bytes(res.after) }) }),
        h(`span.chip.${res.saved > 0 ? 'accent' : ''}`, {
          text: res.saved >= 0 ? t('svgo.saved', { n: pct }) : t('svgo.grew', { n: -pct }),
        }),
        h('span.chip', { text: t('svgo.uriBytes', { n: bytes(res.dataUriBytes) }) }),
        h('span.chip', { text: t('svgo.b64Bytes', { n: bytes(res.base64Bytes) }) }),
      );

      for (const [key, label] of CLEANED) {
        if (res.report[key]) cleaned.appendChild(chip('', label, res.report[key]));
      }
      if (res.report.doctype) cleaned.appendChild(h('span.chip', { text: t('svgo.cutDoctype') }));
      if (!cleaned.children.length) cleaned.appendChild(h('span.chip', { text: t('svgo.nothingToClean') }));

      let dangerous = 0;
      for (const [key, label] of THREATS) {
        if (!res.report[key]) continue;
        dangerous += res.report[key];
        threats.appendChild(chip('.danger', label, res.report[key]));
      }
      threats.appendChild(h('span.chip.ok', { text: dangerous ? t('svgo.neutralised') : t('svgo.noThreat') }));

      // The one sink of this module. `toDataUri` cannot produce anything else,
      // and the assignment is guarded all the same.
      if (res.dataUri.startsWith('data:image/svg+xml,')) {
        preview.src = res.dataUri;
      }
    };

    /* -------------------------------- input ------------------------------- */
    // Un mégaoctet de SVG optimisé à chaque frappe figerait l'onglet : la
    // persistance reste immédiate, le calcul attend la fin de la saisie.
    const later = debounce(render, 160);
    ta.addEventListener('input', () => { s.input = ta.value; later(); });

    const load = async (file) => {
      if (!file) return;
      if (file.size > LIMITS.chars) { toast(t('svgo.tooBig', { n: bytes(LIMITS.chars) }), 'err'); return; }
      let text;
      try { text = await file.text(); }
      catch { toast(t('svgo.readFailed'), 'err'); return; }
      ta.value = text;
      s.input = text;
      render();
      toast(t('svgo.loaded', { name: file.name.slice(0, 60) }));
    };

    const pick = () => fileInput.click();
    fileInput.addEventListener('change', () => { load(fileInput.files?.[0]); fileInput.value = ''; });

    /* ------------------------------- controls ----------------------------- */
    const toggle = (key, label) => {
      const input = h('input', {
        type: 'checkbox', checked: !!s[key],
        onchange: (e) => { s[key] = e.target.checked; render(); },
      });
      return h('label.switch', {}, input, h('span.track', {}, h('span.thumb')), h('span', { text: t(label) }));
    };

    const precisionChip = h('span.chip.accent', { text: t('svgo.precision', { n: s.precision }) });
    const precision = h('input', {
      type: 'range', min: '0', max: '5', step: '1', value: String(s.precision),
      style: { width: '100%' },
    });
    precision.addEventListener('input', () => {
      s.precision = Number(precision.value) || 0;
      precisionChip.textContent = t('svgo.precision', { n: s.precision });
      render();
    });

    // Le volet de droite montre l'aperçu, ou le résultat dans l'un des trois formats.
    const showView = () => {
      const isPreview = s.view === 'preview';
      preview.style.display = isPreview ? 'block' : 'none';
      out.hidden = isPreview;
      previewNote.hidden = !isPreview;
    };
    const viewSeg = segmented(
      [{ value: 'preview', label: t('svgo.preview') }, ...TABS.map((tab) => ({ value: tab, label: t(`svgo.tab.${tab}`) }))],
      s.view === 'preview' ? 'preview' : s.tab,
      (value) => {
        if (value === 'preview') s.view = 'preview';
        else { s.view = 'code'; s.tab = value; render(); }
        showView();
      },
    );

    const filename = () => (s.tab === 'svg' ? 'optimized.svg' : (s.tab === 'css' ? 'background.css' : 'data-uri.txt'));
    const mime = () => (s.tab === 'svg' ? 'image/svg+xml' : (s.tab === 'css' ? 'text/css' : 'text/plain'));

    const filePanel = h('div.stack', {},
      wbGroup(null,
        h('button.btn', { type: 'button', icon: 'upload', onclick: pick }, t('svgo.openFile')),
        h('div.row', { style: { flexWrap: 'wrap' } },
          h('button.btn.sm.ghost', {
            type: 'button', icon: 'wand',
            onclick: () => { ta.value = SAMPLE; s.input = SAMPLE; render(); },
          }, t('svgo.sample')),
          h('button.btn.sm.ghost', {
            type: 'button', icon: 'trash',
            onclick: () => { ta.value = ''; s.input = ''; render(); ta.focus(); },
          }, t('svgo.clear')))),
      h('p.wb-note', { text: `${t('svgo.dropTitle')} ${t('svgo.dropHint')}` }));
    const optionsPanel = h('div.stack', {},
      wbGroup(null, h('div.row', {}, precisionChip), precision),
      wbGroup(null,
        toggle('minify', 'svgo.optMinify'),
        toggle('removeComments', 'svgo.optComments'),
        toggle('removeMetadata', 'svgo.optMetadata'),
        toggle('removeUnusedIds', 'svgo.optIds'),
        toggle('removeDefaultAttrs', 'svgo.optDefaults'),
        toggle('removeTitles', 'svgo.optTitles'),
        toggle('removeDimensions', 'svgo.optDimensions')));
    const detailsPanel = h('div.stack', {}, wbGroup(null, cleaned), wbGroup(null, threats));
    const helpPanel = h('div.stack', {},
      ...['hintSafety', 'hintUri', 'hintDefaults'].map((key) => h('p.wb-note', { text: t(`svgo.${key}`) })));

    const wb = workbench({
      id: 'svg-optimize',
      sections: [
        { id: 'file', label: t('wb.sec.file'), icon: 'file', body: filePanel },
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: optionsPanel },
        { id: 'details', label: t('wb.sec.details'), icon: 'shield', body: detailsPanel },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: helpPanel },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('ui.copy')),
        h('button.btn', {
          type: 'button', icon: 'download',
          onclick: () => (out.textContent
            ? download(filename(), out.textContent, mime())
            : toast(t('svgo.nothingToDownload'), 'err')),
        }, t('svgo.download')),
      ],
      bar: sizes,
      stage: wbPanes(
        wbPane(t('svgo.source'), ta),
        wbPane(null, h('div.wb-fill', {}, preview, out), viewSeg, previewNote)),
    });
    for (const ev of ['dragenter', 'dragover']) wb.stage.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) wb.stage.addEventListener(ev, () => wb.el.classList.remove('is-drop'));
    wb.stage.addEventListener('drop', (e) => { e.preventDefault(); load(e.dataTransfer?.files?.[0]); });
    wb.stage.append(fileInput);
    root.append(wb.el);

    showView();
    render();
  },
};
