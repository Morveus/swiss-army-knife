/* Compression et décompression en flux, par `CompressionStream` et
   `DecompressionStream`.

   Ces deux classes sont natives depuis 2023 : il n'y a aucune raison
   d'embarquer une implémentation de DEFLATE, et le cahier des charges l'interdit
   d'ailleurs — « pas de primitive maison » vaut ici aussi. Le rôle de ce
   module est donc de border l'API, pas de la refaire :

   - le travail se fait morceau par morceau, jamais en matérialisant le
     résultat complet en mémoire avant de le rendre : la sortie est un `Blob`,
     que le navigateur est libre d'écrire sur disque ;
   - la décompression est **plafonnée**. Une archive gzip de quelques
     kilo-octets peut se déplier en plusieurs gigaoctets (« bombe de
     décompression ») : le lecteur compte ce qui sort, s'arrête net au-delà du
     plafond et rend une erreur `tooBig`, plutôt que de saturer l'onglet ;
   - toute erreur porte un `code` stable, le message suivant la langue.

   Le module reste pur : aucun accès au DOM, aucun `localStorage`. Il tourne
   tel quel sous Node, ce dont `test/compress.test.js` se sert. */

import { t } from '../i18n.js';

const fail = (code, params) => {
  const e = new Error(t(`cmp.err.${code}`, params));
  e.code = code;
  throw e;
};

/** Les trois enveloppes que la plateforme sait produire et lire. `deflate`
    est le DEFLATE emballé dans un en-tête zlib (RFC 1950) ; `deflate-raw` est
    le flux nu (RFC 1951), celui qu'on trouve dans un ZIP. */
export const FORMATS = Object.freeze(['gzip', 'deflate', 'deflate-raw']);

export const isFormat = (f) => typeof f === 'string' && FORMATS.includes(f);

/* La détection se fait sur la classe, pas sur une chaîne d'agent : un
   navigateur qui n'a pas l'API le dit en n'ayant pas la classe. */
export const hasCompression = () => typeof globalThis.CompressionStream === 'function';
export const hasDecompression = () => typeof globalThis.DecompressionStream === 'function';
export const isSupported = () => hasCompression() && hasDecompression();

/** Ce qu'on accepte d'avaler. Au-delà, c'est un travail de ligne de commande,
    pas d'onglet de navigateur. */
export const MAX_INPUT = 256 * 1024 * 1024;

/** Le plafond de décompression, la garde contre les bombes. 512 Mio : assez
    pour tout usage honnête, assez peu pour qu'un onglet y survive. */
export const MAX_OUTPUT = 512 * 1024 * 1024;

/** Taille des morceaux lus depuis un `Blob` d'entrée. */
export const CHUNK = 1024 * 1024;

/* ------------------------------------------------------- reconnaissance */

/**
 * Reconnaît l'enveloppe d'un contenu compressé à ses premiers octets.
 * Rien ici n'est une preuve — un flux `deflate-raw` peut commencer par
 * n'importe quoi — d'où le `null` franc quand rien ne colle.
 * @param {Uint8Array} bytes
 * @returns {'gzip'|'deflate'|null}
 */
export function sniffFormat(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 2) return null;
  /* gzip : 1f 8b, puis la méthode de compression, toujours 08 (RFC 1952). */
  if (bytes[0] === 0x1f && bytes[1] === 0x8b && (bytes.length < 3 || bytes[2] === 0x08)) return 'gzip';
  /* zlib : le quartet bas du premier octet vaut 8, et les deux premiers
     octets forment un multiple de 31 (RFC 1950, §2.2). */
  if ((bytes[0] & 0x0f) === 0x08 && ((bytes[0] << 8) | bytes[1]) % 31 === 0) return 'deflate';
  return null;
}

/* ------------------------------------------------------------- mesures */

/**
 * Les tailles avant et après, et ce qu'on en dit.
 * `ratio` est le rapport sorti/entré ; `saved` la fraction économisée, qui
 * devient **négative** quand la compression fait grossir — cas réel sur un
 * contenu déjà compressé ou très court, qu'il vaut mieux montrer que masquer.
 * @param {number} before
 * @param {number} after
 */
export function measure(before, after) {
  const b = Number.isFinite(before) && before >= 0 ? Math.floor(before) : 0;
  const a = Number.isFinite(after) && after >= 0 ? Math.floor(after) : 0;
  const ratio = b === 0 ? (a === 0 ? 1 : Infinity) : a / b;
  return {
    before: b,
    after: a,
    delta: a - b,
    ratio,
    saved: b === 0 ? 0 : 1 - a / b,
    grew: a > b,
  };
}

