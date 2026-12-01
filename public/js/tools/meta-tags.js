/* Meta, Open Graph and Twitter card tags for a page's `<head>`.

   The whole generation lives in `lib/meta-tags.js`, which is pure and tested;
   this module only wires it to the DOM. Two things are worth stating here:

   - The share preview is a drawing, not a fetch. The remote image is never
     loaded — there is no `<img>` in this file, and no `src` is ever set — so
     the tool contacts nothing, and a hostile URL typed into the image field
     cannot become a request.
   - Everything typed here is public page metadata, so it persists as you type
     like in the other tools. Nothing in this form is a secret. */

import { h, append, output, copy, toast, segmented } from '../ui.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import {
  LIMITS, ROBOTS, TYPES, advise, buildTags, previewModel, renderTag,
} from '../lib/meta-tags.js';

const DEFAULTS = {
  type: 'website',
  title: '',
  description: '',
  canonical: '',
  image: '',
  imageAlt: '',
  siteName: '',
  author: '',
  lang: '',
  robots: ROBOTS[0],
  twitterSite: '',
  twitterCreator: '',
  keywords: '',
  publishedTime: '',
  modifiedTime: '',
  section: '',
  price: '',
  currency: '',
  availability: '',
};

/* Values taken from the translation catalogue are marked by their key; the
   rest are literal and identical in both languages. */
const EXAMPLE = {
  type: 'article',
  title: { key: 'meta.example.title' },
  description: { key: 'meta.example.description' },
  canonical: 'https://example.com/blog/open-graph',
  image: 'https://example.com/img/open-graph.png',
  imageAlt: { key: 'meta.example.imageAlt' },
  siteName: { key: 'meta.example.siteName' },
  author: 'Ada Lovelace',
  lang: { key: 'meta.example.lang' },
  robots: ROBOTS[0],
  twitterSite: '@example',
  twitterCreator: '@ada',
  keywords: { key: 'meta.example.keywords' },
  publishedTime: '2026-03-14',
  modifiedTime: '',
  section: { key: 'meta.example.section' },
  price: '',
  currency: '',
  availability: '',
};

/* Availability values Open Graph actually recognises. The label is translated,
   the value that reaches the tag is not. */
const AVAILABILITY = ['', 'in stock', 'out of stock', 'preorder'];

/* Fields carrying a live length advice, and the range that advice uses. */
const ADVISED = { title: 'title', description: 'description', imageAlt: 'imageAlt' };

const VARIANT_FIELDS = {
  website: ['keywords'],
  article: ['publishedTime', 'modifiedTime', 'section', 'keywords'],
  product: ['price', 'currency', 'availability'],
};

