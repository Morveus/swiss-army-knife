import { h, field, copy, toast, bytes as fmtBytes } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';
import {
  FORMATS, MAX_INPUT, blobToBase64, compress, decompress, decompressAuto,
  isFormat, isSupported, measure, outputName, sniffFormat,
} from '../lib/compress.js';

/* Compression et décompression gzip / deflate, par l'API du navigateur.

   Ce qui est persisté : le sens (compresser ou décompresser), le format,
   l'entrée textuelle, et la façon de lire un texte à décompresser (Base64 ou
   hexadécimal). Ni le fichier déposé ni le résultat ne sortent de la mémoire,
   et rien ne quitte l'onglet.

   Tout l'affichage passe par `h()` et `textContent`. Le nom du fichier
   produit vient d'un nom déposé, donc d'une entrée hostile : il est nettoyé
   par `outputName` et ne sert qu'à l'attribut `download` d'un lien vers un
   `blob:` fabriqué ici — jamais à composer une URL ni un chemin. */

/** Au-delà, le résultat n'est plus affichable dans un champ de texte : on
    propose le téléchargement, et rien d'autre. */
const MAX_SHOWN = 2 * 1024 * 1024;

/** Le texte décompressé qu'on accepte de rendre à l'écran. Le plafond
    anti-bombe de la bibliothèque reste bien plus haut : ici c'est l'affichage
    qui borne, pas la sécurité. */
const MAX_TEXT_OUT = 8 * 1024 * 1024;

const AUTO = 'auto';

/** Hexadécimal → octets, borné, sans dépendance : le format d'entrée le plus
    courant après le Base64 quand on colle un flux compressé. */
