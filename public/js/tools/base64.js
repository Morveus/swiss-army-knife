import { converter } from '../lib/converter.js';
import { textToB64, b64ToText, bytesToB64 } from '../lib/codec.js';
import { h, output, copy, toast, toggleRow, bytes as fmtBytes } from '../ui.js';
import { t } from '../i18n.js';

const textPane = () => converter({
  sections: [{ id: 'file', label: t('wb.sec.file'), icon: 'file', body: () => filePane() }],
  id: 'base64',
  modes: [{ value: 'enc', label: t('b64.encode') }, { value: 'dec', label: t('b64.decode') }],
  defaults: { urlSafe: false },
  swap: (s) => { s.mode = s.mode === 'enc' ? 'dec' : 'enc'; },
  extra: (s, render) => toggleRow(t('b64.urlSafe'), s, 'urlSafe', render),
  run: (text, s) => {
    if (!text) return '';
    return s.mode === 'dec' ? b64ToText(text) : textToB64(text, !!s.urlSafe);
  },
});

function filePane() {
  const out = output(t('b64.filePlaceholder'));
  const info = h('div.row');
  const input = h('input', { type: 'file', style: { display: 'none' } });
  input.addEventListener('change', async () => {
    const f = input.files?.[0];
    if (!f) return;
    if (f.size > 12 * 1024 * 1024) { out.set(t('b64.tooBig'), true); return; }
    const buf = new Uint8Array(await f.arrayBuffer());
    const b64 = bytesToB64(buf);
    out.set(b64);
    info.replaceChildren(
      h('span.chip', { text: f.name }),
      h('span.chip', { text: fmtBytes(f.size) }),
      h('span.chip', { text: f.type || t('b64.unknownType') }),
      h('span.chip.accent', { text: `data:${f.type || 'application/octet-stream'};base64,…` }),
    );
    out.dataUri = `data:${f.type || 'application/octet-stream'};base64,${b64}`;
  });
  Object.assign(out.style, { maxHeight: '18em', overflow: 'auto', wordBreak: 'break-all' });
  return [
    h('p', { text: t('b64.encodeFile') }),
    h('div.row', {},
      h('button.btn', { type: 'button', icon: 'upload', onclick: () => input.click() }, t('b64.chooseFile')),
      h('button.btn.ghost', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('b64.copyB64')),
      h('button.btn.ghost', { type: 'button', icon: 'link', onclick: () => out.dataUri ? copy(out.dataUri, t('b64.dataUriCopied')) : toast(t('b64.noFile'), 'err') }, t('b64.copyDataUri')),
      input,
    ),
    info, out,
  ];
}

export default {
  id: 'base64',
  mount: (root) => root.append(textPane()),
};
