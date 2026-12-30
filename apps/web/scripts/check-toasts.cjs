// A message is seen and can be pressed wherever it turns up: bottom middle above the player on wide windows, top middle
// on phones, and over whatever is open. Now playing and the sheets are modal, so anything left outside them is dead.
const assert = require('node:assert/strict');
const playwright = require('playwright');
const { setup, tracks, serve, sideBySide, close } = require('./fixture-catalog.cjs');

const near = (a, b, words) => assert.ok(Math.abs(a - b) <= 2, `${words}: ${a}, wanted ${b}`);

async function verify(browser, origin, width, scheme) {
  const phone = width <= 720, height = phone ? 844 : 900, label = `${width}px ${scheme}`;
  const { context, page, errors } = await setup(browser, width, height, { phone, scheme });
  try {
    await context.addInitScript(() => {
      // messages stay up long enough for a slow machine to look at them
      const later = window.setTimeout;
      window.setTimeout = (run, wait, ...rest) => later(run, wait === 3000 ? 40_000 : wait, ...rest);
      Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true });
    });
    const toasts = page.getByTestId('toast'), dock = page.getByTestId('player-dock'), now = page.getByRole('dialog', { name: 'Now playing' });
    const where = async (toast, floor, when) => {
      await toast.waitFor();
      // it slides in, and a slow machine can hold still before the first step: look until it's there
      const off = box => phone ? box.y - 12 : box.y + box.height - (floor - 24);
      let box = await toast.boundingBox();
      for (let look = 0; look < 60 && Math.abs(off(box)) > 2; look++) { await page.waitForTimeout(150); box = await toast.boundingBox(); }
      near(box.x + box.width / 2, width / 2, `${label}, ${when}: in the middle`);
      if (phone) near(box.y, 12, `${label}, ${when}: at the top`);
      else near(box.y + box.height, floor - 24, `${label}, ${when}: just above the bottom`);
      assert.ok(await toast.evaluate(node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        // a message with nothing to press lets touches through, so it takes them only for this look
        node.style.pointerEvents = 'auto';
        const seen = node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        node.style.pointerEvents = '';
        return seen;
      }), `${label}, ${when}: nothing covers it`);
    };

    await page.goto(origin);
    const rows = page.getByTestId('home-track-row');
    await rows.nth(0).getByTestId('track-play-control').click();
    await dock.waitFor();
    const queued = toasts.filter({ hasText: tracks[1].metadata.title });
    await rows.nth(1).getByRole('button', { name: /add .* to queue/i }).click();
    await where(queued, (await dock.boundingBox()).y, 'on a page');

    // a message already up stays up when now playing opens over the page, and its button works there
    await dock.getByRole('button', { name: 'Open now playing' }).click();
    await now.waitFor();
    await where(queued, height, 'when now playing opens');
    await queued.getByRole('button', { name: /view queue/ }).click();
    await now.waitFor({ state: 'hidden' });
    if (phone) await page.waitForURL(url => url.pathname === '/queue');
    else await page.getByTestId('queue-panel').waitFor();

    await dock.getByRole('button', { name: 'Open now playing' }).click();
    const copied = toasts.filter({ hasText: 'link copied' }).first();
    await now.getByRole('button', { name: /^share track/i }).click();
    await where(copied, height, 'from now playing');
    await page.keyboard.press('Escape');
    await now.waitFor({ state: 'hidden' });
    await where(copied, (await dock.boundingBox()).y, 'when now playing closes');

    // a sheet that goes away without closing leaves the message behind
    await dock.getByRole('button', { name: 'Open now playing' }).click();
    await now.getByRole('button', { name: /^share track/i }).click();
    await copied.waitFor();
    await now.evaluate(dialog => dialog.remove());
    await copied.waitFor();
    assert.deepEqual(errors, []);
    console.log(`${label}: messages show in the middle, over now playing, pressable, and outlive what they were shown over`);
  } finally {
    await context.close();
  }
}

(async () => {
  const origin = await serve();
  const browser = await playwright[process.env.BROWSER || 'chromium'].launch();
  try {
    await sideBySide([390, 1280].flatMap(width => ['light', 'dark'].map(scheme => () => verify(browser, origin, width, scheme))));
  } finally {
    await browser.close();
    close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
