/* Application shell: navigation, hash routing, command palette and tool
   mounting. */

import { h, clear, $ } from './ui.js';
import { TOOLS, CATEGORIES, byId, loadTool, search, toolName, toolDesc, categoryName } from './registry.js';
import { homeView } from './home-view.js';
import { applyTheme, setSetting, resolvedMode } from './theme.js';
import { store } from './store.js';
import { settingsView } from './settings-view.js';
import { privacyView } from './privacy-view.js';
import { offlineState } from './lib/privacy.js';
import { initOffline, onOfflineChange, offlineReady, swSupported, onUpdateReady, applyUpdate } from './offline.js';
import { t, tn, lang, setLang, onLangChange, LANGS } from './i18n.js';

const { s: prefs } = store('nav', { favorites: [], lastTool: '', recentTools: [] });

const app = $('#app');
const sidebar = h('aside.sidebar');
const main = h('main.main');
const titleEl = h('h1');
const subEl = h('div.sub');
const topActions = h('div.row');
const view = h('div.view');

/* --------------------------------- Bar --------------------------------- */
const burger = h('button.btn.ghost.icon.burger', { type: 'button', icon: 'menu',
  onclick: () => document.body.dataset.nav = document.body.dataset.nav === 'open' ? '' : 'open' });
burger.setAttribute('aria-label', t('app.openMenu'));

/** Status pill: "no data sent" + offline availability. */
function offlineBadge(extraClass = '') {
  const state = offlineState({ online: navigator.onLine, supported: swSupported(), ready: offlineReady() });
  return h(`a.offline-badge${extraClass}`, {
    href: '#/privacy', dataset: { tone: state.tone }, title: t('app.badgeTitle', { detail: state.detail }),
  }, h('span.dot'), h('span.badge-main', { text: t('app.chipNoData') }), h('span.badge-sub', { text: state.label }));
}

const topBadge = h('div.badge-slot', {}, offlineBadge('.compact'));
const topbar = h('header.topbar', {}, burger,
  h('div', {}, titleEl, subEl), h('div.spacer'), topBadge, topActions);

main.append(topbar, view);

