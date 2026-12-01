import { converter } from '../lib/converter.js';
import { h, output, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';

/**
 * La décomposition d'une adresse — schéma, hôte, chemin, paramètres — sous
 * forme de tableau. `null` si ce n'est pas une adresse absolue.
 *
 * Exportée pour que le décodeur de liens de protection la réutilise telle
 * quelle : une seule décomposition dans l'application, pas deux qui dérivent.
 * Rien n'y est cliquable, et tout passe par `textContent`.
 */
export function decomposeTable(value) {
  let u;
  try { u = new URL(value); } catch { return null; }
  const rows = [
    [t('url.scheme'), u.protocol.replace(':', '')], [t('url.user'), u.username], [t('url.host'), u.hostname],
    [t('url.port'), u.port || t('url.portDefault')], [t('url.path'), u.pathname], [t('url.fragment'), u.hash.slice(1)],
  ].filter(([, v2]) => v2 !== '');
  const tbl = h('table.tbl', {}, h('tbody', {},
    ...rows.map(([k, val]) => h('tr', {}, h('td', { text: k }), h('td.mono', { text: val }))),
    ...[...u.searchParams].map(([k, val]) => h('tr', {},
      h('td', {}, h('span.chip.accent', { text: t('url.query') }), ' ', k), h('td.mono', { text: val }))),
  ));
  return h('div.scroll-x', {}, tbl);
}

function parsePane() {
  const { s } = store('tool.url-parse', { value: '' });
  const out = output(t('url.parseEmpty'));
  const input = h('input', { type: 'text', placeholder: t('url.parsePlaceholder'), spellcheck: 'false', value: String(s.value ?? '') });
  const table = h('div');
  const render = () => {
    table.replaceChildren();
    const v = input.value.trim();
    if (!v) { out.set(''); return; }
    const tbl = decomposeTable(v);
    if (!tbl) { out.set(t('url.invalid'), true); return; }
    out.set('');
    table.appendChild(tbl);
  };
  input.addEventListener('input', () => { s.value = input.value; render(); });
  render();
  return h('div.stack', {}, h('p', { text: t('url.decompose') }), input, out, table);
}

export default {
  id: 'url',
  mount: (root) => root.append(converter({
    id: 'url',
    modes: [{ value: 'enc', label: t('url.encode') }, { value: 'dec', label: t('url.decode') }],
    defaults: { full: false },
    swap: (s) => { s.mode = s.mode === 'enc' ? 'dec' : 'enc'; },
    extra: (s, render) => toggleRow(t('url.full'), s, 'full', render),
    sections: [{ id: 'parse', label: t('wb.sec.details'), icon: 'link', body: () => parsePane() }],
    run: (text, s) => {
      if (!text) return '';
      const fns = s.full
        ? { enc: encodeURI, dec: decodeURI }
        : { enc: encodeURIComponent, dec: decodeURIComponent };
      try { return fns[s.mode === 'dec' ? 'dec' : 'enc'](text); }
      catch { throw new Error(t('url.badPercent')); }
    },
  })),
};
