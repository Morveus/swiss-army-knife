/* Sous-réseaux IPv6 : analyse, découpage, agrégation, EUI-64.

   Le pendant IPv6 de l'outil « sous-réseaux IPv4 ». Toute la logique vit dans
   `lib/ipv6.js` (pure, testée, en `BigInt`) ; il ne reste ici que l'interface.

   L'affichage est bâti par `createElement` / `textContent` (aucun `innerHTML`)
   et tout ce qui est saisi passe par le parseur strict de la bibliothèque. Ce
   qui est tapé est conservé au fil de la frappe : ce sont des préfixes de
   réseau, rien de secret. */

import { h, field, copy } from '../ui.js';
import { store } from '../store.js';
import { t, tn, num, locale } from '../i18n.js';
import {
  MAX_ENTRIES, MAX_SPLIT, aggregate, classify, contains, describePrefix, eui64ToMac,
  expand, format, formatMac, formatPrefix, formatPrefixLong, interfaceIdOf, linkLocalOf,
  eui64Address, macToEui64, parseAddress, parseList, parseMac, parsePrefix, splitPrefix, totalOf,
} from '../lib/ipv6.js';
import { workbench } from '../workbench.js';

const mono = { fontFamily: 'var(--font-mono)' };

/** Un entier de 128 bits reste un entier : `num()` ne prend que les `Number`. */
const big = (n) => (typeof n === 'bigint' ? n.toLocaleString(locale()) : num(n));

/** « 2^64 » dit à un opérateur ce que dix-neuf chiffres ne disent pas. */
const pow2 = (bits) => `2^${bits}`;

const row = (label, value, extra) => h('div.row', { style: { gap: 'var(--sp-3)' } },
  h('span', { text: label, style: { minWidth: '170px', fontSize: '12.5px', color: 'var(--fg-muted)', fontWeight: '600' } }),
  h('code', { text: value, style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '13.5px' } }),
  extra ? h('span.chip', { text: extra }) : null,
  h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(value) }));

/** Le type d'une adresse, en clair, avec le bloc d'où il vient. */
function typeChips(type) {
  const chips = [h('span.chip.accent', { text: t(`ipv6.kind.${type.kind}`) })];
  if (type.block) chips.push(h('span.chip', { text: type.block }));
  if (type.scope) chips.push(h('span.chip', { text: t(`ipv6.scope.${type.scope}`) }));
  if (type.kind === 'unique-local' && type.assignable === false) {
    chips.push(h('span.chip', { text: t('ipv6.ulaReserved') }));
  }
  return chips;
}

const presetRow = (values, apply) => h('div.row', {}, ...values.map((v) =>
  h('button.btn.sm.ghost', { type: 'button', text: v, onclick: () => apply(v) })));

