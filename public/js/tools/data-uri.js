/* Constructeur et lecteur de `data:`.

   Deux sens : un fichier déposé devient une `data:` collable (Base64 ou
   pourcent, type MIME détecté et modifiable), et une `data:` collée redevient
   un contenu, avec aperçu quand le type le permet et téléchargement toujours.

   Trois décisions tiennent l'outil :

   - **Le fichier ne quitte pas l'onglet.** Aucune requête, aucun `fetch` :
     tout se fait avec `FileReader`/`arrayBuffer`, `btoa` et `TextDecoder`.
   - **L'aperçu ne rend qu'une liste blanche.** Une `data:text/html` ou un
     `image/svg+xml` rendus, c'est du script arbitraire dans notre origine :
     ces types sont montrés comme du texte brut, jamais interprétés. Un aperçu
     image passe par une `img` alimentée par une URL `blob:` révoquée ensuite,
     jamais par une `data:` posée dans le document.
   - **Rien de volumineux ne va dans le `localStorage`.** Les réglages
     persistent au fil de la frappe ; le contenu du fichier, non, et la `data:`
     collée seulement si elle reste courte (le quota est de quelques mégaoctets
     et il est partagé par toute l'application). */

import { h, field, output, copy, toast, download, bytes as fmtBytes, segmented } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { workbench, wbGroup } from '../workbench.js';
import {
  MAX_BYTES, buildDataUri, parseDataUri, previewKind, bytesToText, snippets,
  mimeFromName, extFromMime, isMime, base64Length,
} from '../lib/datauri.js';

const ENCODINGS = ['base64', 'percent'];
/** Au-delà, la `data:` collée n'est plus persistée : le quota du `localStorage`
    est partagé par toute l'application, une seule image l'épuiserait. */
const PERSIST_MAX = 20000;

