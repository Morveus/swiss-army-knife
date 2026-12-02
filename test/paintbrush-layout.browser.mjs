// Real Chromium app window: display-mode standalone, touch and Android safe areas.
// This models system UI geometry, without claiming to emulate Android itself.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const artifacts = process.env.PAINTBRUSH_ARTIFACTS || '/tmp/paintbrush-layout';
const url = `${process.env.PAINTBRUSH_URL || 'http://127.0.0.1:8097'}/#/paintbrush`;
await mkdir(artifacts, { recursive: true });
const profile = await mkdtemp(`${tmpdir()}/paintbrush-layout-`);
const context = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROMIUM_PATH, headless: true,
  ignoreDefaultArgs: ['--no-startup-window'], args: ['--no-sandbox', `--app=${url}`],
  viewport: { width: 1365, height: 972 }, locale: 'fr-FR', hasTouch: true,
});
try {
  const page = context.pages()[0] || await context.waitForEvent('page');
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const cdp = await context.newCDPSession(page);
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector('.paint-app')?.getAttribute('aria-busy') === 'false');
  assert.ok(await page.evaluate(() => matchMedia('(display-mode: standalone)').matches), 'vraie fenêtre standalone');
  const fits = async (label, insets) => {
    await page.waitForTimeout(150);
    const geometry = await page.evaluate(() => {
      const rect = s => { const r = document.querySelector(s).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; };
      const main = document.querySelector('.main'), vp = document.querySelector('.paint-viewport');
      return { app: rect('.paint-app'), title: rect('.paint-titlebar'), palette: rect('.paint-colorbox'), status: rect('.paint-status'), viewport: rect('.paint-viewport'),
        width: innerWidth, height: visualViewport.height, scroll: main.scrollHeight - main.clientHeight,
        outerWidth: document.documentElement.scrollWidth, canvas: [document.querySelector('.paint-canvas').width, document.querySelector('.paint-canvas').height],
        internalScroll: vp.scrollHeight > vp.clientHeight || vp.scrollWidth > vp.clientWidth };
    });
    assert.ok(geometry.status.bottom <= geometry.height - insets.bottom + 1, `${label} : barre d’état dans la zone sûre ${JSON.stringify(geometry)}`);
    assert.ok(geometry.palette.bottom <= geometry.status.top + 1, `${label} : palette entière`);
    assert.ok(geometry.title.top >= insets.top && geometry.status.left >= insets.left && geometry.status.right <= geometry.width - insets.right + 1, `${label} : barres système`);
    assert.ok(geometry.viewport.height > 0, `${label} : toile accessible`);
    assert.ok(geometry.scroll <= 1 && geometry.outerWidth <= geometry.width, `${label} : aucun défilement extérieur`);
    await page.screenshot({ path: `${artifacts}/${label}.png` });
    return geometry;
  };
  for (const [label, size, insets] of [
    ['tablet-taskbar', { width: 1365, height: 972 }, { top: 0, bottom: 80, left: 0, right: 0 }],
    ['square', { width: 1092, height: 984 }, { top: 28, bottom: 48, left: 0, right: 0 }],
    ['compact-tablet', { width: 712, height: 800 }, { top: 24, bottom: 40, left: 0, right: 0 }],
    ['phone', { width: 384, height: 860 }, { top: 24, bottom: 32, left: 0, right: 0 }],
    ['short-landscape', { width: 780, height: 360 }, { top: 0, bottom: 32, left: 24, right: 0 }],
  ]) {
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets });
    await page.setViewportSize(size);
    await fits(label, insets);
    // Native Fullscreen API, then its CSS fallback in a standalone app window.
    await page.locator('.paint-title-max').click();
    await page.waitForFunction(() => document.fullscreenElement || document.querySelector('.paint-app.is-max'));
    await fits(`${label}-fullscreen`, insets);
    await page.locator('.paint-title-max').click();
    await page.waitForFunction(() => !document.fullscreenElement && !document.querySelector('.paint-app.is-max'));
    await page.evaluate(() => { document.querySelector('.paint-app').requestFullscreen = undefined; });
    await page.locator('.paint-title-max').click();
    assert.ok(await page.locator('.paint-app.is-max').count());
    await fits(`${label}-maximized`, insets);
    await page.locator('.paint-title-max').click();
    await page.evaluate(() => { delete document.querySelector('.paint-app').requestFullscreen; });
    await fits(`${label}-restored`, insets);
  }
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 0, left: 0, right: 0 } });
  // Oversized/zoomed drawings scroll within their viewport, preserving all pixels.
  await page.setViewportSize({ width: 712, height: 520 });
  const dimensions = await page.locator('.paint-canvas').evaluate(c => [c.width, c.height]);
  await page.locator('.paint-canvas').focus(); await page.keyboard.press('Control+Alt+PageDown');
  const zoomed = await fits('zoomed-short', { top: 0, bottom: 0, left: 0, right: 0 });
  assert.ok(zoomed.internalScroll);
  assert.deepEqual(zoomed.canvas, dimensions);
  assert.deepEqual(errors, []);
  console.log('PASS : standalone, zones sûres, tablette, téléphone, faible hauteur, plein écran natif et repli, restauration, défilement interne');
} finally { await context.close(); await rm(profile, { recursive: true, force: true }); }
