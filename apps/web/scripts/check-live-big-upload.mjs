// Uploads a small mp3 and a WAV just over what the account's PDS takes to live plyr.fm, on a desktop and a
// phone width. The small one has to end up on the PDS. The big one has to say up front that plyr.fm will hold
// it, never be sent to the PDS, and still publish and be playable. Run by hand (CHECKS=big-upload): it sends
// about 200 MB. Everything it made is deleted afterwards.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: origin } = process.env;
const api = 'https://api.plyr.fm';
const collection = 'fm.plyr.track';
// the track record's own limit for audioBlob
const lexiconLimit = 104_857_600;
const marker = `live big upload check ${new Date().toISOString()}`;

async function json(url, init) {
  const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000) });
  assert.ok(response.ok, `${new URL(url).pathname} returned HTTP ${response.status}`);
  return response.json();
}
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-loglevel', 'error', ...args, '-y']);

const account = await browserAccount(handle, password, origin);
const xrpc = method => new URL('/xrpc/com.atproto.' + method, account.pds).href;
const post = (value, token) => ({ method: 'POST', body: JSON.stringify(value), headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) } });
const scratch = await mkdtemp(path.join(tmpdir(), 'plyr-big-'));
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
const errors = [];
let session, stage = 'making the files';

async function publish(page, sent, file, title, big) {
  await page.goto(app + '/upload');
  await page.getByLabel('audio file', { exact: true }).setInputFiles(file);
  const held = page.getByText('too big for your account, so plyr.fm will hold this one for you.');
  await page.getByRole('textbox', { name: 'title', exact: true }).fill(title);
  if (big) await held.waitFor();
  sent.length = 0;
  await page.getByRole('button', { name: 'upload', exact: true }).click();
  if (!big) assert.equal(await held.count(), 0, 'a small file must not be called too big');
  const done = page.getByRole('heading', { name: `${title} is up`, exact: true });
  const failed = page.getByRole('heading', { name: `${title} didn't upload`, exact: true });
  await done.or(failed).waitFor({ timeout: 300_000 });
  assert.ok(await done.isVisible(), `the page says it did not upload: ${await page.locator('main').innerText().catch(() => '')}`.slice(0, 400));

  const { records } = await json(xrpc('repo.listRecords') + '?' + new URLSearchParams({ repo: session.did, collection, limit: '100' }));
  const record = records.find(item => item.value.title === title);
  assert.ok(record, 'the record was not created');
  const { audioBlob, audioUrl } = record.value;
  if (big) {
    assert.equal(sent.length, 0, `the big file must not go to the PDS (${sent.join(', ')})`);
    assert.ok(audioUrl && !audioBlob, 'the record of a file only plyr.fm holds has a url and no blob');
  } else assert.ok(audioBlob, 'the original of a small file belongs on the PDS');
  await json(api + '/xrpc/fm.plyr.unspecced.awaitRecord?' + new URLSearchParams({ uri: record.uri, cid: record.cid, timeoutMs: '8000' }));
  const { availability } = await json(api + '/xrpc/fm.plyr.unspecced.getPlayback?' + new URLSearchParams({ uri: record.uri }));
  assert.equal(availability.status, 'available', 'it must be playable once it is up');
  const audio = await fetch(availability.delivery.url, { headers: { range: 'bytes=0-1023' }, signal: AbortSignal.timeout(20_000) });
  assert.ok(audio.ok, `its audio answered HTTP ${audio.status}`);
  await audio.arrayBuffer();
}

try {
  const { blobUploadLimit } = await json(xrpc('server.describeServer'));
  const limit = Math.min(blobUploadLimit ?? lexiconLimit, lexiconLimit);
  const small = path.join(scratch, 'small.mp3'), big = path.join(scratch, 'big.wav');
  ffmpeg('-f', 'lavfi', '-i', 'sine=f=330:d=30', '-ac', '2', '-b:a', '192k', small);
  // 44.1 kHz, 16 bit, stereo: 176,400 bytes a second
  ffmpeg('-f', 'lavfi', '-i', `sine=f=220:r=44100:d=${Math.ceil((limit + 2_000_000) / 176_400)}`, '-ac', '2', '-c:a', 'pcm_s16le', big);
  const { size } = await stat(big);
  assert.ok(size > limit, 'the big file is not over the limit');
  console.log(`the PDS takes ${blobUploadLimit ?? 'an unsaid number of'} bytes; the big file is ${size}`);
  session = await json(xrpc('server.createSession'), post({ identifier: handle, password }));

  for (const [name, viewport] of [['desktop', { width: 1280, height: 900 }], ['phone', { width: 390, height: 850 }]]) {
    const context = await browser.newContext({ viewport, hasTouch: name === 'phone', serviceWorkers: 'block' });
    await context.route('https://jams.next.plyr.fm/v1/playback/join', route => route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    page.on('dialog', dialog => dialog.accept());
    const sent = [];
    page.on('request', request => { if (request.method() === 'POST' && request.url().startsWith(xrpc('repo.uploadBlob'))) sent.push(request.headers()['content-type']); });
    let consented = false;
    try {
      await page.goto(app + '/upload');
      await account.signIn(page, label => { stage = `${name}: ${label}`; });
      consented = true;
      await page.waitForURL(app + '/upload');
      for (const [file, kind] of [[small, 'small'], [big, 'big']]) {
        stage = `${name}: the ${kind} file`;
        const start = Date.now();
        await publish(page, sent, file, `${marker} ${name} ${kind}`, kind === 'big');
        console.log(`${name}: the ${kind} file is up and playable, ${Math.round((Date.now() - start) / 1000)}s`);
      }
    } catch (error) { errors.push(new Error(`failed at ${stage}: ${error.message}`)); }
    finally {
      if (consented) await account.signOut(page, '/settings').catch(error => console.warn(`sign-out did not finish: ${error.message.split('\n')[0]}`));
      await context.close().catch(() => {});
    }
  }
} catch (error) { errors.push(new Error(`failed at ${stage}: ${error.message}`)); }
finally {
  await browser.close().catch(() => {});
  await rm(scratch, { recursive: true, force: true });
  try {
    if (session) {
      const { records } = await json(xrpc('repo.listRecords') + '?' + new URLSearchParams({ repo: session.did, collection, limit: '100' }));
      for (const record of records.filter(item => String(item.value.title ?? '').startsWith(marker))) {
        await json(xrpc('repo.deleteRecord'), post({ repo: session.did, collection, rkey: record.uri.split('/').pop() }, session.accessJwt));
      }
      console.log('deleted the test tracks');
    }
  } catch (error) { errors.push(new Error(`cleanup failed (${error.message})`)); }
}
if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join('; '));
