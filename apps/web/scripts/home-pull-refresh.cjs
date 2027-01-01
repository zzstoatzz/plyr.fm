const assert = require('node:assert/strict');
const path = require('node:path');
const preview = require('./preview.cjs');
const { tracks, setup } = require('./fixture-catalog.cjs');

// Drags a finger down the page with CDP touch events, since Playwright only taps.
async function drag(page, cdp, distance, steps = 12, hold) {
  const x = 200, y = 220;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + distance * i / steps }] });
    await page.waitForTimeout(16);
  }
  if (hold) await hold();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function homePullRefresh(browser, origin, output) {
  for (const scheme of ['light', 'dark']) {
    const { context, page, errors } = await setup(browser, 390, 844, { phone: true, scheme });
    try {
      const fresh = { ...tracks[1], id: tracks[1].id + '-fresh', metadata: { ...tracks[1].metadata, title: 'a brand new upload' } };
      let reads = 0;
      await page.route(/^https:\/\/api\.plyr\.fm\/xrpc\/fm\.plyr\.unspecced\.listTracks(?:\?|$)/, route => {
        if (new URL(route.request().url()).searchParams.has('cursor')) return route.fallback();
        reads++;
        return route.fulfill({ json: { data: reads > 1 ? [fresh, ...tracks.slice(0, 3)] : tracks.slice(0, 3), has_more: false } });
      });
      await page.addInitScript(() => {
        const NativeAudio = window.Audio;
        window.Audio = class extends NativeAudio { constructor() { super(); (window.fixtureAudio ??= []).push(this); } };
      });
      // drawn slowly, as on an old phone
      if (scheme === 'dark') await page.addInitScript(() => {
        const nextFrame = window.requestAnimationFrame.bind(window);
        window.requestAnimationFrame = draw => setTimeout(() => nextFrame(draw), 120);
        window.cancelAnimationFrame = id => clearTimeout(id);
      });
      await page.goto(origin);
      const rows = page.getByTestId('home-track-row');
      await rows.first().waitFor();
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY), 'contain', "home turns off the phone browser's own pull-to-reload");
      const cdp = await context.newCDPSession(page);
      const pulledPast = distance => page.waitForFunction(distance => new DOMMatrix(getComputedStyle(document.querySelector('[data-testid="pull-refresh"] > .content')).transform).m42 > distance, distance);
      // the spring back can pass the top and return, so it has settled once it stays there
      const settled = async () => {
        await page.evaluate(() => { window.fixtureSettled = undefined; });
        await page.waitForFunction(() => {
          const moved = document.querySelector('[data-testid="pull-refresh"] > .content').style.transform;
          if (moved) window.fixtureSettled = undefined;
          else window.fixtureSettled ??= performance.now();
          return !moved && performance.now() - window.fixtureSettled > 400;
        }, undefined, { polling: 20 });
      };

      // drawn before it's let go, or "back at the top" would be read before the page moved
      await drag(page, cdp, 40, 12, () => pulledPast(0));
      await settled();
      assert.equal(reads, 1, 'a short pull springs back without refreshing');

      await drag(page, cdp, 220, 16, async () => {
        await pulledPast(60); // the page follows the finger down
        await preview(page, { path: path.join(output, `390-${scheme}-pull-refresh.png`), clip: { x: 0, y: 0, width: 390, height: 300 } });
      });
      await page.getByRole('status').filter({ hasText: '1 new track' }).waitFor();
      assert.equal(reads, 2, 'letting go past the line refreshes once');
      await rows.first().getByRole('link', { name: 'a brand new upload', exact: true }).waitFor();
      assert.equal(await rows.count(), 4);

      // caught while the gap is still closing: that has to refresh too
      await page.waitForFunction(() => new DOMMatrix(document.querySelector('[data-testid="pull-refresh"] > .content').style.transform).m42 < 45, undefined, { polling: 20 });
      await drag(page, cdp, 220);
      await page.getByRole('status').filter({ hasText: 'up to date' }).waitFor();
      assert.equal(reads, 3, 'a pull that starts while the last one is closing refreshes');
      await settled();

      await rows.nth(1).getByRole('button', { name: `Play ${tracks[0].metadata.title}`, exact: true }).click();
      const playing = () => page.evaluate(() => (window.fixtureAudio ?? []).some(audio => !audio.paused && audio.currentTime > 0.3));
      await page.waitForFunction(() => (window.fixtureAudio ?? []).some(audio => !audio.paused && audio.currentTime > 0.3));
      const again = page.waitForRequest(/unspecced\.listTracks/);
      await drag(page, cdp, 220);
      await again;
      await page.getByRole('status').filter({ hasText: 'up to date' }).waitFor();
      assert.ok(await playing(), 'refreshing keeps the audio playing');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
}

module.exports = homePullRefresh;
