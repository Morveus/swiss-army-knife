/* Lecture d'octets : vue hexadécimale, signatures, chaînes, interprétation.

   Tout ce fichier est pur et sans DOM : il prend des `Uint8Array` et rend des
   nombres, des chaînes et des tableaux. Le module d'outil s'occupe seul du
   fichier, du défilement et de l'affichage — ce qui rend testable la partie
   où se cachent réellement les erreurs (les décalages, les bornes, le petit
   boutiste).

   Le fichier ouvert est réputé hostile : c'est même le cas d'usage, on inspecte
   un binaire dont on se méfie. Trois conséquences tenues partout ici :

   - aucune récursion, aucune boucle non bornée : chaque fonction s'arrête sur
     un compte maximal explicite, jamais sur « la fin des données » seule ;
   - rien de ce qui vient des octets ne devient une clé d'objet. La table des
     signatures est figée et écrite à la main ; les résultats sont des
     tableaux, jamais des dictionnaires indexés par du contenu. `__proto__`
     dans un fichier n'y est qu'une suite d'octets comme une autre ;
   - les chaînes rendues sont bornées en longueur comme en nombre. Un fichier
     de 300 Mio d'espaces ne doit pas produire une chaîne de 300 Mio. */

/* --------------------------------------------------------------- bornes */

/** Un motif de recherche plus long que ça n'est plus un motif. */
export const MAX_PATTERN = 1024;
/** Nombre de chaînes rendues par une extraction. Au-delà, on tronque et on le
    dit : personne ne lit la 5001ᵉ. */
export const MAX_STRINGS = 5000;
/** Longueur d'une chaîne rendue. Ce qui dépasse est coupé, pas jeté. */
export const MAX_STRING_LEN = 4096;
/** Nombre d'occurrences rendues par une recherche. */
export const MAX_HITS = 10000;
/** Longueurs de ligne proposées par l'interface. */
export const COLUMNS = Object.freeze([8, 16, 24, 32]);
/** Encodages d'extraction de chaînes. */
export const STRING_ENCODINGS = Object.freeze(['ascii', 'utf-16le', 'utf-16be']);
/** Encodages acceptés pour une recherche par chaîne. */
export const SEARCH_ENCODINGS = Object.freeze(['utf-8', 'utf-16le', 'utf-16be', 'latin1']);

