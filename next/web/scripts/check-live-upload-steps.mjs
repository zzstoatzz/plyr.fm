// Uploads two tracks to live plyr.fm as the dedicated test account and watches the ring pill say each
// step: a small mp3 with a cover goes straight to the PDS (reading, audio, cover, record...), and a WAV
// goes through plyr.fm (original, cover, a measured percent, converting, record, live). Saves a picture
// of the pill at every change, the words in order, and a video of the whole run. Fails if the pill
// falls back to a made-up number or skips the steps. Everything it made is deleted afterwards.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: origin } = process.env;
const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-live-upload-steps';
const marker = `live upload steps check ${new Date().toISOString()}`;

const request = (url, init) => fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000) });
async function json(url, init) {
  const response = await request(url, init);
  assert.ok(response.ok, `${new URL(url).pathname} returned HTTP ${response.status}`);
  return response.json();
}
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-loglevel', 'error', ...args, '-y']);

const account = await browserAccount(handle, password, origin);
const xrpc = method => new URL('/xrpc/com.atproto.' + method, account.pds).href;
const post = (value, token) => ({ method: 'POST', body: JSON.stringify(value), headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) } });
await mkdir(output, { recursive: true });
const scratch = await mkdtemp(path.join(tmpdir(), 'plyr-steps-'));
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
const errors = [], runs = {};
let session, page, context, consented = false, stage = 'making the files';

/** Watches the pill until the job is up, saving a picture each time its label changes. The words come from
 * the page itself, read every frame, since a step can pass quicker than a screenshot. */
async function watch(name) {
  const pill = page.locator('.job-pill');
  const words = [];
  let frame = 0;
  await page.evaluate(() => { window.__pillWords = []; });
  for (const deadline = Date.now() + 10 * 60_000; Date.now() < deadline;) {
    const label = await pill.locator('.label, .what strong').first().textContent({ timeout: 1000 }).catch(() => undefined);
    const grown = await pill.locator('.pill.grown').count().catch(() => 0);
    const word = grown ? 'up' : label?.trim();
    if (word && word !== words.at(-1)?.word) {
      words.push({ word, at: Date.now() });
      await pill.screenshot({ path: path.join(output, `${name}-${String(++frame).padStart(2, '0')}.png`), timeout: 2000 }).catch(() => {});
    }
    if (grown) break;
    // the panel, once, while the WAV converts: its row says the step too
    if (name === 'wav' && word === 'converting' && !runs.panel) {
      runs.panel = true;
      await pill.locator('button.pill').click();
      const panel = await pill.locator('.panel').boundingBox().catch(() => null), button = await pill.locator('button.pill').boundingBox().catch(() => null);
      if (panel && button) {
        const x = Math.min(panel.x, button.x) - 8, y = panel.y - 8;
        await page.screenshot({ path: path.join(output, 'wav-panel.png'), clip: { x, y, width: Math.max(panel.x + panel.width, button.x + button.width) - x + 8, height: button.y + button.height - y + 8 } }).catch(() => {});
      }
      await pill.locator('button.pill').click();
    }
    await page.waitForTimeout(120);
  }
  const seen = await page.evaluate(() => window.__pillWords);
  return { frames: words, words: seen.length ? seen : words };
}

/** Starts one upload from the form, then goes home, where the pill carries it. */
async function upload(file, cover, title) {
  await page.locator('form:not([inert])').filter({ has: page.getByLabel('audio file', { exact: true }) }).waitFor();
  await page.getByLabel('audio file', { exact: true }).setInputFiles(file);
  await page.getByLabel('cover image', { exact: true }).setInputFiles(cover);
  await page.getByRole('textbox', { name: 'title', exact: true }).fill(title);
  await page.getByRole('button', { name: 'upload', exact: true }).click();
  await page.locator('a.brand').click();
}

