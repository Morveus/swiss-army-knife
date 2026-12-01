import { h, field, output, copy, toast, download, debounce } from '../ui.js';
import { store } from '../store.js';
import { t, tn, num } from '../i18n.js';
import { format, minify, highlight, tokenize, DIALECTS, KEYWORD_CASES, SqlLimitError, LIMITS } from '../lib/sql.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';

/* Un formateur de texte, et rien de plus. Rien n'est exécuté, aucune connexion
   n'est ouverte, aucun sens n'est prêté aux identifiants : le module se
   contente de découper la requête et de la réécrire. Toute la logique vit dans
   `lib/sql.js`, hors du DOM ; ce fichier n'est qu'une interface.

   La coloration est peinte morceau par morceau avec `createElement` et
   `textContent` : le texte affiché ne repasse jamais par un analyseur HTML. */

const CLASS = {
  keyword: 'sql-k', string: 'sql-s', number: 'sql-n',
  comment: 'sql-c', param: 'sql-v', punct: 'sql-p', ident: 'sql-i',
};

const INDENTS = [['2', 'sql.indent2'], ['4', 'sql.indent4'], ['8', 'sql.indent8'], ['tab', 'sql.indentTab']];

export default {
  id: 'sql-format',
  mount(root) {
    const { s } = store('tool.sql-format', {
      input: '', dialect: 'standard', indent: '2', keywordCase: 'upper', minified: false,
    });
    // Le stockage local est réputé altérable : ce qui en sort est revalidé.
    if (!DIALECTS.includes(s.dialect)) s.dialect = 'standard';
    if (!KEYWORD_CASES.includes(s.keywordCase)) s.keywordCase = 'upper';
    if (!INDENTS.some(([v]) => v === s.indent)) s.indent = '2';

    const out = output(t('sql.empty'));
    const chips = h('div.row');
    const ta = h('textarea', {
      class: 'tall', spellcheck: 'false', autocomplete: 'off',
      placeholder: t('sql.placeholder'), value: s.input,
    });

    /** Le texte rendu, peint jeton par jeton. Aucun HTML n'entre ici. */
    const paint = (text) => {
      out.classList.remove('err');
      out.replaceChildren();
      if (!text) return;
      for (const piece of highlight(text, s.dialect)) {
        out.appendChild(h('span', { class: CLASS[piece.kind] ?? CLASS.ident, text: piece.text }));
      }
    };

    const options = () => ({
      dialect: s.dialect,
      keywordCase: s.keywordCase,
      indent: s.indent === 'tab' ? 2 : Number(s.indent),
      tabs: s.indent === 'tab',
    });

    const render = () => {
      chips.replaceChildren();
      const source = ta.value;
      if (!source.trim()) { paint(''); return; }

      let text;
      let toks;
      try {
        toks = tokenize(source, s.dialect);
        text = s.minified ? minify(source, options()) : format(source, options());
      } catch (e) {
        out.replaceChildren();
        out.set(e instanceof SqlLimitError ? t(e.key, e.params) : t('sql.err.failed'), true);
        return;
      }
      paint(text);

      const words = toks.filter((x) => x.type !== 'ws');
      const statements = words.filter((x) => x.type === 'punct' && x.value === ';').length;
      chips.append(
        h('span.chip.accent', { text: t(s.minified ? 'sql.modeMinify' : 'sql.modeFormat') }),
        h('span.chip', { text: tn('sql.tokens', words.length) }),
        h('span.chip', { text: tn('sql.lines', text ? text.split('\n').length : 0) }),
        h('span.chip', { text: t('sql.bytes', { n: num(new TextEncoder().encode(text).length) }) }),
      );
      if (statements > 1) chips.append(h('span.chip', { text: tn('sql.statements', statements) }));

      // Une requête tronquée se formate quand même, mais il faut le dire : le
      // texte rendu n'est alors pas garanti équivalent à ce qui a été collé.
      if (words.some((x) => x.type === 'string' && x.unterminated)) {
        chips.append(h('span.chip.warn', { text: t('sql.warnString') }));
      }
      if (words.some((x) => x.type === 'ident' && x.unterminated)) {
        chips.append(h('span.chip.warn', { text: t('sql.warnIdent') }));
      }
      if (words.some((x) => x.type === 'comment' && x.unterminated)) {
        chips.append(h('span.chip.warn', { text: t('sql.warnComment') }));
      }
      if (s.minified && words.some((x) => x.type === 'comment')) {
        chips.append(h('span.chip.warn', { text: t('sql.warnComments') }));
      }
    };

    const redraw = debounce(render, 120);
    ta.addEventListener('input', () => { s.input = ta.value; redraw(); });

    const picker = (key, values, labelKey) => {
      const sel = h('select', { 'aria-label': t(labelKey) },
        ...values.map((v) => h('option', { value: v, text: t(`sql.${key}.${v}`), selected: s[key] === v })));
      sel.addEventListener('change', () => { s[key] = sel.value; render(); });
      return sel;
    };

    const indentSel = h('select', { 'aria-label': t('sql.indentLabel') },
      ...INDENTS.map(([v, k]) => h('option', { value: v, text: t(k), selected: s.indent === v })));
    indentSel.addEventListener('change', () => { s.indent = indentSel.value; render(); });

    const modeSel = h('select', { 'aria-label': t('sql.modeLabel') },
      h('option', { value: 'format', text: t('sql.modeFormat'), selected: !s.minified }),
      h('option', { value: 'minify', text: t('sql.modeMinify'), selected: s.minified }));
    modeSel.addEventListener('change', () => {
      s.minified = modeSel.value === 'minify';
      indentSel.disabled = s.minified;
      render();
    });
    indentSel.disabled = s.minified;

    const text = () => out.textContent;

    const wb = workbench({
      id: 'sql-format',
      sections: [
        {
          id: 'options', label: t('wb.sec.options'), icon: 'settings',
          body: h('div.stack', {},
            field(t('sql.modeLabel'), modeSel),
            field(t('sql.dialectLabel'), picker('dialect', DIALECTS, 'sql.dialectLabel')),
            field(t('sql.caseLabel'), picker('keywordCase', KEYWORD_CASES, 'sql.caseLabel')),
            field(t('sql.indentLabel'), indentSel)),
        },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.wb-note', { text: t('sql.notice', { max: num(LIMITS.input) }) }) },
      ],
      actions: [
        h('button.btn.primary', {
          type: 'button', icon: 'copy',
          onclick: () => (text() ? copy(text()) : toast(t('ui.nothingToCopy'), 'err')),
        }, t('ui.copy')),
        h('button.btn', {
          type: 'button', icon: 'download',
          onclick: () => (text()
            ? download('query.sql', text(), 'application/sql')
            : toast(t('sql.nothingToDownload'), 'err')),
        }, t('sql.download')),
      ],
      bar: chips,
      stage: wbPanes(
        wbPane(t('sql.source'), ta, [
          h('button.btn.sm.ghost', {
            type: 'button', icon: 'code',
            onclick: () => { ta.value = t('sql.example'); s.input = ta.value; render(); },
          }, t('sql.loadExample')),
          h('button.btn.sm.ghost', {
            type: 'button', icon: 'trash',
            onclick: () => { ta.value = ''; s.input = ''; render(); },
          }, t('sql.clear')),
        ]),
        wbPane(t('sql.result'), out, h('button.btn.sm.ghost', {
          type: 'button', icon: 'refresh',
          onclick: () => {
            if (!text()) { toast(t('sql.nothingToReuse'), 'err'); return; }
            ta.value = text(); s.input = ta.value; render();
          },
        }, t('sql.reuse')))),
    });
    root.append(wb.el);
    render();
  },
};