/* --------------------------------------------------------- les flux */

/** Un `ReadableStream` sur un `Blob`, en morceaux bornés. On ne se repose pas
    sur `blob.stream()` seul : la taille des morceaux qu'il rend n'est pas
    spécifiée, et on veut ici pouvoir rendre la main entre deux. */
function blobStream(blob, chunkSize) {
  let offset = 0;
  return new ReadableStream({
    async pull(controller) {
      if (offset >= blob.size) { controller.close(); return; }
      const end = Math.min(offset + chunkSize, blob.size);
      const part = new Uint8Array(await blob.slice(offset, end).arrayBuffer());
      offset = end;
      controller.enqueue(part);
    },
  });
}

/** Ce qui entre, ramené à un `Blob` : `Blob`, `File`, `Uint8Array`,
    `ArrayBuffer`. */
function toBlob(input) {
  if (input instanceof Blob) return input;
  if (input instanceof Uint8Array) return new Blob([input]);
  if (input instanceof ArrayBuffer) return new Blob([new Uint8Array(input)]);
  return fail('badInput');
}

/**
 * Le cœur commun : passer un `Blob` dans un `TransformStream` et compter ce
 * qui sort, sans jamais dépasser `maxOutput`.
 * @param {Blob} blob
 * @param {TransformStream} transform
 * @param {{maxOutput?: number, onProgress?: (read: number, written: number) => void,
 *          shouldStop?: () => boolean, chunkSize?: number}} opts
 * @returns {Promise<{blob: Blob, read: number, written: number}>}
 */
async function pump(blob, transform, opts = {}) {
  const maxOutput = Math.max(1, Math.min(MAX_OUTPUT, opts.maxOutput || MAX_OUTPUT));
  const chunkSize = Math.max(64 * 1024, Math.min(64 * 1024 * 1024, opts.chunkSize || CHUNK));
  const source = blobStream(blob, chunkSize);
  const reader = source.pipeThrough(transform).getReader();

  const parts = [];
  let written = 0;
  try {
    for (;;) {
      if (opts.shouldStop?.()) throw new DOMException('abandonné', 'AbortError');
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;
      written += value.length;
      if (written > maxOutput) {
        /* On coupe la source ici même : ce qui reste de la bombe n'est jamais
           lu, donc jamais alloué. */
        await reader.cancel().catch(() => {});
        fail('tooBig', { max: maxOutput });
      }
      parts.push(value);
      opts.onProgress?.(blob.size, written);
    }
  } catch (e) {
    await reader.cancel().catch(() => {});
    if (e?.code === 'tooBig' || e?.name === 'AbortError') throw e;
    /* Une entrée qui n'est pas du gzip, un CRC faux, un flux tronqué : la
       plateforme lève un `TypeError` peu bavard. On le traduit. */
    fail('corrupt');
  }
  /* Un `Blob` assemblé à partir des morceaux : le navigateur décide s'il le
     garde en mémoire ou l'écrit sur disque, ce n'est plus notre affaire. */
  return { blob: new Blob(parts), read: blob.size, written };
}

/**
 * Compresse une entrée. Le résultat est un `Blob`, plus les tailles.
 * @param {string} format un des {@link FORMATS}
 * @param {Blob|Uint8Array|ArrayBuffer} input
 * @param {object} [opts] voir {@link pump}
 * @returns {Promise<{blob: Blob, before: number, after: number}>}
 */
export async function compress(format, input, opts = {}) {
  if (!isFormat(format)) fail('badFormat');
  if (!hasCompression()) fail('noApi');
  const blob = toBlob(input);
  if (blob.size > MAX_INPUT) fail('inputTooBig', { max: MAX_INPUT });
  /* Compresser ne peut pas produire une bombe : le plafond de sortie n'a de
     sens qu'à la décompression. On laisse quand même une marge bornée. */
  const out = await pump(blob, new CompressionStream(format), { ...opts, maxOutput: MAX_OUTPUT });
  return { blob: out.blob, before: out.read, after: out.written };
}

/**
 * Décompresse une entrée, avec le plafond anti-bombe.
 * @param {string} format un des {@link FORMATS}
 * @param {Blob|Uint8Array|ArrayBuffer} input
 * @param {{maxOutput?: number}} [opts] voir {@link pump}
 * @returns {Promise<{blob: Blob, before: number, after: number}>}
 */
