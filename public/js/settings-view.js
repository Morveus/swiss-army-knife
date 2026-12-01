import { h, field, toast, download } from './ui.js';
import { THEMES, ACCENTS, settings, setSetting, applyTheme } from './theme.js';
import { exportAll, importAll, clearAll, allKeys } from './store.js';
import { blobClear } from './blob-store.js';
import { t, tn, lang, setLang, LANGS } from './i18n.js';

export function settingsView(rerender) {
  const langSeg = h('div.seg', { role: 'group', 'aria-label': t('settings.language') }, ...LANGS.map((l) =>
    h('button', {
      type: 'button', text: l.label, lang: l.id, 'aria-pressed': String(lang() === l.id),
      // No `rerender()` here: the language change already remounts the view
      // from main.js, through onLangChange.
      onclick: () => setLang(l.id),
    })));

  const themeGrid = h('div.grid3');
  for (const theme of THEMES) {
    const active = settings.theme === theme.id;
    themeGrid.appendChild(h('button.tool-card', {
      type: 'button', style: active ? { borderColor: 'var(--accent-line)', boxShadow: '0 0 0 1px var(--accent-line)' } : {},
      onclick: () => { setSetting('theme', theme.id); rerender(); },
    },
      h('span.ico', { icon: 'palette' }),
      h('strong', { text: theme.label }), h('span', { text: t(`theme.${theme.id}.hint`) }),
      active ? h('span.chip.accent', { text: t('settings.active'), style: { marginTop: '6px', alignSelf: 'flex-start' } }) : null));
  }

  const modeSeg = h('div.seg', {}, ...[['auto', 'settings.modeAuto'], ['light', 'settings.modeLight'], ['dark', 'settings.modeDark']].map(([v, key]) =>
    h('button', { type: 'button', text: t(key), 'aria-pressed': String(settings.mode === v), onclick: () => { setSetting('mode', v); rerender(); } })));

  const accentRow = h('div.row');
  for (const a of ACCENTS) {
    accentRow.appendChild(h('button', {
      type: 'button', title: t(`accent.${a.id}`), onclick: () => { setSetting('accentH', a.h); rerender(); },
      style: {
        width: '34px', height: '34px', borderRadius: '50%', cursor: 'pointer',
        background: `hsl(${a.h} 88% 64%)`,
        border: settings.accentH === a.h ? '3px solid var(--fg)' : '1px solid var(--border)',
      },
    }));
  }

  const slider = (key, min, max, step, label, hint) => {
    const val = h('span.chip', { text: String(settings[key]) });
    const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(settings[key]) });
    input.addEventListener('input', () => { val.textContent = input.value; setSetting(key, Number(input.value)); });
    return field(label, h('div.row', {}, input, val), hint);
  };

  const fileInput = h('input', { type: 'file', accept: 'application/json', style: { display: 'none' } });
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    if (f.size > 8 * 1024 * 1024) { toast(t('settings.fileTooBig'), 'err'); return; }
    try {
      const n = importAll(JSON.parse(await f.text()));
      toast(tn('settings.restored', n));
      applyTheme(); location.reload();
    } catch (e) { toast(e.message, 'err'); }
  });

  return h('div.stack', {},
    h('section.card', {}, h('header.card-head', { text: t('settings.language') }),
      h('div.card-body.stack', {}, field(t('settings.language'), langSeg, t('settings.languageHint')))),
    h('section.card', {}, h('header.card-head', { text: t('settings.theme') }), h('div.card-body.stack', {}, themeGrid,
      field(t('settings.mode'), modeSeg), field(t('settings.accent'), accentRow))),
    h('section.card', {}, h('header.card-head', { text: t('settings.reading') }), h('div.card-body.stack', {},
      slider('fontSize', 13, 18, 1, t('settings.fontSize'), t('settings.fontSizeHint')),
      slider('density', 0.85, 1.25, 0.05, t('settings.density'), t('settings.densityHint')),
      slider('radius', 0, 1.6, 0.1, t('settings.radius'), t('settings.radiusHint')),
      slider('accentS', 30, 100, 5, t('settings.accentSat'), t('settings.accentSatHint')))),
    h('section.card', {}, h('header.card-head', { text: t('settings.data') }),
      h('div.card-body.stack', {},
        h('p', { style: { fontSize: '13.5px', color: 'var(--fg-muted)' },
          text: tn('settings.dataText', allKeys().length) }),
        h('div.row', {},
          h('button.btn', { type: 'button', icon: 'download', onclick: () => download(`swiss-army-knife-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(exportAll(), null, 2), 'application/json') }, t('settings.export')),
          h('button.btn', { type: 'button', icon: 'upload', onclick: () => fileInput.click() }, t('settings.import')), fileInput,
          h('button.btn.danger', { type: 'button', icon: 'trash', onclick: () => {
            if (!confirm(t('settings.confirmClear'))) return;
            clearAll(); blobClear().finally(() => location.reload());
          } }, t('settings.clearAll')),
        ))),
    h('section.card', {}, h('header.card-head', { text: t('settings.about') }), h('div.card-body.stack', {},
      h('p', { style: { fontSize: '13.5px', color: 'var(--fg-muted)' }, text: t('settings.aboutText') }),
      h('div.row', {}, h('span.chip', { text: t('settings.chipOffline') }), h('span.chip', { text: t('app.chipNoData') }), h('span.chip', { text: t('settings.chipCode') })),
      h('div.row', {}, h('a.btn.sm', { href: '#/privacy', icon: 'shield-check' }, t('settings.privacyLink'))),
    )),
  );
}
