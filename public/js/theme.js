/* Appearance engine. All graphical customisation goes through here:
   a theme = an id present in themes.css + an entry in THEMES.
   Values are applied as CSS variables on <html>, so any later visual overhaul
   happens without touching the tools. */

import { store } from './store.js';

// Theme names are proper nouns: only their hint labels and the colour names
// translate, through the `theme.<id>.hint` and `accent.<id>` keys.
export const THEMES = [
  { id: 'slate', label: 'Slate' },
  { id: 'carbon', label: 'Carbon' },
  { id: 'paper', label: 'Paper' },
  { id: 'nord', label: 'Nord' },
  // Phosphor pose son propre accent dans themes.css : c'est un terminal ambre,
  // pas une peau de plus à recolorer.
  { id: 'phosphor', label: 'Phosphor' },
];

export const ACCENTS = [
  { id: 'violet', h: 258 }, { id: 'indigo', h: 226 }, { id: 'azure', h: 202 },
  { id: 'turquoise', h: 172 }, { id: 'green', h: 148 }, { id: 'amber', h: 38 },
  { id: 'orange', h: 22 }, { id: 'pink', h: 336 },
];

const DEFAULTS = {
  theme: 'slate',
  mode: 'auto',        // auto | light | dark
  accentH: 258,
  accentS: 88,
  radius: 1,           // 0.4 … 1.6
  density: 1,          // 0.85 … 1.25
  fontSize: 15,        // 13 … 17
  monoOutput: true,
};

const { s: settings, flush } = store('settings', DEFAULTS);
export { settings };

const mediaDark = window.matchMedia('(prefers-color-scheme: dark)');
const clamp = (v, lo, hi, dflt) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : dflt);

export function resolvedMode() {
  return settings.mode === 'auto' ? (mediaDark.matches ? 'dark' : 'light') : settings.mode;
}

export function applyTheme() {
  const root = document.documentElement;
  const theme = THEMES.some((t) => t.id === settings.theme) ? settings.theme : DEFAULTS.theme;
  root.dataset.theme = theme;
  root.dataset.mode = resolvedMode();
  root.style.setProperty('--accent-h', String(clamp(settings.accentH, 0, 360, 258)));
  root.style.setProperty('--accent-s', `${clamp(settings.accentS, 0, 100, 88)}%`);
  root.style.setProperty('--radius-scale', String(clamp(settings.radius, 0, 2, 1)));
  root.style.setProperty('--density', String(clamp(settings.density, 0.7, 1.4, 1)));
  root.style.setProperty('--app-font-size', `${clamp(settings.fontSize, 12, 20, 15)}px`);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', getComputedStyle(root).getPropertyValue('--bg').trim() || '#0b0d14');
}

export function setSetting(key, value) {
  settings[key] = value;
  applyTheme();
}

mediaDark.addEventListener('change', () => { if (settings.mode === 'auto') applyTheme(); });
window.addEventListener('pagehide', flush);
