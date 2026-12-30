// A track row keeps its stats beside the length, with no empty run between them, and the heart in the stats is the like:
// filled when liked, finger-sized on a phone, and the count beside it still opens "liked by". Home, artist and album rows.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { setup, serve, close } = require('./fixture-catalog.cjs');

const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-svelte-track-row';

async function rows(page, url, selector) {
  await page.goto(url);
  const row = page.locator(`${selector} .track`).first();
  await row.waitFor();
  return row;
}

// iOS selects the words under a held finger, on the same hold that opens the menu; Chromium doesn't, so this reads the styles
async function hold(page, row) {
  const select = locator => locator.evaluate(node => getComputedStyle(node).userSelect);
  const box = await row.locator('.title').boundingBox();
  const touch = await page.context().newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 20, y: box.y + box.height / 2 }] });
  const menu = page.locator('.menu:popover-open');
  await menu.waitFor();
  assert.equal(await select(page.locator('html')), 'none', 'nothing that opens under a held finger can be selected');
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForFunction(() => getComputedStyle(document.documentElement).userSelect !== 'none');
  assert.ok(await menu.isVisible(), 'the menu stays open after the finger lifts');
  assert.equal(await select(row.locator('.metrics')), 'none', 'holding a track selects none of its words');
  assert.equal(await select(menu.getByRole('button', { name: 'share track' })), 'none', 'holding the menu selects none of its words');
}

async function verify(browser, origin, width) {
  const phone = width < 500;
  const { page, errors } = await setup(browser, width, 900, { phone });
  try {
    for (const [name, url, selector] of [['home', origin, '.latest'], ['artist', origin + '/u/sketches.test', '.panel:not([hidden])'], ['album', origin + '/album/fixture', '.members']]) {
      const row = await rows(page, url, selector);
      // a phone's album rows are number, title and ⋯ only, as before
      if (phone && name === 'album') continue;
      const heart = row.locator('.metrics').getByRole('link', { name: /^Sign in to like / });
      assert.equal(await row.locator('.row-actions .like-control').count(), 0, `${name}: the like lives in the stats, not among the hover actions`);
      assert.equal(await row.locator('.metrics').getByRole('button', { name: /likes? on / }).count(), 1, `${name}: the count beside the heart opens liked by`);
      if (phone) {
        await heart.waitFor();
        const box = await heart.evaluate(node => { const after = getComputedStyle(node, '::after'); const own = node.getBoundingClientRect();
          return { height: own.height + parseFloat(after.top) * -1 + parseFloat(after.bottom) * -1, x: own.x + own.width / 2, y: own.y + own.height / 2 }; });
        assert.ok(box.height >= 43.5, `${name}: the heart is a finger-sized target on a phone (${box.height}px)`);
        assert.ok(await heart.evaluate(node => { const r = node.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y - 8)?.closest('a') === node; }), `${name}: a tap just above the heart still likes`);
        continue;
      }
      await heart.waitFor();
      // the heart's reach is for fingers; with a mouse, the artist name above it stays the artist link
      if (await row.locator('.artist').isVisible()) assert.ok(await row.locator('.artist').evaluate(node => { const r = node.getBoundingClientRect();
        return [0.25, 0.5, 0.75].every(f => document.elementFromPoint(r.x + r.width * f, r.y + r.height * 0.75)?.closest('a') === node); }), `${name} at ${width}px: the artist name is the artist link all along`);
      if (width >= 1240) {
        const stats = await row.locator('.metrics').boundingBox();
        const length = await row.locator('.duration').boundingBox();
        const gap = length.x + length.width - (stats.x + stats.width);
        assert.ok(gap < 80, `${name} at ${width}px: the stats sit beside the length (${Math.round(gap)}px between them)`);
        assert.ok(Math.abs((stats.y + stats.height / 2) - (length.y + length.height / 2)) < 3, `${name} at ${width}px: the row is one line`);
        await row.hover();
        const actions = await row.locator('.row-actions').boundingBox();
        assert.ok(actions.x + actions.width <= stats.x + 1, `${name} at ${width}px: the hover actions sit before the stats`);
      }
      await page.screenshot({ path: path.join(output, `${width}-${name}.png`) });
    }
    const row = await rows(page, origin, '.latest');
    if (phone) await hold(page, row);
    else assert.notEqual(await row.locator('.metrics').evaluate(node => getComputedStyle(node).userSelect), 'none', "a mouse can still select a row's words");
    assert.deepEqual(errors, []);
    console.log(`track rows hold together at ${width}px`);
  } finally { await page.context().close(); }
}

(async () => {
  await require('node:fs/promises').mkdir(output, { recursive: true });
  const origin = await serve();
  const browser = await chromium.launch();
  try { for (const width of [390, 1000, 1280, 1440, 1920]) await verify(browser, origin, width); }
  finally { await browser.close(); close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
