import { converter } from '../lib/converter.js';
import { toggleRow, h } from '../ui.js';
import { t } from '../i18n.js';

export function slugify(text, { sep = '-', lower = true, strict = true } = {}) {
  let v = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');   // strips diacritics
  v = v.replace(/[’'"«»“”]/g, '');
  v = strict ? v.replace(/[^a-zA-Z0-9]+/g, sep) : v.replace(/[\s_]+/g, sep);
  v = v.replace(new RegExp(`\\${sep}{2,}`, 'g'), sep).replace(new RegExp(`^\\${sep}+|\\${sep}+$`, 'g'), '');
  return lower ? v.toLowerCase() : v;
}

export default {
  id: 'slugify',
  mount: (root) => root.append(converter({
    id: 'slugify',
    defaults: { input: t('slug.sample'), sep: '-', lower: true, strict: true },
    inputLabel: t('slug.title'), outputLabel: t('slug.slug'), mono: false, rows: '',
    placeholder: t('slug.placeholder'),
    extra: (s, render) => h('div.row', {},
      toggleRow(t('slug.lower'), s, 'lower', render),
      toggleRow(t('slug.strict'), s, 'strict', render),
      h('label.field', { style: { maxWidth: '150px' } }, t('slug.sep'),
        (() => { const i = h('input', { type: 'text', maxlength: '1', value: s.sep }); i.addEventListener('input', () => { s.sep = i.value || '-'; render(); }); return i; })()),
    ),
    run: (text, s) => (text ? slugify(text, s) : ''),
  })),
};
