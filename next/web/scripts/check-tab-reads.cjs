// Switching between the tab pages reuses what they read: coming back to home within a minute asks the api
// nothing and shows no loader; after a minute it draws the last copy at once and reads again behind it.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { setup, serve, close } = require('./fixture-catalog.cjs');
const { method } = require('./xrpc-fixture.cjs');

(async () => {
  const origin = await serve();
  const browser = await chromium.launch();
  try {
    const { page, errors } = await setup(browser, 390, 844, { phone: true });
    await page.clock.install();
    const asked = [];
    page.on('request', request => {
      if (request.url().startsWith('https://api.next.plyr.fm/xrpc/')) asked.push(method(new URL(request.url())));
    });
    const homeReads = () => asked.filter(call => ['listTracks', 'getTags', 'getTrackChart'].includes(call)).length;
    const tab = name => page.locator('nav').getByRole('link', { name, exact: true }).filter({ visible: true }).first();
    const rows = page.getByTestId('home-track-row');

    await page.goto(origin + '/');
    await rows.first().waitFor();
    const first = homeReads();
    assert.ok(first >= 3, `home read its lists (${first})`);

    for (let round = 0; round < 3; round++) {
      await tab('library').click();
      await page.waitForURL(url => url.pathname === '/library');
      await tab('home').click();
      await page.waitForURL(url => url.pathname === '/');
      assert.equal(await page.getByRole('status', { name: /loading the latest tracks/ }).count(), 0, 'no loader on a quick return');
      assert.ok(await rows.first().isVisible(), 'rows are there at once');
    }
    assert.equal(homeReads(), first, `quick switches asked again: ${asked.join(', ')}`);
    await tab('search').click();
    await page.waitForURL(url => url.pathname === '/search');
    await page.getByRole('heading', { name: /top artists|playlists/ }).first().waitFor().catch(() => {});
    const searchAsked = asked.length;
    await tab('search').click().catch(() => {});
    await tab('home').click();
    await page.waitForURL(url => url.pathname === '/');
    await tab('search').click();
    await page.waitForURL(url => url.pathname === '/search');
    await tab('home').click();
    await page.waitForURL(url => url.pathname === '/');
    await rows.first().waitFor();
    assert.deepEqual(asked.slice(searchAsked), [], 'home and search came back without asking again');
    const before = homeReads();

    // a minute later the last copy shows at once and the lists are read again behind it
    await tab('library').click();
    await page.waitForURL(url => url.pathname === '/library');
    await page.clock.fastForward(61_000);
    await tab('home').click();
    await page.waitForURL(url => url.pathname === '/');
    assert.ok(await rows.first().isVisible(), 'old copy drawn at once');
    for (let tries = 0; tries < 40 && homeReads() <= before; tries++) await page.waitForTimeout(50);
    assert.ok(homeReads() > before, 'an old copy is read again');
    assert.deepEqual(errors, []);
    console.log('tab reads ok');
  } finally {
    await browser.close();
    close();
  }
})().catch(error => { console.error(error); process.exit(1); });
