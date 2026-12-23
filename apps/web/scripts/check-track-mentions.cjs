// The line under a track's stats: one mention opens its own page, more than one opens the app.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { setup, serve, close } = require('./fixture-catalog.cjs');

const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-svelte-mentions';

async function verify(browser, origin, width) {
  const { page, errors } = await setup(browser, width, 900, { phone: width < 500 });
  try {
    await page.goto(origin);
    const track = await page.getByTestId('home-track-row').first().locator('a[href^="/track/"]').first().getAttribute('href');
    await page.goto(origin + track);
    const line = page.locator('.mentions');
    await line.waitFor();
    assert.equal(await line.getByRole('link', { name: '1 document on leaflet.pub' }).getAttribute('href'), 'https://leaflet.pub/p/did:plc:listener/3mbuatofkdk2i');
    assert.equal(await line.getByRole('link', { name: 'teal.fm' }).getAttribute('href'), 'https://teal.fm');
    await page.screenshot({ path: path.join(output, `${width}-track-mentions.png`) });
    assert.deepEqual(errors, []);
    console.log(`one mention opens its own page at ${width}px`);
  } finally { await page.context().close(); }
}
(async () => {
  await require('node:fs/promises').mkdir(output, { recursive: true });
  const origin = await serve();
  const browser = await chromium.launch();
  try { for (const width of [390, 1280]) await verify(browser, origin, width); }
  finally { await browser.close(); close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
