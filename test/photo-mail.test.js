/* Photo pour mail : la recherche de la plus grande taille sous la limite, le
   nom neutre, et la preuve, sur les octets produits, qu'aucun bloc EXIF ni
   GPS ne survit.

   Les pixels relèvent du navigateur ; la recherche reçoit donc un encodeur
   simulé dont le poids croît avec le nombre de pixels et la qualité, comme
   celui d'un vrai JPEG. Ce qui est vérifié : la photo tient sous la limite,
   elle est aussi grande que possible (à 1 % près), la qualité ne baisse
   qu'une fois la taille arrivée au plancher, et le nombre d'encodages reste
   borné. Les fichiers d'essai sont fabriqués octet par octet : aucune vraie
   photo dans le dépôt. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

import {
  DEFAULT_TARGET, DEFAULT_QUALITY, QUALITY_FLOOR, SIZE_FLOOR, MIN_LONG_SIDE, MAX_ENCODES,
  TARGET_MIN, TARGET_MAX, TARGET_PRESETS,
  clampTarget, clampQualityPoints, sizeForLongSide, fitUnderTarget, neutralName,
  decimalSize, metadataSummary, finalizeJpeg,
} from '../public/js/lib/photo-mail.js';
import { metadataSegments, readMetadata, scanSegments } from '../public/js/lib/image-meta.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

const TOOL_PATH = new URL('../public/js/tools/photo-mail.js', import.meta.url);
const SOURCE = readFileSync(TOOL_PATH, 'utf8');
const CANVAS = readFileSync(new URL('../public/js/image-canvas.js', import.meta.url), 'utf8');

/* --------------------------- encodeur simulé ------------------------------ */

/** Octets par pixel d'un JPEG photo selon la qualité : croissant, plus raide en haut. */
const bpp = (q) => 0.05 + 0.45 * ((q / 100) ** 4);   // ~0,35 o/px à 90 %, ~0,16 à 70 %

/** Un encodeur qui compte ses appels. `noise` déforme le poids de ±noise, de façon déterministe. */
function fakeEncoder({ noise = 0, header = 600 } = {}) {
  const calls = [];
  const encode = async (width, height, quality) => {
    calls.push({ width, height, quality });
    const wobble = noise ? 1 + noise * Math.sin(width * 12.9898 + height * 78.233) : 1;
    const size = Math.round(header + width * height * bpp(quality) * wobble);
    return { size, tag: `${width}x${height}@${quality}` };
  };
  return { encode, calls };
}

/** Le plus grand côté long qui tient, trouvé par force brute sur le même modèle. */
function bruteForce(width, height, target, quality) {
  let best = 0;
  for (let long = Math.max(width, height); long >= 1; long--) {
    const d = sizeForLongSide(width, height, long);
    if (600 + d.width * d.height * bpp(quality) <= target) { best = long; break; }
  }
  return best;
}

/* ------------------------------- bornes ----------------------------------- */

test('clampTarget et clampQualityPoints : bornes et valeurs illisibles', () => {
  assert.equal(DEFAULT_TARGET, 1000000, '1 Mo = 1 000 000 octets, par sécurité');
  assert.equal(DEFAULT_QUALITY, 90);
  assert.equal(clampTarget(undefined), DEFAULT_TARGET);
  assert.equal(clampTarget('abc'), DEFAULT_TARGET);
  assert.equal(clampTarget(-5), DEFAULT_TARGET);
  assert.equal(clampTarget(10), TARGET_MIN);
  assert.equal(clampTarget(1e12), TARGET_MAX);
  assert.equal(clampTarget(2_000_000.4), 2_000_000);
  assert.ok(TARGET_PRESETS.includes(DEFAULT_TARGET));
  assert.equal(clampQualityPoints(undefined), DEFAULT_QUALITY);
  assert.equal(clampQualityPoints(150), 100);
  assert.equal(clampQualityPoints(10), QUALITY_FLOOR, 'jamais sous le plancher de qualité');
});

