/* Générateur et lecteur d'en-tête `Authorization: Basic`.

   Ce module ne fait que brancher `lib/basic-auth.js` sur le DOM : tout passe
   par `h()` et `textContent`, donc rien de ce qui est saisi ou collé n'est
   jamais interprété comme du balisage.

   Persistance : l'URL cible, seule, est enregistrée au fil de la frappe.
   L'identifiant et le mot de passe forment un secret — ils ne touchent ni le
   `localStorage`, ni l'URL, ni le titre du document, ni la console. */

import { h, field, output, copy, toast } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { build, decodeHeader, MAX_FIELD, MAX_INPUT } from '../lib/basic-auth.js';

const DEFAULT_URL = 'https://api.exemple.org/v1/ressource';

const mono = { fontFamily: 'var(--font-mono)' };

/** Une ligne de résultat : un intitulé, une sortie monospace, un bouton copier. */
function resultRow(label, hint) {
  const out = output(t('basic.awaiting'));
  // Ce que le bouton copie est tenu ici, pas relu dans le DOM : un texte de
  // repli affiché à la place du résultat ne doit pas partir dans le presse-papiers.
  let value = '';
  const btn = h('button.btn.sm.ghost.icon', {
    type: 'button', icon: 'copy', title: t('ui.copy'),
    onclick: () => (value ? copy(value) : toast(t('basic.nothing'), 'err')),
  });
  const node = h('div.stack.tight', {},
    h('div.row', { style: { justifyContent: 'space-between', alignItems: 'baseline' } },
      h('span.hint', { text: label }), btn),
    out,
    hint ? h('p.note', { text: hint }) : null);
  /** `text` est le résultat copiable ; `shown` ce qui s'affiche à sa place. */
  node.set = (text, shown = null) => {
    value = text || '';
    out.set(shown ?? value, shown !== null);
  };
  return node;
}

/** Les constats, en pastilles. Jamais de HTML : uniquement du texte. */
function warningChips(host, codes) {
  host.replaceChildren(...codes.map((code) => h('span.chip', {
    class: code === 'notUtf8' || code === 'controlChars' ? 'danger' : 'warn',
    text: t(`basic.warn.${code}`),
  })));
}

export default {
  id: 'basic-auth',
  mount(root) {
    // Seule l'URL est persistée : le couple identifiant / mot de passe, non.
    const { s } = store('tool.basic-auth', { url: DEFAULT_URL });

    /* ----------------------------- Construction ---------------------------- */

    const user = h('input', {
      type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
      maxlength: String(MAX_FIELD), placeholder: t('basic.userPlaceholder'), style: mono,
    });
    const pass = h('input', {
      type: 'password', autocomplete: 'new-password', autocapitalize: 'off', spellcheck: 'false',
      maxlength: String(MAX_FIELD), placeholder: t('basic.passPlaceholder'), style: mono,
    });
    const reveal = h('button.btn.sm.ghost', {
      type: 'button', icon: 'eye', 'aria-pressed': 'false',
      onclick: () => {
        const shown = pass.type === 'text';
        pass.type = shown ? 'password' : 'text';
        reveal.setAttribute('aria-pressed', String(!shown));
      },
    }, t('basic.reveal'));

    const url = h('input', {
      type: 'text', autocomplete: 'off', spellcheck: 'false',
      maxlength: '2048', placeholder: DEFAULT_URL, style: mono,
      value: typeof s.url === 'string' ? s.url : DEFAULT_URL,
    });

    const buildWarnings = h('div.row');
    const rows = {
      header: resultRow(t('basic.headerLine'), t('basic.headerHint')),
      credentials: resultRow(t('basic.credentials'), t('basic.credentialsHint')),
      curl: resultRow(t('basic.curl')),
      fetch: resultRow(t('basic.fetch')),
      url: resultRow(t('basic.urlForm'), t('basic.urlFormWarning')),
    };
    const buildError = h('p.note.err');

    const renderBuild = () => {
      buildError.textContent = '';
      let result;
      try { result = build(user.value, pass.value, url.value); }
      catch (e) {
        buildError.textContent = e.message;
        for (const row of Object.values(rows)) row.set('');
        buildWarnings.replaceChildren();
        return;
      }
      rows.header.set(result.header);
      rows.credentials.set(result.credentials);
      rows.curl.set(result.curl);
      rows.fetch.set(result.fetch);
      rows.url.set(result.url, result.url ? null : t('basic.urlFormUnavailable'));
      warningChips(buildWarnings, result.warnings);
    };

    user.addEventListener('input', renderBuild);
    pass.addEventListener('input', renderBuild);
    url.addEventListener('input', () => { s.url = url.value; renderBuild(); });

    /* ------------------------------- Lecture ------------------------------- */

    const paste = h('textarea', {
      spellcheck: 'false', autocapitalize: 'off', maxlength: String(MAX_INPUT),
      placeholder: t('basic.pastePlaceholder'), style: mono,
    });
    const readUser = resultRow(t('basic.readUser'));
    const readPass = resultRow(t('basic.readPass'));
    const readWarnings = h('div.row');
    const readError = h('p.note.err');

    const renderRead = () => {
      readError.textContent = '';
      readWarnings.replaceChildren();
      if (!paste.value.trim()) { readUser.set(''); readPass.set(''); return; }
      let result;
      try { result = decodeHeader(paste.value); }
      catch (e) {
        readError.textContent = e.message;
        readUser.set(''); readPass.set('');
        return;
      }
      readUser.set(result.user);
      readPass.set(result.password);
      warningChips(readWarnings, result.warnings);
    };

    paste.addEventListener('input', renderRead);

    /* --------------------------------- Vue --------------------------------- */

    // À gauche, ce qu'on saisit ; à droite, ce qu'on en tire. La zone de
    // travail suit le menu ouvert : construction ou lecture.
    const buildPanel = h('div.stack', {},
      field(t('basic.user'), user, t('basic.userHint')),
      h('div.stack.tight', {},
        field(t('basic.pass'), pass, t('basic.passHint')),
        h('div.row', {}, reveal)),
      field(t('basic.url'), url, t('basic.urlHint')));
    const readPanel = h('div.stack', {},
      field(t('basic.paste'), paste, t('basic.pasteHint')));
    const helpPanel = h('div.stack', {}, h('p.wb-note', { text: t('basic.note') }));

    const buildView = h('div.wb-flow', {},
      wbGroup(t('basic.buildTitle'), buildWarnings, buildError, rows.header, rows.credentials),
      wbGroup(null, h('div.grid2', {}, rows.curl, rows.fetch)),
      wbGroup(null, rows.url));
    const readView = h('div.wb-flow', { hidden: true },
      wbGroup(t('basic.readTitle'), readWarnings, readError, h('div.grid2', {}, readUser, readPass)));

    const wb = workbench({
      id: 'basic-auth',
      sections: [
        { id: 'build', label: t('basic.secBuild'), icon: 'key', body: buildPanel },
        { id: 'read', label: t('basic.secRead'), icon: 'search', body: readPanel },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: helpPanel },
      ],
      stageScroll: 'scroll',
      stage: h('div', {}, buildView, readView),
    });
    const follow = (id) => {
      if (id === 'help') return;
      buildView.hidden = id !== 'build';
      readView.hidden = id !== 'read';
    };
    wb.onSelect(follow);
    follow(wb.current);
    root.append(wb.el);

    renderBuild();
    renderRead();
  },
};
