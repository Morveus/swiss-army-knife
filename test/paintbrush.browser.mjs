// Optional real-browser checks, separate from the dependency-free Node suite.
// Point PAINTBRUSH_URL to a running instance, preferably served with nginx CSP.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const artifacts = process.env.PAINTBRUSH_ARTIFACTS || '/tmp/paintbrush-browser';
const url = `${process.env.PAINTBRUSH_URL || 'http://127.0.0.1:8097'}/#/paintbrush`;
await mkdir(artifacts, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, args: ['--no-sandbox'] });
try {
const context = await browser.newContext({ locale: 'fr-FR', viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
const page = await context.newPage();
const errors = []; page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
const ready = () => page.waitForFunction(() => document.querySelector('.paint-app')?.getAttribute('aria-busy') === 'false');
await page.goto(url); await ready();
const tool = id => page.locator(`[data-tool="${id}"]`);
const choose = id => tool(id).click();
const pixel = (x, y) => page.locator('.paint-canvas').evaluate((c, p) => [...c.getContext('2d').getImageData(p[0], p[1], 1, 1).data], [x, y]);
const dimensions = () => page.locator('.paint-canvas').evaluate(c => [c.width, c.height]);
const coord = async (x, y) => { const r = await page.locator('.paint-canvas').boundingBox(); return [r.x + x, r.y + y]; };
const click = async (x, y, options) => page.mouse.click(...await coord(x, y), options);
const drag = async (x, y, a, b) => { await page.mouse.move(...await coord(x, y)); await page.mouse.down(); await page.mouse.move(...await coord(a, b), { steps: 8 }); await page.mouse.up(); };
const menu = async (top, cmd) => { await page.locator(`[data-menu="${top}"]`).click(); await page.locator(`.paint-menu [data-cmd="${cmd}"]`).click(); };
const item = async (top, cmd) => { await page.locator(`[data-menu="${top}"]`).click(); const el = page.locator(`.paint-menu [data-cmd="${cmd}"]`); const state = { disabled: await el.getAttribute('aria-disabled'), checked: await el.getAttribute('aria-checked'), keys: await el.locator('.paint-menu-keys').textContent() }; await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); return state; };
const dialog = page.locator('.paint-dialog');
const ok = () => dialog.locator('.paint-btn.primary').click();
const field = label => dialog.getByLabel(label, { exact: true });
const swatch = color => page.locator(`.paint-swatch[title="${color}"]`).first().click();
const idle = () => page.waitForFunction(() => document.querySelector('.paint-app').getAttribute('aria-busy') === 'false');
const white = [255, 255, 255, 255], black = [0, 0, 0, 255], red = [255, 0, 0, 255];

// The window: six menus, sixteen tools, the old row of buttons gone.
assert.equal(await page.locator('.paint-menu-top').count(), 6);
assert.deepEqual(await page.locator('.paint-menu-top').allTextContents(), ['Fichier', 'Édition', 'Affichage', 'Image', 'Couleurs', '?']);
assert.equal(await page.locator('.paint-tool').count(), 16);
assert.equal(await tool('pencil').getAttribute('aria-pressed'), 'true');
assert.equal(await page.locator('.paint-swatch').count(), 28);
assert.equal(await page.locator('.paint-app .btn, .paint-toolbar').count(), 0, 'plus de rangée de boutons');
assert.match(await page.locator('.paint-title-text').textContent(), /^Sans titre - Paintbrush$/);

// Image > Attributs replaces the old width and height fields.
await menu('image', 'attributes');
await field('Largeur :').fill('320'); await field('Hauteur :').fill('240'); await ok();
assert.deepEqual(await dimensions(), [320, 240]);
await menu('image', 'attributes'); await field('Largeur :').fill('9000'); await ok();
assert.match(await dialog.locator('.paint-dlg-error').textContent(), /8192/);
await page.keyboard.press('Escape'); assert.equal(await dialog.count(), 0);

// Undo and repeat from the Edit menu and the keyboard, greyed out when empty.
const before = await item('edit', 'redo');
assert.equal(before.disabled, 'true'); assert.equal(before.keys, 'Ctrl+Y');
assert.equal((await item('edit', 'copy')).disabled, 'true', 'Copier est grisé sans sélection');
await drag(20, 20, 90, 20); assert.deepEqual(await pixel(55, 20), black);
await menu('edit', 'undo'); assert.deepEqual(await pixel(55, 20), white);
await page.keyboard.press('Control+y'); assert.deepEqual(await pixel(55, 20), black);
assert.equal((await item('edit', 'undo')).disabled, 'false');

// Fill through the worker (CSP and Trusted Types), colours from the palette.
await swatch('#ff0000'); await choose('fill'); await click(200, 180); await idle();
assert.deepEqual(await pixel(200, 180), red); assert.deepEqual(await pixel(55, 20), black);
await page.keyboard.press('Control+z'); assert.deepEqual(await pixel(200, 180), white);

// Shapes with the option box: outline, thickness, fill styles.
await swatch('#000000'); await choose('rectangle');
assert.equal(await page.locator('.paint-opt').count(), 8, 'cinq épaisseurs et trois styles');
await drag(100, 50, 180, 120);
assert.deepEqual(await pixel(100, 80), black); assert.deepEqual(await pixel(130, 80), white);
// Select, move, Enter places it; one undo brings it back.
await choose('select'); await drag(95, 45, 185, 125);
assert.equal(await page.locator('.paint-pane-size').textContent(), '90 × 80');
assert.equal((await item('edit', 'copy')).disabled, 'false');
await drag(130, 80, 150, 100); await page.keyboard.press('Enter');
assert.deepEqual(await pixel(100, 80), white); assert.deepEqual(await pixel(120, 100), black);
await page.keyboard.press('Control+z'); assert.deepEqual(await pixel(100, 80), black);
// Curve with its two bends, polygon closed on its first point.
await choose('curve'); await drag(20, 150, 180, 150); await click(80, 120); await click(120, 200);
await page.keyboard.press('Control+z'); assert.deepEqual(await pixel(80, 150), white);
await choose('polygon'); await click(220, 30); await click(290, 30); await click(270, 90); await click(220, 30);
assert.deepEqual(await pixel(250, 30), black);
// Text with the Fonts toolbar, placed with Ctrl+Enter.
await choose('text'); assert.equal(await page.locator('.paint-textbar').isVisible(), true);
await drag(20, 180, 180, 230); await page.locator('.paint-text').fill('Bonjour XP'); await page.keyboard.press('Control+Enter');
assert.equal(await page.locator('.paint-text').count(), 0);
assert.ok(await page.locator('.paint-canvas').evaluate(c => { const d = c.getContext('2d').getImageData(20, 180, 160, 50).data; return d.some((v, i) => i % 4 === 0 && v < 200); }));
await choose('pencil'); assert.equal(await page.locator('.paint-textbar').isVisible(), false);

// Image menu: flip, rotate, invert, stretch, all undoable.
await menu('image', 'flipRotate'); await ok();
assert.deepEqual(await pixel(319 - 55, 20), black); assert.deepEqual(await pixel(55, 20), white);
await page.keyboard.press('Control+z'); assert.deepEqual(await pixel(55, 20), black);
await page.keyboard.press('Control+r'); await dialog.getByLabel('Faire pivoter de :').check(); await dialog.getByLabel('270°').check(); await ok();
assert.deepEqual(await dimensions(), [240, 320]); await page.keyboard.press('Control+z'); assert.deepEqual(await dimensions(), [320, 240]);
await page.keyboard.press('Control+i'); assert.deepEqual(await pixel(300, 230), black); assert.deepEqual(await pixel(55, 20), white);
await page.keyboard.press('Control+z'); assert.deepEqual(await pixel(55, 20), black);
await menu('image', 'stretchSkew'); await dialog.locator('input').first().fill('50'); await ok();
assert.deepEqual(await dimensions(), [160, 240]); await page.keyboard.press('Control+z');
await menu('image', 'stretchSkew'); await dialog.locator('input').nth(2).fill('120'); await ok();
assert.match(await dialog.locator('.paint-dlg-error').textContent(), /-89 et 89/); await page.keyboard.press('Escape');
assert.deepEqual(await dimensions(), [320, 240]);

// The blue handle grows the canvas; the new room takes the background colour.
const handle = await page.locator('.paint-handle[data-dir="se"]').boundingBox();
await page.mouse.move(handle.x + 3, handle.y + 3); await page.mouse.down(); await page.mouse.move(handle.x + 43, handle.y + 33, { steps: 5 });
assert.equal(await page.locator('.paint-pane-size').textContent(), '360 × 270'); await page.mouse.up();
assert.deepEqual(await dimensions(), [360, 270]); assert.deepEqual(await pixel(350, 260), white);
await page.keyboard.press('Control+z'); assert.deepEqual(await dimensions(), [320, 240]);

// Zoom submenu and grid, which needs 400 %.
await page.locator('[data-menu="view"]').click(); await page.locator('.paint-menu [data-cmd="zoom"]').click();
assert.equal(await page.locator('.paint-menu [data-cmd="grid"]').getAttribute('aria-disabled'), 'true');
await page.locator('.paint-menu [data-cmd="zoomLarge"]').click();
assert.equal(await page.locator('.paint-canvas').evaluate(c => c.getBoundingClientRect().width), 1280);
await page.keyboard.press('Control+g'); assert.equal(await page.locator('.paint-grid').isVisible(), true);
await page.keyboard.press('Control+g'); await page.keyboard.press('Control+Alt+PageUp');
assert.equal(await page.locator('.paint-canvas').evaluate(c => c.getBoundingClientRect().width), 320);

// Keyboard menus: Alt+letter, arrows, mnemonic, Escape.
await page.locator('.paint-canvas').focus(); await page.keyboard.press('Alt+i');
assert.equal(await page.locator('[data-menu="image"]').getAttribute('aria-expanded'), 'true');
await page.keyboard.press('ArrowRight'); assert.equal(await page.locator('[data-menu="colors"]').getAttribute('aria-expanded'), 'true');
await page.keyboard.press('Escape'); assert.equal(await page.locator('.paint-menu').count(), 0);
await page.keyboard.press('Escape');

// Saving: Save As picks a name and a format, Ctrl+S reuses them.
for (const [type, ext] of [['jpeg', 'jpg'], ['png', 'png']]) {
  await menu('file', 'saveAs'); await field('Nom du fichier :').fill('essai'); await field('Type :').selectOption(type);
  const pending = page.waitForEvent('download'); await ok(); const download = await pending;
  assert.equal(download.suggestedFilename(), `essai.${ext}`); await download.saveAs(`${artifacts}/export.${ext}`);
}
assert.match(await page.locator('.paint-title-text').textContent(), /^essai - Paintbrush$/);
const viaKey = page.waitForEvent('download'); await page.keyboard.press('Control+s'); assert.equal((await viaKey).suggestedFilename(), 'essai.png');

// Clipboard: Select all + Copy, then Paste from the menu, then a paste event.
await page.keyboard.press('Control+a'); await page.keyboard.press('Control+c');
await page.getByText('Sélection copiée dans le Presse-papiers.', { exact: true }).waitFor();
const copied = await page.evaluate(async () => { const a = await navigator.clipboard.read(); const b = await a[0].getType('image/png'); const i = await createImageBitmap(b); const r = [i.width, i.height]; i.close(); return r; });
assert.deepEqual(copied, [320, 240]);
await page.keyboard.press('Escape'); assert.deepEqual(await pixel(55, 20), black);
await page.evaluate(async () => { const c = document.createElement('canvas'); c.width = 40; c.height = 30; const g = c.getContext('2d'); g.fillStyle = '#00ff00'; g.fillRect(0, 0, 40, 30); await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Promise(r => c.toBlob(r)) })]); });
await menu('edit', 'paste'); await page.waitForFunction(() => document.querySelector('.paint-pane-size').textContent === '40 × 30');
assert.deepEqual(await pixel(15, 15), [0, 255, 0, 255]);
await page.keyboard.press('Escape'); assert.deepEqual(await pixel(15, 15), white);
await page.evaluate(async () => { const c = document.createElement('canvas'); c.width = 400; c.height = 280; c.getContext('2d').fillRect(0, 0, 400, 280); const blob = await new Promise(r => c.toBlob(r)); const dt = new DataTransfer(); dt.items.add(new File([blob], 'image.png', { type: 'image/png' })); document.querySelector('.paint-canvas').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); });
await page.waitForFunction(() => document.querySelector('.paint-canvas').width === 400);
await page.locator('.paint-canvas').focus(); await page.keyboard.press('Enter');
assert.deepEqual(await dimensions(), [400, 280]); await page.keyboard.press('Control+z'); assert.deepEqual(await dimensions(), [320, 240]);