const HEX = Object.freeze(Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0')));

/** Deux chiffres hexadécimaux pour un octet. Hors plage : `??`. */
export const byteHex = (b) => (Number.isInteger(b) && b >= 0 && b < 256 ? HEX[b] : '??');

/** Un décalage en hexadécimal, sur au moins `width` chiffres. */
export function formatOffset(n, width = 8) {
  const v = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  return v.toString(16).toUpperCase().padStart(Math.max(1, width | 0), '0');
}

/** Largeur de colonne suffisante pour le plus grand décalage d'un fichier. */
export const offsetWidth = (size) => Math.max(8, Math.max(0, Math.floor(size || 0)).toString(16).length);

/* -------------------------------------------------------- les décalages */

/**
 * Lit un décalage saisi à la main.
 *
 * Par défaut c'est de l'hexadécimal — on est dans un éditeur hexadécimal, et
 * `1F` y veut dire 31, pas mille cinq cent. Les deux bases restent écrivables
 * sans ambiguïté : `0x1F`, `$1F` ou `1Fh` d'un côté, `#31` ou `31d` de l'autre.
 * Les espaces, `_` et `,` sont ignorés, parce qu'un décalage se recopie souvent
 * depuis un vidage qui en met.
 *
 * @param {string} input
 * @param {{max?: number}} [opts] borne haute incluse (la taille du fichier)
 * @returns {number|null} `null` si ce n'est pas lisible ou si c'est hors bornes
 */
export function parseOffset(input, opts = {}) {
  if (typeof input !== 'string' || input.length > 64) return null;
  let text = input.trim().replace(/[\s_,]/g, '');
  if (text === '') return null;

  let base = 16;
  if (/^(0x|\$)/i.test(text)) text = text.replace(/^(0x|\$)/i, '');
  else if (text.startsWith('#')) { base = 10; text = text.slice(1); }
  else if (/^\d+d$/i.test(text)) { base = 10; text = text.slice(0, -1); }
  else if (/^[0-9a-f]+h$/i.test(text)) text = text.slice(0, -1);

  if (text === '' || text.length > 16) return null;
  if (base === 16 ? !/^[0-9a-f]+$/i.test(text) : !/^\d+$/.test(text)) return null;

  const value = parseInt(text, base);
  if (!Number.isSafeInteger(value) || value < 0) return null;
  const max = Number.isFinite(opts.max) ? opts.max : Number.MAX_SAFE_INTEGER;
  return value > max ? null : value;
}

/* ------------------------------------------------------------ les motifs */

/**
 * Lit un motif hexadécimal saisi à la main. Accepte ce que produisent les
 * outils voisins : `de ad be ef`, `deadbeef`, `\xde\xad`, `0xDE,0xAD`,
 * `DE-AD`, `DE:AD`.
 * @returns {Uint8Array|null} `null` si illisible, vide ou trop long
 */
export function parseHexPattern(text) {
  if (typeof text !== 'string' || text.length > MAX_PATTERN * 8) return null;
  const clean = text.replace(/0x|\\x|[\s,:;.\-_]/gi, '');
  if (clean === '' || clean.length % 2 !== 0) return null;
  if (!/^[0-9a-f]+$/i.test(clean)) return null;
  const n = clean.length / 2;
  if (n > MAX_PATTERN) return null;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * Les octets d'une chaîne recherchée, dans l'encodage demandé.
 * @param {string} text
 * @param {'utf-8'|'utf-16le'|'utf-16be'|'latin1'} encoding
 * @returns {Uint8Array|null}
 */
export function textToBytes(text, encoding = 'utf-8') {
  if (typeof text !== 'string' || text === '' || text.length > MAX_PATTERN) return null;
  let out;
  if (encoding === 'utf-8') {
    out = new TextEncoder().encode(text);
  } else if (encoding === 'latin1') {
    out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c > 0xff) return null;                 // pas représentable : autant le dire
      out[i] = c;
    }
  } else if (encoding === 'utf-16le' || encoding === 'utf-16be') {
    const le = encoding === 'utf-16le';
    out = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      out[i * 2 + (le ? 0 : 1)] = c & 0xff;
      out[i * 2 + (le ? 1 : 0)] = (c >> 8) & 0xff;
    }
  } else {
    return null;
  }
  return out.length === 0 || out.length > MAX_PATTERN ? null : out;
}

/**
 * Toutes les positions de `needle` dans `hay`, à partir de `from`.
 * Recherche naïve, mais bornée des deux côtés : au plus `limit` occurrences,
 * et une seule passe linéaire. Aucune expression régulière n'est construite
 * depuis l'entrée — donc aucun retour arrière catastrophique possible.
 * @returns {number[]} positions relatives au début de `hay`
 */
export function findInChunk(hay, needle, from = 0, limit = MAX_HITS) {
  const out = [];
  if (!(hay instanceof Uint8Array) || !(needle instanceof Uint8Array)) return out;
  const n = needle.length;
  if (n === 0 || n > hay.length) return out;
  const first = needle[0];
  const last = hay.length - n;
  const cap = Math.max(0, Math.min(limit | 0, MAX_HITS));
  if (cap === 0) return out;
  for (let i = Math.max(0, from | 0); i <= last; i++) {
    if (hay[i] !== first) continue;
    let k = 1;
    while (k < n && hay[i + k] === needle[k]) k++;
    if (k === n) {
      out.push(i);
      if (out.length >= cap) break;
    }
  }
  return out;
}

/* ------------------------------------------------------- les signatures */

/** Un nombre magique écrit en hexadécimal, en octets. */
const sig = (hex) => Uint8Array.from(hex.match(/../g).map((b) => parseInt(b, 16)));
/** Une suite d'octets ASCII, pour les signatures qui sont du texte. */
const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

