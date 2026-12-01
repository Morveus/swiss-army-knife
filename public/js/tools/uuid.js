import { h, field, copy, download, toast, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { workbench } from '../workbench.js';

const hex = (n) => n.toString(16).padStart(2, '0');

export function uuidV4() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const s = [...b].map(hex).join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

/** UUID v7: 48 bits of ms timestamp, then randomness (RFC 9562). */
export function uuidV7() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  const t = BigInt(Date.now());
  for (let i = 0; i < 6; i++) b[i] = Number((t >> BigInt(40 - 8 * i)) & 0xffn);
  b[6] = (b[6] & 0x0f) | 0x70; b[8] = (b[8] & 0x3f) | 0x80;
  const s = [...b].map(hex).join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

const NANO = 'useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict';
export function nanoid(size = 21) {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  let out = '';
  for (let i = 0; i < size; i++) out += NANO[bytes[i] & 63];
  return out;
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export function ulid() {
  let t = Date.now(), time = '';
  for (let i = 0; i < 10; i++) { time = CROCKFORD[t % 32] + time; t = Math.floor(t / 32); }
  const r = crypto.getRandomValues(new Uint8Array(16));
  let rand = '';
  for (let i = 0; i < 16; i++) rand += CROCKFORD[r[i] & 31];
  return time + rand;
}

const GENS = { v4: uuidV4, v7: uuidV7, nanoid: () => nanoid(), ulid };

export default {
  id: 'uuid',
  mount(root) {
    const { s } = store('tool.uuid', { kind: 'v4', count: 5, upper: false });
    const list = h('div.stack.tight');
    let values = [];

    const generate = () => {
      const n = Math.min(500, Math.max(1, Number(s.count) || 1));
      values = Array.from({ length: n }, GENS[s.kind] || uuidV4);
      if (s.upper) values = values.map((v) => v.toUpperCase());
      list.replaceChildren(...values.map((v) => h('div.row', { style: { gap: 'var(--sp-2)' } },
        h('code', { text: v, style: { flex: '1', overflowWrap: 'anywhere', fontSize: '13px' } }),
        h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(v) }),
      )));
    };

    const kind = h('select', {}, ...['v4', 'v7', 'nanoid', 'ulid']
      .map((v) => h('option', { value: v, text: t(`uuid.${v}`), selected: s.kind === v })));
    const count = h('input', { type: 'number', min: '1', max: '500', value: String(s.count) });

    kind.addEventListener('change', () => { s.kind = kind.value; generate(); });
    count.addEventListener('input', () => { s.count = Number(count.value) || 1; generate(); });

    const wb = workbench({
      id: 'uuid',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          field(t('uuid.type'), kind), field(t('uuid.quantity'), count),
          toggleRow(t('uuid.upper'), s, 'upper', generate),
        ] },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'refresh', onclick: generate }, t('uuid.regenerate')),
        h('button.btn', { type: 'button', icon: 'copy', onclick: () => copy(values.join('\n'), t('uuid.listCopied')) }, t('uuid.copyAll')),
        h('button.btn.ghost', { type: 'button', icon: 'download', onclick: () => values.length ? download(t('uuid.filename'), values.join('\n'), 'text/plain') : toast(t('uuid.nothingToExport'), 'err') }, t('uuid.export')),
      ],
      stage: list,
      stageScroll: 'scroll',
    });
    root.append(wb.el);
    generate();
  },
};
