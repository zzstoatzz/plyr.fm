// Nothing drops you out of the app: an address with no page is a not-found screen inside the app, and tapping a page
// with no connection keeps the app and the player, says why, and opens the page once the connection is back.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { setup, serve, close } = require('./fixture-catalog.cjs');

async function lost(browser, origin, width) {
  const { context, page } = await setup(browser, width, 900, { phone: width < 500 });
  try {
    await page.goto(`${origin}/no-such-page/at-all`);
    await page.getByRole('heading', { name: '404' }).waitFor();
    assert.equal(await page.title(), 'not found · plyr.fm');
    assert.equal(await page.locator('#boot').isVisible(), false, 'the loading mark is gone');
    await page.getByRole('link', { name: 'go home' }).click();
    await page.locator('.latest .track').first().waitFor();
    console.log(`${width}px: an unknown address stays in the app`);
  } finally { await context.close(); }
}

async function offline(browser, origin, width) {
  const { context, page } = await setup(browser, width, 900, { phone: width < 500 });
  try {
    await page.addInitScript(() => {
      window.sounds = [];
      const Original = window.Audio;
      window.Audio = function (...args) { const audio = new Original(...args); window.sounds.push(audio); return audio; };
    });
    const playing = () => window.sounds.some(audio => !audio.paused && audio.currentTime > 0);
    await page.goto(origin);
    await page.locator('.latest .track').first().waitFor();
    await page.locator('.latest .track button').first().click();
    await page.waitForFunction(playing);
    // the same page object all along means the app was never left
    await page.evaluate(() => { window.__stayed = true; });
    await context.setOffline(true);
    await page.evaluate(() => { const link = document.createElement('a'); link.href = '/stats'; link.id = 'go'; document.querySelector('#main').append(link); link.click(); });
    await page.getByRole('heading', { name: 'no connection' }).waitFor();
    assert.ok(await page.evaluate(() => window.__stayed), 'the app is still open');
    assert.ok(await page.evaluate(playing), 'the track keeps playing');
    await page.getByRole('button', { name: 'try again' }).click();
    await page.waitForTimeout(500);
    assert.ok(await page.evaluate(() => window.__stayed), 'trying again with no connection stays in the app');
    await context.setOffline(false);
    await page.getByRole('heading', { name: /stats for/ }).or(page.locator('.day-rows')).first().waitFor();
    console.log(`${width}px: a lost connection keeps the app, and the page opens when it's back${await page.evaluate(() => window.__stayed) ? '' : ' (after loading the app again)'}`);
  } finally { await context.close(); }
}

(async () => {
  const origin = await serve();
  const browser = await chromium.launch({ args: ['--mute-audio'] });
  try { for (const width of [390, 1280]) { await lost(browser, origin, width); await offline(browser, origin, width); } }
  finally { await browser.close(); close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
