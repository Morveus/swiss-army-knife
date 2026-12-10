// Parcours navigateur de « Photo pour mail », sur une instance servie :
//
//   PM_URL=http://127.0.0.1:8097 node test/photo-mail.browser.mjs
//
// `PLAYWRIGHT_MODULE` et `CHROMIUM_PATH` peuvent désigner une installation
// existante, `PM_ARTIFACTS` le dossier des captures (/tmp/photo-mail-browser).
//
// La photo d'essai est fabriquée dans la page : un dégradé bruité de
// 4000 × 3000 encodé en JPEG à 95 % (plusieurs mégaoctets), auquel le parcours
// greffe un bloc EXIF portant une orientation « tourner de 90° », un nom
// d'appareil et une position GPS. Il vérifie ensuite, sur le fichier
// réellement téléchargé : moins de 1 000 000 octets, plus aucun bloc APP1
// (EXIF, XMP), APP2 (ICC), APP13 (IPTC) ni commentaire, aucune trace du nom
// d'appareil, la photo redressée (portrait), un nom neutre ; à l'écran, la
// mention « GPS retiré ». Puis la même chose avec une limite de 500 ko, et
// enfin la mise en page au téléphone, sans défilement horizontal.

import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = (process.env.PM_URL || 'http://127.0.0.1:8097').replace(/\/$/, '');
const out = process.env.PM_ARTIFACTS || '/tmp/photo-mail-browser';
mkdirSync(out, { recursive: true });

/* ------------------------- EXIF greffé à la main ------------------------- */
const be16 = (n) => [(n >> 8) & 0xff, n & 0xff];
const be32 = (n) => [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
const str = (s) => [...s].map((c) => c.charCodeAt(0));

function exifBlock() {
  const make = [...str('TestCam'), 0];                       // 8 octets
  const ifd0Size = 2 + 3 * 12 + 4;
  const gpsOffset = 8 + ifd0Size;
  const gpsSize = 2 + 4 * 12 + 4;
  const makeAt = gpsOffset + gpsSize;
  const latAt = makeAt + make.length;
  const lonAt = latAt + 24;
  const rational = (t) => t.flatMap(([n, d]) => [...be32(n), ...be32(d)]);
  const tiff = [
    ...str('MM'), ...be16(42), ...be32(8),
    ...be16(3),
    ...be16(0x010f), ...be16(2), ...be32(8), ...be32(makeAt),
    ...be16(0x0112), ...be16(3), ...be32(1), ...be16(6), 0, 0,
    ...be16(0x8825), ...be16(4), ...be32(1), ...be32(gpsOffset),
    ...be32(0),
    ...be16(4),
    ...be16(1), ...be16(2), ...be32(2), ...str('N'), 0, 0, 0,
    ...be16(2), ...be16(5), ...be32(3), ...be32(latAt),
    ...be16(3), ...be16(2), ...be32(2), ...str('E'), 0, 0, 0,
    ...be16(4), ...be16(5), ...be32(3), ...be32(lonAt),
    ...be32(0),
    ...make,
    ...rational([[48, 1], [51, 1], [2976, 100]]),
    ...rational([[2, 1], [17, 1], [4020, 100]]),
  ];
  const payload = [...str('Exif'), 0, 0, ...tiff];
  return Uint8Array.from([0xff, 0xe1, ...be16(payload.length + 2), ...payload]);
}

/** Greffe l'EXIF juste après SOI (et avant JFIF, comme un appareil). */
const withExif = (jpeg) => Buffer.concat([jpeg.subarray(0, 2), Buffer.from(exifBlock()), jpeg.subarray(2)]);

/** Segments d'en-tête d'un JPEG, jusqu'à SOS. */
function markers(b) {
  const list = [];
  let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff) {
    const m = b[i + 1];
    const len = (b[i + 2] << 8) | b[i + 3];
    list.push({ m, at: i, len });
    if (m === 0xda) break;
    i += 2 + len;
  }
  return list;
}

function frameSize(b) {
  const sof = markers(b).find((x) => x.m >= 0xc0 && x.m <= 0xc3);
  return { height: (b[sof.at + 5] << 8) | b[sof.at + 6], width: (b[sof.at + 7] << 8) | b[sof.at + 8] };
}

