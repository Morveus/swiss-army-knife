/* Numéros de téléphone : ce module ne fait que brancher `lib/phone.js` sur le
   DOM. Tout passe par `h()` et `textContent`, donc rien de ce qui est collé
   n'est jamais interprété comme du balisage.

   Deux décisions valent d'être écrites ici :

   - **Les numéros ne sont pas enregistrés.** Un numéro de téléphone désigne
     une personne ; il n'a pas à survivre à la fermeture de l'onglet. Comme
     pour les identifiants normalisés, seuls les réglages qui ne disent rien
     de personne — le pays par défaut, le mode d'affichage — sont persistés au
     fil de la frappe.

   - **Les tables de numérotation descendent tard.** `lib/phone-data.js` n'est
     importé qu'à l'ouverture de l'outil, jamais au chargement de
     l'application. Aucune requête réseau : le module est dans le dépôt.

   Les noms de pays viennent d'`Intl.DisplayNames`, donc du navigateur, et
   sont traduits sans qu'aucune liste de 250 pays n'entre dans les catalogues
   i18n. Faute de support, le code ISO s'affiche tel quel. */

import { h, field, copy, download, toast } from '../ui.js';
import { store } from '../store.js';
import { t, num, locale } from '../i18n.js';
import { workbench, wbGroup } from '../workbench.js';
import {
  loadPlans, cachedPlans, parsePhone, parseBatch,
  MAX_INPUT, MAX_BATCH_INPUT, MAX_LINES,
} from '../lib/phone.js';
import { PLAN_META } from '../lib/phone-meta.js';

/* Le tableau reste lisible et le rendu instantané : au-delà, l'affichage est
   tronqué, mais la copie et le téléchargement portent bien sur tout le lot. */
const MAX_ROWS = 300;

const MODES = ['single', 'batch'];

/* Exemples : blocs réservés à la documentation (555-01xx en Amérique du Nord,
   20 7946 09xx au Royaume-Uni) ou suites manifestement fabriquées. Aucun ne
   désigne quelqu'un. */
const SAMPLES = [
  { key: 'fr', region: 'FR', value: '06 12 34 56 78' },
  { key: 'intl', region: 'FR', value: '+44 20 7946 0958' },
  { key: 'idd', region: 'FR', value: '00 1 212 555 0199' },
  { key: 'messy', region: 'FR', value: ' +33 (0)1.23.45.67.89 poste 42 ' },
];

const BATCH_SAMPLE = [
  '06 12 34 56 78',
  '+44 20 7946 0958',
  '+1 212 555 0199',
  '01 23 45',
  'pas un numéro',
].join('\n');

