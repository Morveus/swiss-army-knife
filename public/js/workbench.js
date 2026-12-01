/* L'établi : la disposition commune des outils qu'on utilise sans faire
   défiler la page.

   À gauche, dans la zone de l'outil, un panneau de réglages organisé en menus
   (des onglets : Image, Textes, Style, Export, Aide…), avec ses actions
   principales épinglées en bas. À droite, la zone de travail (aperçu, toile,
   éditeur, résultat), qui prend toute la place restante. L'ensemble est calé
   sur la hauteur de l'écran : c'est le panneau qui défile s'il le faut, ou la
   zone de travail, jamais la page.

   Sur un écran étroit (téléphone, plié ou non), la zone de travail passe en
   haut et les menus en dessous, onglets en tête : on voit toujours ce qu'on
   règle.

   Un outil n'écrit pas de mise en page : il décrit ses sections et sa zone de
   travail, et ce module fait le reste. Les règles visuelles sont toutes dans
   `css/app.css`, section « Établi » (`.wb-*`), et ne lisent que des variables
   sémantiques : un thème les habille comme le reste.

     const wb = workbench({
       id: 'meme',
       sections: [
         { id: 'image', label: t('wb.sec.image'), icon: 'image', body: imagePanel },
         { id: 'help', label: t('wb.sec.help'), icon: 'book', body: helpPanel },
       ],
       actions: exportBtn,           // épinglé sous les menus, toujours visible
       stage: canvasWrap,            // la zone de droite
       bar: chips,                   // facultatif : ligne d'état au-dessus de la zone
     });
     root.append(wb.el);
     wb.onFit(() => layoutCanvas()); // appelé quand la zone change de taille

   L'onglet ouvert est mémorisé par outil. `select(id)` en ouvre un depuis le
   code (un clic sur l'image ouvre « Textes », par exemple). L'option
   `onSelect`, ou `wb.onSelect(cb)` après coup (`wb.current` donne alors
   l'onglet du départ), prévient l'outil quand un menu s'ouvre, pour une zone
   de travail qui suit le menu ouvert. */

import { h } from './ui.js';
import { store } from './store.js';
import { t } from './i18n.js';

/** Sous cette largeur d'établi, la zone de travail passe au-dessus des menus. */
export const COMPACT_WIDTH = 700;
/** La hauteur en dessous de laquelle l'établi ne descend pas. */
export const MIN_HEIGHT = 360;

/**
 * @param {object} o
 * @param {string} o.id                identifiant de l'outil (mémoire de l'onglet)
 * @param {Array<{id:string,label:string,icon?:string,body:Node|(()=>Node),hidden?:boolean}>} o.sections
 * @param {Node|Node[]} [o.actions]    actions épinglées en bas du panneau
 * @param {Node} o.stage               zone de travail, à droite
 * @param {Node|Node[]} [o.bar]        ligne d'état ou d'actions au-dessus de la zone
 * @param {'auto'|'scroll'} [o.stageScroll] 'scroll' : la zone défile elle-même
 *                                     (listes, résultats longs) ; 'auto' (défaut) :
 *                                     la zone ne défile pas, son contenu s'adapte
 * @param {number} [o.railWidth]       largeur du panneau en px (défaut 300)
 * @param {string} [o.tab]             onglet à ouvrir au montage, s'il existe (un
 *                                     outil à modes y passe son mode mémorisé)
 * @param {(id:string)=>void} [o.onSelect] appelé à chaque ouverture d'un menu,
 *                                     la première comprise (un menu qui choisit
 *                                     aussi le mode de l'outil : Encoder, Décoder…)
 * @param {'stack'|'side'} [o.compact] écran étroit : 'stack' (défaut) met la zone
 *                                     de travail au-dessus des menus ; 'side' garde
 *                                     le panneau à gauche (palette d'outils étroite)
 */