function hexToBytes(text) {
  const clean = text.replace(/[\s:,]/g, '');
  if (clean.length === 0) return new Uint8Array(0);
  if (clean.length % 2 !== 0 || /[^0-9a-fA-F]/.test(clean)) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function b64ToBytes(text) {
  const clean = text.replace(/[\s]/g, '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(padded)) return null;
  let bin;
  try { bin = atob(padded); } catch { return null; }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export default {
  id: 'gzip',
  mount(root) {
    const { s } = store('tool.gzip', {
      dir: 'compress', format: 'gzip', text: '', codec: 'base64',
    });
    if (s.dir !== 'compress' && s.dir !== 'decompress') s.dir = 'compress';
    if (s.format !== AUTO && !isFormat(s.format)) s.format = 'gzip';
    if (s.codec !== 'base64' && s.codec !== 'hex') s.codec = 'base64';

    /** Le fichier déposé, s'il y en a un. Jamais persisté. */
    let file = null;
    let job = 0;
    /** L'URL `blob:` du lien de téléchargement, révoquée dès qu'on la
        remplace : sinon chaque essai laisse un objet vivant derrière lui. */
    let objectUrl = null;

    /* ------------------------------------- le repli si l'API est absente */

    if (!isSupported()) {
      root.append(h('div.stack', {},
        h('section.card', {}, h('div.card-body.stack.tight', {},
          h('div.row', { style: { gap: 'var(--sp-2)' } },
            h('span', { icon: 'alert', style: { color: 'var(--warn)' } }),
            h('strong', { text: t('gz.noApi') })),
          h('p', { text: t('gz.noApiHint'), style: { margin: '0', fontSize: '13px', color: 'var(--fg-dim)' } })))));
      return;
    }

    /* -------------------------------------------------------- les entrées */

    const text = h('textarea', {
      spellcheck: 'false', rows: '7', placeholder: t('gz.textPlaceholder'), value: s.text,
      style: { fontFamily: 'var(--mono)', fontSize: '13px' },
    });

    const fileInput = h('input', { type: 'file', style: { display: 'none' } });

    const dropLabel = h('strong', { text: t('gz.dropTitle') });
    const dropName = h('span', {
      text: t('gz.dropHint'),
      style: { fontSize: '13px', color: 'var(--fg-dim)', overflowWrap: 'anywhere' },
    });
    const drop = h('div', {
      role: 'button', tabindex: '0',
      style: {
        display: 'grid', placeItems: 'center', gap: 'var(--sp-2)', padding: 'var(--sp-4)', textAlign: 'center',
        border: '2px dashed var(--border)', borderRadius: 'var(--r-lg)', background: 'var(--surface-2)', cursor: 'pointer',
      },
    }, h('span', { icon: 'archive', style: { color: 'var(--accent)' } }), dropLabel, dropName);

    /* -------------------------------------------------------- les boutons */

    const dirSeg = h('div.seg', { role: 'group', 'aria-label': t('gz.dir') },
      ...[['compress', t('gz.compress')], ['decompress', t('gz.decompress')]].map(([v, label]) =>
        h('button', {
          type: 'button', text: label, value: v, 'aria-pressed': String(s.dir === v),
          onclick: (e) => {
            s.dir = v;
            for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
            /* « Auto » n'a de sens qu'à la décompression : à la compression,
               il faut bien choisir une enveloppe. */
            if (s.dir === 'compress' && s.format === AUTO) { s.format = 'gzip'; syncFormat(); }
            layout();
            run();
          },
        })));

    const formatSeg = h('div.seg', { role: 'group', 'aria-label': t('gz.format') },
      ...[[AUTO, t('gz.auto')], ...FORMATS.map((f) => [f, f])].map(([v, label]) =>
        h('button', {
          type: 'button', text: label, value: v, 'aria-pressed': String(s.format === v),
          onclick: () => { s.format = v; syncFormat(); run(); },
        })));

    const syncFormat = () => {
      for (const b of formatSeg.children) {
        b.setAttribute('aria-pressed', String(b.value === s.format));
        /* Le bouton « Auto » disparaît quand on compresse plutôt que de
           mentir en restant cliquable. */
        b.style.display = (b.value === AUTO && s.dir === 'compress') ? 'none' : '';
      }
    };

    const codecSeg = h('div.seg', { role: 'group', 'aria-label': t('gz.codec') },
      ...[['base64', 'Base64'], ['hex', t('gz.hex')]].map(([v, label]) =>
        h('button', {
          type: 'button', text: label, value: v, 'aria-pressed': String(s.codec === v),
          onclick: () => {
            s.codec = v;
            for (const b of codecSeg.children) b.setAttribute('aria-pressed', String(b.value === v));
            run();
          },
        })));

    const clearBtn = h('button.btn.sm.ghost', {
      type: 'button', icon: 'trash',
      onclick: () => {
        job++;
        file = null;
        dropName.textContent = t('gz.dropHint');
        text.value = '';
        s.text = '';
        showResult(null);
      },
    }, t('gz.clear'));

    /* ------------------------------------------------------- l'affichage */

    const stats = h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'wrap' } });
    const errorBox = h('p', {
      role: 'status', 'aria-live': 'polite',
      style: { display: 'none', margin: '0', fontSize: '13px', color: 'var(--danger)' },
    });
    const outText = h('textarea', {
      spellcheck: 'false', rows: '7', readonly: true,
      style: { fontFamily: 'var(--mono)', fontSize: '13px' },
    });
    const downloadLink = h('a.btn.sm', { style: { display: 'none' }, download: 'out.bin' }, t('gz.download'));
    const copyBtn = h('button.btn.sm.ghost', {
      type: 'button', icon: 'copy', style: { display: 'none' },
      onclick: () => copy(outText.value, t('gz.copied')),
    }, t('gz.copy'));
    const outRow = h('div.row', { style: { gap: 'var(--sp-2)' } }, downloadLink, copyBtn);

    const setError = (message) => {
      errorBox.style.display = message ? '' : 'none';
      errorBox.textContent = message || '';
    };

    const chip = (label, value, accent = false) =>
      h('span.chip', { class: accent ? 'accent' : '', text: `${label} : ${value}` });

    /** Le taux, dit dans le sens qui a du sens : ce qu'on économise en
        compressant, ce qu'on déplie en décompressant. */
    const showStats = (before, after) => {
      const m = measure(before, after);
      const pct = Math.round(Math.abs(m.saved) * 100);
      stats.replaceChildren(
        chip(t('gz.before'), fmtBytes(m.before)),
        chip(t('gz.after'), fmtBytes(m.after)),
        s.dir === 'compress'
          ? chip(m.grew ? t('gz.grew') : t('gz.saved'), `${pct} %`, !m.grew)
          : chip(t('gz.expanded'), `×${(m.before === 0 ? 1 : m.after / m.before).toFixed(1)}`, true),
      );
    };

    const showResult = (r) => {
      if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; }
      downloadLink.removeAttribute('href');
      downloadLink.style.display = 'none';
      copyBtn.style.display = 'none';
      if (!r) { stats.replaceChildren(); outText.value = ''; return; }
      showStats(r.before, r.after);
      objectUrl = URL.createObjectURL(r.blob);
      /* `URL.createObjectURL` ne rend jamais autre chose qu'un `blob:` de
         cette origine ; le vérifier coûte une ligne et ferme la question des
         schémas. */
      if (!objectUrl.startsWith('blob:')) { URL.revokeObjectURL(objectUrl); objectUrl = null; return; }
      downloadLink.href = objectUrl;
      downloadLink.download = r.name;
      downloadLink.style.display = '';
      outText.value = r.shown ?? '';
      copyBtn.style.display = r.shown ? '' : 'none';
    };

    /* --------------------------------------------------------- le calcul */

    /** Ce qu'il y a à traiter : le fichier s'il y en a un, sinon le texte
        lu selon le sens et l'encodage choisi. */
    const gather = () => {
      if (file) return { data: file, name: file.name };
      const raw = text.value;
      if (raw.trim() === '') return null;
      if (s.dir === 'compress') return { data: new TextEncoder().encode(raw), name: 'texte.txt' };
      const bytes = s.codec === 'hex' ? hexToBytes(raw) : b64ToBytes(raw);
      if (bytes === null) return { bad: s.codec === 'hex' ? 'gz.err.badHex' : 'gz.err.badBase64' };
      return { data: bytes, name: 'texte.bin' };
    };

    async function run() {
      const mine = ++job;
      setError('');
      const input = gather();
      if (!input) { showResult(null); return; }
      if (input.bad) { showResult(null); setError(t(input.bad)); return; }

      const size = input.data instanceof Blob ? input.data.size : input.data.length;
      if (size > MAX_INPUT) { showResult(null); setError(t('gz.err.inputTooBig', { max: fmtBytes(MAX_INPUT) })); return; }

      try {
        const stop = () => mine !== job;
        let out;
        let format = s.format;
        if (s.dir === 'compress') {
          format = isFormat(format) ? format : 'gzip';
          out = await compress(format, input.data, { shouldStop: stop });
        } else if (s.format === AUTO) {
          out = await decompressAuto(input.data, { shouldStop: stop });
          format = out.format;
        } else {
          out = await decompress(format, input.data, { shouldStop: stop });
        }
        if (mine !== job) return;

        const name = outputName(input.name, format, s.dir === 'compress');
        showResult({ ...out, name, shown: await render(out) });
      } catch (e) {
        if (mine !== job) return;
        showResult(null);
        setError(e?.name === 'AbortError' ? '' : (e?.message || t('gz.err.corrupt')));
      }
    }

    /** Ce qu'on affiche du résultat : le texte décompressé quand c'en est,
        le Base64 du compressé sinon. Au-delà des plafonds d'affichage, rien —
        le téléchargement reste, lui, toujours disponible. */
    async function render(out) {
      if (s.dir === 'decompress') {
        if (out.after > MAX_TEXT_OUT) return '';
        const bytes = new Uint8Array(await out.blob.arrayBuffer());
        try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
        catch { return ''; }        // du binaire : il se télécharge, il ne se lit pas
      }
      if (out.after > MAX_SHOWN) return '';
      try { return await blobToBase64(out.blob, MAX_SHOWN); } catch { return ''; }
    }

    /* ----------------------------------------------------------- le dépôt */

    const accept = async (list) => {
      const f = list?.[0];
      if (!f) return;
      if (f.size > MAX_INPUT) { toast(t('gz.err.inputTooBig', { max: fmtBytes(MAX_INPUT) }), 'err'); return; }
      file = f;
      dropName.textContent = `${f.name} · ${fmtBytes(f.size)}`;
      /* Un fichier déposé alors qu'on est en compression et qui porte une
         signature gzip : on bascule, c'est visiblement ce qui est voulu. */
      if (s.dir === 'compress' && f.size >= 3) {
        const head = new Uint8Array(await f.slice(0, 3).arrayBuffer());
        if (sniffFormat(head) === 'gzip') {
          s.dir = 'decompress';
          for (const b of dirSeg.children) b.setAttribute('aria-pressed', String(b.value === 'decompress'));
          syncFormat();
          layout();
        }
      }
      run();
    };

    drop.addEventListener('click', () => fileInput.click());
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
    fileInput.addEventListener('change', () => { accept(fileInput.files); fileInput.value = ''; });
    for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.style.borderColor = 'var(--accent)'; });
    for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.style.borderColor = 'var(--border)'; });
    drop.addEventListener('drop', (e) => accept(e.dataTransfer?.files));

    text.addEventListener('input', () => {
      s.text = text.value;
      /* Taper du texte reprend la main sur un fichier déposé plus tôt :
         sinon l'outil resterait bloqué sur un fichier invisible. */
      if (file && text.value.trim() !== '') { file = null; dropName.textContent = t('gz.dropHint'); }
      run();
    });

    /* ------------------------------------------------------------ la vue */

    const codecField = wbGroup(t('gz.codec'), codecSeg);

    const layout = () => {
      codecField.style.display = s.dir === 'decompress' ? '' : 'none';
      text.placeholder = s.dir === 'compress' ? t('gz.textPlaceholder') : t('gz.textPlaceholderDec');
      dropLabel.textContent = s.dir === 'compress' ? t('gz.dropTitle') : t('gz.dropTitleDec');
      outText.placeholder = s.dir === 'compress' ? t('gz.outPlaceholder') : t('gz.outPlaceholderDec');
    };

    const wb = workbench({
      id: 'gzip',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {},
          wbGroup(t('gz.dir'), dirSeg),
          wbGroup(t('gz.format'), formatSeg),
          codecField) },
        { id: 'file', label: t('wb.sec.file'), icon: 'file', body: h('div.stack', {}, drop, fileInput) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: () => ['gz.textHint', 'gz.outHint', 'gz.note'].map((k) => h('p', { text: t(k) })) },
      ],
      bar: stats,
      stage: wbPanes(
        wbPane(t('gz.text'), text, clearBtn),
        wbPane(t('gz.out'), outText, outRow, errorBox)),
    });
    for (const ev of ['dragenter', 'dragover']) wb.stage.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) wb.stage.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.remove('is-drop'); });
    wb.stage.addEventListener('drop', (e) => { if (e.target.closest?.('.wb-rail')) return; accept(e.dataTransfer?.files); });
    root.append(wb.el);

    syncFormat();
    layout();
    run();
  },
};
