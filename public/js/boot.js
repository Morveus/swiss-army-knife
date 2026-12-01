/* Applies the theme before the first paint, to avoid a flash of light.
   A classic, synchronous script: no inline code, hence no "unsafe-inline"
   exemption needed in the CSP. */
(function () {
  var root = document.documentElement;

  // The language is set before the first paint, like the theme: the i18n
  // module will reach exactly the same decision, with no attribute flicker.
  try {
    var stored = JSON.parse(localStorage.getItem('sak.v1:lang')) || {};
    var langs = ['en', 'fr'];
    var wanted = langs.indexOf(stored.lang) >= 0
      ? stored.lang
      : String((navigator.languages && navigator.languages[0]) || navigator.language || '').toLowerCase().split('-')[0];
    root.lang = langs.indexOf(wanted) >= 0 ? wanted : 'en';
  } catch (e) { root.lang = 'en'; }

  var s = {};
  try { s = JSON.parse(localStorage.getItem('sak.v1:settings')) || {}; } catch (e) { s = {}; }
  var themes = ['slate', 'carbon', 'paper', 'nord'];
  root.dataset.theme = themes.indexOf(s.theme) >= 0 ? s.theme : 'slate';
  var mode = s.mode || 'auto';
  root.dataset.mode = mode === 'auto'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : (mode === 'light' ? 'light' : 'dark');
  var num = function (v, lo, hi, d) { v = Number(v); return isFinite(v) && v >= lo && v <= hi ? v : d; };
  root.style.setProperty('--accent-h', String(num(s.accentH, 0, 360, 258)));
  root.style.setProperty('--accent-s', num(s.accentS, 0, 100, 88) + '%');
  root.style.setProperty('--radius-scale', String(num(s.radius, 0, 2, 1)));
  root.style.setProperty('--density', String(num(s.density, 0.7, 1.4, 1)));
  root.style.setProperty('--app-font-size', num(s.fontSize, 12, 20, 15) + 'px');
})();