export default {
  id: 'ipv6',
  mount(root) {
    const { s } = store('tool.ipv6', {
      mode: 'analyze',
      prefix: '2001:db8:abcd:12::9/64',
      member: '2001:db8:abcd:12::1',
      splitFrom: '2001:db8::/32',
      splitTo: '48',
      splitOffset: '0',
      list: '2001:db8::/33\n2001:db8:8000::/33\n2001:db8:1::/48\nfd00:dead:beef::/48',
      mac: '00:1a:2b:3c:4d:5e',
      macPrefix: '2001:db8:abcd:12::/64',
      eui: 'fe80::21a:2bff:fe3c:4d5e',
    });
    const MODES = ['analyze', 'split', 'aggregate', 'eui64'];
    if (!MODES.includes(s.mode)) s.mode = 'analyze';

    /* -------------------------------- Analyse -------------------------------- */

    const prefixInput = h('input', { type: 'text', spellcheck: 'false', value: s.prefix, placeholder: '2001:db8::/48', style: mono });
    const memberInput = h('input', { type: 'text', spellcheck: 'false', value: s.member, placeholder: '2001:db8::1', style: mono });
    const analyzeOut = h('div.stack.tight');
    const memberOut = h('div.row');

    const renderMember = (net) => {
      memberOut.replaceChildren();
      const text = memberInput.value.trim();
      if (!net || text === '') return;
      let addr;
      try { addr = parseAddress(text); }
      catch (e) { memberOut.appendChild(h('span.chip', { text: e.message })); return; }
      const inside = contains(net, addr);
      memberOut.append(
        h(inside ? 'span.chip.accent' : 'span.chip', {
          text: inside ? t('ipv6.inside', { prefix: net.compressed }) : t('ipv6.outside', { prefix: net.compressed }),
        }),
        h('span.chip', { text: format(addr) }),
        ...typeChips(classify(addr)));
      if (inside) memberOut.appendChild(h('span.chip', { text: t('ipv6.offset', { n: big(addr - net.network) }) }));
    };

    let analyzed = null;
    const renderAnalyze = () => {
      analyzeOut.replaceChildren();
      analyzed = null;
      let parsed;
      try { parsed = parsePrefix(prefixInput.value); }
      catch (e) { analyzeOut.appendChild(h('div.out.err', { text: e.message })); renderMember(null); return; }
      const n = describePrefix(parsed);
      analyzed = n;
      if (!n.aligned) {
        analyzeOut.appendChild(h('div.row', {},
          h('span.chip', { text: t('ipv6.realigned', { block: n.compressed }) })));
      }
      analyzeOut.appendChild(h('div.row', {}, ...typeChips(n.type)));
      analyzeOut.append(
        row(t('ipv6.address'), `${format(parsed.given)}/${n.prefix}`),
        row(t('ipv6.prefix'), n.compressed),
        row(t('ipv6.longForm'), n.long),
        row(t('ipv6.first'), n.firstText),
        row(t('ipv6.last'), n.lastText),
        row(t('ipv6.firstLong'), n.firstLong),
        row(t('ipv6.lastLong'), n.lastLong),
        row(t('ipv6.mask'), n.maskText, `/${n.prefix}`),
        row(t('ipv6.addresses'), big(n.count), pow2(n.hostBits)),
        row(t('ipv6.subnets64'), n.prefix <= 64 ? big(n.subnets64) : t('ipv6.narrowerThan64'),
          n.prefix <= 64 ? pow2(64 - n.prefix) : null),
        row(t('ipv6.interfaceId'), expand(interfaceIdOf(parsed.given)).slice(20)),
      );
      renderMember(n);
    };

    prefixInput.addEventListener('input', () => { s.prefix = prefixInput.value; renderAnalyze(); });
    memberInput.addEventListener('input', () => { s.member = memberInput.value; renderMember(analyzed); });

    const analyzeInputs = [
      field(t('ipv6.input'), prefixInput, t('ipv6.inputHint')),
      presetRow(['2001:db8::/32', 'fd00:dead:beef::/48', 'fe80::/10', 'ff02::1', '::ffff:192.0.2.1', '::/0'],
        (v) => { prefixInput.value = v; s.prefix = v; renderAnalyze(); }),
      field(t('ipv6.member'), memberInput, t('ipv6.memberHint')),
    ];
    const analyzePane = h('div.stack', {},
      h('section.card', {}, h('div.card-body', {}, analyzeOut)),
      memberOut);

    /* ------------------------------- Découpage ------------------------------- */

    const splitInput = h('input', { type: 'text', spellcheck: 'false', value: s.splitFrom, placeholder: '2001:db8::/32', style: mono });
    const splitTo = h('input', { type: 'text', spellcheck: 'false', inputmode: 'numeric', value: s.splitTo, placeholder: '48', style: mono });
    const splitOffset = h('input', { type: 'text', spellcheck: 'false', inputmode: 'numeric', value: s.splitOffset, placeholder: '0', style: mono });
    const splitOut = h('div.stack.tight');

    /* Le rang de départ se lit à la main, jamais par `Number()` : « 1e999 »
       vaudrait l'infini et « 12abc » vaudrait douze. */
    const readIndex = (text) => {
      const raw = String(text ?? '').trim();
      if (!/^\d{1,39}$/.test(raw)) return 0n;
      return BigInt(raw);
    };

    const renderSplit = () => {
      splitOut.replaceChildren();
      let parsed;
      try { parsed = parsePrefix(splitInput.value); }
      catch (e) { splitOut.appendChild(h('div.out.err', { text: e.message })); return; }
      const target = String(splitTo.value ?? '').trim();
      if (!/^\d{1,3}$/.test(target) || Number(target) > 128) {
        splitOut.appendChild(h('div.out.err', { text: t('ipv6.err.prefixFormat', { value: target }) }));
        return;
      }
      let cut;
      try { cut = splitPrefix(parsed, Number(target), { limit: MAX_SPLIT, offset: readIndex(splitOffset.value) }); }
      catch (e) { splitOut.appendChild(h('div.out.err', { text: e.message })); return; }

      splitOut.appendChild(h('div.row', { style: { gap: 'var(--sp-2)' } },
        h('span.chip.accent', { text: t('ipv6.splitOf', { prefix: formatPrefix(parsed), target: `/${cut.prefix}` }) }),
        h('span.chip', { text: t('ipv6.splitTotal', { n: big(cut.total) }) }),
        h('span.chip', { text: pow2(cut.prefix - parsed.prefix) }),
        cut.truncated ? h('span.chip', { text: t('ipv6.splitShown', { n: num(cut.shown.length) }) }) : null,
        h('button.btn.sm.ghost.icon', {
          type: 'button', icon: 'copy', title: t('ui.copy'),
          onclick: () => copy(cut.shown.map(formatPrefix).join('\n')),
        })));

      for (const sub of cut.shown) {
        const text = formatPrefix(sub);
        splitOut.appendChild(h('div.row', { style: { gap: 'var(--sp-2)' } },
          h('span.chip', { text: `#${big(sub.index)}` }),
          h('code', { text, style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '13.5px' } }),
          h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(text) })));
      }
      if (!cut.shown.length) splitOut.appendChild(h('div.row', {}, h('span.chip', { text: t('ipv6.splitEmpty') })));
    };

    splitInput.addEventListener('input', () => { s.splitFrom = splitInput.value; renderSplit(); });
    splitTo.addEventListener('input', () => { s.splitTo = splitTo.value; renderSplit(); });
    splitOffset.addEventListener('input', () => { s.splitOffset = splitOffset.value; renderSplit(); });

    const splitInputs = [
      field(t('ipv6.splitInput'), splitInput),
      field(t('ipv6.splitTo'), splitTo, t('ipv6.splitToHint')),
      presetRow(['/36', '/48', '/56', '/64'], (v) => { splitTo.value = v.slice(1); s.splitTo = splitTo.value; renderSplit(); }),
      field(t('ipv6.splitStart'), splitOffset, t('ipv6.splitStartHint', { max: num(MAX_SPLIT) })),
    ];
    const splitPane = h('section.card', {}, h('div.card-body', {}, splitOut));

    /* ------------------------------ Agrégation ------------------------------- */

    const listInput = h('textarea', { rows: '7', spellcheck: 'false', placeholder: t('ipv6.listPlaceholder'), style: mono });
    listInput.value = s.list;
    const aggOut = h('div.stack.tight');

    const renderAggregate = () => {
      aggOut.replaceChildren();
      let parsed;
      try { parsed = parseList(listInput.value); }
      catch (e) { aggOut.appendChild(h('div.out.err', { text: e.message })); return; }
      for (const err of parsed.errors) {
        aggOut.appendChild(h('div.out.err', { text: `${err.source} · ${err.message}` }));
      }
      if (!parsed.entries.length) return;
      const merged = aggregate(parsed.entries);
      aggOut.appendChild(h('div.row', { style: { gap: 'var(--sp-2)' } },
        h('span.chip.accent', { text: tn('ipv6.aggregated', merged.length) }),
        h('span.chip', { text: t('ipv6.fromEntries', { n: num(parsed.entries.length) }) }),
        h('span.chip', { text: t('ipv6.covers', { n: big(totalOf(merged)) }) }),
        h('button.btn.sm.ghost.icon', {
          type: 'button', icon: 'copy', title: t('ui.copy'),
          onclick: () => copy(merged.map(formatPrefix).join('\n')),
        })));
      for (const m of merged) {
        const text = formatPrefix(m);
        aggOut.appendChild(h('div.row', { style: { gap: 'var(--sp-2)' } },
          h('code', { text, style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '13.5px' } }),
          h('span.chip', { text: formatPrefixLong(m) }),
          h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(text) })));
      }
    };
    listInput.addEventListener('input', () => { s.list = listInput.value; renderAggregate(); });

    const aggregateInputs = [field(t('ipv6.list'), listInput, t('ipv6.listHint', { max: num(MAX_ENTRIES) }))];
    const aggregatePane = h('section.card', {}, h('div.card-body', {}, aggOut));

    /* -------------------------------- EUI-64 --------------------------------- */

    const macInput = h('input', { type: 'text', spellcheck: 'false', value: s.mac, placeholder: '00:1a:2b:3c:4d:5e', style: mono });
    const macPrefixInput = h('input', { type: 'text', spellcheck: 'false', value: s.macPrefix, placeholder: '2001:db8::/64', style: mono });
    const euiInput = h('input', { type: 'text', spellcheck: 'false', value: s.eui, placeholder: 'fe80::21a:2bff:fe3c:4d5e', style: mono });
    const macOut = h('div.stack.tight');
    const euiOut = h('div.stack.tight');

    const renderMac = () => {
      macOut.replaceChildren();
      let mac;
      try { mac = parseMac(macInput.value); }
      catch (e) { macOut.appendChild(h('div.out.err', { text: e.message })); return; }
      const id = macToEui64(mac);
      macOut.appendChild(h('div.row', {},
        h('span.chip.accent', { text: t(id.universal ? 'ipv6.macUniversal' : 'ipv6.macLocal') }),
        h('span.chip', { text: t('ipv6.bitFlipped') })));
      macOut.append(
        row(t('ipv6.mac'), formatMac(mac)),
        row(t('ipv6.eui64'), expand(id.value).slice(20)),
        row(t('ipv6.linkLocal'), format(linkLocalOf(mac).value)),
      );
      let net;
      try { net = parsePrefix(macPrefixInput.value, { defaultPrefix: 64 }); }
      catch (e) { macOut.appendChild(h('div.out.err', { text: e.message })); return; }
      if (net.prefix > 64) {
        macOut.appendChild(h('div.out.err', { text: t('ipv6.err.needs64') }));
        return;
      }
      const addr = eui64Address(net, mac);
      macOut.append(
        row(t('ipv6.slaacAddress'), format(addr.value)),
        row(t('ipv6.slaacLong'), expand(addr.value)),
      );
    };

    const renderEui = () => {
      euiOut.replaceChildren();
      let addr;
      try { addr = parseAddress(euiInput.value); }
      catch (e) { euiOut.appendChild(h('div.out.err', { text: e.message })); return; }
      const id = interfaceIdOf(addr);
      euiOut.appendChild(row(t('ipv6.interfaceId'), expand(id).slice(20)));
      let back;
      try { back = eui64ToMac(id); }
      catch (e) {
        euiOut.appendChild(h('div.row', {},
          h('span.chip', { text: e.message }),
          h('span.chip', { text: t('ipv6.randomId') })));
        return;
      }
      euiOut.appendChild(h('div.row', {},
        h('span.chip.accent', { text: t(back.universal ? 'ipv6.macUniversal' : 'ipv6.macLocal') })));
      euiOut.appendChild(row(t('ipv6.mac'), formatMac(back.mac)));
    };

    macInput.addEventListener('input', () => { s.mac = macInput.value; renderMac(); });
    macPrefixInput.addEventListener('input', () => { s.macPrefix = macPrefixInput.value; renderMac(); });
    euiInput.addEventListener('input', () => { s.eui = euiInput.value; renderEui(); });

    const euiInputs = [
      field(t('ipv6.mac'), macInput),
      field(t('ipv6.macPrefix'), macPrefixInput, t('ipv6.macPrefixHint')),
      field(t('ipv6.euiInput'), euiInput, t('ipv6.euiHint')),
    ];
    const euiPane = h('div.stack', {},
      h('section.card', {}, h('div.card-body', {}, macOut)),
      h('section.card', {}, h('div.card-body', {}, euiOut)));

    /* -------------------------------- Montage -------------------------------- */

    // Chaque mode est un menu : ses saisies à gauche, son résultat à droite.
    const panes = { analyze: analyzePane, split: splitPane, aggregate: aggregatePane, eui64: euiPane };
    const inputs = { analyze: analyzeInputs, split: splitInputs, aggregate: aggregateInputs, eui64: euiInputs };
    const icons = { analyze: 'search', split: 'scissors', aggregate: 'filter', eui64: 'network' };
    const renderers = { analyze: renderAnalyze, split: renderSplit, aggregate: renderAggregate, eui64: () => { renderMac(); renderEui(); } };
    const holder = h('div');
    const show = (mode) => {
      s.mode = mode;
      holder.replaceChildren(panes[mode]);
      renderers[mode]();
    };

    const wb = workbench({
      id: 'ipv6',
      railWidth: 340,
      sections: MODES.map((id) => ({ id, label: t(`ipv6.mode.${id}`), icon: icons[id], body: inputs[id] })),
      tab: s.mode,
      onSelect: show,
      stage: holder,
      stageScroll: 'scroll',
    });
    root.append(wb.el);
  },
};
