/* Base32 / Base58 / Base85 : un sélecteur de format, deux sens, et l'entrée au
   choix du clavier ou d'un fichier. Tout l'affichage passe par `h` et
   `textContent` : rien de ce qui vient de l'utilisateur n'est du HTML. */

import { h, field, output, copy, toast, download, bytes as fmtBytes } from '../ui.js';
import { store } from '../store.js';
import { enc, dec, bytesToHex } from '../lib/codec.js';
import { FORMATS, formatById, LIMITS } from '../lib/basen.js';
import { t } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';

const FILE_MAX = 4 * 1024 * 1024;

/** Un aperçu lisible d'octets qui ne forment pas de l'UTF-8. */
const preview = (b) => {
  const head = bytesToHex(b.subarray(0, 512));
  return b.length > 512 ? `${head}…` : head;
};

export default {
  id: 'basen',
  mount(root) {
    const { s } = store('tool.basen', { input: '', format: 'base32', mode: 'enc', pad: true, delimiters: false });
    if (!formatById(s.format)) s.format = 'base32';
    if (s.mode !== 'enc' && s.mode !== 'dec') s.mode = 'enc';

    const out = output(t('basen.empty'));
    const info = h('div.row');
    const ta = h('textarea', { class: 'tall', spellcheck: 'false', value: s.input || '', placeholder: t('basen.placeholder') });
    const fileInput = h('input', { type: 'file', style: { display: 'none' } });
    let fileBytes = null;
    let fileName = '';
    let decoded = null;                       // octets du dernier décodage, pour l'export

    const chips = (...items) => info.replaceChildren(...items.filter(Boolean));

    let token = 0;
    const render = async () => {
      const mine = ++token;
      const fmt = formatById(s.format);
      decoded = null;
      try {
        if (s.mode === 'enc') {
          const data = fileBytes ?? enc.encode(ta.value);
          if (!data.length) { out.set('', false); chips(); return; }
          const text = await fmt.encode(data, { pad: s.pad !== false, delimiters: !!s.delimiters });
          if (mine !== token) return;
          out.set(text, false);
          chips(
            fileName ? h('span.chip.accent', { text: fileName }) : null,
            h('span.chip', { text: t('basen.inBytes', { n: String(data.length) }) }),
            h('span.chip', { text: t('basen.outChars', { n: String(text.length) }) }),
          );
        } else {
          const src = ta.value;
          if (!src.trim()) { out.set('', false); chips(); return; }
          const b = await fmt.decode(src, {});
          if (mine !== token) return;
          decoded = b;
          let text;
          let utf8 = true;
          try { text = dec.decode(b); } catch { utf8 = false; text = preview(b); }
          out.set(text, false);
          chips(
            h('span.chip', { text: t('basen.outBytes', { n: String(b.length) }) }),
            utf8 ? h('span.chip', { text: t('basen.validUtf8') }) : h('span.chip.accent', { text: t('basen.binary') }),
            s.format === 'base58check' ? h('span.chip.accent', { text: t('basen.checkOk') }) : null,
          );
        }
      } catch (e) {
        if (mine !== token) return;
        out.set(e && e.message ? e.message : String(e), true);
        chips();
      }
    };

    const useText = () => { fileBytes = null; fileName = ''; };

    ta.addEventListener('input', () => { s.input = ta.value; useText(); render(); });

    fileInput.addEventListener('change', async () => {
      const f = fileInput.files?.[0];
      fileInput.value = '';
      if (!f) return;
      if (f.size > FILE_MAX) { toast(t('basen.tooBig', { max: fmtBytes(FILE_MAX) }), 'err'); return; }
      if (s.format === 'base58' || s.format === 'base58check') {
        if (f.size > LIMITS.b58Bytes) { toast(t('basen.tooBigB58', { max: fmtBytes(LIMITS.b58Bytes) }), 'err'); return; }
      }
      fileBytes = new Uint8Array(await f.arrayBuffer());
      fileName = f.name;
      s.mode = 'enc';
      paintModes();
      render();
    });

    /* ------------------------------ les entêtes ---------------------------- */

    const modeRow = h('div.row');
    const paintModes = () => {
      for (const b of modeRow.querySelectorAll('button[data-mode]')) b.classList.toggle('primary', b.dataset.mode === s.mode);
    };
    for (const [value, label] of [['enc', t('basen.encode')], ['dec', t('basen.decode')]]) {
      modeRow.appendChild(h('button.btn.sm', {
        type: 'button', text: label, dataset: { mode: value },
        onclick: () => { s.mode = value; if (value === 'dec') useText(); paintModes(); render(); },
      }));
    }
    paintModes();

    const formatSel = h('select', {}, ...FORMATS.map((f) =>
      h('option', { value: f.id, text: t(`basen.fmt.${f.id}`), selected: f.id === s.format })));
    formatSel.addEventListener('change', () => {
      if (!formatById(formatSel.value)) return;
      s.format = formatSel.value;
      paintOptions();
      render();
    });

    const options = h('div.stack.tight');
    const paintOptions = () => {
      const kids = [];
      if (s.format === 'base32' || s.format === 'base32hex') {
        kids.push(h('label.switch', {},
          h('input', { type: 'checkbox', checked: s.pad !== false, onchange: (e) => { s.pad = e.target.checked; render(); } }),
          h('span.track', {}, h('span.thumb')), h('span', { text: t('basen.pad') })));
      }
      if (s.format === 'ascii85') {
        kids.push(h('label.switch', {},
          h('input', { type: 'checkbox', checked: !!s.delimiters, onchange: (e) => { s.delimiters = e.target.checked; render(); } }),
          h('span.track', {}, h('span.thumb')), h('span', { text: t('basen.delimiters') })));
      }
      kids.push(h('span.chip', { text: t(`basen.hint.${s.format}`) }));
      options.replaceChildren(...kids);
    };
    paintOptions();

    const swapBtn = h('button.btn', {
      type: 'button', icon: 'refresh',
      onclick: () => {
        ta.value = out.textContent;
        s.input = ta.value;
        s.mode = s.mode === 'enc' ? 'dec' : 'enc';
        useText();
        paintModes();
        render();
        ta.focus();
      },
    }, t('basen.swap'));
    const outActions = [
      h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('basen.copy')),
      h('button.btn.sm.ghost', {
        type: 'button',
        icon: 'download',
        onclick: () => {
          if (s.mode === 'dec' && decoded) {
            download(`${s.format}-decode.bin`, new Blob([decoded], { type: 'application/octet-stream' }));
            return;
          }
          if (!out.textContent) { toast(t('basen.nothingToDownload'), 'err'); return; }
          download(`${s.format}.txt`, out.textContent, 'text/plain;charset=utf-8');
        },
      }, t('basen.download')),
    ];
    const fileBtn = h('button.btn.sm.ghost', { type: 'button', icon: 'upload', onclick: () => fileInput.click() }, t('basen.chooseFile'));

    const wb = workbench({
      id: 'basen',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {}, modeRow, field(t('basen.format'), formatSel), options) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: () => h('p', { text: t('basen.strict') }) },
      ],
      actions: swapBtn,
      bar: info,
      stage: wbPanes(
        wbPane(t('basen.input'), ta, [fileBtn, fileInput]),
        wbPane(t('basen.output'), out, outActions)),
    });
    root.append(wb.el);

    render();
  },
};
