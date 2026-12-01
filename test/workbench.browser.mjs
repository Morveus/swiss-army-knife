// Optional real-browser check of the shared workbench layout (js/workbench.js),
// separate from the Node suite: every tool listed in WORKBENCH_TOOLS must show
// its workbench and fit the screen, without page scroll, at four sizes
// (desktop, laptop, foldable phone unfolded and folded).
//
//   WB_URL=http://127.0.0.1:8097 node test/workbench.browser.mjs [id …]
//
// With ids on the command line, only those are checked. Screenshots land in
// WB_ARTIFACTS (default /tmp/workbench-browser).
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { WORKBENCH_TOOLS } from './workbench-tools.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.WB_URL || 'http://127.0.0.1:8097';
const artifacts = process.env.WB_ARTIFACTS || '/tmp/workbench-browser';
const only = process.argv.slice(2);
const tools = only.length ? only : WORKBENCH_TOOLS;
await mkdir(artifacts, { recursive: true });

const SIZES = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'laptop', width: 1280, height: 720 },
  { name: 'fold-open', width: 712, height: 800, mobile: true },
  { name: 'fold-closed', width: 384, height: 860, mobile: true },
];

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, args: ['--no-sandbox'] });
const failures = [];
try {
  for (const size of SIZES) {
    const context = await browser.newContext({
      viewport: { width: size.width, height: size.height },
      deviceScaleFactor: size.mobile ? 2 : 1, hasTouch: !!size.mobile, isMobile: !!size.mobile,
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    for (const id of tools) {
      errors.length = 0;
      await page.goto(`${base}/#/${id}`);
      try {
        await page.waitForSelector('.wb', { timeout: 8000 });
        // Two frames for the height fit, then the measure.
        await page.waitForTimeout(250);
        const m = await page.evaluate(() => {
          const main = document.querySelector('.main');
          const wb = document.querySelector('.wb');
          const r = wb.getBoundingClientRect();
          return {
            overflow: main.scrollHeight - main.clientHeight,
            docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            bottom: r.bottom, viewport: window.innerHeight, wbHeight: r.height,
            stage: document.querySelector('.wb-stage')?.getBoundingClientRect().height ?? 0,
          };
        });
        assert.ok(m.overflow <= 1, `${id} @${size.name}: page scrolls by ${m.overflow}px`);
        assert.ok(m.docOverflow <= 1, `${id} @${size.name}: horizontal overflow ${m.docOverflow}px`);
        assert.ok(m.bottom <= m.viewport + 1, `${id} @${size.name}: workbench ends below the screen`);
        assert.ok(m.stage >= 120, `${id} @${size.name}: work area only ${Math.round(m.stage)}px high`);
        assert.deepEqual(errors, [], `${id} @${size.name}: page errors`);
      } catch (e) {
        const msg = String(e.message).split('\n')[0];
        failures.push(msg.startsWith(`${id} @`) ? msg : `${id} @${size.name}: ${msg}`);
      }
      await page.screenshot({ path: `${artifacts}/${id}-${size.name}.png` });
    }
    await context.close();
  }
} finally {
  await browser.close();
}
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log(`workbench: ${tools.length} tool(s) × ${SIZES.length} sizes, no page scroll`);
