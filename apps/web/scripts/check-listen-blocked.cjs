// A closed track a listener can't hear says exactly why, and when signing in is the fix, the words "sign in" are the way
// there and back to the track: on the track and in now playing, and from a row as one toast that leaves the row and the
// dock their size, on a phone and a desktop. A track whose file is damaged says that instead, in the same places.
const preview = require('./preview.cjs');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { tracks, setup, serve, close } = require('./fixture-catalog.cjs');
const { method, names } = require('./xrpc-fixture.cjs');

const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-listen-blocked';
const closed = tracks[0];
const space = `at://${closed.artist.did}/space/fm.plyr.next.audio/supporters/${closed.artist.did}/fm.plyr.track/${closed.record.rkey}`;
const gated = { status: 'gated', space: { record: space } };
const unsupported = 'your account’s hosting provider doesn’t support private tracks yet, so this track can’t play for you.';

(async () => {
  const base = await serve();
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const failures = [];
  try {
    for (const [width, height, phone] of [[390, 844, true], [1280, 860, false]]) {
      for (const scheme of preview.schemes) {
        const label = `${width} ${scheme}`;
        const { context, page, errors } = await setup(browser, width, height, { phone, scheme });
        let availability = gated;
        try {
          await page.route('https://api.plyr.fm/**', async route => {
            const url = new URL(route.request().url());
            if (method(url) !== 'getPlayback' || !names(url, closed.id)) return route.fallback();
            await route.fulfill({ json: { object: 'playback', track_id: closed.id, record: closed.record, availability } });
          });
          await page.goto(`${base}/track/${closed.id}`);
          await page.locator('article').getByRole('button', { name: 'Play', exact: true }).click();
          const dock = page.getByTestId('player-dock');
          const onTrack = page.locator('main').getByRole('link', { name: 'sign in', exact: true });
          await onTrack.waitFor();
          const link = onTrack;
          assert.equal(await dock.getByRole('status').count(), 0, `${label}: the dock keeps the artist, not the reason`);
          assert.equal(await page.getByTestId('toast').count(), 0, `${label}: the track's own page says why, so no toast`);
          const target = new URL(await link.getAttribute('href'), base);
          assert.equal(target.pathname, '/login', `${label}: the track links to sign in`);
          assert.equal(target.searchParams.get('return_to'), `/track/${closed.id}`, `${label}: signing in comes back to the track`);
          assert.equal(await onTrack.count(), 1, `${label}: the track itself offers sign in`);
          await onTrack.evaluate(node => node.scrollIntoView({ block: 'center' }));
          await preview(page, { path: path.join(output, `sign-in-track-${width}-${scheme}.png`) });
          if (!phone) {
            await link.click();
            await page.waitForURL(url => url.pathname === '/login');
            assert.equal(new URL(page.url()).searchParams.get('return_to'), `/track/${closed.id}`, `${label}: pressing it opens sign in`);
            await page.goBack();
            await page.locator('article').waitFor();
          }
          // the host-can't-hold-access copy renders in the same places with no link: swap it in to see it laid out
          await page.locator('[role=status]').evaluateAll((nodes, text) => nodes.forEach(node => { if (/sign in to play/.test(node.textContent)) node.replaceChildren(text); }), unsupported);
          await preview(page, { path: path.join(output, `unsupported-host-track-${width}-${scheme}.png`) });
          if (phone) {
            await page.reload();
            await page.locator('article').getByRole('button', { name: 'Play', exact: true }).click();
            await link.waitFor();
            await page.getByRole('button', { name: 'Open now playing' }).click();
            const sheet = page.getByRole('dialog');
            await sheet.getByRole('link', { name: 'sign in', exact: true }).waitFor();
            await page.waitForTimeout(600);
            await preview(page, { path: path.join(output, `sign-in-now-playing-${width}-${scheme}.png`) });
          }
          // a press on a row in a list says why in one toast: the row nudges but never grows to hold the reason
          await page.goto(`${base}/u/${closed.artist.did}`);
          const row = page.locator(`main [data-track-id="${closed.id}"]`).first();
          const before = (await row.boundingBox()).height;
          await row.getByTestId('track-play-control').click();
          const toast = page.getByTestId('toast').filter({ hasText: 'this track requires an account' });
          await toast.waitFor();
          assert.match(await toast.innerText(), /sign in ›/, `${label}: the toast offers sign in`);
          assert.equal(await row.getByRole('status').count(), 0, `${label}: the row holds no reason`);
          assert.equal((await row.boundingBox()).height, before, `${label}: the row keeps its height`);
          assert.equal(await dock.getByRole('status').count(), 0, `${label}: the dock keeps the artist`);
          await row.evaluate(node => node.scrollIntoView({ block: 'center' }));
          await preview(page, { path: path.join(output, `sign-in-row-toast-${width}-${scheme}.png`) });
          await toast.getByRole('button').click();
          await page.waitForURL(url => url.pathname === '/login');
          assert.equal(new URL(page.url()).searchParams.get('return_to'), `/track/${closed.id}`, `${label}: the toast's sign in comes back to the track`);
          availability = { status: 'damaged' };
          await page.goto(`${base}/track/${closed.id}`);
          await page.locator('article').getByRole('button', { name: 'Play', exact: true }).click();
          const damaged = page.locator('main').getByRole('status').filter({ hasText: 'this track’s file is damaged, so it can’t play' });
          await damaged.waitFor();
          assert.equal(await page.getByTestId('toast').count(), 0, `${label}: the damaged track's own page says why, so no toast`);
          await damaged.evaluate(node => node.scrollIntoView({ block: 'center' }));
          await preview(page, { path: path.join(output, `damaged-track-${width}-${scheme}.png`) });
          await page.goto(`${base}/u/${closed.artist.did}`);
          await row.getByTestId('track-play-control').click();
          await page.getByTestId('toast').filter({ hasText: 'this track’s file is damaged' }).waitFor();
          assert.equal((await row.boundingBox()).height, before, `${label}: a damaged track's row keeps its height`);
          await preview(page, { path: path.join(output, `damaged-row-toast-${width}-${scheme}.png`) });
          assert.deepEqual(errors, [], `${label}: no page errors`);
          console.log(`${label}: a signed-out press says why on the track, and from a row in one toast with sign in, rows and dock unchanged`);
        } catch (error) {
          failures.push(error);
          await page.screenshot({ path: path.join(output, `failure-${width}-${scheme}.png`) }).catch(() => {});
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
    close();
  }
  if (failures.length) { for (const failure of failures) console.error(failure.message); process.exit(1); }
})();
