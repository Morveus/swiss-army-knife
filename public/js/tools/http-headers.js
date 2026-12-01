/* Analyseur d'en-têtes HTTP.

   Toute la lecture vit dans `lib/http-headers.js`, qui est pur et testé ; ce
   module ne fait que la brancher au DOM. Deux décisions méritent d'être dites
   ici, parce qu'elles ne se voient pas dans le rendu :

   - **Le bloc collé n'est pas persisté.** C'est la seule entrée de
     l'application qui échappe à l'enregistrement au fil de la frappe, et pour
     une raison précise : un `Set-Cookie` ou un `Authorization` collé ici est
     un secret vivant, valable tout de suite, sur un vrai service. Le
     `localStorage` n'est pas l'endroit où le déposer. Seuls les réglages
     d'affichage — le masquage, l'onglet — y sont gardés.
   - **Les valeurs sensibles sont masquées par défaut.** Le clic les révèle,
     une par une, et le masquage laisse voir ce qu'on vient regarder : les
     attributs d'un cookie restent lisibles, sa valeur non.

   Rien n'est construit en HTML : `h()` crée des éléments, `text` remplit des
   nœuds de texte. Aucune valeur venue du bloc collé ne devient un attribut
   `href` ou `src` — il n'y en a aucun dans ce fichier. */

import { h, output, copy, toast, segmented, debounce } from '../ui.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import {
  LIMITS, MASK, analyse, maskHeaderValue, normalizedText, secretHeader,
} from '../lib/http-headers.js';

const TABS = ['headers', 'structured', 'security', 'text'];

/* Deux exemples : une réponse (le cas courant) et une requête. Ils sont
   littéraux et identiques dans les deux langues — un en-tête ne se traduit
   pas. Les valeurs sont fictives. */
const EXAMPLE_RESPONSE = [
  'HTTP/2 200 OK',
  'date: Mon, 31 Aug 2026 09:14:22 GMT',
  'content-type: text/html; charset=utf-8',
  'cache-control: no-store, max-age=600',
  'strict-transport-security: max-age=15768000',
  "content-security-policy: default-src 'self'; script-src 'self' 'unsafe-inline' https:; img-src *",
  'x-content-type-options: nosniff',
  'x-frame-options: SAMEORIGIN',
  'referrer-policy: strict-origin-when-cross-origin',
  'set-cookie: sessionid=8f3a91c0d47b2e5a; Path=/; HttpOnly',
  'set-cookie: __Host-csrf=Qk1sT2xkZW4; Path=/; Secure; HttpOnly; SameSite=Strict',
  'server: nginx/1.27.0',
  'x-powered-by: Express',
  'content-length: 4821',
].join('\n');

const EXAMPLE_REQUEST = [
  'GET /api/v2/orders?page=2 HTTP/1.1',
  'Host: example.com',
  'User-Agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
  'Accept: application/json, text/plain;q=0.8, */*;q=0.5',
  'Accept-Language: fr-FR,fr;q=0.9,en;q=0.7',
  'Accept-Encoding: gzip, deflate, br',
  'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMiJ9.7Hk2sQ',
  'Cookie: sessionid=8f3a91c0d47b2e5a; theme=dark',
  'X-Request-Id: 4b1c8e2a-77d0-4f31-9a55-0c2e1f6b3d90',
  'Referer: https://example.com/orders',
].join('\n');

/** Niveau d'un verdict → classe de puce. */
const LEVEL_CLASS = { ok: 'chip ok', warn: 'chip warn', missing: 'chip danger', optional: 'chip' };

