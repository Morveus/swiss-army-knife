// The shared workbench (js/workbench.js): the tools that declare it really use
// it, its styles stay theme-driven, and its labels exist in both languages.
// The "no page scroll" promise itself is checked in a real browser by
// test/workbench.browser.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { WORKBENCH_TOOLS } from './workbench-tools.mjs';
import { TOOLS } from '../public/js/registry.js';
import { EN as en } from '../public/js/i18n/en.js';
import { FR as fr } from '../public/js/i18n/fr.js';

const read = (p) => readFile(new URL(`../${p}`, import.meta.url), 'utf8');

test('every listed tool exists once and mounts the workbench', async () => {
  const ids = new Set(TOOLS.map((tool) => tool.id));
  assert.equal(new Set(WORKBENCH_TOOLS).size, WORKBENCH_TOOLS.length, 'duplicate id in workbench-tools.mjs');
  for (const id of WORKBENCH_TOOLS) {
    assert.ok(ids.has(id), `unknown tool ${id}`);
    const src = await read(`public/js/tools/${id}.js`);
    // A converter mounts the workbench through lib/converter.js; a family
    // helper that wraps workbench() counts too (math-ui.js: mathWorkbench).
    assert.match(src, /workbench\(|converter\(|mathWorkbench\(/, `${id} does not call workbench()`);
  }
});

test('the workbench module only builds DOM through h()', async () => {
  const src = await read('public/js/workbench.js');
  assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|document\.write/);
  assert.match(src, /export function workbench\(/);
});

test('workbench styles use semantic variables only', async () => {
  const css = await read('public/css/app.css');
  const start = css.indexOf('/* --------------------------------- Établi');
  assert.ok(start > 0, 'workbench section missing from app.css');
  const block = css.slice(start).split(/\n\/\* -{5,}/)[0];
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b/i, 'hex colour in the workbench section');
  for (const sel of ['.wb {', '.wb-rail', '.wb-tab', '.wb-stage', '.wb.is-compact', '.wb-panes']) {
    assert.ok(block.includes(sel), `${sel} missing`);
  }
});

test('workbench labels exist in both catalogues', () => {
  for (const key of Object.keys(fr).filter((k) => k.startsWith('wb.'))) {
    assert.ok(typeof en[key] === 'string' && en[key], `${key} missing in en`);
  }
  for (const key of ['wb.menu', 'wb.sec.help', 'wb.sec.options', 'wb.sec.export']) {
    assert.ok(fr[key] && en[key], `${key} missing`);
  }
});