test('sizeForLongSide garde le ratio, en paysage comme en portrait', () => {
  assert.deepEqual(sizeForLongSide(4000, 3000, 2000), { width: 2000, height: 1500 });
  assert.deepEqual(sizeForLongSide(3000, 4000, 2000), { width: 1500, height: 2000 });
  assert.deepEqual(sizeForLongSide(1000, 1, 10), { width: 10, height: 1 }, 'jamais 0 pixel');
  assert.deepEqual(sizeForLongSide(NaN, NaN, NaN), { width: 1, height: 1 });
});

/* --------------------------- la recherche --------------------------------- */

test('une photo déjà légère sort à sa taille, en un seul encodage', async () => {
  const { encode, calls } = fakeEncoder();
  const r = await fitUnderTarget({ width: 800, height: 600, encode });
  assert.equal(r.fits, true);
  assert.deepEqual([r.width, r.height, r.quality], [800, 600, 90]);
  assert.equal(calls.length, 1);
  assert.equal(r.result.tag, '800x600@90', 'le résultat rendu est celui déjà encodé, pas un second');
});

test('une photo de 12 Mpx tient sous 1 Mo, aussi grande que possible, à 90 %', async () => {
  for (const [w, h] of [[4032, 3024], [3024, 4032], [4000, 1800], [6000, 4000]]) {
    const { encode, calls } = fakeEncoder();
    const r = await fitUnderTarget({ width: w, height: h, encode });
    assert.equal(r.fits, true);
    assert.equal(r.quality, 90, 'la qualité ne bouge pas tant que la taille suffit');
    const size = 600 + r.width * r.height * bpp(90);
    assert.ok(size <= 1_000_000, `${size} octets pour ${w}×${h}`);
    const best = bruteForce(w, h, 1_000_000, 90);
    const long = Math.max(r.width, r.height);
    assert.ok(long <= best && long >= best * 0.99, `${long} px contre ${best} px au mieux`);
    assert.ok(Math.abs(r.width / r.height - w / h) < 0.01, 'le ratio est gardé');
    assert.ok(calls.length <= MAX_ENCODES, `${calls.length} encodages`);
    assert.ok(calls.every((c) => c.quality === 90));
  }
});

test('le résultat tient sous la limite même quand le poids réel est bruité', async () => {
  for (const noise of [0.03, 0.08]) {
    for (const target of [300_000, 1_000_000, 2_500_000]) {
      const { encode } = fakeEncoder({ noise });
      const r = await fitUnderTarget({ width: 5000, height: 3750, target, encode });
      assert.equal(r.fits, true);
      assert.ok(r.result.size <= target, `${r.result.size} > ${target} (bruit ${noise})`);
    }
  }
});

test('la qualité ne baisse qu\'au plancher de taille, et pas sous son propre plancher', async () => {
  // 1280 × 960 à 90 % pèsent ~425 ko avec ce modèle : 400 ko n'y tiennent pas.
  const { encode, calls } = fakeEncoder();
  const r = await fitUnderTarget({ width: 4000, height: 3000, target: 400_000, encode });
  assert.equal(r.fits, true);
  assert.ok(r.result.size <= 400_000);
  assert.ok(r.quality < 90 && r.quality >= QUALITY_FLOOR, `qualité ${r.quality}`);
  const lowered = calls.filter((c) => c.quality < 90);
  assert.ok(lowered.length > 0);
  const firstLow = calls.indexOf(lowered[0]);
  const before = calls.slice(0, firstLow);
  assert.ok(before.some((c) => Math.max(c.width, c.height) === SIZE_FLOOR),
    'la taille plancher a été essayée à 90 % avant de toucher à la qualité');
  assert.ok(calls.every((c) => c.quality >= QUALITY_FLOOR));
});

test('après une baisse de qualité, la taille regagne ce qu\'elle peut au-dessus du plancher', async () => {
  const { encode } = fakeEncoder();
  const r = await fitUnderTarget({ width: 4000, height: 3000, target: 400_000, encode });
  assert.equal(r.fits, true);
  assert.ok(r.quality < 90);
  assert.ok(Math.max(r.width, r.height) > SIZE_FLOOR, `${r.width} × ${r.height} à ${r.quality} %`);
  assert.ok(r.result.size <= 400_000);
});