export function workbench({ id, sections, actions = null, stage, bar = null, stageScroll = 'auto', railWidth = null, tab = null, onSelect = null, compact = 'stack' }) {
  const { s } = store(`wb.${id}`, { tab: '' });
  const visible = sections.filter((sec) => !sec.hidden);
  if (tab && visible.find((sec) => sec.id === tab)) s.tab = tab;
  if (!visible.find((sec) => sec.id === s.tab)) s.tab = visible[0]?.id ?? '';

  const tabs = h('div.wb-tabs', { role: 'tablist', 'aria-label': t('wb.menu') });
  const panels = h('div.wb-panels');
  const entries = new Map();
  const selectListeners = new Set();

  for (const sec of visible) {
    const tabId = `wb-${id}-tab-${sec.id}`;
    const panelId = `wb-${id}-panel-${sec.id}`;
    const tab = h('button.wb-tab', {
      type: 'button', role: 'tab', id: tabId, 'aria-controls': panelId, title: sec.label,
      dataset: { section: sec.id },
      onclick: () => select(sec.id),
      onkeydown: (e) => {
        const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
        if (!(e.key in keys)) return;
        e.preventDefault();
        const i = visible.indexOf(sec);
        const next = visible[(i + keys[e.key] + visible.length) % visible.length];
        select(next.id);
        entries.get(next.id)?.tab.focus();
      },
    }, sec.icon ? h('span.wb-tab-icon', { icon: sec.icon }) : null, h('span.wb-tab-label', { text: sec.label }));
    const panel = h('section.wb-panel', { role: 'tabpanel', id: panelId, 'aria-labelledby': tabId, tabindex: '-1' });
    // Un contenu donné en nœuds est posé tout de suite (caché avec son
    // panneau) : il est dans le document comme avant la migration. Seul un
    // contenu décrit par une fonction attend la première ouverture.
    const eager = typeof sec.body !== 'function';
    if (eager && sec.body) panel.append(...[].concat(sec.body));
    entries.set(sec.id, { sec, tab, panel, built: eager });
    tabs.append(tab);
    panels.append(panel);
  }

  /** Ouvre une section. Le contenu d'une section décrite par une fonction est construit à la première ouverture. */
  function select(sectionId) {
    if (!entries.has(sectionId)) return;
    s.tab = sectionId;
    for (const [key, entry] of entries) {
      const on = key === sectionId;
      if (on && !entry.built) {
        const body = typeof entry.sec.body === 'function' ? entry.sec.body() : entry.sec.body;
        if (body) entry.panel.append(...[].concat(body));
        entry.built = true;
      }
      entry.tab.setAttribute('aria-selected', String(on));
      entry.tab.tabIndex = on ? 0 : -1;
      entry.panel.hidden = !on;
    }
    if (panels.scrollTop) panels.scrollTop = 0;
    onSelect?.(sectionId);
    for (const cb of selectListeners) cb(sectionId);
  }

  const rail = h('aside.wb-rail', {},
    visible.length > 1 ? tabs : null,
    panels,
    actions ? h('div.wb-actions', {}, ...[].concat(actions)) : null);
  const stageEl = h('div.wb-stage', { class: stageScroll === 'scroll' ? 'is-scroll' : '' }, stage);
  const work = h('div.wb-work', {}, bar ? h('div.wb-bar', {}, ...[].concat(bar)) : null, stageEl);
  const el = h('div.wb', { dataset: { wb: id } }, rail, work);
  if (railWidth) el.style.setProperty('--wb-rail', `${railWidth}px`);
  if (visible.length <= 1) el.classList.add('is-single');
  if (compact === 'side') el.classList.add('is-side');

  select(s.tab);

  /* ------------------------------ hauteur ------------------------------- */
  // Sous l'en-tête de la page, l'établi prend la hauteur qui reste dans la
  // zone qui défile (`.main`) : la page elle-même ne défile plus.
  const listeners = new Set();
  let disposed = false;
  let frame = 0;
  let lastSize = '';

  function fit() {
    frame = 0;
    if (disposed || !el.isConnected) return;
    const scroller = el.closest('.main');
    const r = el.getBoundingClientRect();
    let available;
    if (scroller) {
      const sr = scroller.getBoundingClientRect();
      available = scroller.clientHeight - (r.top - sr.top + scroller.scrollTop) - bottomGap(el, scroller);
    } else {
      available = (window.visualViewport?.height || window.innerHeight) - (r.top + window.scrollY) - 16;
    }
    el.style.setProperty('--wb-height', `${Math.max(MIN_HEIGHT, Math.floor(available))}px`);
    // Ce qui déborde encore (une ligne sous l'établi, une marge) est retiré.
    if (scroller) {
      const extra = scroller.scrollHeight - scroller.clientHeight;
      if (extra > 0) el.style.setProperty('--wb-height', `${Math.max(MIN_HEIGHT, Math.floor(available - extra))}px`);
    }
    el.classList.toggle('is-compact', el.clientWidth < COMPACT_WIDTH);
    const size = `${stageEl.clientWidth}x${stageEl.clientHeight}`;
    if (size !== lastSize) { lastSize = size; for (const cb of listeners) cb(stageEl.clientWidth, stageEl.clientHeight); }
  }
  // Hors navigateur (tests de montage), rien à mesurer : pas d'image à attendre.
  const raf = globalThis.requestAnimationFrame?.bind(globalThis);
  const schedule = () => { if (!frame && !disposed && raf) frame = raf(fit); };

  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
  observer?.observe(stageEl);
  observer?.observe(el);
  globalThis.addEventListener?.('resize', schedule);
  globalThis.visualViewport?.addEventListener('resize', schedule);
  // Monté hors du document au départ : on attend d'y être pour mesurer.
  raf?.(schedule);

  function dispose() {
    disposed = true;
    if (frame) globalThis.cancelAnimationFrame?.(frame);
    observer?.disconnect();
    globalThis.removeEventListener?.('resize', schedule);
    globalThis.visualViewport?.removeEventListener('resize', schedule);
    listeners.clear();
    selectListeners.clear();
  }
  // Un outil démonté (changement de route, de langue) libère ses écouteurs seul.
  queueMicrotask(() => el.closest?.('.stack')?.addEventListener('sak:unmount', dispose, { once: true }));

  return {
    el, stage: stageEl, rail, select, fit: schedule, dispose,
    /** `cb(largeur, hauteur)` de la zone de travail, à chaque changement de taille. */
    onFit(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    /** `cb(id)` à chaque ouverture d'un menu : la zone de travail peut suivre l'onglet ouvert. */
    onSelect(cb) { selectListeners.add(cb); return () => selectListeners.delete(cb); },
    get current() { return s.tab; },
  };
}

/** Ce qui sépare le bas de l'établi du bas de la zone qui défile (marge de la vue). */
function bottomGap(el, scroller) {
  const view = el.closest('.view');
  const pad = view ? parseFloat(getComputedStyle(view).paddingBottom) || 0 : 16;
  return Math.max(8, pad);
}

/**
 * Une sous-partie d'un menu : un titre discret et son contenu.
 * `wbGroup(t('meme.format'), formatBox, qualityRow)`
 */
export function wbGroup(title, ...body) {
  return h('div.wb-group', {}, title ? h('div.wb-group-title', { text: title }) : null, ...body);
}

/**
 * Les volets d'une zone de travail en texte : entrée et sortie côte à côte sur
 * un écran large, l'une sous l'autre sur un écran étroit, chacune à pleine
 * hauteur. Le contrôle (textarea, `.out`) s'étire ; ce qui l'entoure non.
 *   wbPanes(wbPane(t('conv.input'), ta, headActions), wbPane(t('conv.output'), out, outActions))
 * Trois volets ou plus : `panes.classList.add('is-grid')` les range sur deux
 * colonnes, le dernier volet impair sur toute la largeur (texte, résultat,
 * détail). Un volet qui n'est pas un champ (tableau, liste) reçoit un contrôle
 * `div.wb-scroll`, qui défile seul (`.is-boxed` l'encadre comme un champ) ;
 * `pane.hidden` masque un volet.
 */
export function wbPanes(...panes) {
  return h('div.wb-panes', {}, ...panes);
}

/** Un volet : titre et actions en tête, puis le contrôle étiré, puis un pied facultatif. */
export function wbPane(title, control, actions = null, foot = null) {
  return h('div.wb-pane', {},
    (title || actions) ? h('div.wb-pane-head', {},
      title ? h('span.wb-pane-title', { text: title }) : null,
      actions ? h('div.wb-pane-actions', {}, ...[].concat(actions)) : null) : null,
    h('div.wb-pane-body', {}, control),
    foot ? h('div.wb-pane-foot', {}, ...[].concat(foot)) : null);
}