/**
 * La table des signatures. Figée, écrite à la main, jamais construite depuis
 * une entrée. `at` est le décalage où la signature se trouve — ce n'est pas
 * toujours zéro (`ftyp` à 4 pour MP4, `ustar` à 257 pour tar), et c'est
 * précisément ce que le cahier des charges demande d'afficher.
 *
 * `also` porte les vérifications secondaires : `RIFF` seul ne dit pas si c'est
 * un WAV, un AVI ou un WebP ; le mot de quatre octets à 8, si.
 */
export const SIGNATURES = Object.freeze([
  { name: 'PNG', ext: 'png', mime: 'image/png', at: 0, bytes: sig('89504e470d0a1a0a') },
  { name: 'JPEG', ext: 'jpg', mime: 'image/jpeg', at: 0, bytes: sig('ffd8ff') },
  { name: 'GIF', ext: 'gif', mime: 'image/gif', at: 0, bytes: ascii('GIF8') },
  { name: 'BMP', ext: 'bmp', mime: 'image/bmp', at: 0, bytes: ascii('BM') },
  { name: 'WebP', ext: 'webp', mime: 'image/webp', at: 0, bytes: ascii('RIFF'), also: [{ at: 8, bytes: ascii('WEBP') }] },
  { name: 'WAV', ext: 'wav', mime: 'audio/wav', at: 0, bytes: ascii('RIFF'), also: [{ at: 8, bytes: ascii('WAVE') }] },
  { name: 'AVI', ext: 'avi', mime: 'video/x-msvideo', at: 0, bytes: ascii('RIFF'), also: [{ at: 8, bytes: ascii('AVI ') }] },
  { name: 'TIFF', ext: 'tiff', mime: 'image/tiff', at: 0, bytes: sig('49492a00') },
  { name: 'TIFF', ext: 'tiff', mime: 'image/tiff', at: 0, bytes: sig('4d4d002a') },
  { name: 'ICO', ext: 'ico', mime: 'image/x-icon', at: 0, bytes: sig('00000100') },
  { name: 'AVIF', ext: 'avif', mime: 'image/avif', at: 4, bytes: ascii('ftypavif') },
  { name: 'HEIC', ext: 'heic', mime: 'image/heic', at: 4, bytes: ascii('ftypheic') },
  { name: 'MP4', ext: 'mp4', mime: 'video/mp4', at: 4, bytes: ascii('ftyp') },
  { name: 'Matroska / WebM', ext: 'mkv', mime: 'video/x-matroska', at: 0, bytes: sig('1a45dfa3') },
  { name: 'Ogg', ext: 'ogg', mime: 'application/ogg', at: 0, bytes: ascii('OggS') },
  { name: 'FLAC', ext: 'flac', mime: 'audio/flac', at: 0, bytes: ascii('fLaC') },
  { name: 'MP3 (ID3)', ext: 'mp3', mime: 'audio/mpeg', at: 0, bytes: ascii('ID3') },
  { name: 'PDF', ext: 'pdf', mime: 'application/pdf', at: 0, bytes: ascii('%PDF-') },
  { name: 'PostScript', ext: 'ps', mime: 'application/postscript', at: 0, bytes: ascii('%!PS') },
  { name: 'RTF', ext: 'rtf', mime: 'application/rtf', at: 0, bytes: ascii('{\\rtf') },
  { name: 'ZIP', ext: 'zip', mime: 'application/zip', at: 0, bytes: sig('504b0304') },
  { name: 'ZIP (vide)', ext: 'zip', mime: 'application/zip', at: 0, bytes: sig('504b0506') },
  { name: 'gzip', ext: 'gz', mime: 'application/gzip', at: 0, bytes: sig('1f8b') },
  { name: 'bzip2', ext: 'bz2', mime: 'application/x-bzip2', at: 0, bytes: ascii('BZh') },
  { name: 'xz', ext: 'xz', mime: 'application/x-xz', at: 0, bytes: sig('fd377a585a00') },
  { name: 'Zstandard', ext: 'zst', mime: 'application/zstd', at: 0, bytes: sig('28b52ffd') },
  { name: '7-Zip', ext: '7z', mime: 'application/x-7z-compressed', at: 0, bytes: sig('377abcaf271c') },
  { name: 'RAR', ext: 'rar', mime: 'application/vnd.rar', at: 0, bytes: sig('526172211a07') },
  { name: 'tar', ext: 'tar', mime: 'application/x-tar', at: 257, bytes: ascii('ustar') },
  { name: 'archive ar / deb', ext: 'a', mime: 'application/x-archive', at: 0, bytes: ascii('!<arch>') },
  { name: 'cpio', ext: 'cpio', mime: 'application/x-cpio', at: 0, bytes: ascii('070701') },
  { name: 'ELF', ext: '', mime: 'application/x-elf', at: 0, bytes: sig('7f454c46') },
  { name: 'PE / MZ', ext: 'exe', mime: 'application/vnd.microsoft.portable-executable', at: 0, bytes: ascii('MZ') },
  { name: 'Mach-O 64', ext: '', mime: 'application/x-mach-binary', at: 0, bytes: sig('cffaedfe') },
  { name: 'Mach-O 32', ext: '', mime: 'application/x-mach-binary', at: 0, bytes: sig('cefaedfe') },
  { name: 'Mach-O universel', ext: '', mime: 'application/x-mach-binary', at: 0, bytes: sig('cafebabf') },
  { name: 'classe Java', ext: 'class', mime: 'application/java-vm', at: 0, bytes: sig('cafebabe') },
  { name: 'WebAssembly', ext: 'wasm', mime: 'application/wasm', at: 0, bytes: sig('0061736d') },
  { name: 'SQLite 3', ext: 'sqlite', mime: 'application/vnd.sqlite3', at: 0, bytes: ascii('SQLite format 3\0') },
  { name: 'Git pack', ext: 'pack', mime: 'application/octet-stream', at: 0, bytes: ascii('PACK') },
  { name: 'OLE2 (doc, xls, msi)', ext: 'doc', mime: 'application/x-ole-storage', at: 0, bytes: sig('d0cf11e0a1b11ae1') },
  { name: 'shebang', ext: 'sh', mime: 'text/x-shellscript', at: 0, bytes: ascii('#!') },
  { name: 'bloc PEM', ext: 'pem', mime: 'application/x-pem-file', at: 0, bytes: ascii('-----BEGIN') },
  { name: 'BOM UTF-8', ext: 'txt', mime: 'text/plain', at: 0, bytes: sig('efbbbf') },
  { name: 'BOM UTF-16 LE', ext: 'txt', mime: 'text/plain', at: 0, bytes: sig('fffe') },
  { name: 'BOM UTF-16 BE', ext: 'txt', mime: 'text/plain', at: 0, bytes: sig('feff') },
]);

