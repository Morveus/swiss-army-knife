// Real pointer regression checks. Run under the host's test semaphore.
// SAK_URL and PLAYWRIGHT_MODULE can point to a preview and an installed runner.
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
// Playwright waitForFunction compiles its predicate with eval, blocked by the
// application's strict CSP. Evaluate through the debugger and bound the polling.
async function until(page, predicate, arg) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await page.evaluate(predicate, arg)) return;
    await page.waitForTimeout(50);
  }
  assert.fail('Timed out waiting for browser state');
}
const base = process.env.SAK_URL || 'http://127.0.0.1:8876';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'], headless: true });
try {
  for (const size of [{ width: 1440, height: 900 }, { width: 712, height: 800, touch: true }, { width: 384, height: 860, touch: true }]) {
    const context = await browser.newContext({ viewport: size, hasTouch: !!size.touch, isMobile: !!size.touch, serviceWorkers: 'block', locale: 'fr-FR' });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(20000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await page.goto(base);
      await page.waitForSelector('.sidebar');
      await page.evaluate(() => {
        localStorage.setItem('sak.v1:nav', JSON.stringify({ favorites: ['base64'], recentTools: ['missing', 'hash', 'hash'] }));
      });
      await page.reload();
      const navState = () => page.evaluate(() => JSON.parse(localStorage.getItem('sak.v1:nav')));
      for (const id of ['base64', 'hash', 'uuid', 'base64']) {
        await page.evaluate((id) => { location.hash = `#/${id}`; }, id);
        await until(page, (id) => JSON.parse(localStorage.getItem('sak.v1:nav')).recentTools[0] === id, id);
      }
      assert.deepEqual((await navState()).recentTools, ['base64', 'uuid', 'hash']);
      await page.reload();
      assert.deepEqual((await navState()).recentTools, ['base64', 'uuid', 'hash']);
      assert.deepEqual(await page.locator('.nav-group-title').allTextContents().then((a) => a.slice(0, 2)), ['Favoris', 'Derniers utilisés']);
      // Open through the search palette, which must also update recency.
      await page.evaluate(() => document.querySelector('.side-search button').click());
      await page.locator('.palette input').fill('collage');
      await page.locator('.palette-item').filter({ hasText: 'Collage photo' }).click();
      await page.waitForSelector('[data-cell]');
      await until(page, () => JSON.parse(localStorage.getItem('sak.v1:nav')).recentTools[0] === 'photo-collage');
      const image = async (color) => ({ name: `${color}.png`, mimeType: 'image/png', buffer: Buffer.from(await page.evaluate((color) => {
        const c = document.createElement('canvas'); c.width = 120; c.height = 60;
        c.getContext('2d').fillStyle = color; c.getContext('2d').fillRect(0, 0, 120, 60);
        return c.toDataURL().split(',')[1];
      }, color), 'base64') });
      const files = [await image('red'), await image('blue')];
      await page.locator('input[type=file][multiple]').setInputFiles(files);
      await page.waitForSelector('[data-move]');
      await until(page, () => Object.keys(JSON.parse(localStorage.getItem('sak.v1:tool.photo-collage'))?.placement || {}).length === 2);
      const state = () => page.evaluate(() => JSON.parse(localStorage.getItem('sak.v1:tool.photo-collage')));
      const cells = await page.locator('[data-cell]').evaluateAll((els) => els.map((el) => el.dataset.cell));
      const [a, b, empty] = cells;
      const center = async (selector) => {
        const r = await page.locator(selector).boundingBox();
        assert.ok(r); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      };
      const double = async (id) => {
        const p = await center(`[data-cell="${id}"]`);
        if (size.touch) { await page.touchscreen.tap(p.x, p.y); await page.touchscreen.tap(p.x, p.y); }
        else await page.mouse.dblclick(p.x, p.y, { delay: 70 });
      };
      const cdp = size.touch ? await context.newCDPSession(page) : null;
      const drag = async (from, to, { cancel = false } = {}) => {
        const p = await center(from), q = await center(`[data-cell="${to}"]`);
        if (cdp) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...p, id: 1 }] });
          for (let i = 1; i <= 5; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: p.x + (q.x - p.x) * i / 5, y: p.y + (q.y - p.y) * i / 5, id: 1 }] });
        } else { await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(q.x, q.y, { steps: 5 }); }
        assert.equal(await page.locator('.pc-drop-target').getAttribute('data-cell'), to);
        if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] });
        else await page.mouse.up();
      };
      await drag(`[data-move="${a}"]`, b);
      await until(page, ([a,b]) => { const p = JSON.parse(localStorage.getItem('sak.v1:tool.photo-collage')).placement; return p[a] === 'p1' && p[b] === 'p0'; }, [a,b]);
      await drag(`[data-move="${b}"]`, empty);
      await until(page, ([b,c]) => { const p = JSON.parse(localStorage.getItem('sak.v1:tool.photo-collage')).placement; return !p[b] && p[c] === 'p0'; }, [b,empty]);
      if (size.touch) {
        const before = (await state()).placement;
        await drag(`[data-move="${a}"]`, b, { cancel: true });
        assert.deepEqual((await state()).placement, before);
        assert.equal(await page.locator('.pc-drop-target').count(), 0);
      }
      // A file chosen from an empty cell must land there, not the first vacancy.
      const target = cells[3];
      const chooser = page.waitForEvent('filechooser');
      await double(target);
      await (await chooser).setFiles(await image('green'));
      await until(page, (id) => JSON.parse(localStorage.getItem('sak.v1:tool.photo-collage')).placement[id] === 'p2', target);
      await double(target);
      await page.locator('dialog[open]').waitFor();
      assert.equal(await page.locator('dialog h2').textContent(), 'Effacer cette photo ?');
      await page.keyboard.press('Escape');
      assert.equal((await state()).placement[target], 'p2');
      await double(target);
      await page.locator('dialog[open] .primary').click();
      await until(page, (id) => !JSON.parse(localStorage.getItem('sak.v1:tool.photo-collage')).placement[id], target);
      // Cropping still belongs to the photo surface, and preserves placement.
      const before = await state();
      const p = await center(`[data-cell="${a}"]`);
      if (cdp) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...p, id: 1 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: p.x + 30, y: p.y, id: 1 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else { await page.mouse.move(p.x,p.y); await page.mouse.down(); await page.mouse.move(p.x+30,p.y,{steps:5}); await page.mouse.up(); }
      await page.waitForTimeout(180);
      assert.deepEqual((await state()).placement, before.placement);
      assert.notEqual((await state()).views[1].ox, before.views[1].ox);
      const saved = await state();
      await page.reload();
      await until(page, () => document.querySelectorAll('.wb canvas[width="64"]').length === 3);
      await page.waitForTimeout(200);
      assert.deepEqual((await state()).placement, saved.placement);
      assert.deepEqual((await state()).views, saved.views);
      // Translations and both theme modes use the same sidebar and dialog.
      await page.evaluate(() => document.querySelector('.side-foot button[lang=en]').click());
      await until(page, () => document.querySelector('[data-recent]').textContent === 'Recently used');
      await until(page, () => document.querySelectorAll('.wb canvas[width="64"]').length === 3);
      await page.waitForTimeout(200);
      for (const mode of ['light', 'dark']) {
        await page.evaluate(async (mode) => { const { setSetting } = await import('/js/theme.js'); setSetting('mode', mode); }, mode);
        await double(a);
        await page.locator('dialog[open]').waitFor();
        assert.equal(await page.locator('dialog h2').textContent(), 'Erase this photo?');
        if (process.env.SAK_SCREENSHOTS) await page.screenshot({ path: `${process.env.SAK_SCREENSHOTS}/${size.width}-${mode}.png` });
        await page.locator('dialog button').first().click();
      }
      assert.deepEqual(errors, []);
      console.log(`${size.width}×${size.height}: recent tools, search, ${size.touch ? 'touch' : 'mouse'} swap/move, target, double activation, cancel, crop, FR/EN, light/dark OK`);
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