/* ------------------------------- parcours -------------------------------- */
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, args: ['--no-sandbox'] });
let failures = 0;
const check = async (label, fn) => {
  try { await fn(); console.log(`ok   ${label}`); } catch (e) { failures++; console.log(`FAIL ${label}\n     ${e.message}`); }
};

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${base}/#/photo-mail`);
  await page.waitForSelector('.wb-empty');

  // La photo d'essai : fabriquée par le canvas de la page, jamais une vraie photo.
  const b64 = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 4000; c.height = 3000;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 4000, 3000);
    grad.addColorStop(0, '#2a6'); grad.addColorStop(0.5, '#fc3'); grad.addColorStop(1, '#36c');
    g.fillStyle = grad; g.fillRect(0, 0, 4000, 3000);
    const img = g.getImageData(0, 0, 4000, 3000);
    let seed = 7;
    for (let i = 0; i < img.data.length; i += 4) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const n = (seed % 41) - 20;
      img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
    }
    g.putImageData(img, 0, 0);
    g.fillStyle = '#c00'; g.fillRect(0, 0, 600, 300);         // repère : coin haut gauche
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.95));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const source = withExif(Buffer.from(b64, 'base64'));
  writeFileSync(join(out, 'source.jpg'), source);
  console.log(`source : ${source.length} octets, 4000 × 3000, EXIF orientation 6 + GPS`);
  assert.ok(source.length > 1_000_000, 'la photo d’essai doit dépasser 1 Mo');

  const run = async (label, limitKb) => {
    if (limitKb) {
      await page.locator('.wb-tab', { hasText: /Options|Réglages/ }).first().click().catch(() => {});
      const input = page.locator('input[type="number"]').first();
      await input.fill(String(limitKb));
      await input.dispatchEvent('change');
    }
    await page.locator('input[type="file"]').setInputFiles({ name: 'IMG_20261210_101112.jpg', mimeType: 'image/jpeg', buffer: source });
    await page.waitForSelector('section.card[data-photo="done"]', { timeout: 60_000 });
    const card = page.locator('section.card[data-photo="done"]').first();
    const text = await card.innerText();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      card.locator('button', { hasText: /Télécharger|Download/ }).click(),
    ]);
    const file = join(out, `${label}-${download.suggestedFilename()}`);
    await download.saveAs(file);
    const bytes = readFileSync(file);
    return { text, bytes, name: download.suggestedFilename(), card };
  };

  const first = await run('1mo');
  await page.screenshot({ path: join(out, 'bureau.png') });
  await check('sortie sous 1 000 000 octets', () => assert.ok(first.bytes.length <= 1_000_000, `${first.bytes.length}`));
  await check('sortie proche de la limite (la plus grande taille qui tient)', () => assert.ok(first.bytes.length >= 850_000, `${first.bytes.length}`));
  await check('JPEG valide', () => { assert.equal(first.bytes[0], 0xff); assert.equal(first.bytes[1], 0xd8); });
  await check('plus aucun bloc APP1/APP2/APP13 ni commentaire', () => {
    const bad = markers(first.bytes).filter((x) => [0xe1, 0xe2, 0xed, 0xfe].includes(x.m));
    assert.deepEqual(bad, []);
  });
  await check('aucune trace d’EXIF ni du nom d’appareil', () => {
    const s = first.bytes.toString('latin1');
    for (const needle of ['Exif', 'TestCam', 'http://ns.adobe.com']) assert.ok(!s.includes(needle), needle);
  });
  await check('photo redressée : portrait, orientation appliquée', () => {
    const d = frameSize(first.bytes);
    assert.ok(d.height > d.width, `${d.width} × ${d.height}`);
  });
  await check('nom neutre', () => assert.equal(first.name, 'photo.jpg'));
  await check('qualité 90 % gardée', () => assert.match(first.text, /90 %/));
  await check('GPS signalé avant, retiré après', () => {
    assert.match(first.text, /GPS/);
    assert.match(first.text, /GPS retiré|GPS removed/);
    assert.match(first.text, /Aucune métadonnée|No metadata/);
  });

  // Le repère rouge, en haut à gauche de la source couchée, doit finir en haut à droite.
  await check('le coin repère a tourné dans le bon sens', async () => {
    const corner = await page.evaluate(async (b64out) => {
      const bin = atob(b64out);
      const arr = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([arr], { type: 'image/jpeg' }));
      const c = document.createElement('canvas');
      c.width = bmp.width; c.height = bmp.height;
      const g = c.getContext('2d');
      g.drawImage(bmp, 0, 0);
      const px = (x, y) => [...g.getImageData(x, y, 1, 1).data.slice(0, 3)];
      return { topRight: px(bmp.width - 5, 5), topLeft: px(5, 5) };
    }, first.bytes.toString('base64'));
    assert.ok(corner.topRight[0] > 150 && corner.topRight[1] < 80, `haut droit ${corner.topRight}`);
    assert.ok(!(corner.topLeft[0] > 150 && corner.topLeft[1] < 80), `haut gauche ${corner.topLeft}`);
  });

  // Même page : changer la limite puis toucher Télécharger ne doit pas relancer
  // un calcul qui avalerait le clic (le champ envoie `change` en perdant le focus).
  await page.click('button:has-text("Vider"), button:has-text("Clear")');
  const second = await run('500ko', 500);
  await check('limite 500 ko respectée', () => assert.ok(second.bytes.length <= 500_000, `${second.bytes.length}`));
  await check('500 ko : toujours sans métadonnée', () => {
    const bad = markers(second.bytes).filter((x) => [0xe1, 0xe2, 0xed, 0xfe].includes(x.m));
    assert.deepEqual(bad, []);
  });

  await check('aucune erreur dans la console', () => assert.deepEqual(errors, []));

  // Au téléphone : rien ne déborde en largeur.
  const phone = await browser.newContext({ viewport: { width: 384, height: 860 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const p2 = await phone.newPage();
  await p2.goto(`${base}/#/photo-mail`);
  await p2.waitForSelector('.wb-empty');
  await p2.locator('input[type="file"]').setInputFiles({ name: 'x.jpg', mimeType: 'image/jpeg', buffer: source });
  await p2.waitForSelector('section.card[data-photo="done"]', { timeout: 60_000 });
  await p2.screenshot({ path: join(out, 'telephone.png') });
  await check('téléphone : pas de défilement horizontal', async () => {
    const over = await p2.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(over <= 0, `${over} px de trop`);
  });
  await phone.close();
  await context.close();
} finally {
  await browser.close();
}

console.log(failures ? `${failures} échec(s)` : 'parcours réussi');
process.exit(failures ? 1 : 0);
