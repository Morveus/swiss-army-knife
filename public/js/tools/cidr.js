import { h, field, copy } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { workbench } from '../workbench.js';

export function parseCidr(text) {
  const m = /^\s*(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\s*\/\s*(\d{1,2}))?\s*$/.exec(text);
  if (!m) throw new Error(t('cidr.format'));
  const octets = m.slice(1, 5).map(Number);
  if (octets.some((o) => o > 255)) throw new Error(t('cidr.octetRange'));
  const prefix = m[5] === undefined ? 32 : Number(m[5]);
  if (prefix > 32) throw new Error(t('cidr.prefixRange'));
  const ip = ((octets[0] << 24) >>> 0) + (octets[1] << 16) + (octets[2] << 8) + octets[3];
  return { ip: ip >>> 0, prefix };
}

const fmt = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
const bin = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].map((o) => o.toString(2).padStart(8, '0')).join('.');

/** `kind` is a stable identifier; its label lives in the i18n catalogue. */
export function describeNetwork({ ip, prefix }) {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const network = (ip & mask) >>> 0;
  const broadcast = (network | (~mask >>> 0)) >>> 0;
  const total = 2 ** (32 - prefix);
  const usable = prefix >= 31 ? total : Math.max(0, total - 2);
  const privateRanges = [[0x0a000000, 8], [0xac100000, 12], [0xc0a80000, 16], [0x7f000000, 8], [0xa9fe0000, 16]];
  const kind = privateRanges.some(([base, p]) => (ip >>> (32 - p)) === (base >>> (32 - p)))
    ? (((ip >>> 24) & 255) === 127 ? 'loopback' : (((ip >>> 16) & 0xffff) === 0xa9fe ? 'link-local' : 'private'))
    : 'public';
  return {
    network, broadcast, mask, prefix, total, usable, kind,
    first: prefix >= 31 ? network : (network + 1) >>> 0,
    last: prefix >= 31 ? broadcast : (broadcast - 1) >>> 0,
    wildcard: (~mask) >>> 0,
  };
}

export default {
  id: 'cidr',
  mount(root) {
    const { s } = store('tool.cidr', { input: '10.0.33.42/22' });
    const input = h('input', { type: 'text', spellcheck: 'false', value: s.input, placeholder: '192.168.1.10/24' });
    input.style.fontFamily = 'var(--font-mono)';
    const rows = h('div.stack.tight');
    const split = h('div');

    const line = (label, value, extra) => h('div.row', { style: { gap: 'var(--sp-3)' } },
      h('span', { text: label, style: { minWidth: '170px', fontSize: '12.5px', color: 'var(--fg-muted)', fontWeight: '600' } }),
      h('code', { text: value, style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '13.5px' } }),
      extra ? h('span.chip', { text: extra }) : null,
      h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(value) }));

    const render = () => {
      rows.replaceChildren(); split.replaceChildren();
      let parsed;
      try { parsed = parseCidr(input.value); }
      catch (e) { rows.appendChild(h('div.out.err', { text: e.message })); return; }
      const n = describeNetwork(parsed);
      rows.append(
        line(t('cidr.address'), `${fmt(parsed.ip)}/${n.prefix}`, t(`cidr.kind.${n.kind}`)),
        line(t('cidr.network'), `${fmt(n.network)}/${n.prefix}`),
        line(t('cidr.mask'), fmt(n.mask), `/${n.prefix}`),
        line(t('cidr.wildcard'), fmt(n.wildcard)),
        line(t('cidr.first'), fmt(n.first)),
        line(t('cidr.last'), fmt(n.last)),
        line(t('cidr.broadcast'), fmt(n.broadcast)),
        line(t('cidr.addresses'), num(n.total), t('cidr.usable', { n: num(n.usable) })),
        line(t('cidr.netBinary'), bin(n.network)),
        line(t('cidr.maskBinary'), bin(n.mask)),
      );

      if (n.prefix < 30) {
        const childPrefix = n.prefix + 1;
        const half = 2 ** (32 - childPrefix);
        split.appendChild(h('div.row', {},
          h('span.chip.accent', { text: t('cidr.split', { prefix: childPrefix }) }),
          h('span.chip', { text: `${fmt(n.network)}/${childPrefix}` }),
          h('span.chip', { text: `${fmt((n.network + half) >>> 0)}/${childPrefix}` })));
      }
    };
    input.addEventListener('input', () => { s.input = input.value; render(); });

    const wb = workbench({
      id: 'cidr',
      sections: [{
        id: 'input', label: t('wb.sec.input'), icon: 'network',
        body: [
          field(t('cidr.input'), input),
          h('div.row', {}, ...['10.0.0.0/8', '172.16.0.0/12', '192.168.1.0/24', '10.0.33.0/22', '100.64.0.0/10'].map((v) =>
            h('button.btn.sm.ghost', { type: 'button', text: v, onclick: () => { input.value = v; s.input = v; render(); } }))),
        ],
      }],
      actions: h('a.btn.sm.ghost', { href: '#/ref-tables', icon: 'checklist' }, t('cidr.portRef')),
      stage: h('div.stack', {}, h('section.card', {}, h('div.card-body', {}, rows)), split),
      stageScroll: 'scroll',
    });
    root.append(wb.el);
    render();
  },
};
