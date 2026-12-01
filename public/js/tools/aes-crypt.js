import { h, field, output, copy, toast, download, bytes as fmtBytes, clear } from '../ui.js';
import { store } from '../store.js';
import { enc, dec, bytesToB64, b64ToBytes } from '../lib/codec.js';
import {
  CHUNK, DEFAULT_ITERATIONS, HEADER_LEN, IV_LEN, MAGIC, SALT_LEN, TAG_LEN, VERSION,
  CryptError, decryptBlob, decryptBytes, encryptBlob, encryptBytes,
  looksLikeContainer, parseHeader, passphraseStrength,
} from '../lib/aes-crypt.js';
import { t } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';

/* Chiffrement AES-GCM d'un texte ou d'un fichier.

   Exception délibérée à la règle qui gouverne le reste de l'application, où
   tout est écrit dans le localStorage au fil de la frappe : ici, RIEN de ce
   qui est tapé ne l'est. Ni la phrase de passe, ni le texte à chiffrer, ni le
   texte déchiffré — comme la clé HMAC, le secret JWT et les parts de Shamir.
   `store` ne retient que le sens de l'opération et le mode ; merci de ne pas
   « réparer » cela en y branchant les zones de texte.

   La phrase de passe ne va nulle part ailleurs non plus : ni dans l'URL, ni
   dans le titre du document, ni dans la console. La clé dérivée est créée non
   extractible, et les deux disparaissent avec la page.

   Tout l'affichage passe par `h()` et `textContent`. Un nom de fichier déposé
   n'est jamais interprété ni recollé dans du HTML, et le seul `href` construit
   ici est un `blob:` créé par `download()`. */

/** Au-delà, l'onglet y passerait un temps déraisonnable — et le fichier
    chiffré doit tenir en mémoire le temps d'être assemblé. */
const MAX_FILE = 512 * 1024 * 1024;
/** Le mode texte n'est pas fait pour un roman : au-delà, c'est le mode
    fichier qu'il faut. */
const MAX_TEXT = 4 * 1024 * 1024;

const SUFFIX = '.sak';

/** Le nom proposé au téléchargement. Il est fabriqué à partir du nom déposé,
    donc d'une donnée hostile : on ne garde que la dernière portion, sans
    séparateur de chemin ni caractère de contrôle. */
