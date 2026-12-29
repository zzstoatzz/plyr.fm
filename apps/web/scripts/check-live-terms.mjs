import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

// The deployed terms prompt, signed in: the coordinator's answer is changed to say the account accepted older
// terms (the dedicated account has accepted the current ones), so the real prompt shows, steps aside on the
// privacy page, comes back, and a real accept (kept as the first one) closes it.
const coordinator = 'https://jams.next.plyr.fm';
const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-live-playback';
const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: pdsUrl } = process.env;
const account = await browserAccount(handle, password, pdsUrl);
await mkdir(output, { recursive: true });
const browser = await chromium.launch();
let stage = 'starting';
try {
  for (const width of [1280, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 850 }, isMobile: width === 390, hasTouch: width === 390, serviceWorkers: 'block' });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    let consented = false;
    const accepts = [];
    try {
      await context.route('https://jams.next.plyr.fm/v1/playback/join', route => route.abort());
      await context.route(coordinator + '/v1/terms', async route => {
        const body = route.request().postDataJSON();
        const response = await route.fetch();
        const status = await response.json();
        if (body.accept) { accepts.push(body); return route.fulfill({ response, json: status }); }
        return route.fulfill({ response, json: { ...status, accepted: '2026-08-04' } });
      });
      stage = `${width}: signing in`;
      await page.goto(app + '/upload', { waitUntil: 'domcontentloaded' });
      await account.signIn(page, label => { stage = `${width}: ${label}`; });
      consented = true;
      await page.waitForURL(app + '/upload');
      stage = `${width}: waiting for the prompt`;
      const prompt = page.getByRole('dialog', { name: "plyr.fm's terms changed" });
      await prompt.waitFor();
      await page.screenshot({ path: path.join(output, `terms-${width}.png`) });
      stage = `${width}: reading the privacy policy`;
      await prompt.getByRole('link', { name: 'privacy policy' }).click();
      await page.waitForURL(app + '/privacy');
      await prompt.waitFor({ state: 'hidden' });
      await page.goBack();
      await prompt.waitFor();
      stage = `${width}: accepting`;
      await prompt.getByRole('button', { name: 'accept' }).click();
      await prompt.waitFor({ state: 'hidden' });
      assert.equal(accepts.length, 1, 'one accept request');
      assert.match(accepts[0].accept, /^\d{4}-\d{2}-\d{2}$/);
      assert.equal(accepts[0].source, 'web');
    } catch (error) {
      await page.screenshot({ path: path.join(output, `terms-${width}-failed.png`) }).catch(() => {});
      // a prompt that isn't there says little: name the page and whatever else is open over it
      const open = await page.locator('dialog[open]').evaluateAll(all => all.map(dialog => dialog.querySelector('h2')?.textContent)).catch(() => []);
      throw new Error(`terms prompt failed at ${stage}, on ${page.url()}, open: ${open.join(', ') || 'nothing'}: ${error.message}`);
    } finally {
      if (consented) await account.signOut(page, '/settings').catch(() => {});
      await context.unrouteAll({ behavior: 'ignoreErrors' });
      await context.close();
    }
  }
  console.log('terms prompt: shows signed in, steps aside on the legal pages, and closes on accept (1280 and 390)');
} finally {
  await browser.close();
}
