// Real-browser workflow, including image clipboard and the JSON round trip.
// CONVERSATION_URL=http://127.0.0.1:8097 node test/conversation.browser.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { THEMES } from '../public/js/lib/conversation.js';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.CONVERSATION_URL || 'http://127.0.0.1:8097';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const errors = [];
const outside = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('console', (message) => {
  if (message.type() === 'error' && /violates.*Content Security Policy/i.test(message.text())) errors.push(message.text());
});
page.on('request', (request) => {
  if (/^https?:/.test(request.url()) && new URL(request.url()).origin !== new URL(base).origin) outside.push(request.url());
});

const tab = (name) => page.getByRole('tab', { name, exact: true }).click();
const click = (name) => page.getByRole('button', { name, exact: true }).click();
const input = (name) => page.getByLabel(name, { exact: true });
const select = (name, value) => input(name).selectOption(String(value));
const preview = page.locator('.cs-screen');
const fileInput = page.locator('input[accept^=".json"]');
const list = page.locator('.cs-entry');
const editor = page.locator('.cs-message-editor');

async function downloaded(name) {
  const event = page.waitForEvent('download');
  await click(name);
  return readFile(await (await event).path());
}

function assertPng(buffer, width, height) {
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(buffer.readUInt32BE(16), width);
  assert.equal(buffer.readUInt32BE(20), height);
}

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

