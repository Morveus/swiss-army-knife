/* Visionneuse de fichiers HAR.

   Un HAR contient les cookies, les en-têtes d'autorisation et les jetons de
   session de celui qui l'a produit : le déposer sur un analyseur en ligne est
   une fuite. Ici, le fichier est lu par `FileReader`, analysé sur place et
   jamais envoyé nulle part.

   Trois règles gouvernent cet écran :

   - **Aucune URL du HAR ne devient un lien ni une ressource.** Pas d'`href`,
     pas de `src`, pas d'aperçu d'image : ce serait rejouer la requête et
     trahir la promesse hors ligne. Les URL sont du texte.
   - **Les valeurs sensibles sont masquées par défaut** — `Authorization`,
     `Cookie`, `Set-Cookie`, jetons dans les paramètres — et ne se révèlent
     qu'au clic, une par une. L'export texte, lui, n'en porte aucune.
   - **Rien du HAR n'entre dans le `localStorage`.** Ce qui y est persisté se
     limite aux réglages d'affichage : onglet, tri, filtres.

   Tout l'affichage passe par `h()` / `textContent` : aucune donnée du fichier
   n'est jamais interprétée comme du HTML. */

import { h, field, output, copy, toast, download, segmented, debounce, bytes as fmtBytes } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, tn, num } from '../i18n.js';
import {
  MASK, MAX_BYTES, PHASES, TYPES,
  countSecrets, filterEntries, isSecretPair, parseHar, redactUrl, safeUrl,
  sortEntries, statusGroup, summarize, toSummaryText,
} from '../lib/har.js';

/** Lignes rendues d'un coup. Un HAR de 20 000 requêtes ne doit pas figer l'onglet. */
const PAGE = 300;

const STATUS_TONE = (status) => {
  const g = statusGroup(status);
  if (g === '2xx' || g === '3xx') return 'ok';
  if (g === '4xx') return 'warn';
  if (g === '5xx') return 'danger';
  return '';
};

const ms = (n) => (Number.isFinite(n) ? `${Math.round(n)} ms` : '-');

