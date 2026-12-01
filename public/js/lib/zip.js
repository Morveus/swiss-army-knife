/* Une archive ZIP sans compression (méthode 0, « stored »).

   Sert à rendre en un seul téléchargement les fichiers d'une découpe : un
   navigateur bloque volontiers une rafale de téléchargements, une archive
   passe toujours. Pas de compression, et c'est voulu : un PDF est déjà
   comprimé, DEFLATE n'y gagnerait presque rien, et la méthode 0 se lit
   partout (Windows, macOS, `unzip`) sans aucune dépendance.

   Le format est celui de l'APPNOTE de PKWARE : pour chaque fichier un en-tête
   local suivi des octets, puis le répertoire central et son enregistrement de
   fin. Les noms sont écrits en UTF-8 et le drapeau 11 le déclare. Pas de
   ZIP64 : les bornes (moins de 65 535 entrées, moins de 4 Gio) sont vérifiées
   et refusées plutôt que d'écrire une archive fausse.

   Module pur : aucun accès au DOM, il tourne tel quel sous Node. */

let TABLE = null;

function crcTable() {
  if (TABLE) return TABLE;
  TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    TABLE[n] = c >>> 0;
  }
  return TABLE;
}

/** CRC-32 (polynôme 0xEDB88320, celui de ZIP, gzip et PNG). */
export function crc32(bytes) {
  const table = crcTable();
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Date et heure au format MS-DOS, en heure locale comme le veut l'usage. */
export function dosDateTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date(1980, 0, 1);
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

const MAX_U32 = 0xffffffff;

/**
 * Construit l'archive.
 * @param {{ name: string, bytes: Uint8Array }[]} entries
 * @param {{ date?: Date }} [o]
 * @returns {Uint8Array}
 */
export function zipStore(entries, { date = new Date() } = {}) {
  if (!Array.isArray(entries)) throw new TypeError('entries');
  if (entries.length > 0xffff) throw new RangeError('zip: too many entries');
  const enc = new TextEncoder();
  const { time, date: day } = dosDateTime(date);

  const prepared = entries.map(({ name, bytes }) => {
    if (!(bytes instanceof Uint8Array)) throw new TypeError('zip: bytes');
    const raw = enc.encode(String(name).replace(/\\/g, '/').replace(/^\/+/, ''));
    if (!raw.length || raw.length > 0xffff) throw new RangeError('zip: bad name');
    return { name: raw, bytes, crc: crc32(bytes) };
  });

  let localSize = 0;
  for (const p of prepared) localSize += 30 + p.name.length + p.bytes.length;
  let centralSize = 0;
  for (const p of prepared) centralSize += 46 + p.name.length;
  if (localSize > MAX_U32 || centralSize > MAX_U32) throw new RangeError('zip: too large');

  const out = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(out.buffer);
  let at = 0;
  const u16 = (v) => { view.setUint16(at, v, true); at += 2; };
  const u32 = (v) => { view.setUint32(at, v >>> 0, true); at += 4; };
  const put = (b) => { out.set(b, at); at += b.length; };

  const offsets = [];
  for (const p of prepared) {
    offsets.push(at);
    u32(0x04034b50);           // en-tête local
    u16(20);                   // version nécessaire : 2.0
    u16(0x0800);               // drapeau 11 : noms en UTF-8
    u16(0);                    // méthode 0 : stocké
    u16(time); u16(day);
    u32(p.crc);
    u32(p.bytes.length);       // taille comprimée
    u32(p.bytes.length);       // taille d'origine
    u16(p.name.length);
    u16(0);                    // pas de champ supplémentaire
    put(p.name);
    put(p.bytes);
  }

  const central = at;
  prepared.forEach((p, i) => {
    u32(0x02014b50);           // entrée du répertoire central
    u16(20); u16(20);          // version écrite, version nécessaire
    u16(0x0800); u16(0);
    u16(time); u16(day);
    u32(p.crc);
    u32(p.bytes.length); u32(p.bytes.length);
    u16(p.name.length);
    u16(0); u16(0);            // champ supplémentaire, commentaire
    u16(0); u16(0);            // disque, attributs internes
    u32(0);                    // attributs externes
    u32(offsets[i]);
    put(p.name);
  });

  u32(0x06054b50);             // fin du répertoire central
  u16(0); u16(0);
  u16(prepared.length); u16(prepared.length);
  u32(centralSize);            // taille du répertoire central
  u32(central);
  u16(0);
  return out;
}
