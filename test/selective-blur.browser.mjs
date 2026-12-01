// Optional real-browser checks of the selective blur, separate from the Node suite.
// Point SBLUR_URL to a running instance, preferably served with the nginx CSP.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const artifacts = process.env.SBLUR_ARTIFACTS || '/tmp/selective-blur-browser';
const url = `${process.env.SBLUR_URL || 'http://127.0.0.1:8097'}/#/selective-blur`;
await mkdir(artifacts, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, args: ['--no-sandbox'] });
const errors = [];
const watch = (page) => {
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
};

// A 1600 × 1000 test card: a fine checkerboard (what a blur erases) under four colours.
const makeCard = () => {
  const c = document.createElement('canvas'); c.width = 1600; c.height = 1000;
  const g = c.getContext('2d');
  const colours = ['#d03030', '#30a040', '#3050d0', '#e0c020'];
  for (let i = 0; i < 4; i++) { g.fillStyle = colours[i]; g.fillRect((i % 2) * 800, Math.floor(i / 2) * 500, 800, 500); }
  g.fillStyle = 'rgba(0,0,0,.6)';
  for (let y = 0; y < 1000; y += 4) for (let x = (y / 4) % 2 ? 4 : 0; x < 1600; x += 8) g.fillRect(x, y, 4, 4);
  return c;
};
const dbg = (page, expr) => page.evaluate(`(() => { const d = document.querySelector('.sb-app').sbDebug; return ${expr}; })()`);
const waitReady = (page) => page.waitForFunction(() => document.querySelector('.sb-app')?.sbDebug?.ready === true, null, { timeout: 20000 });
// Local contrast of the result around an image point: high on the checkerboard, low once blurred.
const contrast = (page, x, y) => page.evaluate(([x, y]) => {
  const c = document.querySelector('.sb-app').sbDebug.result();
  const d = c.getContext('2d').getImageData(x - 8, y - 8, 16, 16).data;
  let min = 255, max = 0;
  for (let i = 0; i < d.length; i += 4) { const l = (d[i] + d[i + 1] + d[i + 2]) / 3; min = Math.min(min, l); max = Math.max(max, l); }
  return max - min;
}, [x, y]);
const screenOf = async (page, ix, iy) => {
  const v = await dbg(page, 'd.view');
  const box = await page.locator('.sb-canvas').boundingBox();
  return [box.x + v.x + ix * v.zoom, box.y + v.y + iy * v.zoom];
};