/* ------------------------------- Favourites ------------------------------- */
const isFav = (id) => prefs.favorites.includes(id);
const toggleFav = (id) => {
  prefs.favorites = isFav(id) ? prefs.favorites.filter((x) => x !== id) : [...prefs.favorites, id];
  buildSidebar();
  // L'accueil ouvre sur une section « Favoris » : elle suit l'étoile aussitôt.
  if (!location.hash.replace(/^#\/?/, '')) route();
};

/* --------------------------------- Sidebar --------------------------------- */
function navItem(tool) {
  const star = h('span.star', { icon: 'star', class: isFav(tool.id) ? 'on' : '', role: 'button',
    title: isFav(tool.id) ? t('app.favRemove') : t('app.favAdd'),
    onclick: (e) => { e.preventDefault(); e.stopPropagation(); toggleFav(tool.id); } });
  return h('a.nav-item', {
    href: `#/${tool.id}`, dataset: { tool: tool.id },
    'aria-current': location.hash === `#/${tool.id}` ? 'page' : null,
  }, h('span', { icon: tool.icon }), h('span', { text: toolName(tool) }), star);
}

/** Language switch: two buttons, immediate effect. */
function langSwitch() {
  const wrap = h('div.seg', { role: 'group', 'aria-label': t('app.language'), title: t('app.languageTitle') });
  for (const l of LANGS) {
    wrap.appendChild(h('button', {
      type: 'button', text: l.id.toUpperCase(), lang: l.id, 'aria-pressed': String(lang() === l.id),
      title: l.label, onclick: () => setLang(l.id),
    }));
  }
  return wrap;
}

function buildSidebar() {
  const nav = h('nav.nav');
  const favs = TOOLS.filter((x) => isFav(x.id));
  if (favs.length) {
    nav.appendChild(h('div.nav-group-title', { text: t('app.favorites') }));
    for (const x of favs) nav.appendChild(navItem(x));
  }
  const recent = [...new Set(Array.isArray(prefs.recentTools) ? prefs.recentTools : [])].map(byId).filter(Boolean).slice(0, 3);
  if (recent.length) {
    nav.appendChild(h('div.nav-group-title', { text: t('app.recentTools'), dataset: { recent: 'true' } }));
    for (const tool of recent) nav.appendChild(navItem(tool));
  }
  for (const cat of CATEGORIES) {
    const listed = TOOLS.filter((x) => x.category === cat);
    if (!listed.length) continue;
    nav.appendChild(h('div.nav-group-title', { text: categoryName(cat) }));
    for (const x of listed) nav.appendChild(navItem(x));
  }

  clear(sidebar).append(
    h('a.brand', { href: '#/' },
      h('span.brand-mark', { icon: 'swiss-cross' }),
      h('div', {}, h('div.brand-name', { text: 'Swiss Army Knife' }), h('div.brand-sub', { text: t('app.tagline') }))),
    h('div.side-search', {}, h('button', { type: 'button', onclick: openPalette },
      h('span', { icon: 'search', style: { width: '15px', height: '15px', display: 'inline-flex' } }),
      t('app.search'), h('kbd', { text: navigator.platform.includes('Mac') ? '⌘K' : 'Ctrl K' }))),
    nav,
    h('div.side-badge', {}, offlineBadge()),
    h('div.side-foot', {},
      h('a.btn.sm.ghost', { href: '#/', icon: 'home', title: t('app.home') }, t('app.home')),
      h('a.btn.sm.ghost', { href: '#/settings', icon: 'settings', title: t('app.settings') }, t('app.settings')),
      h('button.btn.sm.ghost.icon', { type: 'button', icon: resolvedMode() === 'dark' ? 'sun' : 'moon',
        title: t('app.toggleMode'),
        onclick: () => { setSetting('mode', resolvedMode() === 'dark' ? 'light' : 'dark'); buildSidebar(); } })),
    h('div.side-foot', {}, langSwitch()),
  );
  markCurrent();
}

function markCurrent() {
  for (const a of sidebar.querySelectorAll('.nav-item')) {
    a.setAttribute('aria-current', a.getAttribute('href') === location.hash ? 'page' : 'false');
  }
}

/* ------------------------------ Command palette ------------------------------ */
let paletteOpen = false;
function openPalette() {
  if (paletteOpen) return;
  paletteOpen = true;
  let items = TOOLS, active = 0;

  const input = h('input', { type: 'search', placeholder: t('app.searchPlaceholder'), autocomplete: 'off', spellcheck: 'false', 'aria-label': t('app.search') });
  const listEl = h('div.palette-list');
  const overlay = h('div.overlay', { onclick: (e) => { if (e.target === overlay) close(); } });
  const box = h('div.palette', { role: 'dialog', 'aria-modal': 'true' }, input, listEl);
  overlay.appendChild(box);

  const close = () => { paletteOpen = false; overlay.remove(); document.removeEventListener('keydown', onKey); };
  const go = (tool) => { close(); location.hash = `#/${tool.id}`; };

  const paint = () => {
    listEl.replaceChildren(...items.slice(0, 40).map((tool, i) => h('button.palette-item', {
      type: 'button', dataset: { active: String(i === active) }, onclick: () => go(tool),
      onmousemove: () => { if (active !== i) { active = i; paint(); } },
    }, h('span', { icon: tool.icon }), h('span', { text: toolName(tool) }), h('span.cat', { text: categoryName(tool.category) }))));
    if (!items.length) listEl.replaceChildren(h('div.empty', { text: t('app.noToolMatch') }));
  };

  const onKey = (e) => {
    if (e.key === 'Escape') { close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(items.length - 1, active + 1); paint(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); paint(); }
    else if (e.key === 'Enter' && items[active]) { e.preventDefault(); go(items[active]); }
  };
  input.addEventListener('input', () => { items = search(input.value); active = 0; paint(); });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);
  paint();
  input.focus();
}

/* --------------------------------- Views --------------------------------- */

let currentRoot = null;
function setView(node, { title, sub, actions = [], home = false, full = false }) {
  if (currentRoot) currentRoot.dispatchEvent(new CustomEvent('sak:unmount'));
  titleEl.textContent = title;
  subEl.textContent = sub || '';
  topActions.replaceChildren(...actions);
  // L'accueil est un listing plein cadre : il respire mieux sans la colonne
  // de lecture des vues d'outils.
  view.classList.toggle('wide', home);
  // Un outil « plein cadre » (Paintbrush) prend toute la largeur : la vue garde
  // seulement sa marge, la même sur les quatre côtés.
  view.classList.toggle('full', full);
  clear(view).appendChild(node);
  currentRoot = node;
  main.scrollTop = 0;
  document.title = home ? 'Swiss Army Knife' : `${title} · Swiss Army Knife`;
}

async function route() {
  const hash = location.hash.replace(/^#\/?/, '');
  document.body.dataset.nav = '';
  markCurrent();

  if (!hash) {
    // Les comptes de la barre d'état haute de la maquette : la topbar les porte
    // déjà, inutile d'en remettre une dans la vue.
    const sub = `${tn('home.tools', TOOLS.length)} · ${tn('home.familyCount', CATEGORIES.length)}`;
    return setView(homeView({ favorites: prefs.favorites }), { title: t('app.home'), sub, home: true });
  }
  if (hash === 'privacy') {
    return setView(privacyView(), { title: t('app.privacy'), sub: t('app.privacySub') });
  }
  if (hash === 'settings') {
    return setView(settingsView(() => { buildSidebar(); route(); }), { title: t('app.settings'), sub: t('app.settingsSub') });
  }

  const meta = byId(hash);
  if (!meta) {
    return setView(h('div.empty', {}, h('p', { text: t('app.notFoundText') }),
      h('a.btn', { href: '#/' }, t('app.backHome'))), { title: t('app.notFound'), sub: '' });
  }

  const root = h('div.stack');
  const fav = h('button.btn.sm.ghost.icon', { type: 'button', icon: 'star', title: t('app.favorite'),
    style: isFav(meta.id) ? { color: 'var(--accent)' } : {},
    onclick: () => { toggleFav(meta.id); route(); } });
  setView(root, { title: toolName(meta), sub: toolDesc(meta), actions: [fav], full: !!meta.full });
  root.appendChild(h('div.empty', { text: t('app.loading') }));

  try {
    const tool = await loadTool(meta.id);
    if (currentRoot !== root) return;              // the user has already moved on
    clear(root);
    tool.mount(root);
    prefs.lastTool = meta.id;
    prefs.recentTools = [...new Set([meta.id, ...(Array.isArray(prefs.recentTools) ? prefs.recentTools : [])
      .filter((id) => id !== meta.id && byId(id))])].slice(0, 3);
    const scroll = sidebar.querySelector('.nav')?.scrollTop || 0;
    buildSidebar();
    sidebar.querySelector('.nav').scrollTop = scroll;
  } catch (e) {
    clear(root).appendChild(h('div.out.err', { text: t('app.loadError', { msg: e.message }) }));
  }
}

/* --------------------------------- Boot --------------------------------- */
applyTheme();
app.append(sidebar, main);
buildSidebar();
window.addEventListener('hashchange', route);
// Sur l'accueil, l'invite de filtrage remplace la palette : elle fait le même
// travail, en place et sans voile par-dessus le listing. Ailleurs, rien ne change.
const searchHere = () => {
  if (typeof currentRoot?.focusFilter === 'function') { currentRoot.focusFilter(); return; }
  openPalette();
};
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); searchHere(); }
  if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) { e.preventDefault(); searchHere(); }
});

// Language change: we rebuild the sidebar and remount the current view. Tool
// state lives in localStorage, so nothing is lost.
onLangChange(() => {
  burger.setAttribute('aria-label', t('app.openMenu'));
  topBadge.replaceChildren(offlineBadge('.compact'));
  buildSidebar();
  route();
});

route();

initOffline();

/* A new version took over while this page was open: offered, never forced, so
   that nothing being typed is lost. The tool states live in localStorage and
   survive the reload. */
onUpdateReady(() => {
  if (document.querySelector('.update-banner')) return;
  const banner = h('div.update-banner', { role: 'status', 'aria-live': 'polite' },
    h('span', { text: t('app.update.ready') }),
    h('button.btn.primary.sm', { type: 'button', icon: 'refresh', onclick: applyUpdate }, t('app.update.reload')),
    h('button.btn.ghost.icon.sm', {
      type: 'button', icon: 'x', title: t('app.update.later'), 'aria-label': t('app.update.later'),
      onclick: () => banner.remove(),
    }));
  document.body.appendChild(banner);
});
onOfflineChange(() => {
  topBadge.replaceChildren(offlineBadge('.compact'));
  const slot = sidebar.querySelector('.side-badge');
  if (slot) slot.replaceChildren(offlineBadge());
});