export default {
  id: 'har-viewer',
  mount(root) {
    // Réglages d'affichage seulement : rien du fichier déposé n'est persisté.
    const { s } = store('tool.har-viewer', {
      tab: 'list', sort: 'index', dir: 'asc', text: '', type: '', method: '', status: '',
    });
    if (s.tab !== 'list' && s.tab !== 'summary') s.tab = 'list';

    /** Le HAR courant. En mémoire, jamais ailleurs. */
    let har = null;
    let sum = null;                 // la synthèse du HAR courant, calculée une fois
    let fileName = '';
    let shown = PAGE;
    let selected = null;

    /* ------------------------------- Le dépôt ------------------------------- */

    const fileInput = h('input', { type: 'file', accept: '.har,.json,application/json', style: { display: 'none' } });

    const drop = h('div.wb-empty', { role: 'button', tabindex: '0' },
      h('span.wb-empty-icon', { icon: 'network' }),
      h('strong', { text: t('har.dropTitle') }),
      h('span.wb-empty-hint', { text: t('har.dropHint') }));

    const meta = h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)' } });
    const errBox = h('div', { style: { display: 'none' } });

    const fail = (message) => {
      errBox.style.display = '';
      errBox.replaceChildren(h('span.chip.danger', { text: message }));
    };
    const clearError = () => { errBox.style.display = 'none'; errBox.replaceChildren(); };

    /* ------------------------------ Les filtres ------------------------------ */

    const search = h('input', { type: 'search', placeholder: t('har.searchPlaceholder'), value: s.text });
    const pick = (label, value) => h('option', { value, text: label, selected: false });
    const typeSel = h('select', {}, pick(t('har.allTypes'), ''), ...TYPES.map((x) => pick(x, x)));
    const methodSel = h('select', {}, pick(t('har.allMethods'), ''));
    const statusSel = h('select', {}, pick(t('har.allStatuses'), ''),
      ...['2xx', '3xx', '4xx', '5xx', 'none'].map((x) => pick(x === 'none' ? t('har.noStatus') : x, x)));

    const table = h('table.tbl');
    const thead = h('thead');
    const tbody = h('tbody');
    table.append(thead, tbody);
    const tableWrap = h('div', { style: { overflowX: 'auto' } }, table);
    const listInfo = h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'wrap' } });
    const moreBtn = h('button.btn.sm.ghost', {
      type: 'button', style: { display: 'none' },
      onclick: () => { shown += PAGE; drawList(); },
    }, t('har.showMore'));

    const detail = h('div.stack.tight');

    const summaryBox = h('div.stack');
    const summaryText = output(t('har.summaryEmpty'));

    /* ------------------------------ Le masquage ------------------------------ */

    /** Une valeur masquée : le clic la révèle, un second clic la remasque. */
    const maskedValue = (value) => {
      const wrap = h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline', flexWrap: 'wrap' } });
      const text = h('span.mono', { text: MASK, style: { wordBreak: 'break-all', fontSize: '12.5px' } });
      const btn = h('button.btn.sm.ghost', { type: 'button', text: t('har.reveal') });
      let open = false;
      btn.addEventListener('click', () => {
        open = !open;
        text.textContent = open ? value : MASK;
        btn.textContent = open ? t('har.hide') : t('har.reveal');
      });
      wrap.append(text, h('span.chip.warn', { text: tn('har.chars', value.length) }), btn);
      return wrap;
    };

    const plainValue = (value) => h('span.mono', {
      text: value, style: { wordBreak: 'break-all', fontSize: '12.5px' },
    });

    /** Un tableau nom / valeur, masqué selon le verdict de la bibliothèque. */
    const pairTable = (title, pairs, { header = false } = {}) => {
      if (!pairs.length) return null;
      const body = h('tbody');
      for (const { name, value } of pairs) {
        const secret = isSecretPair(name, value, { header });
        body.appendChild(h('tr', {},
          h('td.mono', { text: name, style: { whiteSpace: 'nowrap', verticalAlign: 'top' } }),
          h('td', {}, secret ? maskedValue(value) : plainValue(value))));
      }
      const tbl = h('table.tbl', {}, h('thead', {}, h('tr', {},
        h('th', { text: t('har.name') }), h('th', { text: t('har.value') }))), body);
      return h('div.stack.tight', {},
        h('strong', { text: `${title} (${num(pairs.length)})` }),
        h('div', { style: { overflowX: 'auto' } }, tbl));
    };

    /** Les cookies, toujours masqués : un cookie de session en est un. */
    const cookieTable = (title, list) => {
      if (!list.length) return null;
      const body = h('tbody');
      for (const c of list) {
        const flags = [c.httpOnly ? 'HttpOnly' : null, c.secure ? 'Secure' : null].filter(Boolean).join(' ');
        body.appendChild(h('tr', {},
          h('td.mono', { text: c.name, style: { whiteSpace: 'nowrap', verticalAlign: 'top' } }),
          h('td', {}, maskedValue(c.value)),
          h('td.mono', { text: c.domain || '-' }),
          h('td.mono', { text: flags || '-' })));
      }
      const tbl = h('table.tbl', {}, h('thead', {}, h('tr', {},
        h('th', { text: t('har.name') }), h('th', { text: t('har.value') }),
        h('th', { text: t('har.domain') }), h('th', { text: t('har.flags') }))), body);
      return h('div.stack.tight', {},
        h('strong', { text: `${title} (${num(list.length)})` }),
        h('div', { style: { overflowX: 'auto' } }, tbl));
    };

    /* ------------------------------ La chronologie ------------------------------ */

    const timeline = (entry) => {
      const known = PHASES.filter((p) => Number.isFinite(entry.timings[p]) && entry.timings[p] > 0);
      const total = known.reduce((a, p) => a + entry.timings[p], 0);
      if (!known.length || total <= 0) return h('p', { style: { color: 'var(--fg-dim)' }, text: t('har.noTimings') });
      const bar = h('div.row', {
        style: {
          gap: '0', height: '18px', borderRadius: 'var(--r-sm)', overflow: 'hidden',
          border: '1px solid var(--border)', flexWrap: 'nowrap',
        },
      });
      const rows = h('div.stack.tight');
      const tones = ['var(--fg-dim)', 'var(--accent)', 'var(--ok)', 'var(--warn)', 'var(--danger)'];
      known.forEach((p, i) => {
        const value = entry.timings[p];
        const tone = tones[i % tones.length];
        bar.appendChild(h('div', {
          title: `${p} · ${ms(value)}`,
          style: { width: `${(value / total) * 100}%`, background: tone, height: '100%' },
        }));
        rows.appendChild(h('div.row', { style: { gap: 'var(--sp-2)' } },
          h('span', { style: { width: '10px', height: '10px', borderRadius: '2px', background: tone } }),
          h('span', { text: t(`har.phase.${p}`) }),
          h('span.mono', { text: ms(value), style: { marginLeft: 'auto' } })));
      });
      return h('div.stack.tight', {}, bar, rows);
    };

    /* -------------------------------- Le détail -------------------------------- */

    const kv = (label, value) => h('div.row', { style: { gap: 'var(--sp-2)' } },
      h('span', { text: label, style: { color: 'var(--fg-dim)', minWidth: '150px' } }),
      h('span.mono', { text: value, style: { wordBreak: 'break-all', fontSize: '12.5px' } }));

    const bodyBlock = (entry) => {
      const post = entry.postData;
      if (!post || (!post.text && !post.params.length)) return null;
      const parts = [h('strong', { text: t('har.requestBody') })];
      if (post.mimeType) parts.push(kv(t('har.mime'), post.mimeType));
      const params = pairTable(t('har.bodyParams'), post.params);
      if (params) parts.push(params);
      if (post.text) {
        const secret = isSecretPair('body', post.text);
        parts.push(secret
          ? maskedValue(post.text)
          : h('div.out', { text: post.text + (post.truncated ? `\n${t('har.bodyTruncated')}` : '') }));
      }
      return h('div.stack.tight', {}, ...parts);
    };

    const drawDetail = () => {
      detail.replaceChildren();
      if (!selected) { detail.append(h('p.wb-note', { text: t('har.pickRequest') })); return; }
      const e = selected;

      const head = h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'wrap', alignItems: 'center' } },
        h('span.chip.accent', { text: e.method }),
        h('span', {
          class: `chip ${STATUS_TONE(e.status)}`.trim(),
          text: e.status ? `${e.status}${e.statusText ? ` ${e.statusText}` : ''}` : t('har.noStatus'),
        }),
        h('span.chip', { text: e.type }),
        h('button.btn.sm.ghost', {
          type: 'button', icon: 'x', style: { marginLeft: 'auto' },
          onclick: () => { selected = null; drawDetail(); },
        }, t('har.closeDetail')));

      // L'URL est du texte : jamais un `href`, jamais une ressource chargée.
      const urlBox = h('div.stack.tight', {},
        h('strong', { text: t('har.url') }),
        h('div.out', { text: safeUrl(e) }),
        h('div.row', {},
          h('button.btn.sm.ghost', {
            type: 'button', icon: 'copy',
            onclick: () => copy(safeUrl(e), t('har.urlCopied')),
          }, t('har.copyUrl'))));

      const facts = h('div.stack.tight', {},
        kv(t('har.started'), e.startedDateTime || '-'),
        kv(t('har.duration'), ms(e.time)),
        kv(t('har.size'), Number.isFinite(e.size) ? fmtBytes(e.size) : '-'),
        kv(t('har.contentSize'), Number.isFinite(e.contentSize) ? fmtBytes(e.contentSize) : '-'),
        kv(t('har.mime'), e.mime || '-'),
        kv(t('har.httpVersion'), e.httpVersion || '-'),
        kv(t('har.server'), e.serverIPAddress || '-'),
        e.redirectURL ? kv(t('har.redirect'), redactUrl(e.redirectURL)) : null);

      detail.append(h('div.stack', {},
          head,
          urlBox,
          facts,
          h('div.stack.tight', {}, h('strong', { text: t('har.timeline') }), timeline(e)),
          pairTable(t('har.queryParams'), e.queryString),
          pairTable(t('har.requestHeaders'), e.requestHeaders, { header: true }),
          pairTable(t('har.responseHeaders'), e.responseHeaders, { header: true }),
          cookieTable(t('har.requestCookies'), e.requestCookies),
          cookieTable(t('har.responseCookies'), e.responseCookies),
          bodyBlock(e),
        ));
    };

    /* -------------------------------- La liste -------------------------------- */

    const COLUMNS = [
      { key: 'index', label: '#', width: '48px' },
      { key: 'method', label: t('har.method') },
      { key: 'url', label: t('har.url') },
      { key: 'status', label: t('har.status') },
      { key: 'type', label: t('har.type') },
      { key: 'size', label: t('har.size') },
      { key: 'time', label: t('har.duration') },
    ];

    const drawHead = () => {
      const row = h('tr');
      for (const col of COLUMNS) {
        const active = s.sort === col.key;
        const btn = h('button.btn.sm.ghost', {
          type: 'button',
          style: { padding: '0 4px' },
          text: `${col.label}${active ? (s.dir === 'asc' ? ' ▲' : ' ▼') : ''}`,
          onclick: () => {
            if (s.sort === col.key) s.dir = s.dir === 'asc' ? 'desc' : 'asc';
            else { s.sort = col.key; s.dir = 'asc'; }
            shown = PAGE;
            drawList();
          },
        });
        row.appendChild(h('th', { style: col.width ? { width: col.width } : {} }, btn));
      }
      thead.replaceChildren(row);
    };

    const drawList = () => {
      drawHead();
      tbody.replaceChildren();
      listInfo.replaceChildren();
      moreBtn.style.display = 'none';
      if (!har) return;

      const filtered = sortEntries(
        filterEntries(har.entries, { text: s.text, type: s.type, method: s.method, status: s.status }),
        s.sort, s.dir,
      );

      listInfo.append(...[
        h('span.chip.accent', { text: tn('har.shownCount', filtered.length) }),
        har.truncated ? h('span.chip.warn', { text: t('har.truncated', { max: num(har.totalEntries) }) }) : null,
      ].filter(Boolean));

      const slice = filtered.slice(0, shown);
      for (const e of slice) {
        const secrets = countSecrets(e);
        const total = secrets.headers + secrets.params + secrets.cookies;
        const tr = h('tr', {
          style: { cursor: 'pointer', background: selected === e ? 'var(--surface-2)' : 'transparent' },
          onclick: () => { selected = selected === e ? null : e; drawList(); drawDetail(); if (selected) wb.select('request'); },
        },
          h('td.mono', { text: String(e.index + 1) }),
          h('td.mono', { text: e.method }),
          h('td', {}, h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline' } },
            h('span.mono', {
              text: safeUrl(e),
              style: { wordBreak: 'break-all', fontSize: '12.5px', maxWidth: '52ch', display: 'inline-block' },
            }),
            total ? h('span.chip.warn', { text: t('har.secretsBadge', { n: num(total) }) }) : null)),
          h('td', {}, h('span', {
            class: `chip ${STATUS_TONE(e.status)}`.trim(),
            text: e.status ? String(e.status) : '-',
          })),
          h('td.mono', { text: e.type }),
          h('td.mono', { text: Number.isFinite(e.size) ? fmtBytes(e.size) : '-' }),
          h('td.mono', { text: ms(e.time) }));
        tbody.appendChild(tr);
      }

      if (filtered.length > slice.length) {
        moreBtn.style.display = '';
        moreBtn.textContent = t('har.showMoreN', { n: num(filtered.length - slice.length) });
      }
      if (!filtered.length) {
        tbody.appendChild(h('tr', {}, h('td', {
          colspan: String(COLUMNS.length), text: t('har.noMatch'),
          style: { color: 'var(--fg-dim)', textAlign: 'center', padding: 'var(--sp-4)' },
        })));
      }
    };

    /* ------------------------------- La synthèse ------------------------------- */

    const statTable = (title, rows, { withBytes = true, labelOf = (r) => r.key } = {}) => {
      if (!rows.length) return null;
      const max = Math.max(...rows.map((r) => (withBytes ? r.bytes : r.count)), 1);
      const body = h('tbody');
      for (const r of rows) {
        const share = ((withBytes ? r.bytes : r.count) / max) * 100;
        body.appendChild(h('tr', {},
          h('td.mono', { text: labelOf(r), style: { wordBreak: 'break-all' } }),
          h('td.mono', { text: num(r.count), style: { textAlign: 'right' } }),
          withBytes ? h('td.mono', { text: fmtBytes(r.bytes), style: { textAlign: 'right' } }) : null,
          h('td', { style: { width: '38%' } }, h('div', {
            style: {
              height: '8px', width: `${Math.max(share, 1)}%`, background: 'var(--accent)',
              borderRadius: 'var(--r-sm)',
            },
          }))));
      }
      const tbl = h('table.tbl', {}, h('thead', {}, h('tr', {},
        h('th', { text: title }),
        h('th', { text: t('har.count'), style: { textAlign: 'right' } }),
        withBytes ? h('th', { text: t('har.size'), style: { textAlign: 'right' } }) : null,
        h('th'))), body);
      return h('div', { style: { overflowX: 'auto' } }, tbl);
    };

    const topTable = (title, rows, format) => {
      if (!rows.length) return null;
      const body = h('tbody');
      for (const r of rows) {
        body.appendChild(h('tr', {},
          h('td.mono', { text: format(r.value), style: { whiteSpace: 'nowrap' } }),
          h('td.mono', { text: String(r.status || '-') }),
          h('td.mono', { text: r.method }),
          h('td.mono', { text: r.url, style: { wordBreak: 'break-all', fontSize: '12px' } })));
      }
      const tbl = h('table.tbl', {}, h('thead', {}, h('tr', {},
        h('th', { text: title }), h('th', { text: t('har.status') }),
        h('th', { text: t('har.method') }), h('th', { text: t('har.url') }))), body);
      return h('div', { style: { overflowX: 'auto' } }, tbl);
    };

    const drawSummary = () => {
      summaryBox.replaceChildren();
      summaryText.set('');
      if (!har || !sum) return;

      const stat = (label, value) => h('div.stack.tight', {
        style: {
          padding: 'var(--sp-3)', border: '1px solid var(--border)',
          borderRadius: 'var(--r-lg)', background: 'var(--surface-2)', gap: '2px',
        },
      }, h('span', { text: label, style: { color: 'var(--fg-dim)', fontSize: '12px' } }),
        h('strong', { text: value, style: { fontSize: '18px' } }));

      summaryBox.append(
        h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-3)' } },
          stat(t('har.requests'), num(sum.count)),
          stat(t('har.totalSize'), fmtBytes(sum.totalBytes)),
          stat(t('har.wallClock'), ms(sum.wallClock)),
          stat(t('har.summedTime'), ms(sum.totalTime)),
          stat(t('har.domains'), num(sum.byDomain.length)),
          stat(t('har.maskedValues'), num(sum.secrets.headers + sum.secrets.params + sum.secrets.cookies))),
        statTable(t('har.byType'), sum.byType),
        statTable(t('har.byStatus'), sum.byStatus, { withBytes: false, labelOf: (r) => (r.key === 'none' ? t('har.noStatus') : r.key) }),
        statTable(t('har.byMethod'), sum.byMethod, { withBytes: false }),
        statTable(t('har.byDomain'), sum.byDomain.slice(0, 25)),
        topTable(t('har.slowest'), sum.slowest, ms),
        topTable(t('har.heaviest'), sum.heaviest, fmtBytes),
      );

      summaryText.set(toSummaryText(sum, { name: fileName, creator: har.creator ? `${har.creator.name} ${har.creator.version}`.trim() : '' }));
    };

    /* -------------------------------- Le chargement -------------------------------- */

    const rebuildMethods = () => {
      const seen = [...new Set(har ? har.entries.map((e) => e.method) : [])].sort();
      methodSel.replaceChildren(pick(t('har.allMethods'), ''), ...seen.map((m) => pick(m, m)));
      methodSel.value = seen.includes(s.method) ? s.method : '';
      s.method = methodSel.value;
    };

    const drawMeta = () => {
      meta.replaceChildren();
      if (!har || !sum) return;
      const masked = sum.secrets.headers + sum.secrets.params + sum.secrets.cookies;
      meta.append(...[
        h('span.chip', { text: fileName || t('har.pasted') }),
        h('span.chip.accent', { text: tn('har.entries', har.entries.length) }),
        har.version ? h('span.chip', { text: `HAR ${har.version}` }) : null,
        har.creator?.name ? h('span.chip', { text: `${har.creator.name} ${har.creator.version}`.trim() }) : null,
        h('span.chip.warn', { text: t('har.maskedChip', { n: num(masked) }) }),
        h('button.btn.sm.ghost', {
          type: 'button', icon: 'trash',
          onclick: () => { har = null; sum = null; fileName = ''; selected = null; render(); },
        }, t('har.clear')),
      ].filter(Boolean));
    };

    const render = () => {
      sum = har ? summarize(har.entries) : null;
      drawMeta();
      rebuildMethods();
      shown = PAGE;
      drawList();
      drawDetail();
      drawSummary();
      layout();
    };

    const load = (text, name) => {
      clearError();
      try { har = parseHar(text); }
      catch (e) { har = null; sum = null; fileName = ''; selected = null; fail(e.message); render(); return; }
      fileName = name || '';
      selected = null;
      s.text = ''; search.value = '';
      s.type = ''; typeSel.value = '';
      s.status = ''; statusSel.value = '';
      render();
      toast(t('har.loaded', { n: num(har.entries.length) }));
    };

    const accept = (files) => {
      const file = files && files[0];
      if (!file) return;
      if (file.size > MAX_BYTES) { fail(t('har.errTooLarge', { max: Math.round(MAX_BYTES / (1024 * 1024)) })); return; }
      const reader = new FileReader();
      reader.onerror = () => fail(t('har.errRead'));
      reader.onload = () => load(String(reader.result || ''), file.name);
      reader.readAsText(file);
    };

    drop.addEventListener('click', () => fileInput.click());
    drop.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
    });
    fileInput.addEventListener('change', () => { accept(fileInput.files); fileInput.value = ''; });

    const onFilter = debounce(() => { shown = PAGE; drawList(); }, 150);
    search.addEventListener('input', () => { s.text = search.value; onFilter(); });
    typeSel.addEventListener('change', () => { s.type = typeSel.value; shown = PAGE; drawList(); });
    methodSel.addEventListener('change', () => { s.method = methodSel.value; shown = PAGE; drawList(); });
    statusSel.addEventListener('change', () => { s.status = statusSel.value; shown = PAGE; drawList(); });
    // Un réglage relu d'un stockage trafiqué peut nommer un type qui n'existe
    // pas : le `select` retombe alors sur « tous », et l'état suit.
    typeSel.value = s.type;
    s.type = typeSel.value;
    statusSel.value = s.status;
    s.status = statusSel.value;

    /* ------------------------------- L'assemblage ------------------------------- */

    const listPane = h('div.stack', {},
      tableWrap,
      h('div.row', {}, moreBtn));

    const summaryPane = h('div.stack', {},
      summaryBox,
      h('div.stack.tight', {},
        field(t('har.textSummary'), summaryText),
        h('div.row', {},
          h('button.btn.sm', {
            type: 'button', icon: 'copy',
            onclick: () => (summaryText.textContent
              ? copy(summaryText.textContent)
              : toast(t('har.nothingToExport'), 'err')),
          }, t('ui.copy')),
          h('button.btn.sm.ghost', {
            type: 'button', icon: 'download',
            onclick: () => (summaryText.textContent
              ? download('har-summary.txt', summaryText.textContent, 'text/plain')
              : toast(t('har.nothingToExport'), 'err')),
          }, t('har.download')))));

    const openBtn = h('button.btn', { type: 'button', icon: 'upload', onclick: () => fileInput.click() }, t('har.openOther'));

    const layout = () => {
      const loaded = !!har;
      listPane.style.display = loaded && s.tab === 'list' ? '' : 'none';
      summaryPane.style.display = loaded && s.tab === 'summary' ? '' : 'none';
      tabs.style.display = loaded ? '' : 'none';
      drop.style.display = loaded ? 'none' : '';
      openBtn.style.display = loaded ? '' : 'none';
      wb.stage.classList.toggle('is-scroll', loaded);
    };

    const tabs = segmented([
      { value: 'list', label: t('har.tabList') },
      { value: 'summary', label: t('har.tabSummary') },
    ], s.tab, (v) => { s.tab = v; layout(); });

    const filePanel = h('div.stack', {},
      wbGroup(null, meta, openBtn),
      h('p.wb-note', { text: t('har.dropHint') }));
    const filtersPanel = h('div.stack', {},
      search, typeSel, methodSel, statusSel);
    const helpPanel = h('div.stack', {}, h('p.wb-note', { text: t('har.note') }));

    const wb = workbench({
      id: 'har-viewer',
      railWidth: 380,
      sections: [
        { id: 'file', label: t('wb.sec.file'), icon: 'file', body: filePanel },
        { id: 'filters', label: t('har.secFilters'), icon: 'filter', body: filtersPanel },
        { id: 'request', label: t('har.secRequest'), icon: 'network', body: detail },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: helpPanel },
      ],
      bar: [errBox, tabs, listInfo],
      stage: h('div', {}, drop, fileInput, listPane, summaryPane),
    });
    for (const ev of ['dragenter', 'dragover']) wb.stage.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) wb.stage.addEventListener(ev, () => wb.el.classList.remove('is-drop'));
    wb.stage.addEventListener('drop', (e) => { e.preventDefault(); accept(e.dataTransfer?.files); });
    root.append(wb.el);

    render();
  },
};
