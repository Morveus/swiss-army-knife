import { h, field, copy, output, toggleRow, segmented } from '../ui.js';
import { store } from '../store.js';
import { t, tn } from '../i18n.js';
import { LETTERS, toNato, joinTokens, fromNato, countUnsupported, MAX_INPUT } from '../lib/nato.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';

/* Le texte saisi n'est délibérément pas persisté : le cas d'usage annoncé par
   l'outil est la dictée d'un code ou d'un mot de passe temporaire. Les
   réglages, eux, sont enregistrés au fil du clic comme partout ailleurs. */

const SEPARATORS = [
  { id: 'space', value: ' ' },
  { id: 'dash', value: ' - ' },
  { id: 'dot', value: ' · ' },
  { id: 'slash', value: ' / ' },
  { id: 'comma', value: ', ' },
  { id: 'newline', value: '\n' },
];

const CASE_MODES = ['auto', 'always', 'never'];

export default {
  id: 'nato',
  mount(root) {
    const { s } = store('tool.nato', {
      dir: 'encode', lang: 'en', sep: 'space', showCase: 'auto', pron: true, big: false,
    });
    if (!SEPARATORS.some((x) => x.id === s.sep)) s.sep = 'space';
    if (!CASE_MODES.includes(s.showCase)) s.showCase = 'auto';
    if (s.lang !== 'en' && s.lang !== 'fr') s.lang = 'en';

    const sepValue = () => (SEPARATORS.find((x) => x.id === s.sep) || SEPARATORS[0]).value;

    const out = output(t('nato.empty'));
    const list = h('div.wb-scroll.is-boxed.stack.tight');
    const notes = h('div.row');
    const ta = h('textarea', {
      class: '', maxlength: String(MAX_INPUT), spellcheck: 'false',
      placeholder: t('nato.placeholder'), style: { fontFamily: 'var(--font-mono)' },
    });

    /* ---------------------------- Rendu ---------------------------- */

    const renderEncode = () => {
      const tokens = toNato(ta.value, { lang: s.lang });
      const line = joinTokens(tokens, { sep: sepValue(), lang: s.lang, showCase: s.showCase });
      out.set(line, false);
      out.style.fontSize = s.big ? '26px' : '';
      out.style.lineHeight = s.big ? '1.55' : '';

      list.replaceChildren(...tokens
        .filter((x) => x.kind !== 'punct' || x.char !== ' ')
        .map((token) => {
          const label = token.kind === 'letter' && token.letterCase === 'lower'
            ? String(token.word).toLowerCase()
            : token.word;
          return h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'baseline' } },
            h('span.chip', {
              class: token.known ? '' : 'danger',
              text: token.char === '\n' ? '⏎' : token.char === '\t' ? '⇥' : token.char,
              style: { minWidth: '46px', justifyContent: 'center', fontSize: s.big ? '20px' : '' },
            }),
            h('span', {
              text: label ?? t('nato.unsupported'),
              style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: s.big ? '24px' : '16px' },
            }),
            token.accents.length
              ? h('span.chip.warn', { text: token.accents.join(', ') })
              : null,
            s.pron && token.pron
              ? h('code', { text: token.pron, style: { fontSize: '12.5px', color: 'var(--fg-dim)' } })
              : null,
          );
        }));

      const unsupported = countUnsupported(tokens);
      notes.replaceChildren(...[
        h('span.chip', { text: tn('nato.chars', tokens.length) }),
        unsupported ? h('span.chip.danger', { text: tn('nato.unsupportedCount', unsupported) }) : null,
      ].filter(Boolean));
    };

    const renderDecode = () => {
      const result = fromNato(ta.value);
      out.set(result.text, false);
      out.style.fontSize = s.big ? '26px' : '';
      out.style.lineHeight = s.big ? '1.55' : '';

      list.replaceChildren(...result.tokens.map((token) => h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'baseline' } },
        h('span.chip', {
          class: token.kind === 'unknown' ? 'danger' : '',
          text: token.char === null ? '?' : token.char === ' ' ? '␣' : token.char,
          style: { minWidth: '46px', justifyContent: 'center' },
        }),
        h('span', { text: token.words, style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere' } }),
      )));

      notes.replaceChildren(...[
        h('span.chip', { text: tn('nato.chars', result.text.length) }),
        result.unknown ? h('span.chip.danger', { text: tn('nato.unreadCount', result.unknown) }) : null,
      ].filter(Boolean));
    };

    const render = () => {
      try {
        if (s.dir === 'decode') renderDecode(); else renderEncode();
      } catch (e) {
        out.set(e && e.message ? e.message : String(e), true);
        list.replaceChildren();
        notes.replaceChildren();
      }
    };

    ta.addEventListener('input', render);

    /* --------------------------- Réglages --------------------------- */

    const pick = (key, options, onpick) => {
      const el = h('select', {}, ...options.map(([value, label]) => h('option', { value, text: label, selected: s[key] === value })));
      el.addEventListener('change', () => { s[key] = el.value; (onpick || render)(); });
      return el;
    };

    const encodeOptions = h('div.stack', {},
      field(t('nato.spokenLang'), pick('lang', [['en', t('nato.lang.en')], ['fr', t('nato.lang.fr')]])),
      field(t('nato.sep'), pick('sep', SEPARATORS.map((x) => [x.id, t(`nato.sep.${x.id}`)]))),
      field(t('nato.case'), pick('showCase', CASE_MODES.map((m) => [m, t(`nato.case.${m}`)]))),
    );
    encodeOptions.hidden = s.dir === 'decode';

    const dirRow = segmented(
      [{ value: 'encode', label: t('nato.encode') }, { value: 'decode', label: t('nato.decode') }],
      s.dir,
      (value) => {
        s.dir = value;
        ta.placeholder = value === 'decode' ? t('nato.decodePlaceholder') : t('nato.placeholder');
        encodeOptions.hidden = value === 'decode';
        render();
      },
    );

    const table = h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)' } },
      ...LETTERS.map((l) => h('span.chip', { text: `${l.char} ${l.word}` })));

    const panes = wbPanes(
      wbPane(t('nato.text'), ta, null, h('span.wb-note', { text: t('nato.notStored') })),
      wbPane(t('nato.result'), out),
      wbPane(t('nato.detail'), list));
    panes.classList.add('is-grid');
    const wb = workbench({
      id: 'nato',
      sections: [
        {
          id: 'options', label: t('wb.sec.options'), icon: 'settings',
          body: h('div.stack', {},
            dirRow,
            encodeOptions,
            wbGroup(null,
              toggleRow(t('nato.pron'), s, 'pron', render),
              toggleRow(t('nato.big'), s, 'big', render))),
        },
        {
          id: 'table', label: t('nato.tableShort'), icon: 'type',
          body: h('div.stack', {}, h('p.wb-note', { text: t('nato.tableTitle') }), table),
        },
      ],
      actions: h('button.btn.primary', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('ui.copy')),
      bar: notes,
      stage: panes,
    });
    root.append(wb.el);

    ta.placeholder = s.dir === 'decode' ? t('nato.decodePlaceholder') : t('nato.placeholder');
    render();
  },
};