try {
  /* ------------------------------ desktop ------------------------------ */
  const context = await browser.newContext({ locale: 'fr-FR', viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true });
  const page = await context.newPage(); watch(page);
  await page.goto(url);
  await page.waitForSelector('.sb-app');
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.ok(await page.locator('.sb-empty').isVisible(), 'la zone d’accueil invite à coller');

  // The workbench: toolbar on the left, picture on the right, both filling the height.
  const rail = await page.locator('.sb-rail').boundingBox();
  const stage = await page.locator('.sb-stage').boundingBox();
  assert.ok(rail.x + rail.width <= stage.x, 'barre à gauche de l’image');
  assert.ok(Math.abs(rail.y - stage.y) < 2, 'côte à côte, pas empilées');
  assert.ok(stage.width > 820, `l’image prend la largeur (${stage.width})`);
  assert.ok(stage.y + stage.height <= 900 && stage.height > 600, `et la hauteur (${stage.height})`);
  const railFits = (pg) => pg.evaluate(() => { const r = document.querySelector('.sb-rail'); return r.scrollHeight - r.clientHeight; });
  assert.ok(await railFits(page) <= 1, `la barre d’outils tient sans défiler (${await railFits(page)})`);
  const mainOverflow = await page.evaluate(() => { const m = document.querySelector('.main'); return m.scrollHeight - m.clientHeight; });

  // Ctrl+V with the focus nowhere in particular: the picture loads at once.
  await page.evaluate(async (src) => {
    const c = (0, eval)(`(${src})`)();
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Promise((r) => c.toBlob(r)) })]);
  }, makeCard.toString());
  await page.locator('.topbar').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Control+V');
  await page.waitForFunction(() => document.querySelector('.sb-app').sbDebug.source?.width === 1600, null, { timeout: 10000 });
  assert.deepEqual(await dbg(page, 'd.source'), { width: 1600, height: 1000 });
  await waitReady(page);

  // Centred in its room, fitted.
  const v0 = await dbg(page, 'd.view');
  const cbox = await page.locator('.sb-canvas').boundingBox();
  assert.ok(Math.abs(v0.x + 800 * v0.zoom - cbox.width / 2) < 1.5, 'centrée horizontalement');
  assert.ok(Math.abs(v0.y + 500 * v0.zoom - cbox.height / 2) < 1.5, 'centrée verticalement');
  assert.ok(Math.abs(1600 * v0.zoom - (cbox.width - 24)) < 1.5 || Math.abs(1000 * v0.zoom - (cbox.height - 24)) < 1.5, 'ajustée');

  // A stroke with the widest highlighter across the middle.
  await page.locator('.sb-sizes .sb-size').last().click();
  const [ax, ay] = await screenOf(page, 500, 500);
  const [bx, by] = await screenOf(page, 1100, 500);
  await page.mouse.move(ax, ay); await page.mouse.down(); await page.mouse.move(bx, by, { steps: 12 }); await page.mouse.up();
  assert.equal(await dbg(page, 'd.ops'), 1);
  await page.keyboard.press('Control+z'); assert.equal(await dbg(page, 'd.ops'), 0, 'Ctrl+Z');
  await page.keyboard.press('Control+y'); assert.equal(await dbg(page, 'd.ops'), 1, 'Ctrl+Y');
  await waitReady(page);

  // Inside the stroke the picture stays sharp, far from it it is blurred.
  const sharp = await contrast(page, 800, 500);
  const blurred = await contrast(page, 200, 150);
  assert.ok(sharp > 50, `net sous le surligneur (${sharp})`);
  assert.ok(blurred < 25, `flou ailleurs (${blurred})`);
  // Soft edge: across the top of the stroke, the mask fades over many pixels,
  // and the result goes from the original to the blur just as gradually.
  const edge = await page.evaluate(([top]) => {
    const d = document.querySelector('.sb-app').sbDebug;
    const a = d.soft().getContext('2d').getImageData(800, top - 40, 1, 80).data;
    const alpha = []; for (let i = 3; i < a.length; i += 4) alpha.push(a[i]);
    const r = d.result().getContext('2d').getImageData(790, top - 40, 1, 80).data;
    const o = d.sourceCanvas().getContext('2d').getImageData(790, top - 40, 1, 80).data;
    const diff = []; for (let i = 0; i < r.length; i += 4) diff.push(Math.abs(r[i] - o[i]) + Math.abs(r[i + 1] - o[i + 1]) + Math.abs(r[i + 2] - o[i + 2]));
    return { alpha, diff };
  }, [Math.round(500 - 128 / v0.zoom / 2)]);
  const ramp = edge.alpha.filter((x) => x > 8 && x < 247).length;
  assert.ok(ramp >= 16, `bord doux : ${ramp} px de transition (${edge.alpha.join(' ')})`);
  for (let i = 1; i < edge.alpha.length; i++) assert.ok(edge.alpha[i] >= edge.alpha[i - 1] - 1, 'rampe monotone');
  assert.ok(edge.alpha[0] < 10 && edge.alpha[79] > 245, 'du flou au net');
  const span = Math.max(...edge.diff.slice(0, 20)) ;
  assert.ok(span > 0 && edge.diff.slice(-10).every((v) => v <= 3), 'au cœur du trait, l’original intact');

  // The preview shows the result: the screen pixel is the result pixel.
  await page.keyboard.press('p');
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const match = await page.evaluate(() => {
    const app = document.querySelector('.sb-app'); const d = app.sbDebug; const v = d.view;
    const screen = app.querySelector('.sb-canvas'); const k = screen.width / screen.clientWidth;
    const out = [];
    for (const [ix, iy] of [[200, 150], [1400, 850], [300, 800], [1300, 200]]) {
      const s = screen.getContext('2d').getImageData(Math.round((v.x + ix * v.zoom) * k), Math.round((v.y + iy * v.zoom) * k), 1, 1).data;
      const r = d.result().getContext('2d').getImageData(ix, iy, 1, 1).data;
      out.push(Math.max(Math.abs(s[0] - r[0]), Math.abs(s[1] - r[1]), Math.abs(s[2] - r[2])));
    }
    return out;
  });
  assert.ok(Math.max(...match) <= 8, `aperçu = résultat (${match})`);
  await page.screenshot({ path: `${artifacts}/desktop-preview.png` });

  // The export is the result, pixel for pixel, at the size of the original.
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('.sb-export').click()]);
  assert.match(download.suggestedFilename(), /^image-blur\.png$/);
  const bytes = await readFile(await download.path());
  const same = await page.evaluate(async (b64) => {
    const bin = atob(b64); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const blob = new Blob([u8], { type: 'image/png' });
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    const a = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const r = document.querySelector('.sb-app').sbDebug.result();
    const b = r.getContext('2d').getImageData(0, 0, r.width, r.height).data;
    let diff = 0; for (let i = 0; i < a.length; i++) diff = Math.max(diff, Math.abs(a[i] - b[i]));
    return { w: bmp.width, h: bmp.height, diff };
  }, bytes.toString('base64'));
  assert.deepEqual(same, { w: 1600, h: 1000, diff: 0 }, 'export identique au résultat');

  // Eraser: what it removes from the mask gets blurred again.
  await page.keyboard.press('e');
  const [ex, ey] = await screenOf(page, 1050, 500);
  await page.mouse.move(ex, ey); await page.mouse.down(); await page.mouse.move(ex + 2, ey + 1, { steps: 2 }); await page.mouse.up();
  await waitReady(page);
  assert.ok(await contrast(page, 1050, 500) < 40, 'gommé : flou de nouveau');
  assert.ok(await contrast(page, 700, 500) > 50, 'le reste du trait est intact');

  // Clear the mask, then bring it back.
  await page.locator('.sb-btn[aria-label="Effacer le masque"]').click();
  await waitReady(page);
  assert.ok(await contrast(page, 700, 500) < 25, 'masque effacé : tout est flou');
  await page.keyboard.press('Control+z'); await waitReady(page);
  assert.ok(await contrast(page, 700, 500) > 50, 'Ctrl+Z rend le masque');

  // Wheel zoom keeps the point under the cursor.
  const [wx, wy] = await screenOf(page, 400, 300);
  await page.mouse.move(wx, wy); await page.mouse.wheel(0, -300);
  const vz = await dbg(page, 'd.view');
  assert.ok(vz.zoom > v0.zoom * 1.3, 'la molette zoome');
  const [wx2, wy2] = await screenOf(page, 400, 300);
  assert.ok(Math.abs(wx2 - wx) < 1 && Math.abs(wy2 - wy) < 1, 'autour du curseur');
  await page.keyboard.press('0');

  // A reload resumes the picture and its mask.
  const opsBefore = await dbg(page, 'd.ops');
  await page.waitForTimeout(900);
  await page.reload(); await page.waitForSelector('.sb-app');
  await page.waitForFunction(() => document.querySelector('.sb-app').sbDebug.source?.width === 1600, null, { timeout: 10000 });
  assert.equal(await dbg(page, 'd.ops'), opsBefore, 'les traits sont repris');
  await waitReady(page);
  assert.ok(await contrast(page, 700, 500) > 50, 'le masque repris protège toujours');
  assert.ok(mainOverflow <= 1, `rien ne déborde du conteneur (${mainOverflow})`);
  await context.close();

  /* ------------------------------ touch ------------------------------ */
  for (const [name, width, height] of [['phone', 390, 844], ['tablet', 820, 1180]]) {
    const ctx = await browser.newContext({ locale: 'fr-FR', viewport: { width, height }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    const p = await ctx.newPage(); watch(p);
    await p.goto(url); await p.waitForSelector('.sb-app');
    const png = await p.evaluate(async (src) => {
      const c = (0, eval)(`(${src})`)();
      const blob = await new Promise((r) => c.toBlob(r));
      return [...new Uint8Array(await blob.arrayBuffer())];
    }, makeCard.toString());
    await p.locator('.sb-app input[type="file"]').setInputFiles({ name: 'carte.png', mimeType: 'image/png', buffer: Buffer.from(png) });
    await p.waitForFunction(() => document.querySelector('.sb-app').sbDebug.source?.width === 1600);
    await waitReady(p);
    const r = await p.locator('.sb-rail').boundingBox();
    const st = await p.locator('.sb-stage').boundingBox();
    assert.ok(r.x + r.width <= st.x && Math.abs(r.y - st.y) < 2, `${name} : barre à gauche, image à droite`);
    assert.ok(st.x + st.width <= width, `${name} : rien ne dépasse en largeur`);
    assert.ok(st.y + st.height <= height + 1, `${name} : l’établi tient en hauteur (${st.y + st.height})`);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${name} : pas de défilement horizontal`);
    const over = await p.evaluate(() => { const r = document.querySelector('.sb-rail'); return r.scrollHeight - r.clientHeight; });
    assert.ok(over <= 1, `${name} : la barre d’outils tient sans défiler (${over})`);
    assert.ok(await p.locator('.sb-export').isVisible(), `${name} : l’export est à portée`);

    // Settings: on the phone they open over the picture from the rail.
    if (name === 'phone') {
      assert.ok(!(await p.locator('.sb-blurpanel').isVisible()), 'réglages repliés');
      await p.locator('.sb-size-current').tap();
      await p.locator('.sb-blurpanel').waitFor({ state: 'visible', timeout: 2000 });
      await p.locator('.sb-size-current').tap();
      await p.locator('.sb-blurpanel').waitFor({ state: 'hidden', timeout: 2000 });
      await p.locator('.sb-btn[aria-label="Réglages du flou"]').tap();
      await p.locator('.sb-blurpanel').waitFor({ state: 'visible', timeout: 2000 });
      await p.locator('.sb-pop-sizes .sb-size').first().tap();
      assert.deepEqual(await p.locator('.sb-pop-sizes .sb-size').evaluateAll((l) => l.map((b) => b.getAttribute('aria-pressed'))), ['true', 'false', 'false', 'false', 'false'], 'l’épaisseur se choisit dans le panneau');
      assert.deepEqual(await p.locator('.sb-sizes .sb-size').evaluateAll((l) => l.map((b) => b.getAttribute('aria-pressed'))), ['true', 'false', 'false', 'false', 'false'], 'et la barre suit');
      const panel = await p.locator('.sb-blurpanel').boundingBox();
      assert.ok(panel.x + panel.width <= width, 'le panneau tient dans l’écran');
      await p.screenshot({ path: `${artifacts}/${name}-settings.png` });
      await p.locator('.sb-btn[aria-label="Réglages du flou"]').tap();
      await p.locator('.sb-blurpanel').waitFor({ state: 'hidden', timeout: 2000 });
      await p.locator('.sb-btn[aria-label="Aperçu du flou (P)"]').tap();
      assert.equal(await p.locator('.sb-btn[aria-label="Aperçu du flou (P)"]').getAttribute('aria-pressed'), 'true', 'aperçu activé d’un appui');
    } else {
      await p.locator('.sb-switch').tap();
    }
    const cdp = await ctx.newCDPSession(p);
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id, radiusX: 4, radiusY: 4, force: 1 })) });
    const at = (ix, iy) => screenOf(p, ix, iy);

    // One finger paints.
    const [f1x, f1y] = await at(600, 400);
    await touch('touchStart', [[f1x, f1y]]);
    for (let i = 1; i <= 6; i++) await touch('touchMove', [[f1x + i * 10, f1y]]);
    await touch('touchEnd', []);
    assert.equal(await dbg(p, 'd.ops'), 1, `${name} : un doigt peint`);

    // Two fingers: the stroke begun by the first is dropped, and they pinch.
    const v1 = await dbg(p, 'd.view');
    const [cx, cy] = await at(800, 500);
    const mid = await p.evaluate(([x, y]) => { const b = document.querySelector('.sb-canvas').getBoundingClientRect(); return [x - b.left, y - b.top]; }, [cx, cy]);
    await touch('touchStart', [[cx - 40, cy]]);
    await touch('touchMove', [[cx - 44, cy]]);
    await touch('touchStart', [[cx - 44, cy], [cx + 40, cy]]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [[cx - 44 - i * 10, cy], [cx + 40 + i * 10, cy]]);
    const v2 = await dbg(p, 'd.view');
    assert.ok(v2.zoom > v1.zoom * 1.6, `${name} : le pincement zoome (${v1.zoom} → ${v2.zoom})`);
    const under = { x: (mid[0] - 2 - v2.x) / v2.zoom, y: (mid[1] - v2.y) / v2.zoom };
    const pinched = { x: (mid[0] - 2 - v1.x) / v1.zoom, y: (mid[1] - v1.y) / v1.zoom };
    assert.ok(Math.abs(under.x - pinched.x) < 3 && Math.abs(under.y - pinched.y) < 3, `${name} : le point pincé reste entre les doigts (${under.x}, ${under.y} ; ${pinched.x}, ${pinched.y})`);
    await touch('touchEnd', []);
    assert.equal(await dbg(p, 'd.ops'), 1, `${name} : aucun trait laissé par le pincement`);

    // Lift one finger of a pinch and move the other: it pans, it never paints.
    // (CDP cannot lift a single finger, so these are touch pointer events.)
    const v2b = await dbg(p, 'd.view');
    const v3 = await p.evaluate(() => {
      const c = document.querySelector('.sb-canvas'); const r = c.getBoundingClientRect();
      const fire = (type, id, x, y) => c.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', isPrimary: id === 11, clientX: r.left + x, clientY: r.top + y, bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1 }));
      fire('pointerdown', 11, 100, 200); fire('pointerdown', 12, 220, 200);
      fire('pointerup', 12, 220, 200);
      for (let i = 1; i <= 5; i++) fire('pointermove', 11, 100 + i * 12, 200 + i * 6);
      const v = { ...document.querySelector('.sb-app').sbDebug.view };
      fire('pointerup', 11, 160, 230);
      return v;
    });
    assert.ok(Math.abs(v3.x - v2b.x - 60) < 1 && Math.abs(v3.y - v2b.y - 30) < 1, `${name} : le doigt restant déplace`);
    assert.equal(await dbg(p, 'd.ops'), 1, `${name} : et ne peint pas`);

    // Two fingers moving together pan without zooming.
    const [px1, py1] = [cx - 30, cy - 30];
    await touch('touchStart', [[px1, py1]]);
    await touch('touchStart', [[px1, py1], [px1 + 60, py1]]);
    for (let i = 1; i <= 5; i++) await touch('touchMove', [[px1 - i * 8, py1 + i * 4], [px1 + 60 - i * 8, py1 + i * 4]]);
    await touch('touchEnd', []);
    const v4 = await dbg(p, 'd.view');
    assert.ok(Math.abs(v4.zoom - v3.zoom) / v3.zoom < 0.01, `${name} : deux doigts parallèles ne zooment pas`);
    assert.ok(Math.abs(v4.x - v3.x + 40) < 1.5 && Math.abs(v4.y - v3.y - 20) < 1.5, `${name} : ils déplacent`);
    assert.equal(await dbg(p, 'd.ops'), 1);

    // A one-finger paint after the gestures works again, at the zoomed scale.
    const [g1x, g1y] = await at(820, 520);
    await touch('touchStart', [[g1x, g1y]]);
    await touch('touchMove', [[g1x + 20, g1y]]);
    await touch('touchEnd', []);
    assert.equal(await dbg(p, 'd.ops'), 2, `${name} : on peint de nouveau`);

    await p.keyboard.press('0');
    await waitReady(p);
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await p.screenshot({ path: `${artifacts}/${name}.png` });
    await ctx.close();
  }

  assert.deepEqual(errors, [], 'aucune erreur dans la console');
  console.log('selective-blur: browser checks passed');
} finally {
  await browser.close();
}