test('une limite intenable rend la plus légère, signalée comme ne tenant pas', async () => {
  const { encode, calls } = fakeEncoder({ header: 80_000 });
  const r = await fitUnderTarget({ width: 4000, height: 3000, target: 60_000, encode });
  assert.equal(r.fits, false);
  assert.ok(r.result, 'jamais rien : le plus léger vu');
  assert.ok(Math.max(r.width, r.height) >= MIN_LONG_SIDE);
  assert.ok(calls.length <= MAX_ENCODES);
});

test('la recherche reste bornée et refuse un encodeur absent', async () => {
  await assert.rejects(fitUnderTarget({ width: 10, height: 10 }), TypeError);
  const { encode, calls } = fakeEncoder();
  await fitUnderTarget({ width: 20000, height: 15000, target: 50_000, maxEncodes: 5, encode });
  assert.ok(calls.length <= 5);
  // Un encodeur qui rend n'importe quoi ne fait pas boucler.
  const r = await fitUnderTarget({ width: 3000, height: 2000, encode: async () => ({ size: NaN }) });
  assert.equal(r.fits, false);
  assert.ok(r.encodes <= MAX_ENCODES);
});

test('aucune taille n\'est encodée deux fois', async () => {
  const { encode, calls } = fakeEncoder({ noise: 0.05 });
  await fitUnderTarget({ width: 4032, height: 3024, target: 450_000, encode });
  const keys = calls.map((c) => `${c.width}x${c.height}@${c.quality}`);
  assert.equal(new Set(keys).size, keys.length);
});

/* ------------------------------ le nom ------------------------------------ */

test('neutralName : jamais le nom d\'origine, numéroté pour un lot, assaini', () => {
  assert.equal(neutralName(''), 'photo.jpg');
  assert.equal(neutralName(undefined), 'photo.jpg');
  assert.equal(neutralName('photo'), 'photo.jpg');
  assert.equal(neutralName('Vacances été', 0, 1), 'Vacances-été.jpg');
  assert.equal(neutralName('photo', 0, 3), 'photo-1.jpg');
  assert.equal(neutralName('photo', 2, 3), 'photo-3.jpg');
  assert.equal(neutralName('../../etc/passwd'), 'etc-passwd.jpg', 'pas de chemin');
  assert.equal(neutralName('scan.jpeg'), 'scan.jpg', 'pas de double extension');
  assert.equal(neutralName('<script>'), 'script.jpg');
  assert.equal(neutralName('...'), 'photo.jpg');
  assert.ok(neutralName('x'.repeat(500)).length <= 64);
});

test('decimalSize compte comme un client mail : 1 Mo = 1 000 000 octets', () => {
  assert.deepEqual(decimalSize(999), { value: 999, unit: 'b' });
  assert.deepEqual(decimalSize(987_654), { value: 988, unit: 'kb' });
  assert.deepEqual(decimalSize(1_000_000), { value: 1, unit: 'mb' });
  assert.deepEqual(decimalSize(4_237_000), { value: 4.24, unit: 'mb' });
  assert.deepEqual(decimalSize(12_340_000), { value: 12.3, unit: 'mb' });
  assert.deepEqual(decimalSize(-1), { value: 0, unit: 'b' });
});

/* --------------------- plus de métadonnée en sortie ----------------------- */