export default {
  id: 'meta-tags',
  mount(root) {
    const { s } = store('tool.meta-tags', { ...DEFAULTS });
    // Storage can be hand-edited or restored from an import: the two fields
    // that drive the shape of the output are re-checked rather than trusted.
    if (!TYPES.includes(s.type)) s.type = DEFAULTS.type;
    if (!ROBOTS.includes(s.robots)) s.robots = DEFAULTS.robots;

    const controls = new Map();
    const counters = new Map();

    const labelled = (key, control, hintKey) => {
      const counter = ADVISED[key] ? h('span.chip') : null;
      if (counter) counters.set(key, counter);
      return h('div.stack.tight', {},
        h('div.row', { style: { justifyContent: 'space-between', gap: 'var(--sp-2)' } },
          h('span', { text: t(`meta.field.${key}`), style: { fontSize: '12.5px', fontWeight: '600', color: 'var(--fg-muted)' } }),
          counter),
        control,
        hintKey ? h('span.note', { text: t(hintKey) }) : null);
    };

    /** A control bound to persistent state: every keystroke is saved. */
    const bind = (key, control, event = 'input') => {
      control.value = String(s[key] ?? '');
      control.addEventListener(event, () => { s[key] = control.value; render(); });
      controls.set(key, control);
      return control;
    };

    const text = (key, placeholder, hintKey) => labelled(key, bind(key, h('input', {
      type: 'text', spellcheck: 'false', autocomplete: 'off',
      maxlength: String(LIMITS.field), placeholder: placeholder || '',
      'aria-label': t(`meta.field.${key}`),
    })), hintKey);

    const area = (key, placeholder, hintKey) => labelled(key, bind(key, h('textarea', {
      rows: '3', spellcheck: 'true', maxlength: String(LIMITS.field),
      placeholder: placeholder || '', 'aria-label': t(`meta.field.${key}`),
      style: { minHeight: '80px', fontFamily: 'var(--font-ui)', fontSize: '14px' },
    })), hintKey);

    const picker = (key, values, label, hintKey) => {
      const sel = h('select', { 'aria-label': t(`meta.field.${key}`) });
      for (const value of values) sel.appendChild(h('option', { value, text: label(value) }));
      return labelled(key, bind(key, sel, 'change'), hintKey);
    };

    /* ------------------------------- Layout -------------------------------- */

    const typeHost = h('div');
    const variant = h('div.stack');
    const warnings = h('div.row', { style: { flexWrap: 'wrap' } });
    const chips = h('div.row');
    const previewBox = h('div.stack.tight');
    const out = output(t('meta.empty'));
    let shownType = null;

    const drawTypePicker = () => {
      typeHost.replaceChildren(segmented(
        TYPES.map((id) => ({ value: id, label: t(`meta.type.${id}`) })),
        s.type,
        (value) => { s.type = value; render(); },
      ));
    };

    /* Type-dependent fields are rebuilt only when the type changes: rebuilding
       them on every keystroke would take the caret out of the field being
       typed in. */
    const drawVariant = () => {
      if (shownType === s.type) return;
      shownType = s.type;
      for (const key of VARIANT_FIELDS[s.type] || []) controls.delete(key);
      variant.replaceChildren();
      if (s.type === 'article') {
        variant.append(
          text('publishedTime', '2026-03-14', 'meta.hint.date'),
          text('modifiedTime', '2026-04-02'),
          text('section', t('meta.placeholder.section')),
          text('keywords', t('meta.placeholder.keywords'), 'meta.hint.keywords'),
        );
      } else if (s.type === 'product') {
        variant.append(
          text('price', '19.90'),
          text('currency', 'EUR', 'meta.hint.currency'),
          picker('availability', AVAILABILITY, (v) => (v ? t(`meta.availability.${v.split(' ').join('-')}`) : t('meta.availability.none'))),
        );
      } else {
        variant.append(text('keywords', t('meta.placeholder.keywords'), 'meta.hint.keywords'));
      }
    };

    /* -------------------------- Local share preview ------------------------ */

    /** Built with createElement and textContent only, and it never references
        the remote image: the frame shows the alternative text and the image
        host, which is what a card is actually judged on. */
    const drawPreview = (model) => {
      const frame = h('div', {
        style: {
          border: '1px solid var(--border)', borderRadius: 'var(--r-md)',
          overflow: 'hidden', background: 'var(--surface)', maxWidth: '520px',
        },
      });

      const media = h('div', {
        style: {
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          gap: '6px', padding: 'var(--sp-4)', textAlign: 'center',
          height: model.large ? '180px' : '104px',
          background: 'var(--surface-3)', borderBottom: '1px solid var(--border-soft)',
          color: 'var(--fg-dim)', fontSize: '12px',
        },
      });
      // `append` from ui.js, not the native one: it drops the absent children
      // instead of turning them into the text "null".
      append(media, [
        h('span', { icon: model.hasImage ? 'image' : 'x' }),
        h('span', { text: model.hasImage ? (model.imageAlt || t('meta.preview.noAlt')) : t('meta.preview.noImage') }),
        model.hasImage && model.imageHost
          ? h('span', { text: model.imageHost, style: { fontFamily: 'var(--font-mono)', fontSize: '11px' } })
          : null,
      ]);

      const body = h('div', { style: { padding: 'var(--sp-3) var(--sp-4)', display: 'flex', flexDirection: 'column', gap: '4px' } });
      body.append(
        h('span', {
          text: (model.host || t('meta.preview.noHost')).toUpperCase(),
          style: { fontSize: '11px', letterSpacing: '.06em', color: 'var(--fg-dim)' },
        }),
        h('strong', {
          text: model.title || t('meta.preview.noTitle'),
          style: { fontSize: '15px', color: 'var(--fg)', lineHeight: '1.3' },
        }),
        h('span', {
          text: model.description || t('meta.preview.noDescription'),
          style: { fontSize: '13px', color: 'var(--fg-muted)', lineHeight: '1.45' },
        }),
      );

      frame.append(media, body);
      previewBox.replaceChildren(frame, h('span.note', { text: t('meta.preview.local') }));
    };

    /* -------------------------------- Render ------------------------------- */

    function render() {
      drawVariant();
      const built = buildTags(s);

      for (const [key, node] of counters) {
        const a = advise(ADVISED[key], s[key]);
        node.textContent = t(`meta.advice.${a.state}`, { n: a.length, min: a.min, max: a.max });
        node.className = `chip${a.state === 'ok' ? ' ok' : (a.state === 'empty' ? '' : ' warn')}`;
      }

      warnings.replaceChildren();
      for (const w of built.warnings) {
        // The library names the offending field by its stable identifier; the
        // label the user actually reads comes from the catalogue.
        const params = w.params.field ? { field: t(`meta.field.${w.params.field}`) } : w.params;
        warnings.appendChild(h('span.chip.warn', { text: t(`meta.warn.${w.key}`, params) }));
      }

      chips.replaceChildren(
        h('span.chip.accent', { text: t('meta.count', { n: built.tags.length }) }),
        h('span.chip', { text: `twitter:card = ${built.card}` }),
      );

      out.set(built.tags.map(renderTag).join('\n'));
      drawPreview(previewModel(s));
    }

    /** Writes a whole set of values into the state and back onto the controls
        that are currently on screen. */
    const apply = (values) => {
      for (const [key, value] of Object.entries(values)) {
        s[key] = (value && typeof value === 'object' && value.key) ? t(value.key) : value;
      }
      shownType = null;
      drawTypePicker();
      drawVariant();
      for (const [key, control] of controls) control.value = String(s[key] ?? '');
      render();
    };

    /* --------------------------------- Form -------------------------------- */

    const copyOut = () => (out.textContent ? copy(out.textContent) : toast(t('ui.nothingToCopy'), 'err'));
    const pagePanel = h('div.stack', {},
      wbGroup(null, typeHost,
        h('div.row', { style: { flexWrap: 'wrap' } },
          h('button.btn.sm.ghost', { type: 'button', icon: 'code', onclick: () => apply(EXAMPLE) }, t('meta.loadExample')),
          h('button.btn.sm.ghost', { type: 'button', icon: 'trash', onclick: () => apply(DEFAULTS) }, t('meta.clear')))),
      wbGroup(null,
        text('title', t('meta.placeholder.title')),
        text('siteName', t('meta.placeholder.siteName')),
        area('description', t('meta.placeholder.description')),
        text('canonical', 'https://example.com/page', 'meta.hint.canonical'),
        text('author', t('meta.placeholder.author'))));
    const imagePanel = h('div.stack', {},
      text('image', 'https://example.com/img/card.png', 'meta.hint.image'),
      text('imageAlt', t('meta.placeholder.imageAlt')));
    const contextPanel = h('div.stack', {},
      wbGroup(null,
        text('lang', 'fr-FR', 'meta.hint.lang'),
        picker('robots', ROBOTS, (v) => v, 'meta.hint.robots'),
        text('twitterSite', '@example', 'meta.hint.twitter'),
        text('twitterCreator', '@ada')),
      wbGroup(null, variant));

    const wb = workbench({
      id: 'meta-tags',
      railWidth: 340,
      sections: [
        { id: 'page', label: t('meta.sec.page'), icon: 'file', body: pagePanel },
        { id: 'image', label: t('wb.sec.image'), icon: 'image', body: imagePanel },
        { id: 'context', label: t('meta.sec.context'), icon: 'globe', body: contextPanel },
      ],
      actions: h('button.btn.primary', { type: 'button', icon: 'copy', onclick: copyOut }, t('ui.copy')),
      bar: chips,
      stage: wbPanes(
        wbPane(t('meta.section.preview'), h('div.wb-scroll.stack', {}, warnings, previewBox)),
        wbPane(t('meta.section.output'), out)),
    });
    root.append(wb.el);

    drawTypePicker();
    render();
  },
};
