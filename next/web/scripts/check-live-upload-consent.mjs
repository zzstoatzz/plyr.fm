import assert from 'node:assert/strict';
import { chromium } from 'playwright';

import { app, browserAccount } from './live-browser-account.mjs';
const coordinator = 'https://jams.next.plyr.fm';
const authorizer = coordinator + '/v1/uploads/authorize';
const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: pdsUrl } = process.env;
const { pds, signIn, signOut } = await browserAccount(handle, password, pdsUrl);

function wave(name) {
  const bytes = Buffer.alloc(8044);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28); bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  return { name, mimeType: 'audio/wav', buffer: bytes };
}

async function verify(browser, width, album) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width === 390, hasTouch: width === 390, serviceWorkers: 'block' });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  let stage = 'guarding publication';
  let failure;
  let consented = false;
  let originals = 0;
  const destination = album ? '/upload?mode=album' : '/upload';
  const forbidden = [];
  const pdsResponses = [];
  const pdsStages = new Set(['/.well-known/oauth-authorization-server', '/oauth/par', '/oauth/authorize', '/oauth/token', '/oauth/revoke']);
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.origin === pds.origin && pdsStages.has(url.pathname)) pdsResponses.push(url.pathname + ' ' + response.status());
    else if (url.origin === 'https://public.api.bsky.app' && url.pathname === '/xrpc/com.atproto.identity.resolveHandle') pdsResponses.push('handle lookup ' + response.status());
  });
  try {
    await context.route('**/xrpc/**', route => {
      const { pathname } = new URL(route.request().url());
      // the original goes to the PDS as a blob before admission; answer for it so the test account keeps nothing
      if (route.request().method() === 'POST' && pathname === '/xrpc/com.atproto.repo.uploadBlob') {
        originals++;
        const size = route.request().postDataBuffer()?.length ?? 0;
        return route.fulfill({ json: { blob: { $type: 'blob', ref: { $link: 'bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku' }, mimeType: 'audio/wav', size } } });
      }
      if (route.request().method() === 'POST' && /^\/xrpc\/com\.atproto\.(repo|space|memberspace)\./.test(pathname)) {
        forbidden.push(pathname);
        return route.abort();
      }
      return route.continue();
    });
    await context.route('**/v1/uploads/**', route => route.request().url() === authorizer ? route.continue() : route.abort());

    stage = 'opening signed-out upload';
    await page.goto(app + destination, { waitUntil: 'domcontentloaded' });
    await signIn(page, next => { stage = next; });
    consented = true;
    stage = 'returning to the original upload form';
    await page.waitForURL(app + destination);
    if (album) {
      await page.getByRole('textbox', { name: 'album name' }).fill('browser fixture');
      await page.getByLabel('audio files', { exact: true }).setInputFiles([wave('first.wav'), wave('second.wav')]);
      assert.equal(await page.getByRole('textbox', { name: 'title for track 2' }).inputValue(), 'second');
    } else {
      await page.getByLabel('audio file', { exact: true }).setInputFiles(wave('single.wav'));
      // the calmer upload page (#3160) names the picked file without its size
      await page.getByText('single.wav', { exact: true }).waitFor();
    }
    // a wav fits a blob, so the artist's PDS keeps the original and there is nothing to agree to
    assert.equal(await page.getByRole('checkbox', { name: 'use plyr.fm storage' }).count(), 0);

    stage = 'checking upload authority from the browser';
    const blocked = page.waitForEvent('requestfailed', { predicate: request => request.method() === 'POST' && /^\/v1\/uploads\/[a-f0-9]{64}\/[a-f0-9-]+$/.test(new URL(request.url()).pathname) }).catch(() => undefined);
    const [admission] = await Promise.all([
      page.waitForResponse(response => response.url() === authorizer && response.request().method() === 'POST'),
      page.getByRole('button', { name: album ? 'upload album' : 'upload', exact: true }).click()
    ]);
    if (!admission.ok()) throw new Error(`upload admission returned HTTP ${admission.status()}`);
    assert.ok(await blocked, 'transfer start did not reach the browser guard');
    assert.deepEqual(forbidden, [], 'no repository or Space mutation was attempted');
    assert.ok(originals >= 1, 'the original went to the PDS before admission');
  } catch (error) {
    const detail = stage === 'checking upload authority from the browser' && error.message.startsWith('upload admission returned HTTP') ? `: ${error.message}` : '';
    if (pdsResponses.length) console.error(pdsResponses.join(', '));
    const at = page.isClosed() ? undefined : new URL(page.url());
    // where the browser ended up; query strings only on the app (the PDS's carry the request handle)
    const where = at ? ` on ${at.origin}${at.pathname}${at.origin === app ? at.search : ''}` : '';
    failure = new Error(`${width}px failed at ${stage}${where} (${error.name}: ${error.message.split('\n')[0]})${detail}`);
  } finally {
    try {
      if (consented) await signOut(page, destination);
    } catch (error) {
      const cleanup = new Error(`${width}px failed to revoke the browser session (${error.name})`);
      failure = failure ? new AggregateError([failure, cleanup], 'browser check and cleanup failed') : cleanup;
    } finally { await context.close(); }
  }
  if (failure) throw failure;
  console.log(`${width}px ${album ? 'album' : 'track'}: OAuth return, upload admission, and sign-out passed`);
}

const browser = await chromium.launch();
try {
  await verify(browser, 390, false);
  await verify(browser, 1280, true);
} finally {
  await browser.close();
}