export default {
  id: 'data-uri',
  mount(root) {
    const { s } = store('tool.data-uri', { tab: 'encode', encoding: 'base64', mime: '', charset: '', paste: '' });
    if (!ENCODINGS.includes(s.encoding)) s.encoding = 'base64';
    if (s.tab !== 'decode') s.tab = 'encode';
    if (typeof s.paste !== 'string' || s.paste.length > PERSIST_MAX) s.paste = '';

    /* Les URL `blob:` vivantes, révoquées au démontage comme à chaque
       remplacement : une URL d'objet oubliée retient son contenu en mémoire. */
    let liveUrl = null;
    const setPreviewSrc = (img, blob) => {
      if (liveUrl) URL.revokeObjectURL(liveUrl);
      liveUrl = blob ? URL.createObjectURL(blob) : null;
      if (liveUrl) img.src = liveUrl; else img.removeAttribute('src');
    };

    /* ------------------------------ encoder ------------------------------ */

    let fileBytes = null;                       // en mémoire seulement
    let fileName = '';

    const drop = h('div.wb-empty', { role: 'button', tabindex: '0' },
      h('span.wb-empty-icon', { icon: 'upload' }),
      h('strong', { text: t('du.dropTitle') }),
      h('span.wb-empty-hint', { text: t('du.dropHint') }));

    const fileInput = h('input', { type: 'file', style: { display: 'none' } });
    const fileChips = h('div.row');
    const mimeInput = h('input', { type: 'text', spellcheck: 'false', placeholder: 'image/png', value: s.mime });
    const charsetInput = h('input', { type: 'text', spellcheck: 'false', placeholder: 'utf-8', value: s.charset });
    const uriOut = output(t('du.uriEmpty'));
    const sizeRow = h('div.row');
    const encPreview = h('img', {
      alt: '', style: { display: 'none', maxWidth: '100%', maxHeight: '220px', borderRadius: 'var(--r-md)' },
    });
    const snippetBox = h('div.stack.tight');

    const snippetRow = (labelKey) => {
      const out = output('-');
      out.style.whiteSpace = 'pre-wrap';
      out.style.wordBreak = 'break-all';
      return {
        node: h('div.stack.tight', {},
          field(t(labelKey), out),
          h('div.row', {}, h('button.btn.sm.ghost', {
            type: 'button', icon: 'copy',
            onclick: () => (out.textContent ? copy(out.textContent) : toast(t('du.noFile'), 'err')),
          }, t('ui.copy')))),
        set: (value) => out.set(value),
      };
    };
    const rows = [
      { key: 'du.formHtml', pick: (x) => x.html },
      { key: 'du.formCss', pick: (x) => x.css },
      { key: 'du.formJs', pick: (x) => x.js },
    ].map((r) => ({ ...r, row: snippetRow(r.key) }));
    snippetBox.append(...rows.map((r) => r.row.node));

    /** Le nombre d'octets d'une `data:` complète, tel qu'il sera transféré. */
    const uriBytes = (uri) => new TextEncoder().encode(uri).length;

    function renderEncode() {
      sizeRow.replaceChildren();
      encResult.style.display = fileBytes ? '' : 'none';
      drop.style.display = fileBytes ? 'none' : '';
      if (!fileBytes) {
        uriOut.set('');
        for (const r of rows) r.row.set('');
        encPreview.style.display = 'none';
        setPreviewSrc(encPreview, null);
        return;
      }
      const mime = isMime(mimeInput.value.trim()) ? mimeInput.value.trim() : mimeFromName(fileName);
      const charset = charsetInput.value.trim();
      let uri;
      try {
        uri = buildDataUri(fileBytes, { mime, charset, encoding: s.encoding });
      } catch (e) {
        uriOut.set(e && e.message ? e.message : String(e), true);
        for (const r of rows) r.row.set('');
        return;
      }
      uriOut.set(uri);
      const forms = snippets(uri, mime);
      for (const r of rows) r.row.set(r.pick(forms));

      const grown = uriBytes(uri);
      const ratio = fileBytes.length ? grown / fileBytes.length : 1;
      sizeRow.append(
        h('span.chip', { text: t('du.sourceSize', { size: fmtBytes(fileBytes.length) }) }),
        h('span.chip.accent', { text: t('du.uriSize', { size: fmtBytes(grown) }) }),
        h('span.chip', { text: t('du.growth', { pct: num(Math.round((ratio - 1) * 100)) }) }),
      );

      // L'aperçu ne concerne que la liste blanche : un HTML ou un SVG n'est
      // jamais rendu, il reste un fichier qu'on encode.
      if (previewKind(mime) === 'image') {
        setPreviewSrc(encPreview, new Blob([fileBytes], { type: mime }));
        encPreview.style.display = '';
      } else {
        setPreviewSrc(encPreview, null);
        encPreview.style.display = 'none';
      }
    }

    async function loadFile(file) {
      if (!file) return;
      if (file.size > MAX_BYTES) { toast(t('du.tooBig', { max: fmtBytes(MAX_BYTES) }), 'err'); return; }
      let buf;
      try { buf = await file.arrayBuffer(); }
      catch { toast(t('du.readFailed'), 'err'); return; }
      fileBytes = new Uint8Array(buf);
      fileName = file.name || 'fichier';
      const detected = file.type && isMime(file.type) ? file.type : mimeFromName(fileName);
      mimeInput.value = detected;
      s.mime = detected;
      fileChips.replaceChildren(
        h('span.chip', { text: fileName }),
        h('span.chip', { text: fmtBytes(fileBytes.length) }),
        h('span.chip', { text: detected }),
        h('span.chip', { text: t('du.estimate', { size: fmtBytes(base64Length(fileBytes.length)) }) }),
      );
      renderEncode();
    }

    drop.addEventListener('click', () => fileInput.click());
    drop.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
    });
    fileInput.addEventListener('change', () => { loadFile(fileInput.files?.[0]); fileInput.value = ''; });

    mimeInput.addEventListener('input', () => { s.mime = mimeInput.value; renderEncode(); });
    charsetInput.addEventListener('input', () => { s.charset = charsetInput.value; renderEncode(); });

    const encSeg = segmented(
      ENCODINGS.map((v) => ({ value: v, label: t(`du.enc.${v}`) })),
      s.encoding,
      (v) => { s.encoding = v; renderEncode(); },
    );

    const encodeMenu = h('div.stack', {},
      h('div.row', {}, h('button.btn', { type: 'button', icon: 'upload', onclick: () => fileInput.click() }, t('du.dropTitle')), fileInput),
      fileChips,
      wbGroup(t('du.settings'),
        field(t('du.mime'), mimeInput, t('du.mimeHint')),
        field(t('du.charset'), charsetInput, t('du.charsetHint')),
        encSeg,
        h('p', { text: t('du.inflation') })));

    const encResult = h('div.stack', {},
      wbGroup(t('du.result'), sizeRow, uriOut,
        h('div.row', {},
          h('button.btn.sm', {
            type: 'button', icon: 'copy',
            onclick: () => (uriOut.textContent ? copy(uriOut.textContent) : toast(t('du.noFile'), 'err')),
          }, t('ui.copy')),
          h('button.btn.sm.ghost', {
            type: 'button', icon: 'download',
            onclick: () => (uriOut.textContent
              ? download(`${fileName || 'data'}.datauri.txt`, uriOut.textContent, 'text/plain')
              : toast(t('du.noFile'), 'err')),
          }, t('du.downloadUri'))),
        encPreview),
      wbGroup(t('du.forms'), snippetBox));
    Object.assign(uriOut.style, { maxHeight: '14em', overflow: 'auto', wordBreak: 'break-all' });
    const encodeStage = h('div.stack', {}, drop, encResult);

    /* ------------------------------ décoder ------------------------------ */

    const pasteArea = h('textarea', { class: 'tall', spellcheck: 'false', placeholder: t('du.pastePlaceholder'), value: s.paste });
    const decStatus = h('div.row');
    const decImg = h('img', {
      alt: '', style: { display: 'none', maxWidth: '100%', maxHeight: '320px', borderRadius: 'var(--r-md)' },
    });
    const decText = output(t('du.decodedEmpty'));
    const decNote = h('p', { style: { fontSize: '12.5px', color: 'var(--fg-dim)', margin: '0' } });
    let decoded = null;                        // { mime, bytes } en mémoire seulement

    const dlBtn = h('button.btn.sm', {
      type: 'button', icon: 'download',
      onclick: () => {
        if (!decoded) { toast(t('du.nothingDecoded'), 'err'); return; }
        // Le téléchargement passe par un `Blob` neutre : même pour un
        // `text/html`, rien n'est ouvert ni rendu, le fichier est écrit.
        download(`data.${extFromMime(decoded.mime)}`, new Blob([decoded.bytes], { type: 'application/octet-stream' }));
      },
    }, t('du.downloadFile'));

    function renderDecode() {
      decStatus.replaceChildren();
      decText.set('');
      decNote.textContent = '';
      decImg.style.display = 'none';
      setPreviewSrc(decImg, null);
      decoded = null;
      const raw = pasteArea.value.trim();
      if (!raw) return;

      let parsed;
      try { parsed = parseDataUri(raw); }
      catch (e) {
        decText.set(e && e.message ? e.message : String(e), true);
        decStatus.appendChild(h('span.chip.danger', { text: t('du.invalid') }));
        return;
      }
      decoded = { mime: parsed.mime, bytes: parsed.bytes };
      decStatus.append(
        h('span.chip.ok', { text: t('du.valid') }),
        h('span.chip', { text: parsed.mime }),
        h('span.chip', { text: parsed.base64 ? t('du.enc.base64') : t('du.enc.percent') }),
        h('span.chip.accent', { text: t('du.decodedSize', { size: fmtBytes(parsed.bytes.length) }) }),
        parsed.charset ? h('span.chip', { text: `charset=${parsed.charset}` }) : null,
      );

      const kind = previewKind(parsed.mime);
      if (kind === 'image') {
        setPreviewSrc(decImg, new Blob([parsed.bytes], { type: parsed.mime }));
        decImg.style.display = '';
        decNote.textContent = t('du.previewImage');
      } else if (kind === 'text') {
        try { decText.set(bytesToText(parsed.bytes)); }
        catch (e) { decText.set(e && e.message ? e.message : String(e), true); }
        decNote.textContent = t('du.previewText');
      } else {
        decNote.textContent = t('du.noPreview', { mime: parsed.mime });
      }
    }

    pasteArea.addEventListener('input', () => {
      // Une `data:` d'image pèse plusieurs mégaoctets : elle reste dans le
      // champ, elle n'entre pas dans le `localStorage`.
      s.paste = pasteArea.value.length <= PERSIST_MAX ? pasteArea.value : '';
      renderDecode();
    });

    const decodeMenu = h('div.stack', {},
      field(t('du.paste'), pasteArea),
      h('div.row', {},
        h('button.btn.sm.ghost', {
          type: 'button', icon: 'trash',
          onclick: () => { pasteArea.value = ''; s.paste = ''; renderDecode(); pasteArea.focus(); },
        }, t('du.clear')),
        dlBtn));
    const decodeStage = h('div.stack', {}, wbGroup(t('du.decoded'), decStatus, decImg, decText, decNote));

    /* -------------------------------- vue -------------------------------- */

    // Le menu ouvert choisit le sens : « Encoder » ou « Décoder ». L'aide
    // laisse en place le dernier sens choisi.
    const stage = h('div.stack');
    const showTab = (tab) => {
      s.tab = tab;
      stage.replaceChildren(tab === 'decode' ? decodeStage : encodeStage);
      if (tab === 'decode') renderDecode(); else renderEncode();
    };
    const wb = workbench({
      id: 'data-uri',
      sections: [
        { id: 'encode', label: t('du.tabEncode'), icon: 'upload', body: encodeMenu },
        { id: 'decode', label: t('du.tabDecode'), icon: 'download', body: decodeMenu },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: () => h('p', { text: t('du.privacy') }) },
      ],
      stage,
      stageScroll: 'scroll',
      onSelect: (id) => { if (id === 'encode' || id === 'decode') showTab(id); },
    });
    const tab = s.tab;
    wb.select(tab);
    if (wb.current !== tab) showTab(tab);
    for (const ev of ['dragenter', 'dragover']) wb.stage.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) wb.stage.addEventListener(ev, () => wb.el.classList.remove('is-drop'));
    wb.stage.addEventListener('drop', (e) => { e.preventDefault(); wb.select('encode'); loadFile(e.dataTransfer?.files?.[0]); });
    root.append(wb.el);

    root.addEventListener('sak:unmount', () => {
      if (liveUrl) URL.revokeObjectURL(liveUrl);
      liveUrl = null;
      fileBytes = null;
      decoded = null;
    });
  },
};
