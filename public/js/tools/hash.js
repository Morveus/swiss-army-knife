import { h, field, copy, toast, bytes as fmtBytes } from '../ui.js';
import { store } from '../store.js';
import { md5 } from '../lib/md5.js';
import { enc, bytesToHex, bytesToB64 } from '../lib/codec.js';
import { t } from '../i18n.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';

const ALGOS = ['MD5', 'SHA-1', 'SHA-256', 'SHA-384', 'SHA-512'];

export async function digest(algo, bytes) {
  if (algo === 'MD5') return md5(bytes);
  const buf = await crypto.subtle.digest(algo, bytes);
  return new Uint8Array(buf);
}

export default {
  id: 'hash',
  mount(root) {
    const { s } = store('tool.hash', { input: '', format: 'hex' });
    const results = h('div.stack.tight');
    const ta = h('textarea', { spellcheck: 'false', placeholder: t('hash.placeholder'), value: s.input });
    const fileInfo = h('div.row');
    const fileInput = h('input', { type: 'file', style: { display: 'none' } });
    let fileBytes = null;

    const fmt = (b) => (s.format === 'b64' ? bytesToB64(b) : s.format === 'HEX' ? bytesToHex(b).toUpperCase() : bytesToHex(b));

    const row = (algo, value) => h('div.row', { style: { gap: 'var(--sp-3)' } },
      h('span.chip', { text: algo, style: { minWidth: '82px', justifyContent: 'center' } }),
      h('code', { text: value, style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '12.5px' } }),
      h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('hash.copyAlgo', { algo }), onclick: () => copy(value, t('hash.copied', { algo })) }),
    );

    let token = 0;
    const render = async () => {
      const mine = ++token;
      const data = fileBytes ?? enc.encode(ta.value);
      const out = [];
      for (const a of ALGOS) out.push(row(a, fmt(await digest(a, data))));
      if (mine !== token) return;                       // a more recent input took over
      results.replaceChildren(...out);
    };

    ta.addEventListener('input', () => { s.input = ta.value; fileBytes = null; fileInfo.replaceChildren(); render(); });
    fileInput.addEventListener('change', async () => {
      const f = fileInput.files?.[0];
      if (!f) return;
      if (f.size > 256 * 1024 * 1024) { toast(t('hash.tooBig'), 'err'); return; }
      fileBytes = new Uint8Array(await f.arrayBuffer());
      fileInfo.replaceChildren(h('span.chip.accent', { text: f.name }), h('span.chip', { text: fmtBytes(f.size) }),
        h('button.btn.sm.ghost', { type: 'button', icon: 'x', onclick: () => { fileBytes = null; fileInfo.replaceChildren(); render(); } }, t('hash.backToText')));
      render();
    });

    const fmtSel = h('div.seg', {}, ...[['hex', 'hex'], ['HEX', 'HEX'], ['b64', 'base64']].map(([v, l]) =>
      h('button', { type: 'button', text: l, 'aria-pressed': String(s.format === v), onclick: (e) => {
        s.format = v;
        for (const b of e.target.parentElement.children) b.setAttribute('aria-pressed', String(b === e.target));
        render();
      } })));

    const fileBtn = h('button.btn.sm', { type: 'button', icon: 'file', onclick: () => fileInput.click() }, t('hash.hashFile'));
    const wb = workbench({
      id: 'hash',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          wbGroup(t('hmac.outFormat'), fmtSel),
          wbGroup(t('wb.sec.file'), h('div.row', {}, fileBtn, fileInput), fileInfo),
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.wb-note', { text: t('hash.warning') }) },
      ],
      stage: wbPanes(
        wbPane(t('hash.text'), ta),
        wbPane(t('wb.sec.output'), h('div.wb-scroll', {}, results)),
      ),
    });
    root.append(wb.el);
    render();
  },
};