export async function decompress(format, input, opts = {}) {
  if (!isFormat(format)) fail('badFormat');
  if (!hasDecompression()) fail('noApi');
  const blob = toBlob(input);
  if (blob.size > MAX_INPUT) fail('inputTooBig', { max: MAX_INPUT });
  const out = await pump(blob, new DecompressionStream(format), opts);
  return { blob: out.blob, before: out.read, after: out.written };
}

/**
 * Décompresse sans qu'on lui dise quoi : l'enveloppe est reconnue aux
 * premiers octets, et les formats restants sont essayés dans l'ordre. Le
 * nombre d'essais est borné par {@link FORMATS}, il n'y a pas de récursion.
 * @param {Blob|Uint8Array|ArrayBuffer} input
 * @returns {Promise<{blob: Blob, before: number, after: number, format: string}>}
 */
export async function decompressAuto(input, opts = {}) {
  if (!hasDecompression()) fail('noApi');
  const blob = toBlob(input);
  if (blob.size > MAX_INPUT) fail('inputTooBig', { max: MAX_INPUT });
  const head = new Uint8Array(await blob.slice(0, 3).arrayBuffer());
  const guess = sniffFormat(head);
  const order = guess ? [guess, ...FORMATS.filter((f) => f !== guess)] : [...FORMATS];
  let last = null;
  for (const format of order) {
    try {
      const out = await decompress(format, blob, opts);
      return { ...out, format };
    } catch (e) {
      /* Un plafond dépassé ou un abandon ne sont pas des « mauvais format » :
         réessayer autrement ne ferait que refaire le même travail. */
      if (e?.code === 'tooBig' || e?.name === 'AbortError') throw e;
      last = e;
    }
  }
  throw last || new Error(t('cmp.err.corrupt'));
}

/**
 * Base64 d'un `Blob`, lu par morceaux — `btoa` sur un contenu entier
 * n'aurait pas passé l'échelle, et `String.fromCharCode(...)` sur un million
 * d'octets fait déborder la pile d'appels.
 *
 * Le découpage est aligné sur 3 octets, seule façon d'encoder morceau par
 * morceau sans introduire de remplissage `=` au milieu.
 * @param {Blob} blob
 * @param {number} [max] au-delà, on refuse plutôt que de rendre un pavé
 *   qu'aucun champ de texte ne tiendra
 * @returns {Promise<string>}
 */
export async function blobToBase64(blob, max = 32 * 1024 * 1024) {
  if (!(blob instanceof Blob)) fail('badInput');
  if (blob.size > max) fail('b64TooBig', { max });
  const STEP = 3 * 64 * 1024;                    // multiple de 3 : pas de '=' au milieu
  let bin = '';
  for (let off = 0; off < blob.size; off += STEP) {
    const part = new Uint8Array(await blob.slice(off, Math.min(off + STEP, blob.size)).arrayBuffer());
    let s = '';
    const SUB = 0x8000;                          // borne des arguments de `apply`
    for (let i = 0; i < part.length; i += SUB) s += String.fromCharCode(...part.subarray(i, i + SUB));
    bin += s;
  }
  return btoa(bin);
}

/** Extension de fichier d'un format, pour nommer le téléchargement. */
export const EXTENSIONS = Object.freeze({
  __proto__: null, gzip: 'gz', deflate: 'zz', 'deflate-raw': 'deflate',
});

/**
 * Nom du fichier produit : l'extension du format est ajoutée à la
 * compression, et retirée à la décompression quand elle y est.
 *
 * Le nom vient d'un fichier déposé, donc d'une entrée hostile : il est
 * dépouillé de tout ce qui pourrait le faire sortir d'un dossier ou
 * disparaître d'une liste, et borné. Il ne sert qu'à l'attribut `download`
 * d'un lien vers un `blob:`, jamais à composer un chemin.
 * @param {string} name
 * @param {string} format
 * @param {boolean} compressing
 */
export function outputName(name, format, compressing) {
  const ext = EXTENSIONS[isFormat(format) ? format : 'gzip'];
  const clean = String(name ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 200) || 'data';
  if (compressing) return `${clean}.${ext}`;
  for (const e of Object.values(EXTENSIONS)) {
    if (clean.toLowerCase().endsWith(`.${e}`)) return clean.slice(0, -(e.length + 1)) || 'data';
  }
  return `${clean}.out`;
}