const startsAt = (head, at, needle) => {
  if (at + needle.length > head.length) return false;
  for (let i = 0; i < needle.length; i++) if (head[at + i] !== needle[i]) return false;
  return true;
};

/**
 * Les signatures reconnues dans l'entête d'un fichier, la plus spécifique
 * d'abord : une signature plus longue en dit plus qu'un `MZ` de deux octets.
 * @param {Uint8Array} head les premiers octets du fichier (au moins 512)
 * @returns {Array<{name: string, ext: string, mime: string, offset: number, length: number}>}
 */
export function detectSignatures(head) {
  if (!(head instanceof Uint8Array)) return [];
  const out = [];
  for (const s of SIGNATURES) {
    if (!startsAt(head, s.at, s.bytes)) continue;
    if (s.also && !s.also.every((x) => startsAt(head, x.at, x.bytes))) continue;
    out.push({ name: s.name, ext: s.ext, mime: s.mime, offset: s.at, length: s.bytes.length });
  }
  out.sort((a, b) => (b.length - a.length) || (a.offset - b.offset));
  return out;
}

/* ---------------------------------------------------------- les chaînes */

/** Imprimable au sens de `strings` : l'ASCII visible, plus la tabulation. */
const printable = (b) => (b >= 0x20 && b <= 0x7e) || b === 0x09;

