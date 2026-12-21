// Optional Chromium check. Use SIGNATURE_URL, SIGNATURE_ARTIFACTS,
// PLAYWRIGHT_MODULE and CHROMIUM_PATH as in workbench.browser.mjs.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.SIGNATURE_URL || 'http://127.0.0.1:8097';
const dir = process.env.SIGNATURE_ARTIFACTS || '/tmp/signature-browser';
await mkdir(dir, { recursive: true });

async function flourish(canvas) {
  await canvas.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M21 100 C10 65 130 -15 87 27 C54 59 12 113 40 104 C64 97 130 34 114 44 C72 73 37 151 85 107 C103 91 130 61 119 74 Q89 118 130 84 T144 87 Q132 111 164 83 C202 51 203 13 178 55 Q136 124 196 80 T208 85 Q207 100 243 79 L268 69 C323 44 66 110 37 124 L298 91');
    const k = Math.min(box.width / 320, box.height / 165);
    const length = path.getTotalLength();
    const samples = [];
    let time = 0;
    for (let d = 0; d < length; d += 2) {
      const pt = path.getPointAtLength(d);
      const pressure = 0.52 + 0.43 * Math.sin(d / 32);
      const event = new PointerEvent(d ? 'pointermove' : 'pointerdown', {
        pointerId: 7, pointerType: 'pen', isPrimary: true, buttons: 1,
        clientX: box.left + box.width / 2 + (pt.x - 160) * k,
        clientY: box.top + box.height * 0.73 + (pt.y - 100) * k,
        pressure, tiltX: 35, tiltY: Math.round(25 * Math.sin(d / 50)),
      });
      time += d > length - 250 ? 1 : 2 + pressure * 6;
      Object.defineProperty(event, 'timeStamp', { value: time });
      samples.push(event);
    }
    el.dispatchEvent(samples.shift());
    while (samples.length) {
      const batch = samples.splice(0, 6);
      const last = batch.at(-1);
      Object.defineProperty(last, 'getCoalescedEvents', { value: () => batch });
      el.dispatchEvent(last);
      if (!samples.length) el.dispatchEvent(new PointerEvent('pointerup', last));
    }
  });
}

async function download(page, name) {
  const wait = page.waitForEvent('download', { timeout: 15000 });
  await page.locator('.signature .primary').click();
  const file = await wait;
  assert.equal(file.suggestedFilename(), 'signature.png');
  const path = dir + '/' + name + '.png';
  await file.saveAs(path);
  return readFile(path);
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
try {
  for (const [width, height, locale, colorScheme] of [[384, 860, 'fr', 'light'], [712, 800, 'en', 'dark']]) {
    const context = await browser.newContext({ viewport: { width, height }, locale, colorScheme,
      isMobile: true, hasTouch: true, deviceScaleFactor: 2, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(base + '/#/signature');
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await context.setOffline(true);
    await page.reload();
    const canvas = page.locator('.signature-pad canvas');
    await page.waitForFunction(() => document.querySelector('.signature-pad canvas')?.width > 800);
    assert.equal(await canvas.evaluate((el) => getComputedStyle(el).touchAction), 'none');
    assert.ok(await page.locator('.signature .primary').isDisabled());
    assert.ok(await page.locator('.main').evaluate((main) => main.scrollWidth === main.clientWidth));
    await page.keyboard.press('Control+k');
    await page.locator('.palette input').fill('stylo bille');
    assert.match(await page.locator('.palette-item').first().innerText(), /signature/i);
    await page.keyboard.press('Escape');
    await flourish(canvas);
    await page.screenshot({ path: dir + '/pad-' + width + '.png' });
    const first = await download(page, 'ink-' + width);
    await page.locator('.signature .wb-actions button').last().click();
    await page.locator('.toasts .toast').waitFor();
    const output = await page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      const png = await createImageBitmap(await item.getType('image/png'));
      const { width, height } = png;
      const ctx = new OffscreenCanvas(width, height).getContext('2d');
      ctx.drawImage(png, 0, 0);
      const { data } = ctx.getImageData(0, 0, width, height);
      let clear = 0, partial = 0, blue = 0, border = 0;
      for (let i = 0; i < width * height; i++) {
        const a = data[i * 4 + 3];
        if (!a) clear++;
        else {
          if (a < 245) partial++;
          if (data[i * 4 + 2] > data[i * 4]) blue++;
          if (i % width === 0 || i % width === width - 1 || i < width || i >= width * (height - 1)) border++;
        }
      }
      return { width, height, clear, partial, blue, border };
    });
    assert.equal(output.width, first.readUInt32BE(16));
    assert.equal(output.height, first.readUInt32BE(20));
    assert.ok(output.width > width * 3 && output.height < output.width * 0.55);
    assert.ok(output.clear > output.width * output.height * 0.8);
    assert.ok(output.partial > 1000 && output.blue > 10000);
    assert.equal(output.border, 0);
    const box = await canvas.boundingBox();
    await page.locator('.signature-inks button').last().click();
    const cdp = await context.newCDPSession(page);
    const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x ?
      [{ x: box.x + x, y: box.y + 20 + x }] : [] });
    await touch('touchStart', 10);
    for (let i = 20; i < 145; i += 10) await touch('touchMove', i);
    await touch('touchEnd');
    assert.equal(await page.locator('.main').evaluate((el) => el.scrollTop), 0);
    assert.notEqual((await download(page, 'touch-' + width)).length, first.length);
    await page.keyboard.press('Control+z');
    await page.setViewportSize({ width: width === 384 ? 712 : 384, height: 800 });
    await page.locator('.topbar button[title]').last().click();
    await page.locator('.nav-item[data-tool="signature"] .star.on').first().waitFor({ state: 'attached' });
    assert.ok(first.equals(await download(page, 'replay-' + width)), 'replay changed the ink');
    await page.locator('.signature-edit button').last().click();
    await page.locator('.signature-inks input').fill('#bb3300');
    const area = await canvas.boundingBox();
    await page.mouse.move(area.x + 25, area.y + 35);
    await page.mouse.down();
    await page.mouse.move(area.x + 115, area.y + 45, { steps: 12 });
    await page.mouse.up();
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.ok(await canvas.evaluate((el) => {
      const px = el.getContext('2d').getImageData(0, 0, el.width, el.height).data;
      for (let i = 0; i < px.length; i += 4) {
        if (px[i + 3] > 150 && px[i] > 2 * px[i + 1] && px[i + 2] === 0) return true;
      }
      return false;
    }));
    await page.locator('.signature-edit button').first().click();
    await canvas.focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Space');
    assert.ok(await page.locator('.signature .primary').isEnabled());
    await page.locator('.signature-edit button').first().click();
    assert.ok(await page.locator('.signature .primary').isDisabled());
    assert.deepEqual(errors, []);
    console.log(width, locale, colorScheme, output);
    await context.close();
  }
} finally {
  await browser.close();
}