// Colours: Edit colours dialog, then a palette cell redefined by double click.
await menu('colors', 'editColors'); await dialog.locator('.paint-cd-swatch[title="#ff8000"]').first().click(); await ok();
assert.equal(await page.locator('.paint-current-fg').evaluate(e => getComputedStyle(e).backgroundColor), 'rgb(255, 128, 0)');
await page.locator('.paint-swatch').first().dblclick(); await dialog.getByRole('button', { name: /Définir les couleurs personnalisées/ }).click();
await dialog.locator('.paint-cd-picker').evaluate(e => { e.value = '#123456'; e.dispatchEvent(new Event('input', { bubbles: true })); }); await ok();
assert.equal(await page.locator('.paint-swatch').first().getAttribute('title'), '#123456');

// Full screen from the title bar and back; View Bitmap shows the image alone.
await page.locator('.paint-title-max').click();
await page.waitForFunction(() => document.fullscreenElement?.classList.contains('paint-app') || document.querySelector('.paint-app.is-max'));
assert.equal((await item('view', 'fullscreen')).checked, 'true');
await page.screenshot({ path: `${artifacts}/fullscreen.png` });
await page.locator('.paint-title-max').click();
await page.waitForFunction(() => !document.fullscreenElement && !document.querySelector('.paint-app.is-max'));
await page.locator('.paint-canvas').focus(); await page.keyboard.press('Control+f');
assert.equal(await page.locator('.paint-viewbitmap').count(), 1);
await page.waitForTimeout(150); await page.keyboard.press('a'); await page.waitForFunction(() => !document.querySelector('.paint-viewbitmap'));
await page.keyboard.press('F1'); assert.match(await dialog.locator('.paint-dlg-title').textContent(), /Rubriques d’aide/);
await page.keyboard.press('Escape'); assert.equal(await dialog.count(), 0);

