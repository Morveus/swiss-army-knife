/* Adresses MAC : tirer une adresse valide, ou retrouver le fabricant d'une
   adresse existante. Toute la logique est dans `lib/mac.js` (pure) et
   `lib/oui.js` (la base embarquée) ; il ne reste ici que l'interface.

   La base des préfixes pèse quelque 740 ko : elle n'est importée qu'au premier
   besoin — ouvrir l'outil ne la charge pas, chercher un fabricant si. */

import { h, field, copy, download, toast, toggleRow, segmented, debounce } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { FORMAT_IDS, MAX_COUNT, formatMac, macFlags, parseMac, parsePrefix, prefixRange, randomMacs } from '../lib/mac.js';
import { loadOui, lookupOui, searchVendors, cachedOui, OUI_META } from '../lib/oui.js';
import { workbench } from '../workbench.js';

const mono = { fontFamily: 'var(--font-mono)' };

const row = (label, value, extra) => h('div.row', { style: { gap: 'var(--sp-3)' } },
  h('span', { text: label, style: { minWidth: '150px', fontSize: '12.5px', color: 'var(--fg-muted)', fontWeight: '600' } }),
  h('code', { text: value, style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '13.5px' } }),
  extra ? h('span.chip', { text: extra }) : null,
  h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(value) }));

