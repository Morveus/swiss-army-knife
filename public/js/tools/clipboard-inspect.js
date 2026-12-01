/* Clipboard inspector: what is really in there, and what gets put back.

   « Why does my paste arrive as an image when I copied text? » — because the
   clipboard holds several representations of the same thing at once, and the
   application that pastes picks whichever one it prefers. This tool shows the
   list, one row per MIME type, with the bytes of each.

   Two ways in, and the order matters. A keyboard paste asks for nothing: the
   `paste` event hands over every flavour the source application offered, and
   it works in any context. `navigator.clipboard.read()` needs a permission
   and a secure context, and the browser only exposes a sanctioned handful of
   types — so which path produced the table is written next to it.

   Privacy is not a section here, it is the shape of the file. The clipboard
   may hold the password a manager copied thirty seconds ago, so: no `store()`,
   no `localStorage`, nothing kept between two visits, an erase button always
   in reach, and everything — DOM, blobs, object URLs — dropped on
   `sak:unmount`. What is displayed lives in this page and nowhere else. */

import { h, card, field, bytes as fmtBytes, download, toast, copy } from '../ui.js';
import { t, num } from '../i18n.js';
import { workbench, wbGroup } from '../workbench.js';
import { parseHtml, sanitize, toDom } from '../lib/richtext.js';
import {
  MAX_HEX_BYTES, MAX_TEXT_CHARS,
  charsetOf, clampText, decodeText, fileNameFor, hexPreview, isWritableType, kindOf,
  normalizeType, plainTextOf, previewable, safeFileName, sortEntries, writePlan,
} from '../lib/clipboard.js';

/** A DOMException turned into something to read. */
function errorKey(err) {
  const name = err && typeof err === 'object' ? err.name : '';
  if (name === 'NotAllowedError') return 'clip.errDenied';
  if (name === 'NotFoundError' || name === 'DataError') return 'clip.errEmpty';
  if (name === 'SecurityError') return 'clip.errInsecure';
  return 'clip.errRead';
}