const u8 = (...parts) => {
  const arrays = parts.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let i = 0;
  for (const a of arrays) { out.set(a, i); i += a.length; }
  return out;
};
const str = (s) => Uint8Array.from([...s].map((c) => c.charCodeAt(0) & 0xff));
const be16 = (n) => Uint8Array.from([(n >> 8) & 0xff, n & 0xff]);
const be32 = (n) => Uint8Array.from([(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
const seg = (marker, payload) => u8([0xff, marker], be16(payload.length + 2), payload);

/** Un TIFF gros-boutiste : Make, Orientation 6, et un sous-répertoire GPS (la tour Eiffel). */
function exifWithGps() {
  const make = u8(str('Camera'), [0, 0]);                    // 8 octets, hors entrée
  const gpsEntries = [
    [0x0001, 2, 2, u8(str('N'), [0, 0, 0])],
    [0x0002, 5, 3, null],
    [0x0003, 2, 2, u8(str('E'), [0, 0, 0])],
    [0x0004, 5, 3, null],
  ];
  const ifd0Count = 3;
  const ifd0Size = 2 + ifd0Count * 12 + 4;
  const gpsOffset = 8 + ifd0Size;
  const gpsSize = 2 + gpsEntries.length * 12 + 4;
  let heap = 8 + ifd0Size + gpsSize;
  const makeAt = heap; heap += make.length;
  const latAt = heap; heap += 24;
  const lonAt = heap; heap += 24;
  const rational = (triples) => u8(...triples.flatMap(([n, d]) => [be32(n), be32(d)]));
  const ifd0 = u8(be16(ifd0Count),
    be16(0x010f), be16(2), be32(7), be32(makeAt),
    be16(0x0112), be16(3), be32(1), be16(6), [0, 0],
    be16(0x8825), be16(4), be32(1), be32(gpsOffset),
    be32(0));
  const gps = u8(be16(gpsEntries.length),
    ...gpsEntries.map(([tag, type, count, inline], i) => u8(be16(tag), be16(type), be32(count),
      inline || be32(i === 1 ? latAt : lonAt))),
    be32(0));
  return u8(str('MM'), be16(42), be32(8), ifd0, gps, make,
    rational([[48, 1], [51, 1], [2976, 100]]), rational([[2, 1], [17, 1], [4020, 100]]));
}

/** Ce qu'un appareil met dans un JPEG : JFIF, EXIF avec GPS, XMP, ICC, commentaire. */
function cameraJpeg() {
  return u8([0xff, 0xd8],
    seg(0xe0, u8(str('JFIF'), [0, 1, 1, 0], be16(1), be16(1), [0, 0])),
    seg(0xe1, u8(str('Exif'), [0, 0], exifWithGps())),
    seg(0xe1, u8(str('http://ns.adobe.com/xap/1.0/'), [0], str('<x:xmpmeta><rdf:Description exif:GPSLatitude="48,51.49N"/></x:xmpmeta>'))),
    seg(0xe2, u8(str('ICC_PROFILE'), [0, 1, 1], new Uint8Array(32))),
    seg(0xfe, str('Taken somewhere')),
    seg(0xdb, new Uint8Array(65)),
    seg(0xda, Uint8Array.from([1, 1, 0, 0, 63, 0])),
    [0x12, 0x34, 0xff, 0xd9]);
}

test('metadataSummary voit l\'EXIF, le GPS, l\'orientation : la colonne « avant »', () => {
  const m = metadataSummary(cameraJpeg());
  assert.equal(m.known, true);
  assert.equal(m.gps, true);
  assert.match(m.gpsText, /^48\.858267, 2\.2945/);
  assert.equal(m.orientation, 6);
  assert.ok(m.entries >= 6, `${m.entries} entrées`);
  assert.ok(m.blocks >= 4, `${m.blocks} blocs`);
  const heic = metadataSummary(u8(new Uint8Array(4), str('ftypheic'), new Uint8Array(16)));
  assert.equal(heic.known, false, 'un HEIC est nettoyé par le réencodage, sans être listé');
});

test('finalizeJpeg : plus aucun bloc EXIF, GPS, XMP, ICC ni commentaire dans les octets produits', () => {
  const dirty = cameraJpeg();
  assert.ok(metadataSegments(dirty).length >= 4);
  const out = finalizeJpeg(dirty);
  assert.equal(out.jpeg, true);
  assert.equal(out.clean, true);
  assert.deepEqual(metadataSegments(out.bytes), []);
  const after = readMetadata(out.bytes);
  assert.equal(after.gps, null);
  assert.equal(after.exif.length, 0);
  assert.equal(after.xmp.length, 0);
  // Relu octet par octet : ni « Exif », ni l'en-tête XMP, ni ICC ne subsistent.
  const text = Buffer.from(out.bytes).toString('latin1');
  for (const needle of ['Exif\0\0', 'ns.adobe.com', 'ICC_PROFILE', 'Taken somewhere', 'Camera']) {
    assert.ok(!text.includes(needle), `${JSON.stringify(needle)} a survécu`);
  }
  // L'image elle-même reste un JPEG valide : JFIF, DQT, SOS et EOI sont là.
  const kinds = scanSegments(out.bytes).segments.map((s) => s.name);
  assert.ok(kinds.length >= 2);
  assert.equal(out.bytes[0], 0xff);
  assert.equal(out.bytes[out.bytes.length - 1], 0xd9);
});

test('finalizeJpeg signale un fichier qui n\'est pas un JPEG au lieu de l\'étiqueter', () => {
  const out = finalizeJpeg(u8(str('not a jpeg at all, really')));
  assert.equal(out.jpeg, false);
});

/* ------------------------------ l'outil ----------------------------------- */

test('l\'outil est inscrit dans la famille Média, en français et en anglais', () => {
  const tool = byId('photo-mail');
  assert.ok(tool);
  assert.equal(tool.category, 'media');
  assert.equal(tool.icon, 'mail');
  assert.equal(TOOLS.filter((x) => x.id === 'photo-mail').length, 1);
  for (const dict of [FR, EN]) {
    for (const k of ['name', 'desc', 'keywords']) assert.ok(dict[`tool.photo-mail.${k}`], k);
  }
  assert.match(FR['tool.photo-mail.keywords'], /gps/);
  assert.match(EN['tool.photo-mail.keywords'], /gps/);
});

test('chaque clé de texte de l\'outil existe dans les deux langues', () => {
  const keys = new Set([...SOURCE.matchAll(/\bt\('([a-z][\w.-]*)'/g)].map((m) => m[1]));
  for (const m of SOURCE.matchAll(/t\(`(pm\.unit)\.\$\{/g)) keys.add(m[1]);
  for (const unit of ['b', 'kb', 'mb']) keys.add(`pm.unit.${unit}`);
  keys.delete('pm.unit');
  assert.ok(keys.size > 30);
  for (const k of keys) {
    assert.ok(k in FR, `FR : ${k}`);
    assert.ok(k in EN, `EN : ${k}`);
  }
  const fr = Object.keys(FR).filter((k) => k.startsWith('pm.')).sort();
  const en = Object.keys(EN).filter((k) => k.startsWith('pm.')).sort();
  assert.deepEqual(fr, en);
});

test('l\'outil : module valide, rien sur le réseau, rien d\'injecté, URL libérées', () => {
  for (const url of [TOOL_PATH, new URL('../public/js/image-canvas.js', import.meta.url)]) {
    execFileSync(process.execPath, ['--input-type=module', '--check'], { input: readFileSync(url) });
  }
  assert.match(SOURCE, /export default \{/);
  assert.match(SOURCE, /id: 'photo-mail'/);
  for (const forbidden of ['fetch(', 'XMLHttpRequest', 'WebSocket', 'sendBeacon', 'innerHTML', 'eval(', 'new Function']) {
    assert.ok(!SOURCE.includes(forbidden), `${forbidden} n'a rien à faire ici`);
    assert.ok(!CANVAS.includes(forbidden), `${forbidden} n'a rien à faire dans image-canvas.js`);
  }
  assert.ok(SOURCE.includes('revokeObjectURL'));
  assert.ok(SOURCE.includes('sak:unmount'));
  assert.ok(SOURCE.includes('finalizeJpeg'), 'la sortie est relue avant d\'être proposée');
  assert.ok(SOURCE.includes('navigator.canShare'), 'le partage est proposé seulement si le navigateur sait partager un fichier');
  assert.ok(!/item\.file\.name|file\.name/.test(SOURCE), 'le nom d\'origine ne sert jamais');
});
