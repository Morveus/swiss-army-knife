/* Accueil — « L'Établi console » (maquette design/homepage/6-etabli-console.html).

   Un TUI : monospace, familles qui s'écoulent en colonnes, invite de filtrage
   au clavier, ligne de raccourcis collée en bas. Les 28 outils tiennent d'un
   seul écran.

   Trois écarts assumés avec la maquette, qui est une page autonome :

   - la maquette porte sa propre barre d'état en haut ; l'application a déjà une
     `topbar` qui dit la même chose (titre, comptes, pastille « aucune donnée
     envoyée »). Elle n'est donc pas reprise : seuls le verdict, l'invite, les
     onglets, le listing et la ligne de raccourcis montent dans la vue ;
   - la maquette superpose une sélection JS au focus natif des liens. Ici la
     sélection *est* le focus : ↑↓ déplacent le focus d'un lien à l'autre, ↵ est
     l'activation native. Rien à synchroniser, rien à annoncer en double ;
   - la maquette pose ses couleurs en dur. Ici tout passe par les variables
     sémantiques de themes.css, donc l'accueil suit les cinq thèmes × deux modes.
     Le thème `phosphor` rend l'ambre de la maquette à qui le veut. */

import { h } from './ui.js';
import { TOOLS, toolName, toolDesc, categoryName } from './registry.js';
import { homeSections, pickFamily, nonEmpty, flatten, FAVORITES } from './lib/home.js';
import { offlineState, summarizeRequests, verdict } from './lib/privacy.js';
import { offlineReady, swSupported } from './offline.js';
import { t, tn } from './i18n.js';

/* L'invite : une marque, pas une phrase — elle ne se traduit pas, comme le nom
   de l'application. */
const PS1 = 'sak ❯';

/** Ressources chargées par la page, telles que le navigateur les a mesurées. */
function readResources() {
  try { return performance.getEntriesByType('resource'); } catch { return []; }
}

/**
 * Écrit `text` dans un fragment, en enveloppant d'un `<mark>` chaque occurrence
 * des termes cherchés. Uniquement des nœuds texte : rien n'est interprété.
 */
function highlight(text, terms) {
  const frag = document.createDocumentFragment();
  const value = String(text);
  const hay = value.toLowerCase();
  const useful = terms.filter(Boolean);
  let from = 0;
  while (from < value.length && useful.length) {
    // Le terme qui commence le plus tôt gagne ; à égalité, le plus long.
    let at = -1, len = 0;
    for (const term of useful) {
      const i = hay.indexOf(term, from);
      if (i === -1) continue;
      if (at === -1 || i < at || (i === at && term.length > len)) { at = i; len = term.length; }
    }
    if (at === -1) break;
    if (at > from) frag.appendChild(document.createTextNode(value.slice(from, at)));
    frag.appendChild(h('mark', { text: value.slice(at, at + len) }));
    from = at + len;
  }
  frag.appendChild(document.createTextNode(value.slice(from)));
  return frag;
}

/* Les dix chiffres du clavier, dans l'ordre où ⌥ les distribue aux familles :
   ⌥1 à ⌥9, puis ⌥0 pour la dixième. « Toutes les familles » n'a plus besoin de
   ⌥0 : Échap le fait déjà, en cascade (vider l'invite, puis revenir à toutes).

   Au-delà de la dixième, il n'y a plus de chiffre : ces onglets-là n'affichent
   aucun indice plutôt qu'une touche annoncée et morte. */
export const FAMILY_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];

/**
 * Indice de touche d'un onglet : `★` pour les favoris, le chiffre de la famille
 * quand ⌥ peut l'atteindre, sinon rien.
 * @param {Array<{id: string}>} families les familles, favoris exclus.
 * @param {{id: string}} section la section dont on veut l'indice.
 * @returns {string} l'indice, ou `''` s'il n'y en a pas.
 */
export function tabKey(families, section) {
  if (section.id === FAVORITES) return '★';
  return FAMILY_KEYS[families.indexOf(section)] ?? '';
}

/**
 * Famille visée par ⌥ + `digit`, ou `null` si ce chiffre ne mène nulle part.
 * @param {Array<{id: string}>} families les familles, favoris exclus.
 * @param {string} digit le chiffre frappé.
 * @returns {string|null} l'identifiant de la famille.
 */
export function familyForKey(families, digit) {
  const i = FAMILY_KEYS.indexOf(digit);
  return i === -1 ? null : (families[i]?.id ?? null);
}

/**
 * Vue d'accueil.
 * @param {{favorites?: string[]}} ctx les identifiants mis en favori.
 * @returns {HTMLElement} la racine, augmentée de `focusFilter()` : main.js s'en
 *   sert pour que `/` et Ctrl/⌘+K visent l'invite plutôt que la palette.
 */