// Out of full screen, nothing spills out of the page.
const fits = await page.evaluate(() => { const m = document.querySelector('.main'); return m.scrollHeight <= m.clientHeight && document.documentElement.scrollWidth <= innerWidth; });
assert.ok(fits, 'la fenêtre tient dans son conteneur');
// A large screen: the window takes the whole width, with the same margin on all four sides.
const margins = async () => page.evaluate(() => {
  const a = document.querySelector('.paint-app').getBoundingClientRect(), m = document.querySelector('.main'), v = document.querySelector('.view'), mr = m.getBoundingClientRect();
  const top = a.top - v.getBoundingClientRect().top;
  return { left: Math.round(a.left - mr.left), right: Math.round(mr.left + m.clientWidth - a.right), top: Math.round(top), bottom: Math.round(mr.top + m.clientHeight - a.bottom), width: a.width, height: a.height, fits: m.scrollHeight <= m.clientHeight && document.documentElement.scrollWidth <= innerWidth };
});
const desktopSize = page.viewportSize();
await page.setViewportSize({ width: 3840, height: 2160 }); await page.waitForTimeout(300);
const large = await margins();
assert.ok(large.fits, 'en 4K, rien ne déborde');
assert.ok(large.width > large.height * 1.5, `en 4K, la fenêtre prend la largeur (${large.width}×${large.height})`);
assert.ok(Math.max(large.left, large.right, large.top, large.bottom) - Math.min(large.left, large.right, large.top, large.bottom) <= 1, `mêmes marges partout, au pixel d’arrondi près (${JSON.stringify(large)})`);
await page.screenshot({ path: `${artifacts}/large.png` });
await page.setViewportSize(desktopSize); await page.waitForTimeout(300);
await page.locator('[data-menu="image"]').click(); await page.locator('.paint-menu [data-cmd="flipRotate"]').hover();
await page.screenshot({ path: `${artifacts}/desktop.png` }); await page.keyboard.press('Escape');

