/* Ce que partagent les outils de pages PDF (découper, fusionner, réorganiser) :
   lire un fichier déposé, charger les moteurs vendorisés, traduire leurs
   erreurs, rendre une vignette.

   Mêmes principes que « Signer un PDF » : pdf.js et pdf-lib sont servis depuis
   `/vendor/`, jamais depuis un CDN ; le worker de pdf.js passe par notre point
   d'entrée (`workers/pdfjs-worker.js`) pour respecter les Trusted Types ;
   aucun script du document n'est exécuté. Les fichiers ne quittent pas
   l'onglet et ne sont conservés nulle part. */

import { h, bytes as fmtBytes } from './ui.js';
import { t } from './i18n.js';
import { scriptURL } from './trusted.js';
import { LIMITS, PdfPagesError, checkPdf } from './lib/pdf-pages.js';

const PDFJS = '/vendor/pdfjs/';
const PDFLIB = '/vendor/pdf-lib/pdf-lib.js';

/** pdf-lib, chargée à la première écriture. */
export async function pdfLib() {
  try {
    return await import(PDFLIB);
  } catch {
    throw new PdfPagesError('engineMissing');
  }
}

/** Lit un fichier déposé et y jette un premier regard. Rien n'est conservé. */
export async function readPdf(file, maxBytes = LIMITS.fileBytes) {
  if (file.size > maxBytes) throw new PdfPagesError('tooLarge', { max: maxBytes });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const info = checkPdf(bytes, { maxBytes });
  return { name: file.name || '', bytes, info };
}

/**
 * Ouvre le document avec pdf-lib, pour le compter ou le recopier.
 * `updateMetadata: false` : lire n'est pas écrire, on ne touche pas aux
 * métadonnées d'origine.
 */
export async function loadDocument(lib, bytes) {
  return lib.PDFDocument.load(bytes, { updateMetadata: false });
}

/**
 * Ouvre le document avec pdf.js, pour en rendre des vignettes. Un worker par
 * document : pdf.js détruit avec le document le `PDFWorker` construit autour
 * du port, le réutiliser échouerait.
 * @returns {Promise<{ doc: any, close: () => void }>}
 */
export async function openPreview(bytes) {
  let pdfjs;
  try {
    pdfjs = await import(`${PDFJS}pdf.js`);
  } catch {
    throw new PdfPagesError('engineMissing');
  }
  const worker = new Worker(scriptURL('/js/workers/pdfjs-worker.js'), { type: 'module' });
  pdfjs.GlobalWorkerOptions.workerPort = worker;
  try {
    // Une copie : pdf.js transfère le tampon à son worker, et l'export a
    // besoin des octets d'origine intacts.
    const doc = await pdfjs.getDocument({
      data: bytes.slice(),
      cMapUrl: `${PDFJS}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${PDFJS}standard_fonts/`,
      wasmUrl: `${PDFJS}wasm/`,
      iccUrl: `${PDFJS}iccs/`,
      enableScripting: false,
      enableXfa: false,
      isEvalSupported: false,
    }).promise;
    return {
      doc,
      close() { doc.destroy?.(); worker.terminate(); },
    };
  } catch (err) {
    worker.terminate();
    throw err;
  }
}

/**
 * Rend une page dans un canevas, à la largeur CSS demandée et à la densité de
 * l'écran. `rotate` est la rotation ajoutée par l'utilisateur, en plus de
 * celle que la page déclare.
 */
export async function renderThumb(pdfPage, canvas, cssWidth, rotate = 0) {
  const dpr = Math.min(2, Math.max(1, globalThis.devicePixelRatio || 1));
  const rotation = (((pdfPage.rotate + rotate) % 360) + 360) % 360;
  const base = pdfPage.getViewport({ scale: 1, rotation });
  const v = pdfPage.getViewport({ scale: (cssWidth / base.width) * dpr, rotation });
  canvas.width = Math.max(1, Math.round(v.width));
  canvas.height = Math.max(1, Math.round(v.height));
  const task = pdfPage.render({ canvas, viewport: v });
  await task.promise;
}

/** Le message d'une erreur, quelle qu'en soit la source, dans la langue de l'interface. */
export function pdfError(err) {
  if (err instanceof PdfPagesError) {
    const key = `pdfp.err.${err.code}`;
    const p = err.params || {};
    const text = t(key, {
      max: fmtBytes(p.max ?? LIMITS.fileBytes),
      n: String(p.n ?? ''),
      token: String(p.token ?? ''),
      name: String(p.name ?? ''),
    });
    return text === key ? t('pdfp.err.unreadable') : text;
  }
  const message = String(err?.message || '');
  const prefix = err?.fileName ? `${err.fileName} : ` : '';
  if (err?.name === 'PasswordException' || /password|encrypted/i.test(message)) return prefix + t('pdfp.err.encrypted');
  return prefix + t('pdfp.err.unreadable');
}

/**
 * La zone de dépôt du milieu de l'établi, et son sélecteur de fichier caché.
 * @returns {{ el: HTMLElement, input: HTMLInputElement, pick: () => void }}
 */
export function dropZone({ icon, title, hint, multiple = false, onFiles }) {
  const input = h('input', {
    type: 'file', accept: 'application/pdf,.pdf', multiple, style: { display: 'none' },
    onchange: () => { const files = [...(input.files || [])]; input.value = ''; if (files.length) onFiles(files); },
  });
  const pick = () => input.click();
  const el = h('div.wb-empty', {
    role: 'button', tabindex: '0',
    onclick: pick,
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } },
  },
    h('span.wb-empty-icon', { icon }),
    h('strong', { text: title }),
    h('span.wb-empty-hint', { text: hint }));
  return { el, input, pick };
}

/**
 * Accepte des fichiers lâchés sur la zone de travail. `ignore()` permet à un
 * outil de laisser passer ses propres glisser-déposer internes (réordonner).
 */
export function acceptDrops(wb, onFiles, ignore = () => false) {
  const target = wb.stage;
  const isFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  for (const ev of ['dragenter', 'dragover']) {
    target.addEventListener(ev, (e) => {
      if (ignore() || !isFiles(e)) return;
      e.preventDefault();
      wb.el.classList.add('is-drop');
    });
  }
  target.addEventListener('dragleave', () => wb.el.classList.remove('is-drop'));
  target.addEventListener('drop', (e) => {
    wb.el.classList.remove('is-drop');
    if (ignore() || !isFiles(e)) return;
    e.preventDefault();
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) onFiles(files);
  });
}

/** Une puce de statut. */
export const chip = (text, kind = '') => h('span.chip', { class: kind, text });