export function homeView({ favorites = [] } = {}) {
  let family = '';                       // '' = toutes les familles
  let shown = [];                        // outils affichés, à plat
  let sel = 0;                           // index du lien qui porte le focus

  /* ------------------------------- Verdict ------------------------------- */
  /* La bande des quatre garanties est compressée en une ligne, comme dans la
     maquette. Le détail reste sur #/privacy, où le moniteur compte pour de
     vrai — ce que ces deux chiffres font déjà ici. */
  const summary = summarizeRequests(readResources(), location.origin);
  const net = verdict(summary);
  const off = offlineState({ online: navigator.onLine, supported: swSupported(), ready: offlineReady() });
  const verdictLine = h('p.home-verdict', { dataset: { tone: net.tone } },
    h('span.chk', {}, h('span', { icon: net.tone === 'ok' ? 'check' : 'x' }), h('span', { text: net.label })),
    h('span.chk', {}, h('span', { icon: off.tone === 'ok' ? 'shield-check' : 'wifi-off' }), h('span', { text: off.label })),
    h('a.home-monitor', { href: '#/privacy' }, t('home.openMonitor'), h('span', { icon: 'chevron' })));

  /* -------------------------------- Invite ------------------------------- */
  const input = h('input.home-q', {
    type: 'search', placeholder: t('home.filterPlaceholder'), autocomplete: 'off',
    spellcheck: 'false', 'aria-label': t('home.filterLabel'), 'aria-controls': 'home-list',
  });
  const countEl = h('span.home-count');
  const prompt = h('label.home-prompt', {}, h('span.ps1', { text: PS1 }), input, countEl);

  /* -------------------------------- Onglets ------------------------------ */
  /* Des boutons bascules, pas des `role="tab"` : il n'y a pas de `tabpanel` en
     face, et le listing reste le même élément quelle que soit la famille. */
  const tabs = h('nav.home-tabs', { role: 'group', 'aria-label': t('home.familiesLabel') });

  /* -------------------------------- Listing ------------------------------ */
  const list = h('div#home-list.home-list', { role: 'list' });

  /* --------------------------- Ligne de raccourcis ----------------------- */
  const posEl = h('span.home-pos');
  const keyHint = (label, ...keys) => h('span.home-key', {},
    ...keys.map((k) => h('kbd', { text: k })), h('span', { text: label }));
  const keyline = h('div.home-keyline', {},
    h('span.home-mode', { text: t('home.mode') }), posEl, h('span.home-grow'),
    keyHint(t('home.navigate'), '↑', '↓'),
    keyHint(t('home.open'), '↵'),
    h('span.home-opt', {}, keyHint(t('home.complete'), 'Tab')),
    h('span.home-opt', {}, keyHint(t('home.keyFamilies'), '⌥', '1–0')),
    keyHint(t('home.clear'), 'Esc'));

  const root = h('div.home', {}, verdictLine, prompt, tabs, list, keyline);

  /* ------------------------------- Peinture ------------------------------ */
  const cells = () => [...list.querySelectorAll('.home-cell')];

  const setPos = () => {
    posEl.textContent = t('home.position', { i: shown.length ? sel + 1 : 0, n: shown.length });
  };

  const cell = (tool, terms) => {
    const name = h('span.nm');
    const id = h('span.id');
    name.appendChild(highlight(toolName(tool), terms));
    id.appendChild(highlight(tool.id, terms));
    return h('a.home-cell', { href: `#/${tool.id}`, role: 'listitem' },
      h('span.top', {}, h('span.caret', { 'aria-hidden': 'true', text: '❯' }), name, id),
      h('span.ds', { text: toolDesc(tool) }));
  };

  const sectionTitle = (id) => (id === FAVORITES ? t('app.favorites') : categoryName(id));

  const paint = () => {
    const query = input.value.trim();
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const all = homeSections({ query, favorites });
    const visible = nonEmpty(pickFamily(all, family));
    shown = flatten(visible);

    /* Onglets : « toutes » d'abord, puis chaque section avec son compte après
       filtrage — une famille tombée à zéro se voit, elle ne disparaît pas sous
       les doigts. Le chiffre affiché est celui de ⌥1–9. */
    const tabButton = (id, label, n, key) => h('button.home-tab', {
      type: 'button', 'aria-pressed': String(family === id), dataset: { empty: String(n === 0) },
      onclick: () => { family = family === id ? '' : id; sel = 0; paint(); },
    }, ...(key ? [h('span.key', { 'aria-hidden': 'true', text: key })] : []),
       h('span', { text: label }), h('span.n', { text: String(n) }));

    /* Les chiffres de ⌥1–0 numérotent les familles, jamais les favoris ni
       « toutes » : sinon la numérotation glisserait selon qu'il y a des favoris
       ou non. `homeSections()` rend toujours toutes les familles, vides
       comprises : ⌥3 désigne donc la même famille quel que soit le filtre. */
    const families = all.filter((s) => s.id !== FAVORITES);
    tabs.replaceChildren(
      tabButton('', t('home.all'), flatten(families).length, ''),
      ...all.map((s) => tabButton(s.id, sectionTitle(s.id), s.tools.length, tabKey(families, s))));

    list.replaceChildren(...visible.map((section) => h('section.home-fam', {},
      h('div.home-fam-head', {},
        h('span', { text: sectionTitle(section.id) }), h('span.rule'), h('span.n', { text: String(section.tools.length) })),
      ...section.tools.map((tool) => cell(tool, terms)))));

    if (!shown.length) list.appendChild(h('p.home-none', { text: t('home.noMatch', { q: query }) }));

    /* Un favori est listé deux fois, en tête et dans sa famille : le compteur
       parle d'outils, il les compte une seule fois. */
    const distinct = new Set(shown.map((x) => x.id)).size;
    countEl.textContent = tn('home.count', distinct, { total: TOOLS.length });
    if (sel >= shown.length) sel = Math.max(0, shown.length - 1);
    setPos();
  };

  /* ------------------------------- Clavier ------------------------------- */
  const focusCell = (i) => {
    const items = cells();
    if (!items.length) { input.focus(); return; }
    sel = Math.max(0, Math.min(items.length - 1, i));
    items[sel].focus();
    items[sel].scrollIntoView({ block: 'nearest' });
    setPos();
  };

  const onKey = (e) => {
    if (e.defaultPrevented) return;
    // La palette de commandes reste atteignable depuis la barre latérale : tant
    // qu'elle est ouverte, elle a le clavier pour elle seule.
    if (document.querySelector('.overlay')) return;
    const onCell = cells().includes(document.activeElement);

    /* ⌥1–0 : passer d'une famille à l'autre sans lâcher le clavier. Les chiffres
       suivent l'ordre des onglets, favoris exclus. Revenir à toutes les
       familles est le rôle d'Échap, plus bas. Un chiffre qui ne mène nulle part
       ne fait rien, et laisse le navigateur tranquille. */
    if (e.altKey && /^[0-9]$/.test(e.key)) {
      const families = homeSections({ query: input.value.trim(), favorites }).filter((s) => s.id !== FAVORITES);
      const target = familyForKey(families, e.key);
      if (target === null) return;
      e.preventDefault();
      family = target;
      sel = 0; paint();
      return;
    }

    if (e.key === 'ArrowDown') { e.preventDefault(); focusCell(onCell ? sel + 1 : 0); }
    else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (onCell && sel === 0) input.focus(); else focusCell(onCell ? sel - 1 : 0);
    } else if (e.key === 'Enter' && document.activeElement === input && shown[0]) {
      e.preventDefault(); location.hash = `#/${shown[0].id}`;
    } else if (e.key === 'Escape') {
      /* En cascade : vider l'invite d'abord, revenir à toutes les familles
         ensuite. C'est le seul chemin de retour depuis ⌥1–0, qui ne sert plus
         qu'à désigner une famille. */
      e.preventDefault();
      if (input.value) input.value = ''; else family = '';
      sel = 0; paint(); input.focus();
    } else if (e.key === 'Tab' && !e.shiftKey && document.activeElement === input
               && input.value.trim() && shown[sel]) {
      /* Complétion à la manière d'un shell. Uniquement depuis une invite déjà
         remplie : une invite vide tabule normalement, la page reste parcourable
         au clavier de bout en bout. */
      e.preventDefault();
      input.value = shown[sel].id; sel = 0; paint(); input.focus();
    }
  };

  input.addEventListener('input', () => { sel = 0; paint(); });
  list.addEventListener('focusin', (e) => {
    const i = cells().indexOf(e.target);
    if (i !== -1) { sel = i; setPos(); }
  });
  document.addEventListener('keydown', onKey);
  root.addEventListener('sak:unmount', () => document.removeEventListener('keydown', onKey));

  /** Point d'entrée du clavier global : `/` et Ctrl/⌘+K visent cette invite. */
  root.focusFilter = () => { input.focus(); input.select(); };

  paint();
  /* Sur un grand écran, l'invite prend le focus comme dans un TUI. Sur mobile,
     ce serait le clavier virtuel qui s'ouvrirait en travers du listing. */
  if (window.matchMedia?.('(min-width: 900px)').matches) input.focus();
  return root;
}
