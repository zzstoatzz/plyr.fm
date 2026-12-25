// Keys still play and pause with now playing open, a pause from outside sticks, and a tap beside an open menu only closes it.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { setup, serve, close } = require('./fixture-catalog.cjs');

(async () => {
  const origin = await serve();
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  try {
    const { page } = await setup(browser, 390, 844, { phone: true });
    await page.addInitScript(() => {
      const Real = window.Audio;
      window.heard = [];
      window.Audio = class extends Real { constructor(...args) { super(...args); window.heard.push(this); } };
    });
    await page.goto(origin);
    const rows = page.getByTestId('home-track-row');
    const sounding = () => page.evaluate(() => window.heard.some(audio => !audio.paused));
    const until = playing => page.waitForFunction(playing => window.heard.some(audio => !audio.paused) === playing, playing);
    await rows.first().getByRole('button', { name: /^Play / }).tap();
    await until(true);

    await rows.nth(2).getByRole('button', { name: /^More actions/ }).tap();
    const menu = page.locator('.menu:popover-open');
    const box = await menu.boundingBox();
    const beside = await rows.evaluateAll((all, menu) => all.map(row => row.getBoundingClientRect())
      .find(row => row.top > 60 && (row.bottom < menu.y || row.top > menu.y + menu.height)), box);
    assert.ok(beside, 'a row is clear of the menu');
    const source = await page.evaluate(() => window.heard.map(audio => audio.currentSrc).join());
    await page.touchscreen.tap(beside.left + 30, beside.top + beside.height / 2);
    await menu.waitFor({ state: 'detached' }).catch(() => {});
    await page.waitForTimeout(300);
    assert.equal(await menu.count(), 0);
    assert.equal(await page.evaluate(() => window.heard.map(audio => audio.currentSrc).join()), source, 'the row beside the menu does not play');

    await page.getByRole('button', { name: 'Open now playing' }).tap();
    const open = page.getByRole('dialog', { name: 'Now playing' });
    const button = name => open.getByRole('button', { name, exact: true }).first().waitFor();
    await button('Pause');
    await page.keyboard.press('Space');
    await button('Play'); // the browser reports a pause a moment after the sound stops; a press before that means pause again
    assert.equal(await sounding(), false);
    await page.keyboard.press('Space');
    await button('Pause');
    await until(true);
    await page.evaluate(() => window.heard.forEach(audio => audio.pause()));
    await page.waitForTimeout(1000);
    assert.equal(await sounding(), false, 'a pause from outside sticks');

    // back closes what covers the page, and only the next one leaves it
    await open.getByRole('button', { name: 'Close', exact: true }).tap();
    await open.waitFor({ state: 'hidden' });
    const first = page.url();
    await page.locator('a[href="/search"]').filter({ visible: true }).first().tap();
    await page.waitForURL('**/search');
    await page.getByRole('button', { name: 'Open now playing' }).tap();
    await open.waitFor();
    await page.evaluate(() => history.back());
    await open.waitFor({ state: 'hidden' });
    assert.equal(new URL(page.url()).pathname, '/search', 'back only closes now playing');
    await page.evaluate(() => history.back());
    await page.waitForURL(first);
    console.log('player controls answer once');
  } finally { await browser.close(); close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