/**
 * Un extracteur de chaînes qui survit au découpage en morceaux : une chaîne à
 * cheval sur deux tranches d'un fichier n'est pas coupée en deux.
 *
 * Trois pistes tenues en parallèle — ASCII, UTF-16 petit boutiste, UTF-16 gros
 * boutiste — parce qu'un binaire Windows porte les trois et qu'une deuxième
 * passe coûterait une deuxième lecture du fichier.
 *
 * Les morceaux doivent arriver dans l'ordre et de taille paire, sans quoi la
 * parité des pistes UTF-16 saute d'un morceau à l'autre.
 *
 * @param {{min?: number, encodings?: string[], max?: number}} [opts]
 */
export function createStringScanner(opts = {}) {
  const min = Math.max(1, Math.min(64, Math.floor(opts.min ?? 4)));
  const max = Math.max(1, Math.min(MAX_STRINGS, Math.floor(opts.max ?? MAX_STRINGS)));
  const asked = Array.isArray(opts.encodings) ? opts.encodings : STRING_ENCODINGS;
  const wanted = new Set(asked.filter((e) => STRING_ENCODINGS.includes(e)));

  const out = [];
  let truncated = false;
  let seen = 0;                                  // octets absorbés, pour le décalage absolu

  /* Une piste = une chaîne en cours de construction. `start` est son décalage
     absolu, `chars` ses caractères déjà vus. */
  const track = (encoding) => ({ encoding, start: -1, chars: [], over: false });
  const tracks = [
    wanted.has('ascii') ? track('ascii') : null,
    wanted.has('utf-16le') ? track('utf-16le') : null,
    wanted.has('utf-16be') ? track('utf-16be') : null,
  ].filter(Boolean);

  const flush = (tr) => {
    if (tr.start >= 0 && tr.chars.length >= min) {
      if (out.length >= max) truncated = true;
      else out.push({ offset: tr.start, encoding: tr.encoding, text: tr.chars.join(''), clipped: tr.over });
    }
    tr.start = -1; tr.chars.length = 0; tr.over = false;
  };

  const feed = (tr, offset, code) => {
    if (code === null) { flush(tr); return; }
    if (tr.start < 0) tr.start = offset;
    if (tr.chars.length < MAX_STRING_LEN) tr.chars.push(String.fromCharCode(code));
    else tr.over = true;
  };

  return {
    /**
     * @param {Uint8Array} bytes un morceau, de taille paire
     * @param {number} [baseOffset] son décalage dans le fichier
     */
    push(bytes, baseOffset = seen) {
      if (!(bytes instanceof Uint8Array) || bytes.length === 0) return this;
      for (const tr of tracks) {
        if (tr.encoding === 'ascii') {
          for (let i = 0; i < bytes.length; i++) {
            const b = bytes[i];
            feed(tr, baseOffset + i, printable(b) ? b : null);
          }
        } else {
          const lo = tr.encoding === 'utf-16le' ? 0 : 1;
          const hi = 1 - lo;
          for (let i = 0; i + 1 < bytes.length; i += 2) {
            const ok = bytes[i + hi] === 0 && printable(bytes[i + lo]);
            feed(tr, baseOffset + i, ok ? bytes[i + lo] : null);
          }
        }
      }
      seen = baseOffset + bytes.length;
      return this;
    },
    /** Ferme les pistes en cours et rend le résultat, trié par décalage. */
    end() {
      for (const tr of tracks) flush(tr);
      out.sort((a, b) => a.offset - b.offset || (a.encoding < b.encoding ? -1 : a.encoding > b.encoding ? 1 : 0));
      return { strings: out, truncated };
    },
    get truncated() { return truncated; },
    get count() { return out.length; },
  };
}

/**
 * L'extraction en un coup, pour un contenu déjà en mémoire et pour les tests.
 * @returns {{strings: Array<{offset: number, encoding: string, text: string}>, truncated: boolean}}
 */
export function extractStrings(bytes, opts = {}) {
  return createStringScanner(opts).push(bytes, opts.baseOffset ?? 0).end();
}

/* ----------------------------------------------------- l'interprétation */

