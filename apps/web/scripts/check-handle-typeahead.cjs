// The handle typeahead on sign in, at phone size with a finger: nothing is asked under two characters, the list
// stays up between keystrokes, a lift on a row fills the field without signing in and shuts the list, a scroll
// through the list picks nothing, and clearing then typing the same handle opens the list again.
const preview = require('./preview.cjs');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { setup, serve, close } = require('./fixture-catalog.cjs');

const actors = [
  { did: 'did:plc:a', handle: 'waowinusa.bsky.social', displayName: 'Waew Maneerat', avatar: 'https://panel-fixture.invalid/art/1.jpg' },
  { did: 'did:plc:b', handle: 'waowwwww.bsky.social', displayName: 'waowww', avatar: 'https://panel-fixture.invalid/art/2.jpg' },
  { did: 'did:plc:c', handle: 'waow.tech' },
  { did: 'did:plc:d', handle: 'a-really-long-handle-for-testing-overflow.waow.example.com', displayName: 'someone with a very long display name indeed' },
];

(async () => {
  const origin = await serve();
  const browser = await chromium.launch();
  try {
    for (const scheme of preview.schemes) {
      const { page, errors } = await setup(browser, 390, 844, { phone: true, scheme });
      const asked = [];
      await page.route('https://typeahead.waow.tech/**', async route => {
        asked.push(new URL(route.request().url()).searchParams.get('q'));
        await new Promise(resolve => setTimeout(resolve, 150));
        await route.fulfill({ json: { actors } });
      });
      await page.goto(origin + '/login');
      const input = page.locator('#account-handle');
      const list = page.locator('#account-matches');
      const options = page.getByRole('option');
      await input.tap();
      await input.pressSequentially('w');
      await page.waitForTimeout(400);
      assert.deepEqual(asked, [], 'one character asks nothing');

      const before = await input.boundingBox();
      await input.pressSequentially('aow');
      await options.first().waitFor();
      assert.equal((await input.boundingBox()).y, before.y, 'the field stays put when the list opens');
      const shown = [];
      const watch = setInterval(() => { void list.isVisible().then(visible => shown.push(visible)).catch(() => {}); }, 20);
      await input.pressSequentially('in', { delay: 60 });
      await page.waitForTimeout(500);
      clearInterval(watch);
      assert.ok(shown.length > 5 && shown.every(Boolean), 'the list never blinks shut between keystrokes');

      const row = await options.first().boundingBox();
      assert.ok(row.height <= 64, `rows stay compact (${row.height}px)`);
      const face = await options.first().locator('.avatar').boundingBox();
      assert.ok(face.width <= 40 && face.height <= 40, `faces stay small (${face.width}x${face.height})`);
      await preview(page, { path: `${process.env.SCREENS_OUTPUT || '/tmp'}/typeahead-${scheme}.png` }).catch(() => {});

      // a finger that moves off the row before lifting picks nothing
      const second = await options.nth(1).boundingBox();
      const cdp = await page.context().newCDPSession(page);
      const at = (x, y) => [{ x, y }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(second.x + 40, second.y + second.height / 2) });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(second.x + 40, second.y + second.height * 3) });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(200);
      assert.equal(await input.inputValue(), 'waowin', 'a finger that slid away picked nothing');

      await page.touchscreen.tap(row.x + 40, row.y + row.height / 2);
      await page.waitForTimeout(300);
      assert.equal(await input.inputValue(), 'waowinusa.bsky.social', 'the lift filled the field');
      assert.equal(new URL(page.url()).pathname, '/login', 'picking did not start sign-in');
      assert.ok(await list.isHidden(), 'the list shut after the pick');

      // by its place, like the rows: the button leaves as soon as it works, and locator.tap() then taps again
      const clear = await page.getByRole('button', { name: 'clear handle' }).boundingBox();
      await page.touchscreen.tap(clear.x + clear.width / 2, clear.y + clear.height / 2);
      await page.waitForFunction(() => document.querySelector('#account-handle').value === '', null, { timeout: 5_000 });
      await input.pressSequentially('waowinusa.bsky.social');
      await options.first().waitFor();
      assert.ok(await list.isVisible(), 'typing the picked handle again opens the list');
      assert.deepEqual(errors, []);
      await page.context().close();
    }
    console.log('handle typeahead: ok');
  } finally {
    await browser.close();
    close();
  }
})().catch(error => { console.error(error); process.exit(1); });