export default {
  id: 'clipboard-inspect',
  mount(root) {
    /* -------------------------------- state ------------------------------- */
    let entries = [];            // the representations currently on screen
    let urls = [];               // object URLs to revoke — images and nothing else
    let mounted = true;

    const secure = typeof window !== 'undefined' ? window.isSecureContext !== false : true;
    const canRead = !!(navigator.clipboard?.read || navigator.clipboard?.readText) && secure;
    const canWrite = !!(navigator.clipboard?.write || navigator.clipboard?.writeText) && secure;
    const hasItem = typeof globalThis.ClipboardItem === 'function';

    /* --------------------------------- DOM -------------------------------- */
    const status = h('div.row');
    const say = (text, kind = '') => status.replaceChildren(h('span.chip', { class: kind, text }));

    const results = h('div.stack');

    const catcher = h('div.clip-catch', {
      contenteditable: 'true', role: 'textbox', spellcheck: 'false',
      'aria-label': t('clip.catchLabel'), tabindex: '0',
      dataset: { placeholder: t('clip.catchPrompt') },
    });
    const catchHint = h('p.clip-catch-hint', { text: t('clip.catchHint') });

    const readBtn = h('button.btn', {
      type: 'button', icon: 'clipboard', onclick: () => readClipboard(),
    }, t('clip.read'));

    const clearBtn = h('button.btn.ghost', {
      type: 'button', icon: 'trash', onclick: () => { clearAll(); say(t('clip.cleared')); toast(t('clip.cleared')); },
    }, t('clip.clear'));

    /* ------------------------------- purging ------------------------------ */
    function dropUrls() {
      for (const url of urls) { try { URL.revokeObjectURL(url); } catch { /* already gone */ } }
      urls = [];
    }

    /** Everything the tool holds, gone: the entries, the bytes they point at,
        the object URLs, and the nodes that displayed them. */
    function clearAll() {
      entries = [];
      dropUrls();
      results.replaceChildren(h('p.wb-note', { text: t('clip.empty') }));
      catcher.textContent = '';
    }

    /* ------------------------------ gathering ----------------------------- */
    /** Reads the `paste` event synchronously: a DataTransfer is only alive
        for the duration of its handler. */
    function fromPaste(event) {
      const dt = event.clipboardData;
      if (!dt) return { list: [], files: [] };
      const list = [];
      const files = [];
      for (const item of dt.items ?? []) {
        if (item.kind === 'file') {
          const file = item.getAsFile();
          if (file) files.push(file);
          continue;
        }
        const type = normalizeType(item.type);
        const text = dt.getData(item.type) ?? '';
        list.push({ type, raw: item.type, text, size: new TextEncoder().encode(text).length });
      }
      // Some browsers expose `types` without matching `items` entries.
      for (const raw of dt.types ?? []) {
        if (raw === 'Files') continue;
        const type = normalizeType(raw);
        if (list.some((e) => e.type === type)) continue;
        const text = dt.getData(raw) ?? '';
        if (!text) continue;
        list.push({ type, raw, text, size: new TextEncoder().encode(text).length });
      }
      return { list, files };
    }

    /** Reads through the asynchronous API, which asks for a permission. */
    async function readClipboard() {
      if (!canRead) { say(t(secure ? 'clip.errNoApi' : 'clip.errInsecure'), 'danger'); return; }
      say(t('clip.reading'));
      let items = [];
      try {
        if (navigator.clipboard.read) items = await navigator.clipboard.read();
        else {
          const text = await navigator.clipboard.readText();
          show([{ type: 'text/plain', raw: 'text/plain', text, size: new TextEncoder().encode(text).length }], [], 'read');
          return;
        }
      } catch (err) {
        say(t(errorKey(err)), 'danger');
        return;
      }
      const list = [];
      for (const item of items) {
        for (const raw of item.types ?? []) {
          let blob = null;
          try { blob = await item.getType(raw); } catch { continue; }
          if (!mounted) return;
          list.push(await entryFromBlob(raw, blob));
        }
      }
      if (!mounted) return;
      show(list, [], 'read');
    }

    /** One representation out of a Blob: text is decoded, bytes are kept. */
    async function entryFromBlob(raw, blob) {
      const type = normalizeType(raw);
      const size = blob.size;
      const entry = { type, raw, size, blob };
      if (!previewable(size)) return entry;
      const buffer = new Uint8Array(await blob.arrayBuffer());
      entry.bytes = buffer;
      if (type === 'text/html' || type.startsWith('text/') || type === 'application/json') {
        entry.text = decodeText(buffer);
      }
      return entry;
    }

    /* ------------------------------ rendering ----------------------------- */
    function chip(text, cls = '') { return h('span.chip', { class: cls, text }); }

    function textBlock(text) {
      const { text: shown, truncated, total } = clampText(text, MAX_TEXT_CHARS);
      const pre = h('pre.clip-pre', { text: shown });
      return truncated
        ? h('div.stack.tight', {}, pre, h('p.hint', { text: t('clip.truncatedChars', { n: num(total), max: num(MAX_TEXT_CHARS) }) }))
        : pre;
    }

    /** The rendered HTML — built node by node from the sanitised tree, never
        through an HTML sink: what is in the clipboard was written by whichever
        page the user last copied from. */
    function renderedBlock(source) {
      const box = h('div.clip-render');
      try {
        const tree = sanitize(parseHtml(source));
        box.appendChild(toDom(tree, document));
      } catch {
        box.appendChild(h('p.hint', { text: t('clip.renderFailed') }));
      }
      return box;
    }

    function imageBlock(entry) {
      const blob = entry.blob ?? (entry.bytes ? new Blob([entry.bytes], { type: entry.type }) : null);
      if (!blob) return h('p.hint', { text: t('clip.noPreview') });
      const url = URL.createObjectURL(blob);
      urls.push(url);
      const dims = chip('…');
      const img = h('img.clip-img', {
        src: url, alt: t('clip.imageAlt'),
        onload: () => { dims.textContent = `${img.naturalWidth} × ${img.naturalHeight}`; },
        onerror: () => { dims.textContent = t('clip.imageBroken'); },
      });
      return h('div.stack.tight', {}, h('div.row', {}, dims), img);
    }

    function hexBlock(entry) {
      if (!entry.bytes) return h('p.hint', { text: t('clip.noPreview') });
      const { text, truncated, total } = hexPreview(entry.bytes, MAX_HEX_BYTES);
      const pre = h('pre.clip-pre', { text });
      return truncated
        ? h('div.stack.tight', {}, pre, h('p.hint', { text: t('clip.truncatedBytes', { n: num(MAX_HEX_BYTES), total: num(total) }) }))
        : pre;
    }

    function bodyFor(entry) {
      if (!previewable(entry.size)) return h('p.hint', { text: t('clip.tooBig') });
      if (entry.kind === 'image') return imageBlock(entry);
      if (entry.kind === 'html') {
        const source = entry.text ?? '';
        return h('div.stack.tight', {},
          h('h4.clip-sub', { text: t('clip.htmlSource') }),
          textBlock(source),
          h('h4.clip-sub', { text: t('clip.htmlRendered') }),
          h('p.hint', { text: t('clip.htmlRenderedHint') }),
          renderedBlock(source));
      }
      if (entry.kind === 'text') {
        return entry.text !== undefined ? textBlock(entry.text) : hexBlock(entry);
      }
      return hexBlock(entry);
    }

    function blobOf(entry) {
      if (entry.blob) return entry.blob;
      if (entry.bytes) return new Blob([entry.bytes], { type: entry.type });
      return new Blob([entry.text ?? ''], { type: entry.type });
    }

    function entryCard(entry) {
      const charset = charsetOf(entry.raw);
      const actions = h('div.row', {},
        h('button.btn.sm', {
          type: 'button', icon: 'download',
          onclick: () => download(fileNameFor(entry.type), blobOf(entry), entry.type),
        }, t('clip.download')));
      if (entry.text !== undefined) {
        actions.appendChild(h('button.btn.sm', {
          type: 'button', icon: 'copy', onclick: () => copy(entry.text),
        }, t('clip.copyOne')));
      }
      return card(entry.type,
        h('div.row', {},
          chip(t(`clip.kind.${entry.kind}`), 'accent'),
          chip(fmtBytes(entry.size)),
          charset ? chip(`charset=${charset}`) : null),
        bodyFor(entry),
        actions);
    }

    function fileCard(file) {
      const name = safeFileName(file.name, t('clip.fileFallback'));
      const type = normalizeType(file.type);
      const entry = { type, raw: file.type, size: file.size, blob: file, kind: kindOf(type) === 'image' ? 'image' : 'binary' };
      return card(name,
        h('div.row', {}, chip(t('clip.kind.file'), 'accent'), chip(type), chip(fmtBytes(file.size))),
        entry.kind === 'image' ? imageBlock(entry) : h('p.hint', { text: t('clip.fileNote') }),
        h('div.row', {}, h('button.btn.sm', {
          type: 'button', icon: 'download', onclick: () => download(name, file, type),
        }, t('clip.download'))));
    }

    function show(list, files, source) {
      clearAll();
      entries = sortEntries(list);
      const parts = [];
      parts.push(h('div.row', {},
        h('span.chip.accent', { text: t(source === 'read' ? 'clip.viaRead' : 'clip.viaPaste') }),
        chip(t('clip.count', { n: entries.length + files.length }))));
      parts.push(h('p.hint', { text: t(source === 'read' ? 'clip.viaReadNote' : 'clip.viaPasteNote') }));
      if (!entries.length && !files.length) parts.push(h('p.hint', { text: t('clip.nothing') }));
      for (const entry of entries) parts.push(entryCard(entry));
      for (const file of files) parts.push(fileCard(file));
      results.replaceChildren(...parts);
      say(t('clip.shown', { n: entries.length + files.length }), 'ok');
    }

    /* ------------------------------- writing ------------------------------ */
    const wText = h('textarea.clip-input', { rows: '4', spellcheck: 'false', 'aria-label': t('clip.wText') });
    const wHtml = h('textarea.clip-input', { rows: '4', spellcheck: 'false', 'aria-label': t('clip.wHtml') });
    const wImage = h('input', { type: 'file', accept: 'image/png', 'aria-label': t('clip.wImage') });

    async function writeClipboard() {
      const draft = {
        text: wText.value,
        html: wHtml.value,
        image: wImage.files?.[0] ? { type: wImage.files[0].type, size: wImage.files[0].size } : null,
      };
      const plan = writePlan(draft);
      for (const bad of plan.rejected) toast(t(bad.reason === 'type' ? 'clip.wBadType' : 'clip.wTooBig', { type: bad.type }), 'err');
      if (!plan.entries.length) { toast(t('clip.wEmpty'), 'err'); return; }
      if (!canWrite) { toast(t(secure ? 'clip.errNoApi' : 'clip.errInsecure'), 'err'); return; }

      // Text alone does not need `ClipboardItem`, which Firefox only shipped
      // late: writeText covers the common case everywhere.
      if (plan.entries.length === 1 && plan.entries[0].type === 'text/plain') {
        try { await navigator.clipboard.writeText(draft.text); toast(t('clip.wDone')); }
        catch (err) { toast(t(errorKey(err)), 'err'); }
        return;
      }
      if (!hasItem || !navigator.clipboard.write) { toast(t('clip.wNoItem'), 'err'); return; }

      const payload = {};
      for (const entry of plan.entries) {
        if (entry.type === 'text/plain') payload['text/plain'] = new Blob([draft.text], { type: 'text/plain' });
        else if (entry.type === 'text/html') payload['text/html'] = new Blob([draft.html], { type: 'text/html' });
        else if (entry.kind === 'image' && wImage.files?.[0]) payload[entry.type] = wImage.files[0];
      }
      try {
        await navigator.clipboard.write([new ClipboardItem(payload)]);
        toast(t('clip.wDone'));
      } catch (err) {
        toast(t(errorKey(err)), 'err');
      }
    }

    /** The everyday gesture: keep the words, drop everything else. */
    async function cleanClipboard() {
      let plain = entries.length ? plainTextOf(entries) : '';
      if (!plain) {
        if (!canRead) { toast(t('clip.cleanNeedsList'), 'err'); return; }
        try {
          const items = navigator.clipboard.read ? await navigator.clipboard.read() : [];
          const list = [];
          for (const item of items) {
            for (const raw of item.types ?? []) {
              if (!isWritableType(raw) || normalizeType(raw).startsWith('image/')) continue;
              try { list.push({ type: normalizeType(raw), text: await (await item.getType(raw)).text() }); }
              catch { /* a flavour that will not open is a flavour we skip */ }
            }
          }
          plain = plainTextOf(list);
          if (!plain && !navigator.clipboard.read) plain = await navigator.clipboard.readText();
        } catch (err) { toast(t(errorKey(err)), 'err'); return; }
      }
      if (!mounted) return;
      if (!plain) { toast(t('clip.cleanEmpty'), 'err'); return; }
      try {
        await navigator.clipboard.writeText(plain);
        toast(t('clip.cleanDone'));
      } catch (err) { toast(t(errorKey(err)), 'err'); }
    }

    /* ------------------------------- wiring ------------------------------- */
    const onPaste = (event) => {
      const target = event.target;
      // A paste aimed at the composing fields is a paste, not an inspection.
      if (target === wText || target === wHtml) return;
      event.preventDefault();
      const { list, files } = fromPaste(event);
      show(list, files, 'paste');
      catcher.textContent = '';
    };
    document.addEventListener('paste', onPaste);

    root.addEventListener('sak:unmount', () => {
      mounted = false;
      document.removeEventListener('paste', onPaste);
      clearAll();
      wText.value = '';
      wHtml.value = '';
      wImage.value = '';
    });

    /* ------------------------------- layout ------------------------------- */
    if (!secure) say(t('clip.errInsecure'), 'danger');
    else say(t('clip.idle'));

    const wb = workbench({
      id: 'clipboard-inspect',
      sections: [
        { id: 'read', label: t('clip.secRead'), icon: 'clipboard', body: [h('div.wb-group-title', { text: t('clip.readTitle') }), 
          h('p', { text: t('clip.readIntro') }),
          catcher,
          catchHint,
          h('p', { text: t('clip.readNote') })] },
        { id: 'write', label: t('clip.secWrite'), icon: 'copy', body: [h('div.wb-group-title', { text: t('clip.writeTitle') }), 
          h('p', { text: t('clip.writeIntro') }),
          wbGroup(null,
            h('div.row', {},
              h('button.btn.primary', { type: 'button', icon: 'wand', onclick: () => cleanClipboard() }, t('clip.cleanBtn'))),
            h('p', { text: t('clip.cleanHint') })),
          wbGroup(null,
            field(t('clip.wText'), wText, t('clip.wTextHint')),
            field(t('clip.wHtml'), wHtml, t('clip.wHtmlHint')),
            field(t('clip.wImage'), wImage, t('clip.wImageHint')),
            h('div.row', {}, h('button.btn', { type: 'button', icon: 'copy', onclick: () => writeClipboard() }, t('clip.wBtn'))))] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p', { text: t('clip.intro') }),
          h('p', { text: t('clip.privacy') })] },
      ],
      actions: [readBtn, clearBtn],
      stage: results,
      stageScroll: 'scroll',
      bar: status,
    });
    results.replaceChildren(h('p.wb-note', { text: t('clip.empty') }));
    root.append(wb.el);
  },
};