function safeName(name, { decrypting }) {
  const base = String(name || '').split(/[/\\]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (decrypting) {
    const stripped = base.toLowerCase().endsWith(SUFFIX) ? base.slice(0, -SUFFIX.length) : '';
    return stripped || t('aes.defaultPlainName');
  }
  return (base || t('aes.defaultCipherName')) + SUFFIX;
}

export default {
  id: 'aes-crypt',
  mount(root) {
    /* Ce qui suit est tout ce qui est persisté, et c'est voulu. */
    const { s } = store('tool.aes-crypt', { dir: 'encrypt', mode: 'text' });
    if (s.dir !== 'encrypt' && s.dir !== 'decrypt') s.dir = 'encrypt';
    if (s.mode !== 'text' && s.mode !== 'file') s.mode = 'text';

    let file = null;            // le fichier déposé, jamais persisté
    let result = null;          // { blob, name } en attente de téléchargement
    let job = 0;                // l'opération en cours ; l'incrémenter l'annule
    let busy = false;

    /* --------------------------------------------------------- verdict */

    const verdict = h('div', {
      role: 'status', 'aria-live': 'polite',
      style: {
        display: 'none', padding: 'var(--sp-4)', borderRadius: 'var(--r-lg)',
        border: '1px solid var(--border)', textAlign: 'center', fontWeight: '700',
      },
    });
    const KINDS = {
      __proto__: null,
      ok: { fg: 'var(--ok)', icon: 'check' },
      danger: { fg: 'var(--danger)', icon: 'x' },
      neutral: { fg: 'var(--fg-muted)', icon: 'lock' },
    };
    const say = (kind, title, detail = '') => {
      const k = KINDS[kind] || KINDS.neutral;
      verdict.style.display = '';
      verdict.style.color = k.fg;
      verdict.style.borderColor = kind === 'neutral' ? 'var(--border)' : `color-mix(in srgb, ${k.fg} 45%, transparent)`;
      verdict.style.background = kind === 'neutral' ? 'var(--surface-2)' : `color-mix(in srgb, ${k.fg} 12%, transparent)`;
      verdict.replaceChildren(
        h('div.row', { style: { justifyContent: 'center', gap: 'var(--sp-2)' } },
          h('span', { icon: k.icon }),
          h('strong', { text: title, style: { fontSize: '17px', letterSpacing: '.01em' } })),
        detail ? h('div', { text: detail, style: { marginTop: 'var(--sp-2)', fontSize: '13px', fontWeight: '500', color: 'var(--fg-dim)' } }) : null,
      );
    };
    const hideVerdict = () => { verdict.style.display = 'none'; verdict.replaceChildren(); };

    /* ---------------------------------------------------- phrase de passe */

    const pass = h('input', {
      type: 'password', autocomplete: 'off', spellcheck: 'false',
      placeholder: t('aes.passPlaceholder'),
      style: { fontFamily: 'var(--mono)' },
    });
    const eye = h('button.btn.sm.ghost', {
      type: 'button', 'aria-pressed': 'false',
      onclick: () => {
        const shown = pass.type === 'text';
        pass.type = shown ? 'password' : 'text';
        eye.setAttribute('aria-pressed', String(!shown));
        clear(eye).append(h('span', { icon: 'eye' }), h('span', { text: shown ? t('aes.show') : t('aes.hide') }));
      },
    }, h('span', { icon: 'eye' }), h('span', { text: t('aes.show') }));

    const meterFill = h('div', {
      style: { height: '6px', width: '0%', borderRadius: 'var(--r-pill)', background: 'var(--fg-muted)', transition: 'width 120ms' },
    });
    const meter = h('div', {
      style: { height: '6px', borderRadius: 'var(--r-pill)', background: 'var(--surface-3)', overflow: 'hidden' },
    }, meterFill);
    const meterLabel = h('span', { style: { fontSize: '12.5px', color: 'var(--fg-dim)' } });

    const LEVELS = {
      __proto__: null,
      empty: { color: 'var(--fg-muted)', width: 0, key: 'aes.lvl.empty' },
      weak: { color: 'var(--danger)', width: 25, key: 'aes.lvl.weak' },
      fair: { color: 'var(--warn)', width: 50, key: 'aes.lvl.fair' },
      good: { color: 'var(--accent)', width: 75, key: 'aes.lvl.good' },
      strong: { color: 'var(--ok)', width: 100, key: 'aes.lvl.strong' },
    };
    /* La force est calculée en mémoire et affichée ; la phrase elle-même
       n'est ni copiée ailleurs, ni conservée. */
    const paintStrength = () => {
      const { bits, level } = passphraseStrength(pass.value);
      const l = LEVELS[level] || LEVELS.empty;
      meterFill.style.width = `${l.width}%`;
      meterFill.style.background = l.color;
      meterLabel.textContent = level === 'empty' ? t('aes.lvl.empty') : t('aes.strength', { level: t(l.key), bits });
      meterLabel.style.color = level === 'empty' ? 'var(--fg-dim)' : l.color;
    };
    pass.addEventListener('input', paintStrength);

    const warning = h('p', {
      text: t('aes.lossWarning'),
      style: {
        margin: '0', padding: 'var(--sp-3)', fontSize: '13px', lineHeight: '1.5',
        color: 'var(--warn)', background: 'color-mix(in srgb, var(--warn) 10%, transparent)',
        border: '1px solid color-mix(in srgb, var(--warn) 35%, transparent)', borderRadius: 'var(--r-lg)',
      },
    });

    /* ----------------------------------------------------------- entrées */

    const textIn = h('textarea', {
      spellcheck: 'false', rows: '6', placeholder: t('aes.textPlaceholder'),
      style: { fontFamily: 'var(--mono)', fontSize: '13px' },
    });
    const out = output(t('aes.outPlaceholder'));
    const copyBtn = h('button.btn.sm.ghost', {
      type: 'button', icon: 'copy',
      onclick: () => copy(out.textContent, t('aes.copied')),
    }, t('aes.copy'));

    const fileInput = h('input', { type: 'file', style: { display: 'none' } });
    const drop = h('div', {
      role: 'button', tabindex: '0',
      style: {
        display: 'grid', placeItems: 'center', gap: 'var(--sp-2)', padding: 'var(--sp-6)', textAlign: 'center',
        border: '2px dashed var(--border)', borderRadius: 'var(--r-lg)', background: 'var(--surface-2)', cursor: 'pointer',
      },
    }, h('span', { icon: 'lock', style: { color: 'var(--accent)' } }),
      h('strong', { text: t('aes.dropTitle') }),
      h('span', { text: t('aes.dropHint'), style: { fontSize: '13px', color: 'var(--fg-dim)' } }));

    const fileCard = h('div.row', { style: { display: 'none', gap: 'var(--sp-2)', flexWrap: 'wrap' } });
    const paintFile = () => {
      if (!file) { fileCard.style.display = 'none'; fileCard.replaceChildren(); return; }
      fileCard.style.display = '';
      fileCard.replaceChildren(...[
        h('span.chip.accent', { text: file.name }),
        h('span.chip', { text: fmtBytes(file.size) }),
        looksLikeContainer(file.head) ? h('span.chip', { text: t('aes.isContainer') }) : null,
      ].filter(Boolean));
    };

    /* -------------------------------------------------------- progression */

    const barFill = h('div', {
      style: { height: '6px', width: '0%', borderRadius: 'var(--r-pill)', background: 'var(--accent)', transition: 'width 120ms' },
    });
    const bar = h('div', {
      style: { display: 'none', height: '6px', borderRadius: 'var(--r-pill)', background: 'var(--surface-3)', overflow: 'hidden' },
    }, barFill);
    const setProgress = (done, total) => {
      bar.style.display = '';
      barFill.style.width = `${total > 0 ? Math.round((done / total) * 100) : 100}%`;
    };
    const hideProgress = () => { bar.style.display = 'none'; barFill.style.width = '0%'; };

    /* ------------------------------------------------------------ actions */

    const runBtn = h('button.btn', { type: 'button', icon: 'lock', onclick: () => run() });
    const stopBtn = h('button.btn.sm.ghost', {
      type: 'button', icon: 'x', style: { display: 'none' },
      onclick: () => { job++; busy = false; runBtn.disabled = false; stopBtn.style.display = 'none'; hideProgress(); },
    }, t('aes.stop'));
    const saveBtn = h('button.btn.sm', {
      type: 'button', icon: 'download', style: { display: 'none' },
      onclick: () => { if (result) download(result.name, result.blob); },
    }, t('aes.download'));

    const offerDownload = (blob, name) => {
      result = { blob, name };
      saveBtn.style.display = '';
      clear(saveBtn).append(h('span', { icon: 'download' }), h('span', { text: t('aes.downloadNamed', { name }) }));
    };
    const clearResult = () => { result = null; saveBtn.style.display = 'none'; };

    /** Une erreur du module de chiffrement porte un `code` ; tout le reste est
        rangé sous « échec ». Mauvaise phrase et données altérées partagent le
        même code `auth`, donc le même message : ne rien distinguer, c'est ne
        rien révéler. */
    const showError = (e) => {
      const code = e instanceof CryptError ? e.code : null;
      if (code === 'stopped') { hideVerdict(); return; }
      say('danger', t('aes.failed'), code ? t(`aes.e.${code}`) : t('aes.e.unknown'));
    };

    async function run() {
      if (busy) return;
      const mine = ++job;
      hideVerdict();
      clearResult();
      out.set('');

      if (!pass.value) { say('danger', t('aes.failed'), t('aes.e.passphrase')); return; }

      const decrypting = s.dir === 'decrypt';
      busy = true;
      runBtn.disabled = true;
      stopBtn.style.display = '';
      setProgress(0, 1);

      const opts = {
        iterations: DEFAULT_ITERATIONS,
        onProgress: (done, total) => { if (mine === job) setProgress(done, total); },
        shouldStop: () => mine !== job,
      };

      try {
        if (s.mode === 'text') await runText(decrypting, opts);
        else await runFile(decrypting, opts);
      } catch (e) {
        if (mine === job) showError(e);
      } finally {
        if (mine === job) {
          busy = false;
          runBtn.disabled = false;
          stopBtn.style.display = 'none';
          hideProgress();
        }
      }
    }

    async function runText(decrypting, opts) {
      const raw = textIn.value;
      if (raw.trim() === '') throw new CryptError('empty');
      if (raw.length > MAX_TEXT) throw new CryptError('textTooBig');

      if (!decrypting) {
        const container = await encryptBytes(enc.encode(raw), pass.value, opts);
        out.set(bytesToB64(container));
        say('ok', t('aes.encrypted'), t('aes.detail', { iterations: DEFAULT_ITERATIONS.toLocaleString(), size: fmtBytes(container.length) }));
        return;
      }

      /* Ce qui est collé peut être n'importe quoi : du Base64 mal formé, un
         conteneur d'un autre programme, ou un conteneur à nous tronqué. Les
         trois se refusent, chacun avec son message. */
      let container;
      try { container = b64ToBytes(raw.trim()); }
      catch { throw new CryptError('badB64'); }

      const plain = await decryptBytes(container, pass.value, opts);
      let text;
      try { text = dec.decode(plain); }
      catch {
        /* Authentifié, donc bien à nous — mais ce n'est pas du texte. On ne
           l'affiche pas de travers : on le propose au téléchargement. */
        offerDownload(new Blob([plain]), t('aes.defaultPlainName'));
        say('ok', t('aes.decrypted'), t('aes.notText'));
        return;
      }
      out.set(text);
      say('ok', t('aes.decrypted'), t('aes.detail', { iterations: parseHeader(container).iterations.toLocaleString(), size: fmtBytes(plain.length) }));
    }

    async function runFile(decrypting, opts) {
      if (!file) throw new CryptError('noFile');
      if (file.size > MAX_FILE) throw new CryptError('fileTooBig');

      if (!decrypting) {
        const blob = await encryptBlob(file.blob, pass.value, opts);
        offerDownload(blob, safeName(file.name, { decrypting: false }));
        say('ok', t('aes.encrypted'), t('aes.detail', { iterations: DEFAULT_ITERATIONS.toLocaleString(), size: fmtBytes(blob.size) }));
        return;
      }
      const info = parseHeader(file.head);          // refuse tôt ce qui n'est pas à nous
      const blob = await decryptBlob(file.blob, pass.value, opts);
      offerDownload(blob, safeName(file.name, { decrypting: true }));
      say('ok', t('aes.decrypted'), t('aes.detail', { iterations: info.iterations.toLocaleString(), size: fmtBytes(blob.size) }));
    }

    /* ------------------------------------------------------------ dépôt */

    const accept = async (list) => {
      const picked = list && list[0];
      if (!picked) return;
      job++; busy = false;
      runBtn.disabled = false;
      stopBtn.style.display = 'none';
      clearResult();
      hideVerdict();
      hideProgress();
      /* On ne lit que l'entête pour décrire le fichier : le reste attend
         qu'on ait une phrase de passe, et n'est jamais chargé en entier. */
      let head = new Uint8Array(0);
      try { head = new Uint8Array(await picked.slice(0, HEADER_LEN).arrayBuffer()); }
      catch { toast(t('aes.e.read'), 'err'); return; }
      file = { blob: picked, name: picked.name, size: picked.size, head };
      paintFile();
      if (looksLikeContainer(head) && s.dir !== 'decrypt') pick('dir', 'decrypt');
      else if (!looksLikeContainer(head) && s.dir !== 'encrypt' && picked.size > 0) pick('dir', 'encrypt');
    };

    drop.addEventListener('click', () => fileInput.click());
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
    fileInput.addEventListener('change', () => { accept(fileInput.files); fileInput.value = ''; });
    for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.style.borderColor = 'var(--accent)'; });
    for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.style.borderColor = 'var(--border)'; });
    drop.addEventListener('drop', (e) => accept(e.dataTransfer?.files));

    /* ------------------------------------------------------ les bascules */

    const dirSeg = h('div.seg', { role: 'group', 'aria-label': t('aes.direction') });
    const modeSeg = h('div.seg', { role: 'group', 'aria-label': t('aes.mode') });

    const SEGS = {
      __proto__: null,
      dir: { node: dirSeg, options: [['encrypt', 'aes.encrypt'], ['decrypt', 'aes.decrypt']] },
      mode: { node: modeSeg, options: [['text', 'aes.modeText'], ['file', 'aes.modeFile']] },
    };
    const buildSeg = (which) => {
      const { node, options } = SEGS[which];
      node.replaceChildren(...options.map(([v, key]) => h('button', {
        type: 'button', text: t(key), 'aria-pressed': String(s[which] === v),
        onclick: () => pick(which, v),
      })));
    };
    function pick(which, value) {
      s[which] = value;
      const { node, options } = SEGS[which];
      options.forEach(([v], i) => node.children[i].setAttribute('aria-pressed', String(v === value)));
      job++; busy = false;
      runBtn.disabled = false;
      stopBtn.style.display = 'none';
      hideProgress();
      hideVerdict();
      clearResult();
      out.set('');
      layout();
    }

    /* ------------------------------------------------- le format, écrit */

    const formatRow = (label, value) => h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline' } },
      h('span', { text: label, style: { minWidth: '150px', fontSize: '12.5px', color: 'var(--fg-dim)' } }),
      h('code', { text: value, style: { fontSize: '12.5px', overflowWrap: 'anywhere' } }));

    const formatCard = h('div.wb-group', {},
      h('div.wb-group-title', { text: t('aes.formatTitle') }),
      h('div.stack.tight', {},
        h('p', { text: t('aes.formatIntro'), style: { margin: '0', fontSize: '13px', color: 'var(--fg-dim)', lineHeight: '1.5' } }),
        formatRow(t('aes.fmt.magic'), String.fromCharCode(...MAGIC)),
        formatRow(t('aes.fmt.version'), String(VERSION)),
        formatRow(t('aes.fmt.kdf'), t('aes.fmt.kdfValue', { iterations: DEFAULT_ITERATIONS.toLocaleString() })),
        formatRow(t('aes.fmt.salt'), t('aes.fmt.nBytes', { n: SALT_LEN })),
        formatRow(t('aes.fmt.iv'), t('aes.fmt.nBytes', { n: IV_LEN })),
        formatRow(t('aes.fmt.tag'), t('aes.fmt.nBytes', { n: TAG_LEN })),
        formatRow(t('aes.fmt.chunk'), fmtBytes(CHUNK)),
        formatRow(t('aes.fmt.header'), t('aes.fmt.nBytes', { n: HEADER_LEN })),
        h('p', { text: t('aes.formatOutro'), style: { margin: '0', fontSize: '13px', color: 'var(--fg-dim)', lineHeight: '1.5' } })));

    /* ------------------------------------------------------------- la vue */

    const textPane = wbPanes(
      wbPane(t('aes.textIn'), textIn, null, h('span.wb-note', { text: t('aes.textInHint') })),
      wbPane(t('wb.sec.output'), out, copyBtn));
    drop.style.flex = '1 1 auto';
    drop.style.alignContent = 'center';
    const filePane = h('div', {
      style: { flex: '1 1 auto', minHeight: '0', display: 'flex', flexDirection: 'column', gap: 'var(--sp-3)', padding: 'var(--sp-3)' },
    }, drop, fileInput, fileCard);

    const layout = () => {
      const decrypting = s.dir === 'decrypt';
      textPane.style.display = s.mode === 'text' ? '' : 'none';
      filePane.style.display = s.mode === 'file' ? 'flex' : 'none';
      textIn.placeholder = decrypting ? t('aes.cipherPlaceholder') : t('aes.textPlaceholder');
      clear(runBtn).append(
        h('span', { icon: decrypting ? 'key' : 'lock' }),
        h('span', { text: decrypting ? t('aes.decryptAction') : t('aes.encryptAction') }));
      copyBtn.style.display = s.mode === 'text' ? '' : 'none';
    };

    buildSeg('dir');
    buildSeg('mode');
    layout();
    paintStrength();

    runBtn.classList.add('primary');
    const wb = workbench({
      id: 'aes-crypt',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          dirSeg, modeSeg,
          field(t('aes.passphrase'), h('div.row', { style: { gap: 'var(--sp-2)' } }, pass, eye), t('aes.passHint')),
          h('div.stack.tight', {}, meter, meterLabel),
          warning,
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: formatCard },
      ],
      actions: [runBtn, stopBtn, saveBtn],
      stage: h('div.wb-host', {},
        textPane,
        filePane,
        h('div.stack.tight', { style: { flex: 'none', padding: '0 var(--sp-3) var(--sp-3)' } }, bar, verdict)),
    });
    root.append(wb.el);

    /* Quitter l'outil efface ce qui était en mémoire : phrase, texte,
       fichier déposé et résultat en attente. */
    root.addEventListener('sak:unmount', () => {
      job++;
      pass.value = '';
      textIn.value = '';
      file = null;
      result = null;
      out.set('');
    });
  },
};