/** Les lectures proposées, dans l'ordre d'affichage. */
export const READINGS = Object.freeze([
  { id: 'i8', size: 1 }, { id: 'u8', size: 1 },
  { id: 'i16', size: 2 }, { id: 'u16', size: 2 },
  { id: 'i32', size: 4 }, { id: 'u32', size: 4 },
  { id: 'i64', size: 8 }, { id: 'u64', size: 8 },
  { id: 'f32', size: 4 }, { id: 'f64', size: 8 },
]);

const readOne = (view, id, le) => {
  switch (id) {
    case 'i8': return String(view.getInt8(0));
    case 'u8': return String(view.getUint8(0));
    case 'i16': return String(view.getInt16(0, le));
    case 'u16': return String(view.getUint16(0, le));
    case 'i32': return String(view.getInt32(0, le));
    case 'u32': return String(view.getUint32(0, le));
    case 'i64': return String(view.getBigInt64(0, le));
    case 'u64': return String(view.getBigUint64(0, le));
    /* `String(NaN)` et `String(Infinity)` rendent exactement ce qu'on veut
       afficher pour un flottant dégénéré : le dire plutôt que le masquer. */
    case 'f32': return String(view.getFloat32(0, le));
    case 'f64': return String(view.getFloat64(0, le));
    default: return null;
  }
};

/**
 * Les octets à partir de `offset`, lus dans les types courants, dans les deux
 * boutismes. Une lecture qui déborde la fin des données est rendue
 * indisponible (`null`) plutôt qu'inventée.
 * @param {Uint8Array} bytes au moins les 8 octets à partir de `offset`
 * @param {number} [offset] décalage **dans `bytes`**, pas dans le fichier
 * @returns {Array<{id: string, size: number, little: string|null, big: string|null}>}
 */
export function interpret(bytes, offset = 0) {
  if (!(bytes instanceof Uint8Array)) return [];
  const at = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
  return READINGS.map(({ id, size }) => {
    if (at + size > bytes.length) return { id, size, little: null, big: null };
    const sub = new DataView(bytes.buffer, bytes.byteOffset + at, size);
    return { id, size, little: readOne(sub, id, true), big: readOne(sub, id, false) };
  });
}

/* ---------------------------------------------------------- l'affichage */

/**
 * Une ligne de vidage : le décalage, les octets en hexadécimal, la colonne
 * ASCII. Rendue en pièces détachées — le module d'outil en fait des nœuds de
 * texte, jamais du balisage.
 * @param {Uint8Array} bytes le contenu de la ligne (au plus `columns` octets)
 * @param {number} offset son décalage absolu
 * @returns {{offset: string, cells: string[], ascii: string}}
 */
export function dumpRow(bytes, offset, columns = 16, width = 8) {
  const cols = COLUMNS.includes(columns) ? columns : 16;
  const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(0);
  const cells = [];
  let ascii = '';
  for (let i = 0; i < cols; i++) {
    if (i >= src.length) { cells.push('  '); ascii += ' '; continue; }
    cells.push(byteHex(src[i]));
    /* La tabulation est imprimable pour `strings`, pas pour une colonne de
       largeur fixe : ici elle vaut un point comme tout le reste. */
    ascii += src[i] >= 0x20 && src[i] <= 0x7e ? String.fromCharCode(src[i]) : '.';
  }
  return { offset: formatOffset(offset, width), cells, ascii };
}

/** Le vidage d'un contenu en mémoire, en texte — ce que produirait
    `hexdump -C`. Sert à l'export et aux tests. */
export function dumpText(bytes, { columns = 16, baseOffset = 0, maxRows = 4096 } = {}) {
  const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(0);
  const cols = COLUMNS.includes(columns) ? columns : 16;
  const width = offsetWidth(baseOffset + src.length);
  const lines = [];
  const rows = Math.min(Math.ceil(src.length / cols), Math.max(1, maxRows | 0));
  for (let r = 0; r < rows; r++) {
    const row = dumpRow(src.subarray(r * cols, r * cols + cols), baseOffset + r * cols, cols, width);
    lines.push(`${row.offset}  ${row.cells.join(' ')}  |${row.ascii}|`);
  }
  return lines.join('\n');
}