export default {
  id: 'mac',
  mount(root) {
    const { s } = store('tool.mac', {
      count: 5, format: 'colon', upper: false, prefix: '', local: 'set', cast: 'unicast',
      vendorQuery: '', lookup: '',
    });
    if (!FORMAT_IDS.includes(s.format)) s.format = 'colon';

    /* ------------------------------ Génération ------------------------------ */

    const list = h('div.stack.tight');
    const genError = h('div.stack.tight');
    let values = [];

    const generate = () => {
      genError.replaceChildren();
      let bytes;
      try {
        bytes = randomMacs(Number(s.count), { prefix: String(s.prefix || ''), local: s.local, cast: s.cast });
      } catch (e) {
        list.replaceChildren();
        values = [];
        genError.appendChild(h('div.out.err', { text: e.message }));
        return;
      }
      values = bytes.map((b) => formatMac(b, s.format, s.upper));
      list.replaceChildren(...bytes.map((b, i) => {
        const flags = macFlags(b);
        return h('div.row', { style: { gap: 'var(--sp-2)' } },
          h('code', { text: values[i], style: { flex: '1', overflowWrap: 'anywhere', fontSize: '14px' } }),
          h('span.chip', { text: t(`mac.scope.${flags.scope}`) }),
          h('span.chip', { text: t(`mac.kind.${flags.kind}`) }),
          h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(values[i]) }));
      }));
    };

    const count = h('input', { type: 'number', min: '1', max: String(MAX_COUNT), value: String(s.count) });
    count.addEventListener('input', () => { s.count = Number(count.value) || 1; generate(); });

    const format = h('select', {}, ...FORMAT_IDS.map((v) => h('option', { value: v, text: t(`mac.format.${v}`), selected: s.format === v })));
    format.addEventListener('change', () => { s.format = format.value; generate(); });

    const prefix = h('input', { type: 'text', spellcheck: 'false', value: s.prefix, placeholder: t('mac.prefixPlaceholder'), style: mono });
    prefix.addEventListener('input', () => { s.prefix = prefix.value; generate(); });

    const localSeg = segmented(
      [['set', 'local'], ['clear', 'universal'], ['keep', 'keep']].map(([value, key]) => ({ value, label: t(`mac.bit.${key}`) })),
      s.local, (v) => { s.local = v; generate(); });
    const castSeg = segmented(
      [['unicast', 'unicast'], ['multicast', 'multicast'], ['keep', 'keep']].map(([value, key]) => ({ value, label: t(`mac.bit.${key}`) })),
      s.cast, (v) => { s.cast = v; generate(); });

    /* --------------------- Choix du préfixe par fabricant --------------------- */

    const vendorHits = h('div.row');
    const vendorQuery = h('input', { type: 'search', spellcheck: 'false', value: s.vendorQuery, placeholder: t('mac.vendorPlaceholder') });

    const showVendorHits = () => {
      const db = cachedOui();
      const q = String(s.vendorQuery || '');
      if (!db || q.trim().length < 2) { vendorHits.replaceChildren(); return; }
      const hits = searchVendors(db, q, 8);
      vendorHits.replaceChildren(...(hits.length
        ? hits.map((hit) => h('button.btn.sm.ghost', {
          type: 'button', title: `${hit.name} · ${hit.type}`,
          text: `${hit.prefix} · ${hit.name.length > 28 ? `${hit.name.slice(0, 27)}…` : hit.name}`,
          onclick: () => { prefix.value = hit.prefix; s.prefix = hit.prefix; generate(); },
        }))
        : [h('span.chip', { text: t('mac.vendorNone') })]));
    };

    const runVendorSearch = debounce(() => { withDb(showVendorHits); }, 220);
    vendorQuery.addEventListener('input', () => { s.vendorQuery = vendorQuery.value; runVendorSearch(); });

    /* ----------------------------- Identification ----------------------------- */

    const lookupInput = h('input', { type: 'text', spellcheck: 'false', value: s.lookup, placeholder: t('mac.lookupPlaceholder'), style: mono });
    const details = h('div.stack.tight');
    const vendorBox = h('div.stack.tight');

    const renderLookup = () => {
      details.replaceChildren();
      vendorBox.replaceChildren();
      const text = String(s.lookup || '').trim();
      if (!text) return;

      let hex;
      try { hex = parsePrefix(text); }
      catch (e) { details.appendChild(h('div.out.err', { text: e.message })); return; }

      const full = hex.length === 12;
      const bytes = full ? parseMac(hex) : prefixRange(hex).first;
      const flags = macFlags(bytes);

      if (full) {
        for (const id of FORMAT_IDS) details.appendChild(row(t(`mac.format.${id}`), formatMac(bytes, id, s.upper)));
      } else {
        const { first, last, bits } = prefixRange(hex);
        details.append(
          row(t('mac.prefix'), formatMac(first, s.format, s.upper), t('mac.bits', { n: bits })),
          row(t('mac.blockFirst'), formatMac(first, s.format, s.upper)),
          row(t('mac.blockLast'), formatMac(last, s.format, s.upper)),
        );
      }

      const chips = h('div.row', {},
        h('span.chip', { class: flags.local ? 'warn' : 'accent', text: t(`mac.scope.${flags.scope}`), title: t(`mac.scopeHint.${flags.scope}`) }),
        h('span.chip', { class: flags.multicast ? 'warn' : '', text: t(`mac.kind.${flags.kind}`), title: t(`mac.kindHint.${flags.kind}`) }),
        flags.broadcast ? h('span.chip.danger', { text: t('mac.broadcast') }) : null);
      details.appendChild(chips);

      if (flags.local) {
        vendorBox.appendChild(h('div.out', { text: t('mac.localNoVendor') }));
        return;
      }

      const db = cachedOui();
      if (!db) { vendorBox.appendChild(h('div.out', { text: t('mac.dbLoading') })); withDb(renderLookup); return; }

      const hit = lookupOui(db, hex);
      if (!hit) {
        vendorBox.appendChild(h('div.out', { text: t('mac.vendorUnknown') }));
        return;
      }
      /* `append` est celui du DOM, pas celui de `ui.js` : il écrirait « null »
         en toutes lettres. Le bloc conditionnel s'ajoute donc à part. */
      vendorBox.append(
        row(t('mac.vendor'), hit.name, hit.type),
        row(t('mac.assignedPrefix'), formatMac(prefixRange(hit.prefix).first, s.format, s.upper), t('mac.bits', { n: hit.bits })),
        h('div.row', {}, h('span.chip', { text: t(`mac.registry.${hit.type}`), title: t(`mac.registryHint.${hit.type}`) })),
      );
      if (hit.authority) vendorBox.appendChild(h('div.out', { text: t('mac.authorityBlock') }));
    };

    lookupInput.addEventListener('input', () => { s.lookup = lookupInput.value; renderLookup(); });

    /* ------------------------- Chargement de la base ------------------------- */

    const dbInfo = h('div.row');
    let loading = false;

    /* La métadonnée est connue sans rien décompresser : elle vient de
       `oui-meta.js`, quelques lignes chargées avec l'outil. Seul l'état du
       chargement change au fil des clics. */
    const renderDbInfo = () => {
      const db = cachedOui();
      dbInfo.replaceChildren(
        h('span.chip', { class: db ? 'ok' : '', text: db ? t('mac.dbReady') : (loading ? t('mac.dbLoading') : t('mac.dbIdle')) }),
        h('span.chip', { text: t('mac.dbVersion', { date: OUI_META.version }) }),
        h('span.chip', { text: t('mac.dbEntries', { n: num(OUI_META.entries) }) }),
        ...['MA-L', 'MA-M', 'MA-S'].map((type) => h('span.chip', { text: `${type} ${num(OUI_META.counts[type] || 0)}` })),
      );
    };

    /** Charge la base une fois, puis rejoue `after`. Aucun appel réseau : le
        module de données est dans le dépôt, il est simplement importé tard. */
    function withDb(after) {
      if (cachedOui()) { after(); return; }
      if (loading) return;
      loading = true;
      renderDbInfo();
      loadOui()
        .then(() => { loading = false; renderDbInfo(); after(); })
        .catch((e) => {
          loading = false;
          renderDbInfo();
          toast(e.message || t('mac.dbFailed'), 'err');
        });
    }

    /* --------------------------------- Vue --------------------------------- */

    // Générer et identifier sont deux menus, chacun avec sa zone de travail ;
    // la base des préfixes a le sien, sans zone propre.
    const generatePane = h('div.stack', {},
      h('div.row', {},
        h('button.btn.primary', { type: 'button', icon: 'refresh', onclick: generate }, t('mac.regenerate')),
        h('button.btn', { type: 'button', icon: 'copy', onclick: () => copy(values.join('\n'), t('mac.listCopied')) }, t('mac.copyAll')),
        h('button.btn.ghost', {
          type: 'button', icon: 'download',
          onclick: () => (values.length ? download(t('mac.filename'), `${values.join('\n')}\n`, 'text/plain') : toast(t('mac.nothingToExport'), 'err')),
        }, t('mac.export')),
      ),
      genError,
      h('section.card', {}, h('div.card-body', {}, list)));
    const identifyPane = h('div.stack', {},
      h('section.card', {}, h('div.card-body.stack', {}, details, vendorBox)));
    const panes = { generate: generatePane, identify: identifyPane };
    const holder = h('div');

    const wb = workbench({
      id: 'mac',
      railWidth: 330,
      sections: [
        {
          id: 'generate', label: t('mac.generate'), icon: 'dice',
          body: [
            field(t('mac.quantity'), count),
            field(t('mac.outputFormat'), format),
            field(t('mac.prefix'), prefix, t('mac.prefixHint')),
            field(t('mac.vendorSearch'), vendorQuery, t('mac.vendorSearchHint')),
            vendorHits,
            field(t('mac.bitLocal'), localSeg, t('mac.bitLocalHint')),
            field(t('mac.bitCast'), castSeg, t('mac.bitCastHint')),
            toggleRow(t('mac.upper'), s, 'upper', () => { generate(); renderLookup(); showVendorHits(); }),
          ],
        },
        {
          id: 'identify', label: t('mac.identify'), icon: 'search',
          body: [
            field(t('mac.lookupLabel'), lookupInput, t('mac.lookupHint')),
            h('div.row', {}, ...['00:1A:2B:3C:4D:5E', 'B8:27:EB:00:11:22', '8C:1F:64:AF:A0:00', 'FF:FF:FF:FF:FF:FF']
              .map((v) => h('button.btn.sm.ghost', {
                type: 'button', text: v,
                onclick: () => { lookupInput.value = v; s.lookup = v; renderLookup(); },
              }))),
          ],
        },
        {
          id: 'database', label: t('mac.database'), icon: 'archive',
          body: [
            dbInfo,
            h('p', { text: t('mac.dbSource', { source: OUI_META.source }) }),
            h('p', { text: t('mac.dbLicense', { license: OUI_META.license }) }),
            h('p', { text: t('mac.dbUpdate') }),
            h('div.row', {}, h('button.btn.sm', { type: 'button', icon: 'download', onclick: () => withDb(() => { renderLookup(); showVendorHits(); }) }, t('mac.dbLoad'))),
          ],
        },
      ],
      onSelect: (id) => {
        if (panes[id]) holder.replaceChildren(panes[id]);
        else if (!holder.firstChild) holder.replaceChildren(generatePane);
      },
      stage: holder,
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    generate();
    renderDbInfo();
    if (s.lookup) renderLookup();
    if (String(s.vendorQuery || '').trim().length >= 2) runVendorSearch();
  },
};