try {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(`${base}/#/conversation`);
  await preview.waitFor();
  await input('Theme').waitFor();
  const thumbnails = new Set();
  for (const theme of THEMES) {
    await select('Theme', theme);
    for (const mode of ['Light', 'Dark']) {
      await click(mode);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      thumbnails.add(hash(await preview.evaluate((canvas) => canvas.toDataURL())));
    }
  }
  assert.equal(thumbnails.size, 18);

  const sampleImage = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 28;
    canvas.height = 21;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f217ab';
    ctx.fillRect(0, 0, 28, 21);
    return canvas.toDataURL().split(',')[1];
  });
  const image = { name: 'local.png', mimeType: 'image/png', buffer: Buffer.from(sampleImage, 'base64') };

  await input('Conversation title').fill('Plans for Saturday');
  await tab('People');
  await click('Add participant');
  const person = page.locator('[data-person]').last();
  await person.getByLabel('Nickname').fill('Sam');
  const sam = await person.getAttribute('data-person');
  await person.getByLabel('Choose an avatar').setInputFiles(image);
  await person.locator('img').waitFor();

  await tab('Style');
  await select('Typing indicator', sam);
  await input('Visible draft').fill('I have an idea');
  await tab('Messages');
  await click('Add message');
  await select('Sender', sam);
  await input('Message').fill('<img src="https://invalid.test/test"> Meet at eleven!');
  await input('Reaction').fill('✨');
  await editor.getByLabel('Image', { exact: true }).setInputFiles(image);
  await editor.locator('img').waitFor();
  const messageId = await list.last().getAttribute('data-entry');
  await click('Move up');
  assert.equal(await list.nth(3).getAttribute('data-entry'), messageId);
  await click('Close editor');
  const handle = list.nth(3).locator('.cs-grip');
  const [from, to] = await Promise.all([handle.boundingBox(), list.nth(1).boundingBox()]);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  assert.equal(await list.nth(1).getAttribute('data-entry'), messageId);

  await list.filter({ hasText: 'Yes!' }).getByRole('button').click();
  await select('Receipt', 'delivered');
  await click('Add date');
  await input('Date label').fill('Saturday');
  await click('Close editor');

  await tab('Screen');
  await select('Screen format', 'custom');
  await input('Width (px)').fill('420');
  await input('Height (px)').fill('540');
  await input('Battery (%)').fill('37');
  await input('Carrier').fill('Local');
  await select('Network', '5G');
  await select('PNG scale', 3);
  const position = page.getByLabel('Position in the conversation');
  await position.waitFor();
  await position.focus();
  await position.press('Home');

  const png = await downloaded('Download PNG');
  assertPng(png, 1260, 1620);
  await click('Copy PNG');
  await page.waitForFunction(() => !document.querySelector('.wb-actions .btn.primary').disabled);
  const copied = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return Array.from(new Uint8Array(await (await item.getType('image/png')).arrayBuffer()));
  });
  assertPng(Buffer.from(copied), 1260, 1620);
  await position.press('End');
  const laterPng = await downloaded('Download PNG');
  assert.notEqual(hash(png), hash(laterPng));

  const json = await downloaded('Save JSON');
  const { scenario } = JSON.parse(json);
  assert.equal(scenario.entries[1].id, messageId);
  assert.equal(scenario.entries[1].from, sam);
  assert.equal(scenario.entries[1].reaction, '✨');
  assert.ok(scenario.entries[1].image.data.startsWith('data:image/'));
  assert.ok(scenario.people[2].image.data.startsWith('data:image/'));
  assert.equal(scenario.entries.find((e) => e.id === 'reply').status, 'delivered');
  assert.equal(scenario.battery, 37);
  assert.equal(scenario.offset, null);
  assert.equal(scenario.typing, sam);

  await page.waitForTimeout(700);
  await page.reload();
  await tab('Style');
  await page.waitForFunction(() => [...document.querySelectorAll('input')].some((el) => el.value === 'Plans for Saturday'));
  await input('Conversation title').fill('Edited draft');
  await tab('Screen');
  await fileInput.setInputFiles({ name: 'conversation.json', mimeType: 'application/json', buffer: json });
  await page.getByText('Scenario opened', { exact: true }).waitFor();
  assert.equal(hash(await downloaded('Download PNG')), hash(laterPng));

  scenario.entries[1].image.data = 'https://invalid.test/test.png';
  await fileInput.setInputFiles({
    name: 'invalid.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'sak-conversation', version: 1, scenario })),
  });
  await page.getByText('This file does not contain a valid conversation scenario.', { exact: true }).waitFor();
  assert.equal(hash(await downloaded('Download PNG')), hash(laterPng));

  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload();
  await preview.waitFor();
  await page.waitForFunction(async () => {
    const cache = await caches.match('/js/conversation-screen.js');
    return navigator.serviceWorker.controller && !!cache;
  });
  await context.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await preview.waitFor();
  await page.getByRole('button', { name: 'Download PNG' }).waitFor();
  await context.setOffline(false);

  const mobile = await browser.newContext({
    locale: 'en-US', viewport: { width: 384, height: 860 }, isMobile: true, hasTouch: true,
  });
  const phone = await mobile.newPage();
  await phone.goto(`${base}/#/conversation`);
  const phonePreview = phone.locator('.cs-screen');
  await phonePreview.waitFor();
  const fitted = await phonePreview.boundingBox();
  await phone.getByRole('button', { name: 'Enlarge' }).tap();
  await phone.waitForFunction((w) => document.querySelector('.cs-screen').clientWidth > w, fitted.width + 20);
  await phone.getByRole('button', { name: 'Shrink' }).tap();
  await phone.getByRole('tab', { name: 'Messages' }).tap();

  const mobileRows = phone.locator('.cs-entry');
  const first = await mobileRows.first().getAttribute('data-entry');
  const [start, end] = await Promise.all([
    mobileRows.first().locator('.cs-grip').boundingBox(),
    mobileRows.nth(1).locator('.cs-grip').boundingBox(),
  ]);
  const cdp = await mobile.newCDPSession(phone);
  const x = start.x + start.width / 2;
  const y = start.y + start.height / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: end.y + end.height / 2 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.equal(await mobileRows.nth(1).getAttribute('data-entry'), first);
  await mobile.close();

  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
  console.log('Conversation: 18 themes, mouse and touch editing, local images, PNG, clipboard, local drafts, JSON and offline');
} finally {
  await browser.close();
}
