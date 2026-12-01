import { h, field, copy, download, toast, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { clamp, passphrase } from '../lib/secret.js';
import { LANGUAGES, loadWords, cachedWords, pickLanguage, passphraseBits, naiveBits } from '../lib/wordlists.js';
import { t, num } from '../i18n.js';
import { workbench, wbGroup } from '../workbench.js';

/**
 * The dictionary language closest to the browser's own.
 * Deliberately independent of the interface language: one may well want to
 * read the app in English and build oneself a French passphrase.
 */
function browserLang() {
  const nav = typeof navigator === 'undefined' ? null : navigator;
  return pickLanguage(nav ? nav.languages || [nav.language] : []);
}

export default {
  id: 'passphrase',
  mount(root) {
    const { s } = store('tool.passphrase', {
      words: 7, count: 5, sep: '-', lang: browserLang(), capitals: false, digit: false, accents: false,
    });
    // A setting read back from localStorage is not necessarily a known language.
    if (!LANGUAGES.some((l) => l.id === s.lang)) s.lang = browserLang();
    const list = h('div.stack.tight');
    const info = h('div.row');
    let values = [];

    const generate = () => {
      const dict = cachedWords(s.lang);
      if (!dict) return;                       // the dictionary is on its way, `refresh` will call back
      const n = clamp(s.count, 1, 100, 1);
      const w = clamp(s.words, 3, 12, 7);
      values = Array.from({ length: n }, () => passphrase(dict, w, s.sep || '-', { capitals: s.capitals, digit: s.digit, accents: s.accents }));
      /* Two figures, and the order matters: the real one first, coloured,
         because it is the one to trust; the naive one after, neutral, because
         a green badge on a ceiling would be exactly the lie the first figure
         avoids. The naive figure is taken on the shortest phrase drawn — the
         words vary in length, and an estimate should not flatter itself. */
      const bits = passphraseBits(dict.length, w, s.digit);
      const naive = values.length ? Math.min(...values.map(naiveBits)) : 0;
      const level = bits >= 100 ? 'ok' : bits >= 70 ? 'warn' : 'danger';
      info.replaceChildren(
        h('span.chip', { class: level, text: t('pp.entropy', { n: bits }), title: t('pp.entropyHint') }),
        h('span.chip', { text: t('pp.entropyNaive', { n: naive }), title: t('pp.entropyNaiveHint') }),
        h('span.chip', { text: t('pp.dictWords', { n: num(dict.length) }) }));
      list.replaceChildren(...values.map((v) => h('div.row', { style: { gap: 'var(--sp-2)' } },
        h('code', { text: v, style: { flex: '1', overflowWrap: 'anywhere', fontSize: '14px', letterSpacing: '.02em' } }),
        h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(v) }),
      )));
    };

    /* Each BIP-0039 list weighs some fifteen kilobytes: it is downloaded only
       when the tool is opened and when the language changes. */
    const refresh = () => {
      if (cachedWords(s.lang)) { generate(); return; }
      info.replaceChildren(h('span.chip', { text: t('pp.dictLoading') }));
      const wanted = s.lang;
      loadWords(wanted)
        .then(() => { if (s.lang === wanted) generate(); })
        .catch(() => {
          info.replaceChildren(h('span.chip', { class: 'danger', text: t('pp.dictUnavailable') }));
          toast(t('pp.dictUnavailable'), 'err');
        });
    };

    const numField = (key, min, max, label) => {
      const i = h('input', { type: 'number', min: String(min), max: String(max), value: String(s[key]) });
      i.addEventListener('input', () => { s[key] = Number(i.value) || min; generate(); });
      return field(label, i);
    };

    const sep = h('input', { type: 'text', maxlength: '3', value: s.sep });
    sep.addEventListener('input', () => { s.sep = sep.value; generate(); });

    // Language names stay in their own language (Deutsch, Español…): that is
    // what makes them recognisable, whatever the interface language.
    const langSel = h('select', {}, ...LANGUAGES.map((l) => h('option', { value: l.id, text: l.label, selected: s.lang === l.id })));
    langSel.addEventListener('change', () => { s.lang = langSel.value; refresh(); });

    const wb = workbench({
      id: 'passphrase',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          h('div.grid2', {}, numField('words', 3, 12, t('pp.words')), numField('count', 1, 100, t('pp.quantity'))),
          h('div.grid2', {}, field(t('pp.sep'), sep), field(t('pp.dictionary'), langSel)),
          wbGroup(null,
            toggleRow(t('pp.capitals'), s, 'capitals', generate),
            toggleRow(t('pp.digit'), s, 'digit', generate),
            // Off by default: a phrase one has to dictate or retype travels better
            // without accents. The switch gives them back to whoever wants them.
            toggleRow(t('pp.accents'), s, 'accents', generate)),
        ] },
        // Two figures side by side beg a question; the answer is in the Help
        // menu rather than in a tooltip.
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          wbGroup(t('pp.entropyWhy'),
            h('p.wb-note', { text: t('pp.entropyWhy1') }),
            h('p.wb-note', { text: t('pp.entropyWhy2') }),
            h('p.wb-note', { text: t('pp.entropyWhy3') })),
          wbGroup(null, h('p.wb-note', { text: t('pp.note') })),
        ] },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'refresh', onclick: refresh }, t('pp.regenerate')),
        h('button.btn.ghost', { type: 'button', icon: 'download', onclick: () => values.length ? download(t('pp.filename'), values.join('\n'), 'text/plain') : toast(t('pp.nothingToExport'), 'err') }, t('pp.export')),
      ],
      bar: info,
      stage: list,
      stageScroll: 'scroll',
    });
    root.append(wb.el);
    refresh();
  },
};