const mono = { fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere' };

/** Nom du pays dans la langue courante, ou son code ISO à défaut. */
function regionName(code) {
  if (!code) return '';
  try {
    const names = new Intl.DisplayNames([locale()], { type: 'region' });
    return names.of(code) || code;
  } catch {
    return code;
  }
}

const regionLabel = (code) => `${regionName(code)} (${code})`;

/** Un champ CSV : tout est cité, les guillemets sont doublés (RFC 4180). */
const csvCell = (value) => `"${String(value).split('"').join('""')}"`;

export default {
  id: 'phone-number',
  mount(root) {
    /* Seuls les réglages sont persistés : ni le numéro, ni le lot. */
    const { s } = store('tool.phone-number', { region: 'FR', mode: 'single' });
    if (typeof s.region !== 'string' || !/^[A-Z]{2}$/.test(s.region)) s.region = 'FR';
    if (!MODES.includes(s.mode)) s.mode = 'single';

    let index = cachedPlans();
    let loadError = '';

    const input = h('input', {
      type: 'tel', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off',
      maxlength: String(MAX_INPUT), placeholder: t('tel.placeholder'),
    });
    input.style.fontFamily = 'var(--font-mono)';

    const ta = h('textarea', {
      class: 'tall', spellcheck: 'false', autocapitalize: 'off',
      maxlength: String(MAX_BATCH_INPUT), placeholder: t('tel.batchPlaceholder'),
    });
    ta.style.fontFamily = 'var(--font-mono)';

    const regionPicker = h('select', {});
    const verdict = h('div.stack.tight');
    const formats = h('div');
    const details = h('div');
    const batchStats = h('p.note');
    const batchTable = h('div');
    const dataInfo = h('div.row');

    const singleBox = h('div.stack');
    const batchBox = h('div.stack');

    /* --------------------------- Pays par défaut --------------------------- */

    const fillRegions = () => {
      if (!index) return;
      const options = index.regions
        .map((r) => ({ ...r, label: regionLabel(r.region) }))
        .sort((a, b) => a.label.localeCompare(b.label, locale()));
      regionPicker.replaceChildren(...options.map((r) => h('option', {
        value: r.region,
        text: `${r.label} +${r.code}${r.planned ? '' : ' ·'}`,
        selected: r.region === s.region,
      })));
    };

    /* ------------------------------ Un numéro ------------------------------ */

    const typeChip = (r) => h('span.chip', {
      class: r.ok ? 'ok' : 'danger',
      text: r.ok ? t('tel.plausible') : t('tel.notPlausible'),
    });

    const row = (label, value, extra) => h('tr', {},
      h('td', { text: label, style: { color: 'var(--fg-dim)' } }),
      h('td.mono', { text: value, style: mono }),
      h('td', {}, extra || null));

    const copyBtnFor = (value) => h('button.btn.sm.ghost.icon', {
      type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(value),
    });

    const renderSingle = () => {
      verdict.replaceChildren();
      formats.replaceChildren();
      details.replaceChildren();

      if (!index) {
        verdict.append(h('div.empty', { text: loadError || t('tel.loading') }));
        return;
      }

      const r = parsePhone(input.value, { index, region: s.region });
      if (r.empty) {
        verdict.append(h('div.empty', { text: t('tel.empty') }));
        return;
      }

      verdict.append(
        h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'center', flexWrap: 'wrap' } },
          typeChip(r),
          h('span.chip', { text: t(`tel.type.${r.type}`) }),
          h('span.chip', {
            text: t(`tel.confidence.${r.confidence}`),
            title: t(`tel.confidenceHint.${r.confidence}`),
          })),
        r.ok ? null : h('p', { text: t(`tel.bad.${r.reason}`), style: { margin: '0' } }),
        r.ok || !r.expectedLengths || !r.expectedLengths.length ? null
          : h('p.note', {
            text: t('tel.expectedLengths', {
              expected: r.expectedLengths.join(', '),
              given: num(r.nsn ? r.nsn.length : 0),
            }),
          }),
        r.trunkStripped ? h('p.note', { text: t('tel.trunkStripped') }) : null,
        r.junk ? h('p.note', { text: t('tel.junkIgnored') }) : null,
        r.truncated ? h('p.note', { text: t('tel.truncated', { n: num(MAX_INPUT) }) }) : null,
      );

      if (!r.formats) return;

      formats.append(h('table.tbl', {}, h('tbody', {},
        row(t('tel.e164'), r.formats.e164, copyBtnFor(r.formats.e164)),
        row(t('tel.international'), r.formats.international, copyBtnFor(r.formats.international)),
        row(t('tel.national'), r.formats.national, copyBtnFor(r.formats.national)),
        row(t('tel.rfc3966'), r.formats.rfc3966, copyBtnFor(r.formats.rfc3966)),
      )));

      const rows = [
        row(t('tel.countryCode'), `+${r.code}`),
        row(t('tel.country'), r.regions.length
          ? r.regions.map(regionLabel).join(', ')
          : t('tel.noCountry')),
        r.ndc ? row(t('tel.ndc'), r.ndc) : null,
        r.subscriber ? row(t('tel.subscriber'), r.subscriber) : null,
        r.ext ? row(t('tel.ext'), r.ext) : null,
        row(t('tel.source'), t(`tel.source.${r.source}`)),
      ].filter(Boolean);
      details.append(h('table.tbl', {}, h('tbody', {}, ...rows)));
    };

    /* -------------------------------- Le lot -------------------------------- */

    const batchRow = (item) => h('tr', {},
      h('td.mono', { text: item.input, style: { ...mono, fontSize: '12.5px' } }),
      item.ok
        ? h('td.mono', {}, h('strong', { text: item.formats.e164 }))
        : h('td', {}, h('span.chip', { class: 'danger', text: t(`tel.bad.${item.reason}`) })),
      h('td', { text: item.ok ? t(`tel.type.${item.type}`) : '–', style: { color: 'var(--fg-dim)', fontSize: '12.5px' } }),
      h('td', {
        text: item.ok && item.region ? regionLabel(item.region) : '–',
        style: { color: 'var(--fg-dim)', fontSize: '12.5px' },
      }));

    const toCsv = (batch) => [
      [t('tel.colInput'), t('tel.e164'), t('tel.international'), t('tel.colType'), t('tel.country'), t('tel.colProblem')]
        .map(csvCell).join(','),
      ...batch.items.map((item) => (item.ok
        ? [item.input, item.formats.e164, item.formats.international, t(`tel.type.${item.type}`), item.region, '']
        : [item.input, '', '', '', '', t(`tel.bad.${item.reason}`)]).map(csvCell).join(',')),
    ].join('\r\n');

    let batch = { items: [], total: 0, ok: 0, bad: 0 };

    const renderBatch = () => {
      if (!index) {
        batchTable.replaceChildren(h('div.empty', { text: loadError || t('tel.loading') }));
        return;
      }
      batch = parseBatch(ta.value, { index, region: s.region });
      batchStats.textContent = [
        t('tel.batchStats', { total: num(batch.total), ok: num(batch.ok), bad: num(batch.bad) }),
        batch.capped ? t('tel.capped', { n: num(MAX_LINES) }) : '',
        batch.truncated ? t('tel.batchTruncated', { n: num(MAX_BATCH_INPUT) }) : '',
        batch.items.length > MAX_ROWS ? t('tel.shown', { n: num(MAX_ROWS) }) : '',
      ].filter(Boolean).join(' ');

      if (!batch.items.length) {
        batchTable.replaceChildren(h('div.empty', { text: t('tel.batchEmpty') }));
        return;
      }
      batchTable.replaceChildren(h('div', { style: { overflowX: 'auto' } },
        h('table.tbl', {},
          h('thead', {}, h('tr', {},
            h('th', { text: t('tel.colInput') }),
            h('th', { text: t('tel.e164') }),
            h('th', { text: t('tel.colType') }),
            h('th', { text: t('tel.country') }))),
          h('tbody', {}, ...batch.items.slice(0, MAX_ROWS).map(batchRow)))));
    };

    const render = () => {
      singleBox.hidden = s.mode !== 'single';
      batchBox.hidden = s.mode !== 'batch';
      if (s.mode === 'single') renderSingle(); else renderBatch();
    };

    /* --------------------------- Origine des données --------------------------- */

    const renderDataInfo = () => {
      const ready = Boolean(index);
      dataInfo.replaceChildren(
        h('span.chip', {
          class: ready ? 'ok' : '',
          text: ready ? t('tel.dataReady') : (loadError || t('tel.loading')),
        }),
        h('span.chip', { text: t('tel.dataVersion', { date: PLAN_META.version }) }),
        ...(ready ? [
          h('span.chip', { text: t('tel.dataCodes', { n: num(index.codes.size) }) }),
          h('span.chip', { text: t('tel.dataPlans', { n: num(index.plans.size) }) }),
        ] : []),
      );
    };

    /* ------------------------------ Événements ------------------------------ */

    input.addEventListener('input', renderSingle);
    ta.addEventListener('input', renderBatch);
    regionPicker.addEventListener('change', () => {
      const picked = regionPicker.value;
      if (index && index.byRegion.has(picked)) s.region = picked;
      render();
    });

    const actions = h('div.row', { style: { flexWrap: 'wrap' } },
      ...SAMPLES.map((sample) => h('button.btn.sm.ghost', {
        type: 'button',
        onclick: () => {
          if (index && index.byRegion.has(sample.region)) {
            s.region = sample.region;
            regionPicker.value = sample.region;
          }
          input.value = sample.value;
          renderSingle();
          input.focus();
        },
      }, t(`tel.sample.${sample.key}`))),
      h('button.btn.sm.ghost', {
        type: 'button', icon: 'trash',
        onclick: () => { input.value = ''; renderSingle(); input.focus(); },
      }, t('conv.clear')),
    );

    const batchActions = h('div.row', { style: { flexWrap: 'wrap' } },
      h('button.btn.sm', {
        type: 'button', icon: 'copy',
        onclick: () => (batch.items.length ? copy(toCsv(batch)) : toast(t('tel.nothing'), 'err')),
      }, t('tel.copyCsv')),
      h('button.btn.sm.ghost', {
        type: 'button', icon: 'download',
        onclick: () => (batch.items.length
          ? download(t('tel.filename'), toCsv(batch), 'text/csv;charset=utf-8')
          : toast(t('tel.nothing'), 'err')),
      }, t('tel.download')),
      h('button.btn.sm.ghost', {
        type: 'button',
        onclick: () => { ta.value = BATCH_SAMPLE; renderBatch(); },
      }, t('tel.batchSample')),
      h('button.btn.sm.ghost', {
        type: 'button', icon: 'trash',
        onclick: () => { ta.value = ''; renderBatch(); ta.focus(); },
      }, t('conv.clear')),
    );

    /* --------------------------------- Vue --------------------------------- */

    /* Le menu ouvert choisit le mode : la saisie y est, le résultat à droite. */
    singleBox.append(
      h('label.field', {}, t('tel.result'), verdict),
      formats,
      wbGroup(t('tel.breakdown'), details),
    );

    batchBox.append(
      h('label.field', {}, t('tel.result'), batchStats),
      batchTable,
    );

    const initial = s.mode;
    const wb = workbench({
      id: 'phone-number',
      railWidth: 340,
      sections: [
        { id: 'single', label: t('tel.mode.single'), icon: 'phone', body: [
          field(t('tel.input'), input, t('tel.inputHint')),
          actions,
        ] },
        { id: 'batch', label: t('tel.mode.batch'), icon: 'checklist', body: [
          field(t('tel.batchInput'), ta, t('tel.batchInputHint')),
          batchActions,
        ] },
        { id: 'options', label: t('wb.sec.options'), icon: 'globe', body: field(t('tel.region'), regionPicker, t('tel.regionHint')) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          wbGroup(t('tel.data'), dataInfo,
            h('p.note', { text: t('tel.dataSource', { source: PLAN_META.source }) }),
            h('p.note', { text: t('tel.dataScope') })),
          wbGroup(null, h('p.note', { text: t('tel.disclaimer') }), h('p.note', { text: t('tel.privacy') })),
        ] },
      ],
      onSelect: (id) => { if (MODES.includes(id) && id !== s.mode) { s.mode = id; render(); } },
      stage: h('div.stack', {}, singleBox, batchBox),
      stageScroll: 'scroll',
    });
    root.append(wb.el);
    if (MODES.includes(initial)) wb.select(initial);

    renderDataInfo();
    render();

    /* Les tables descendent maintenant, et une seule fois. Rien ne part sur
       le réseau : c'est un import de module, servi par le dépôt. */
    if (!index) {
      loadPlans()
        .then((loaded) => {
          index = loaded;
          fillRegions();
          renderDataInfo();
          render();
        })
        .catch((e) => {
          loadError = e && e.message ? e.message : t('tel.dataFailed');
          renderDataInfo();
          render();
          toast(t('tel.dataFailed'), 'err');
        });
    } else {
      fillRegions();
    }
  },
};
