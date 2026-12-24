// Pages fit the room they have: nothing runs past the side of the screen on a small phone, a phone at the largest
// text or a narrow window, and with the queue open beside the page the track titles still have room to be read.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { setup, serve, close, tracks } = require('./fixture-catalog.cjs');

const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-svelte-page-fit';
const pages = [
  ['home', '/', '.latest .track'], ['artist', '/u/sketches.test', '.panel:not([hidden]) .track'], ['album', '/album/fixture', '.members .track'],
  ['playlist', '/playlist/fixture', '.members .track'], ['track', `/track/${tracks[0].id}`, '.stage'], ['stats', '/stats', '.day-rows li'], ['settings', '/settings', '.settings']
];

/** The boxes inside the page that run past its right side, leaving out what scrolls or is clipped on purpose. */
function past() {
  const right = Math.min(document.documentElement.clientWidth, document.querySelector('#main').getBoundingClientRect().right);
  const held = node => {
    for (let up = node; up && up.id !== 'main'; up = up.parentElement) {
      const style = getComputedStyle(up);
      if (style.position === 'fixed' || (up !== node && style.overflowX !== 'visible')) return true;
    }
    return false;
  };
  return [...document.querySelectorAll('#main *')].filter(node => { const box = node.getBoundingClientRect(); return box.width && box.right > right + 1.5 && !held(node); })
    .slice(0, 3).map(node => `${node.tagName.toLowerCase()}.${node.className} +${Math.round(node.getBoundingClientRect().right - right)}px`);
}

async function verify(browser, origin, { width, scale = 1, queue = false }) {
  const { context, page, errors } = await setup(browser, width, 900, { phone: width < 500, scale });
  const at = `${width}px${scale > 1 ? `, text ×${scale}` : ''}${queue ? ', queue open' : ''}`;
  try {
    for (const [name, url, ready] of pages) {
      await page.goto(origin + url);
      await page.locator(ready).first().waitFor();
      if (queue) {
        await page.keyboard.press('q');
        await page.waitForFunction(() => document.querySelector('#main').getBoundingClientRect().right < innerWidth - 300);
      }
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(output, `${width}-${scale}${queue ? '-queue' : ''}-${name}.png`) });
      assert.deepEqual(await page.evaluate(past), [], `${name} at ${at}: everything stays inside the page`);
      const titles = await page.locator('.one-line-rows .track .name').evaluateAll(nodes => nodes.map(node => node.clientWidth).filter(Boolean));
      if (titles.length) assert.ok(Math.min(...titles) >= (width < 350 ? 64 : 120), `${name} at ${at}: titles have room (${Math.min(...titles)}px)`);
      const days = await page.locator('.day-rows p').evaluateAll(nodes => nodes.map(node => node.clientWidth));
      if (days.length) assert.ok(Math.min(...days) >= 130, `${name} at ${at}: who did what has room (${Math.min(...days)}px)`);
    }
    assert.deepEqual(errors, []);
    console.log(`pages fit at ${at}`);
  } finally { await context.close(); }
}

(async () => {
  await require('node:fs/promises').mkdir(output, { recursive: true });
  const origin = await serve();
  const browser = await chromium.launch();
  try {
    await Promise.all([{ width: 320 }, { width: 320, scale: 1.3 }, { width: 390, scale: 1.15 }, { width: 390, scale: 1.3 }].map(size => verify(browser, origin, size)));
    await Promise.all([{ width: 800 }, { width: 1280, queue: true }, { width: 1366, queue: true }, { width: 1440, queue: true, scale: 1.3 }].map(size => verify(browser, origin, size)));
  } finally { await browser.close(); close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