export default {
  id: 'http-headers',
  mount(root) {
    // Le bloc collé ne fait volontairement pas partie de l'état persisté.
    const { s } = store('tool.http-headers', { mask: true, tab: 'headers' });
    if (!TABS.includes(s.tab)) s.tab = 'headers';
    if (typeof s.mask !== 'boolean') s.mask = true;

    let text = '';
    let model = analyse('');

    /* --------------------------------- Saisie -------------------------------- */

    const input = h('textarea', {
      rows: '10', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off',
      placeholder: t('hh.placeholder'),
      'aria-label': t('hh.inputLabel'),
      style: { fontFamily: 'var(--font-mono)', fontSize: '12.5px' },
    });

    const chips = h('div.row');
    const notes = h('div.stack.tight');
    const panel = h('div.stack');

    /* -------------------------------- Masquage ------------------------------- */

    /** Une valeur masquée, révélable au clic. Le bouton ne montre qu'elle :
        révéler un cookie n'en révèle aucun autre. */
    const maskedValue = (key, value) => {
      const wrap = h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline', flexWrap: 'wrap' } });
      const masked = maskHeaderValue(key, value);
      const span = h('span.mono', { text: masked, style: { wordBreak: 'break-all', fontSize: '12.5px' } });
      const btn = h('button.btn.sm.ghost', { type: 'button', text: t('hh.reveal') });
      let open = false;
      btn.addEventListener('click', () => {
        open = !open;
        span.textContent = open ? value : masked;
        btn.textContent = open ? t('hh.hide') : t('hh.reveal');
      });
      wrap.append(span, btn);
      return wrap;
    };

    const plain = (value) => h('span.mono', {
      text: value || '-', style: { wordBreak: 'break-all', fontSize: '12.5px' },
    });

    const valueCell = (key, value) => (s.mask && secretHeader(key) ? maskedValue(key, value) : plain(value));

    /* ------------------------------ Petits blocs ----------------------------- */

    const noteLine = (note, kind = 'warn') => h('span', { class: `chip ${kind}`, text: t(`hh.note.${note.key}`, note.params) });

    const kvRow = (name, value) => h('tr', {},
      h('td.mono', { text: name, style: { whiteSpace: 'nowrap', verticalAlign: 'top' } }),
      h('td', {}, typeof value === 'string' ? plain(value) : value));

    const table = (headings, rows) => h('div', { style: { overflowX: 'auto' } },
      h('table.tbl', {},
        h('thead', {}, h('tr', {}, ...headings.map((x) => h('th', { text: x })))),
        h('tbody', {}, ...rows)));

    const subCard = (title, ...body) => h('div.stack.tight', {},
      h('strong', { text: title }), ...body.filter(Boolean));

    /* ------------------------------ Onglet : liste --------------------------- */

    const drawHeaders = () => {
      if (!model.headers.length) return h('span.note', { text: t('hh.empty') });
      const repeatedKeys = new Map(model.repeated.map((r) => [r.key, r]));
      const rows = model.headers.map((header) => {
        const dup = repeatedKeys.get(header.key);
        return h('tr', {},
          h('td', { style: { whiteSpace: 'nowrap', verticalAlign: 'top' } },
            h('span.mono', { text: header.canonical, style: { fontSize: '12.5px' } }),
            dup ? h('span', { class: dup.ambiguous ? 'chip warn' : 'chip', text: t('hh.repeatedBadge', { n: dup.count }), style: { marginInlineStart: '6px' } }) : null,
            header.secret ? h('span.chip.warn', { text: t('hh.secretBadge'), style: { marginInlineStart: '6px' } }) : null),
          h('td', {}, valueCell(header.key, header.value)));
      });
      return table([t('hh.col.name'), t('hh.col.value')], rows);
    };

    /* --------------------------- Onglet : décomposition ---------------------- */

    const drawCacheControl = (data) => subCard(t('hh.cacheControl'),
      table([t('hh.col.directive'), t('hh.col.value'), t('hh.col.meaning')],
        data.directives.map((d) => h('tr', {},
          h('td.mono', { text: d.name, style: { whiteSpace: 'nowrap' } }),
          h('td.mono', { text: d.seconds !== null ? t('hh.seconds', { n: num(d.seconds) }) : (d.value || '-') }),
          h('td', { text: d.known ? t(`hh.cache.${d.name}`) : t('hh.unknownDirective') })))),
      data.notes.length ? h('div.row', {}, ...data.notes.map((n) => noteLine(n))) : null);

    const drawSetCookie = (data, value) => {
      const flagChip = (on, label) => h('span', { class: on ? 'chip ok' : 'chip', text: label });
      return subCard(`${t('hh.cookie')} ${data.name || '-'}`,
        h('div.row', {},
          flagChip(data.flags.secure, 'Secure'),
          flagChip(data.flags.httpOnly, 'HttpOnly'),
          h('span', {
            class: data.flags.sameSite ? 'chip ok' : 'chip',
            text: `SameSite=${data.flags.sameSite || '-'}`,
          }),
          data.flags.partitioned ? h('span.chip', { text: 'Partitioned' }) : null,
          h('span.chip', { text: data.session ? t('hh.cookieSession') : t('hh.cookiePersistent') })),
        table([t('hh.col.attribute'), t('hh.col.value')], [
          kvRow(t('hh.col.value'), valueCell('set-cookie', value)),
          ...data.attrs.map((a) => kvRow(a.name, a.value || t('hh.flagSet'))),
        ]),
        data.issues.length ? h('div.row', {}, ...data.issues.map((n) => noteLine(n))) : null);
    };

    const drawCsp = (data, canonical) => subCard(canonical,
      table([t('hh.col.directive'), t('hh.col.sources')],
        data.directives.map((d) => h('tr', {},
          h('td.mono', { text: d.name, style: { whiteSpace: 'nowrap', verticalAlign: 'top' } }),
          h('td', {},
            h('div.row', { style: { flexWrap: 'wrap', gap: '4px' } },
              ...(d.sources.length ? d.sources : ['-']).map((src) => h('span', {
                class: d.risks.some((r) => r.params.source === src) ? 'chip warn' : 'chip',
                text: src,
              }))),
            ...d.risks.map((r) => h('span.note', { text: t(`hh.note.${r.key}`, r.params) })))))),
      data.missing.length
        ? h('div.row', {}, ...data.missing.map((name) => h('span.chip.warn', { text: t('hh.cspMissing', { name }) })))
        : null,
      data.notes.length ? h('div.row', {}, ...data.notes.map((n) => noteLine(n))) : null);

    const drawHsts = (data) => subCard('Strict-Transport-Security',
      h('div.row', {},
        h('span', { class: data.maxAge ? 'chip ok' : 'chip warn', text: `max-age=${data.maxAge === null ? '-' : num(data.maxAge)}` }),
        data.maxAge ? h('span.chip', { text: t('hh.hstsFor', { d: num(Math.round(data.maxAge / 86400)) }) }) : null,
        h('span', { class: data.includeSubDomains ? 'chip ok' : 'chip', text: 'includeSubDomains' }),
        h('span', { class: data.preload ? 'chip ok' : 'chip', text: 'preload' })),
      data.issues.length ? h('div.row', {}, ...data.issues.map((n) => noteLine(n))) : null);

    const drawContentType = (data) => subCard('Content-Type',
      table([t('hh.col.field'), t('hh.col.value')], [
        kvRow(t('hh.ctEssence'), data.essence || '-'),
        kvRow(t('hh.ctType'), data.type || '-'),
        kvRow(t('hh.ctSubtype'), data.subtype || '-'),
        ...data.params.map((p) => kvRow(p.name, p.value)),
      ]),
      data.issues.length ? h('div.row', {}, ...data.issues.map((n) => noteLine(n))) : null);

    const drawAccept = (data, canonical) => subCard(canonical,
      table([t('hh.col.value'), 'q', t('hh.col.params')],
        data.map((item) => h('tr', {},
          h('td.mono', { text: item.value }),
          h('td.mono', { text: String(item.q) }),
          h('td.mono', { text: item.params.map((p) => `${p.name}=${p.value}`).join('; ') || '-' })))));

    const drawAuthorization = (data, canonical, value) => subCard(canonical,
      h('div.row', {},
        h('span.chip.accent', { text: data.scheme || '-' }),
        data.jwt ? h('span.chip', { text: t('hh.authJwt') }) : null,
        data.user ? h('span.chip', { text: t('hh.authUser', { user: data.user }) }) : null),
      table([t('hh.col.field'), t('hh.col.value')], [
        kvRow(t('hh.authToken'), valueCell('authorization', value)),
        ...data.params.map((p) => kvRow(p.name, p.value)),
      ]),
      data.notes.length ? h('div.row', {}, ...data.notes.map((n) => noteLine(n))) : null);

    const drawUserAgent = (data) => subCard('User-Agent',
      h('div.row', {},
        h('span.chip.accent', { text: data.browser.name ? `${data.browser.name} ${data.browser.version}`.trim() : t('hh.uaUnknown') }),
        data.engine.name ? h('span.chip', { text: data.engine.name }) : null,
        data.os.name ? h('span.chip', { text: `${data.os.name} ${data.os.version}`.trim() }) : null,
        data.bot ? h('span.chip.warn', { text: t('hh.uaBot') }) : null),
      table([t('hh.col.field'), t('hh.col.value')], [
        kvRow(t('hh.uaBrowser'), data.browser.name ? `${data.browser.name} ${data.browser.version}`.trim() : '-'),
        kvRow(t('hh.uaEngine'), data.engine.name ? `${data.engine.name} ${data.engine.version}`.trim() : '-'),
        kvRow(t('hh.uaOs'), data.os.name ? `${data.os.name} ${data.os.version}`.trim() : '-'),
      ]));

    const drawStructured = () => {
      if (!model.details.length) return h('span.note', { text: t('hh.noStructured') });
      const blocks = [];
      for (const detail of model.details) {
        if (detail.kind === 'cacheControl') blocks.push(drawCacheControl(detail.data));
        else if (detail.kind === 'setCookie') blocks.push(drawSetCookie(detail.data, detail.value));
        else if (detail.kind === 'csp') blocks.push(drawCsp(detail.data, detail.canonical));
        else if (detail.kind === 'hsts') blocks.push(drawHsts(detail.data));
        else if (detail.kind === 'contentType') blocks.push(drawContentType(detail.data));
        else if (detail.kind === 'accept') blocks.push(drawAccept(detail.data, detail.canonical));
        else if (detail.kind === 'authorization') blocks.push(drawAuthorization(detail.data, detail.canonical, detail.value));
        else if (detail.kind === 'userAgent') blocks.push(drawUserAgent(detail.data));
      }
      return h('div.stack', {}, ...blocks);
    };

    /* ------------------------------ Onglet : posture ------------------------- */

    const drawSecurity = () => {
      const review = model.security;
      if (!review.applicable) return h('span.note', { text: t('hh.securityRequest') });
      if (!model.headers.length) return h('span.note', { text: t('hh.empty') });

      const rows = review.items.map((item) => h('tr', {},
        h('td', { style: { verticalAlign: 'top' } },
          h('span.mono', { text: t(`hh.sec.${item.id}.name`), style: { fontSize: '12.5px' } })),
        h('td', { style: { verticalAlign: 'top', whiteSpace: 'nowrap' } },
          h('span', { class: LEVEL_CLASS[item.level], text: t(`hh.level.${item.level}`) })),
        h('td', {},
          item.present ? plain(item.value) : null,
          h('span.note', { text: t(`hh.sec.${item.id}.why`) }),
          item.note ? h('span.note', { text: t(`hh.note.${item.note.key}`, item.note.params) }) : null)));

      return h('div.stack', {},
        h('div.row', {},
          h('span.chip.accent', { text: t('hh.score', { ok: review.score.ok, total: review.score.total }) })),
        table([t('hh.col.header'), t('hh.col.verdict'), t('hh.col.detail')], rows),
        review.disclosing.length
          ? subCard(t('hh.disclosingTitle'),
            h('span.note', { text: t('hh.disclosingWhy') }),
            table([t('hh.col.header'), t('hh.col.value')],
              review.disclosing.map((d) => kvRow(d.id, d.value))))
          : null,
        review.legacy.length
          ? subCard(t('hh.legacyTitle'),
            table([t('hh.col.header'), t('hh.col.value'), t('hh.col.detail')],
              review.legacy.map((l) => h('tr', {},
                h('td.mono', { text: l.id, style: { whiteSpace: 'nowrap' } }),
                h('td.mono', { text: l.value }),
                h('td', {}, h('span.note', { text: t(`hh.legacy.${l.id}${l.harmful ? '.harmful' : ''}`) }))))))
          : null);
    };

    /* ------------------------------ Onglet : texte --------------------------- */

    const out = output(t('hh.empty'));

    const drawText = () => {
      out.set(model.headers.length || model.start ? normalizedText(model, { mask: s.mask }) : '');
      return h('div.stack.tight', {},
        h('span.note', { text: s.mask ? t('hh.textMasked') : t('hh.textPlain') }),
        out,
        h('div.row', {}, h('button.btn.sm.ghost', {
          type: 'button', icon: 'copy',
          onclick: () => (out.textContent ? copy(out.textContent) : toast(t('ui.nothingToCopy'), 'err')),
        }, t('ui.copy'))));
    };

    /* -------------------------------- Rendu ---------------------------------- */

    const tabsHost = h('div');
    const drawTabs = () => {
      tabsHost.replaceChildren(segmented(
        TABS.map((id) => ({ value: id, label: t(`hh.tab.${id}`) })),
        s.tab,
        (value) => { s.tab = value; drawPanel(); },
      ));
    };

    function drawPanel() {
      if (s.tab === 'headers') panel.replaceChildren(drawHeaders());
      else if (s.tab === 'structured') panel.replaceChildren(drawStructured());
      else if (s.tab === 'security') panel.replaceChildren(drawSecurity());
      else panel.replaceChildren(drawText());
    }

    function render() {
      model = analyse(text);

      const kindLabel = t(`hh.kind.${model.kind}`);
      chips.replaceChildren(...[
        h('span.chip.accent', { text: kindLabel }),
        model.start && model.start.status
          ? h('span.chip', { text: `${model.start.status} ${model.start.reason}`.trim() })
          : null,
        model.start && model.start.method
          ? h('span.chip', { text: `${model.start.method} ${model.start.target}` })
          : null,
        h('span.chip', { text: t('hh.headerCount', { n: num(model.counts.headers) }) }),
        model.repeated.length ? h('span.chip', { text: t('hh.repeatedCount', { n: num(model.repeated.length) }) }) : null,
        model.counts.secrets ? h('span.chip.warn', { text: t('hh.secretCount', { n: num(model.counts.secrets) }) }) : null,
      ].filter(Boolean));

      notes.replaceChildren();
      if (model.notes.length) {
        notes.appendChild(h('div.row', { style: { flexWrap: 'wrap' } },
          ...model.notes.slice(0, 20).map((n) => noteLine(n))));
      }

      drawPanel();
    }

    const onInput = debounce(() => { text = input.value; render(); }, 140);
    input.addEventListener('input', onInput);

    const load = (sample) => { input.value = sample; text = sample; render(); };

    /* --------------------------------- Montage ------------------------------- */

    const maskToggle = h('button.btn.sm.ghost', { type: 'button', icon: 'eye' }, t('hh.maskOn'));
    const refreshMask = () => { maskToggle.textContent = s.mask ? t('hh.maskOn') : t('hh.maskOff'); };
    maskToggle.addEventListener('click', () => { s.mask = !s.mask; refreshMask(); render(); });
    refreshMask();

    const optionsPanel = h('div.stack', {},
      wbGroup(null, h('div.row', { style: { flexWrap: 'wrap' } },
        h('button.btn.sm.ghost', { type: 'button', icon: 'code', onclick: () => load(EXAMPLE_RESPONSE) }, t('hh.exampleResponse')),
        h('button.btn.sm.ghost', { type: 'button', icon: 'code', onclick: () => load(EXAMPLE_REQUEST) }, t('hh.exampleRequest')),
        h('button.btn.sm.ghost', { type: 'button', icon: 'trash', onclick: () => load('') }, t('hh.clear')))),
      wbGroup(null, h('div.row', {}, maskToggle)));
    const helpPanel = h('div.stack', {},
      h('p.wb-note', { text: t('hh.privacy', { max: num(Math.round(LIMITS.input / 1024)), mask: MASK }) }));

    const wb = workbench({
      id: 'http-headers',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: optionsPanel },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: helpPanel },
      ],
      bar: chips,
      stage: wbPanes(
        wbPane(t('hh.section.input'), input),
        wbPane(null, h('div.wb-scroll.stack', {}, notes, panel), tabsHost)),
    });
    wb.el.querySelector('.wb-panes').style.setProperty('--wb-panes-cols', 'minmax(0, 2fr) minmax(0, 3fr)');
    root.append(wb.el);

    drawTabs();
    render();
  },
};
