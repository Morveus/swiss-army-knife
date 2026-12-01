import { converter } from '../lib/converter.js';
import { toggleRow } from '../ui.js';
import { t } from '../i18n.js';

const NAMED = { '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": '#39' };
const REVERSE = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', hellip: '…', mdash: '—', ndash: '–', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', ugrave: 'ù', euro: '€' }; // em-dash-allow : &mdash; rend un tiret cadratin, par définition

const escapeAll = (text) => [...text].map((c) => {
  if (NAMED[c]) return `&${NAMED[c]};`;
  const cp = c.codePointAt(0);
  return cp > 126 ? `&#${cp};` : c;
}).join('');

const escapeMin = (text) => text.replace(/[&<>"']/g, (c) => `&${NAMED[c]};`);

const unescape = (text) => text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]{1,31});/g, (m, e) => {
  if (e[0] === '#') {
    const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return m;
    return String.fromCodePoint(cp);
  }
  return REVERSE[e] ?? m;
});

export default {
  id: 'html-entities',
  mount: (root) => root.append(converter({
    id: 'html-entities',
    modes: [{ value: 'esc', label: t('he.escape') }, { value: 'unesc', label: t('he.unescape') }],
    defaults: { all: false },
    swap: (s) => { s.mode = s.mode === 'esc' ? 'unesc' : 'esc'; },
    extra: (s, render) => toggleRow(t('he.all'), s, 'all', render),
    run: (text, s) => (!text ? '' : s.mode === 'unesc' ? unescape(text) : (s.all ? escapeAll(text) : escapeMin(text))),
  })),
};