// The drawing survives a remount and a reload (IndexedDB draft).
const kept = await pixel(55, 20); assert.deepEqual(kept, black);
await page.evaluate(() => { location.hash = '#/'; }); await page.waitForSelector('.home-prompt');
await page.evaluate(() => { location.hash = '#/paintbrush'; }); await ready(); assert.deepEqual(await pixel(55, 20), kept);
await page.waitForTimeout(1500); await page.reload(); await ready();
assert.deepEqual(await dimensions(), [320, 240]); assert.deepEqual(await pixel(55, 20), kept);
assert.equal((await item('edit', 'undo')).disabled, 'false', 'l’historique est revenu');

// Phone: the window fits the screen, menus stay inside, two fingers pinch.
await page.setViewportSize({ width: 412, height: 860 });
await page.waitForTimeout(200);
const phone = await page.evaluate(() => { const m = document.querySelector('.main'), a = document.querySelector('.paint-app').getBoundingClientRect(); return { width: document.documentElement.scrollWidth <= innerWidth, height: m.scrollHeight <= m.clientHeight, inside: a.right <= innerWidth && a.left >= 0 }; });
assert.deepEqual(phone, { width: true, height: true, inside: true });
await page.locator('[data-menu="view"]').click(); await page.locator('.paint-menu [data-cmd="zoom"]').click();
const panels = await page.locator('.paint-menu').evaluateAll(list => list.map(p => { const r = p.getBoundingClientRect(), a = document.querySelector('.paint-app').getBoundingClientRect(); return r.left >= a.left && r.right <= a.right && r.bottom <= a.bottom; }));
assert.deepEqual(panels, [true, true]);
await page.screenshot({ path: `${artifacts}/mobile-menu.png` }); await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
await page.locator('.paint-canvas').evaluate(c => {
  const r = c.getBoundingClientRect(), fire = (type, id, x, y) => c.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', isPrimary: id === 1, clientX: r.left + x, clientY: r.top + y, bubbles: true, cancelable: true, button: 0, buttons: 1 }));
  fire('pointerdown', 1, 60, 60); fire('pointerdown', 2, 100, 100); fire('pointermove', 2, 140, 140); fire('pointerup', 2, 140, 140); fire('pointerup', 1, 60, 60);
});
assert.ok(await page.locator('.paint-canvas').evaluate(c => c.getBoundingClientRect().width) > 320, 'deux doigts zooment');
assert.deepEqual(await pixel(60, 60), white, 'le premier doigt n’a rien dessiné');
await page.screenshot({ path: `${artifacts}/mobile.png` });
// A real touch screen: a tap opens a menu, a second tap switches to another, a finger draws.
const touch = await browser.newContext({ locale: 'fr-FR', viewport: { width: 412, height: 860 }, hasTouch: true, isMobile: true });
const finger = await touch.newPage(); finger.on('pageerror', e => errors.push(e.message));
await finger.goto(url); await finger.waitForFunction(() => document.querySelector('.paint-app')?.getAttribute('aria-busy') === 'false');
await finger.tap('[data-menu="file"]'); await finger.tap('[data-menu="image"]');
assert.equal(await finger.locator('[data-menu="image"]').getAttribute('aria-expanded'), 'true');
assert.equal(await finger.locator('.paint-menu').count(), 1);
await finger.tap('.paint-menu [data-cmd="attributes"]'); assert.equal(await finger.locator('.paint-dialog').count(), 1);
await finger.tap('.paint-dialog .paint-btn:not(.primary)'); assert.equal(await finger.locator('.paint-dialog').count(), 0);
const box = await finger.locator('.paint-canvas').boundingBox();
await finger.touchscreen.tap(box.x + 30, box.y + 40);
assert.deepEqual(await finger.locator('.paint-canvas').evaluate(c => [...c.getContext('2d').getImageData(30, 40, 1, 1).data]), black);
await finger.screenshot({ path: `${artifacts}/touch.png` });
await touch.close();
assert.deepEqual(errors, []);
console.log('PASS : menus XP, 16 outils et options, attributs, historique, remplissage worker/CSP, formes, sélection, courbe, polygone, texte, retourner/pivoter/inverser/étirer, poignées, zoom et grille, clavier, enregistrer sous PNG/JPG, presse-papiers, couleurs, plein écran, afficher l’image, rechargement, mobile');
} finally { await browser.close(); }
