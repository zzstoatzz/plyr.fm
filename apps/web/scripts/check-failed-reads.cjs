// A read that fails is asked for once more by hand, never in a loop, and its "try again" brings it back.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { method } = require('./xrpc-fixture.cjs');
const { setup, serve, close } = require('./fixture-catalog.cjs');

(async () => {
  const origin = await serve();
  const browser = await chromium.launch();
  try {
    const { page } = await setup(browser, 390, 844, { phone: true });
    let failing = true, reads = 0;
    await page.route(url => url.hostname === 'api.plyr.fm' && method(url) === 'getTrackComments', route => {
      reads++;
      return failing ? route.fulfill({ status: 500, json: {} }) : route.fulfill({ json: { data: [], comments_enabled: true } });
    });
    await page.goto(origin);
    await page.goto(origin + await page.getByTestId('home-track-row').first().locator('a[href^="/track/"]').first().getAttribute('href'));
    const comments = page.getByRole('region', { name: 'comments' });
    await comments.getByText('could not load comments.').waitFor();
    const asked = reads;
    await page.waitForTimeout(1500);
    assert.equal(reads, asked, 'failed comments wait for a press');
    failing = false;
    await comments.getByRole('button', { name: 'try again' }).click();
    await comments.getByText('could not load comments.').waitFor({ state: 'detached' });
    assert.ok(await comments.isVisible());
    console.log('failed comments are asked for again only by a press');
  } finally { await browser.close(); close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