try {
  const mp3 = path.join(scratch, 'small.mp3'), wav = path.join(scratch, 'big.wav'), png = path.join(scratch, 'cover.png');
  ffmpeg('-f', 'lavfi', '-i', 'sine=f=330:d=90', '-ac', '2', '-b:a', '320k', mp3);
  ffmpeg('-f', 'lavfi', '-i', 'anoisesrc=d=90:c=pink:a=0.2', '-f', 'lavfi', '-i', 'sine=f=220:d=90', '-filter_complex', 'amix=inputs=2,pan=stereo|c0=c0|c1=c0', '-ar', '44100', wav);
  ffmpeg('-f', 'lavfi', '-i', 'gradients=s=800x800:c0=0xd2643c:c1=0x6b9bff:d=1', '-frames:v', '1', png);
  const file = (at, mimeType) => readFile(at).then(buffer => ({ name: path.basename(at), mimeType, buffer }));
  const cover = await file(png, 'image/png');
  session = await json(xrpc('server.createSession'), post({ identifier: handle, password }));

  context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, serviceWorkers: 'block', recordVideo: { dir: output, size: { width: 1280, height: 800 } } });
  await context.addInitScript(() => {
    window.__pillWords = [];
    const read = () => {
      const pill = document.querySelector('.job-pill');
      const word = pill?.querySelector('.pill.grown') ? 'up' : pill?.querySelector('.label')?.textContent?.trim();
      if (word && word !== window.__pillWords.at(-1)?.word) window.__pillWords.push({ word, at: Date.now() });
      requestAnimationFrame(read);
    };
    requestAnimationFrame(read);
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...rest) { this.muted = true; this.volume = 0; return play.apply(this, rest); };
  });
  await context.route('https://jams.next.plyr.fm/v1/playback/join', route => route.abort());
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('dialog', dialog => dialog.accept());

  stage = 'signing in';
  await page.goto(app + '/upload');
  await account.signIn(page, label => { stage = label; });
  consented = true;
  await page.waitForURL(app + '/upload');

  stage = 'uploading a small mp3 with a cover';
  await upload(await file(mp3, 'audio/mpeg'), cover, `${marker} mp3`);
  runs.mp3 = await watch('mp3');
  await page.locator('.job-pill').waitFor({ state: 'detached', timeout: 30_000 }).catch(() => {});

  stage = 'uploading a WAV that gets converted';
  await page.locator('a[href="/upload"]').first().click();
  await upload(await file(wav, 'audio/wav'), cover, `${marker} wav`);
  runs.wav = await watch('wav');

  const said = name => runs[name].words.map(entry => entry.word);
  await writeFile(path.join(output, 'steps.json'), JSON.stringify({ mp3: runs.mp3, wav: runs.wav }, null, 2));
  console.log(`mp3: ${said('mp3').join(' → ')}`);
  console.log(`wav: ${said('wav').join(' → ')}`);
  for (const name of ['mp3', 'wav']) {
    assert.equal(said(name).at(-1), 'up', `the ${name} never finished`);
    assert.ok(!said(name).includes('92%'), `the ${name} fell back to a made-up 92%`);
    assert.ok(said(name).includes('record'), `the ${name} never said it was writing the record`);
  }
  assert.ok(said('mp3').includes('audio'), 'the mp3 never said its audio was going up');
  assert.ok(said('wav').includes('converting'), 'the WAV never said it was converting');
  assert.ok(said('wav').some(word => /^\d+%$/.test(word)), 'the WAV never showed its measured transfer');
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failed.png') }).catch(() => {});
  errors.push(new Error(`live upload steps failed at ${stage}: ${error.message.split('\n')[0]}`));
} finally {
  try { if (consented) await account.signOut(page, '/settings'); }
  catch (error) { console.warn(`::warning::sign-out did not finish: ${error.message.split('\n')[0]}`); }
  await context?.close().catch(() => {});
  await browser.close().catch(() => {});
  await rm(scratch, { recursive: true, force: true });
  try {
    if (session) {
      const { records } = await json(xrpc('repo.listRecords') + '?' + new URLSearchParams({ repo: session.did, collection: 'fm.plyr.track', limit: '100' }));
      for (const record of records.filter(item => String(item.value.title ?? '').startsWith(marker))) {
        await json(xrpc('repo.deleteRecord'), post({ repo: session.did, collection: 'fm.plyr.track', rkey: record.uri.split('/').pop() }, session.accessJwt));
      }
      console.log('deleted the test tracks');
    }
  } catch (error) { errors.push(new Error(`cleanup failed (${error.message})`)); }
}
if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join('; '));
