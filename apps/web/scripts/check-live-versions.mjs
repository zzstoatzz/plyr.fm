// Uploads a track to live plyr.fm as the dedicated test account, replaces its audio, then hears and puts back the first
// version from edit track, the way an artist would. It proves the whole path: the ingester remembers the audio a record
// left, the audio worker opens it at the signed address and at no guessed one, and the record ends up naming what it
// first did. The track is deleted afterwards, whatever happened.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: origin } = process.env;
const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-live-playback';
const title = `live versions check ${new Date().toISOString()}`;
// a FLAC is stored and converted by plyr.fm, so putting one back needs no upload. the pitch is random: a run at the
// same time has other files
const flac = (name, seconds) => ({ name, mimeType: 'audio/flac', buffer: execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi',
  '-i', `sine=f=${randomInt(200, 2000)}:d=${seconds}`, '-ar', '44100', '-sample_fmt', 's16', '-f', 'flac', 'pipe:1']) });
const sleep = ms => new Promise(done => setTimeout(done, ms));

const account = await browserAccount(handle, password, origin);
const browser = await chromium.launch();
const errors = [];
let page, consented = false, address = '', stage = 'signing in to the test account';

async function record(uri) {
  const [, , repo, collection, rkey] = uri.split('/');
  const response = await fetch(new URL(`/xrpc/com.atproto.repo.getRecord?${new URLSearchParams({ repo, collection, rkey })}`, origin), { signal: AbortSignal.timeout(20_000) });
  assert.ok(response.ok, `reading the test track's record returned HTTP ${response.status}`);
  return (await response.json()).value;
}
const audioOf = value => JSON.stringify([value.audioUrl ?? null, value.audioUrl ? null : value.audioBlob?.ref?.$link ?? null]);
async function until(what, ready, limit = 120_000) {
  for (const end = Date.now() + limit; Date.now() < end; await sleep(1500)) { const value = await ready(); if (value) return value; }
  throw new Error(`${what} did not happen in ${limit / 1000}s`);
}

try {
  const context = await browser.newContext({ viewport: { width: 390, height: 850 }, hasTouch: true, serviceWorkers: 'block' });
  await context.route('https://jams.next.plyr.fm/v1/playback/join', route => route.abort());
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('dialog', dialog => dialog.accept());
  await page.goto(app + '/upload');
  await account.signIn(page, label => { stage = label; });
  consented = true;
  await page.waitForURL(app + '/upload');

  stage = 'uploading the first audio';
  const editor = page.locator('form:visible');
  await editor.getByLabel('audio file', { exact: true }).setInputFiles(flac('first.flac', 8));
  await editor.getByRole('textbox', { name: 'title', exact: true }).fill(title);
  await page.getByRole('button', { name: 'upload', exact: true }).click();
  await page.waitForURL('**/portal', { timeout: 90_000 });
  const tile = page.getByRole('link', { name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(,|$)`) }).first();
  await tile.waitFor({ timeout: 120_000 });
  await tile.click();
  await page.waitForURL(/\/track\/trk_/, { timeout: 60_000 });
  address = page.url().replace(/#.*$/, '');
  const [, plc, rkey] = /trk_([a-z2-7]{24})\.([^/?#]+)/.exec(address);
  const uri = `at://did:plc:${plc}/fm.plyr.track/${rkey}`;
  const first = await until('the first audio being ready', async () => { const value = await record(uri); return (value.audioUrl || value.audioBlob) && value; });

  stage = 'replacing its audio';
  const edit = address.replace('/track/', '/edit-track/');
  await page.goto(edit);
  await page.getByLabel('replacement audio', { exact: true }).setInputFiles(flac('second.flac', 12));
  await page.getByText('stays under versions', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'save', exact: true }).click();
  await until('the replacement', async () => audioOf(await record(uri)) !== audioOf(first));

  stage = 'finding both versions in edit track';
  const chip = page.getByRole('button', { name: '2 versions', exact: true });
  await until('the list of versions', async () => {
    await page.goto(edit);
    await page.getByRole('textbox', { name: 'title', exact: true }).waitFor();
    return chip.waitFor({ timeout: 6000 }).then(() => true, () => false);
  });
  await chip.click();
  const sheet = page.getByRole('dialog', { name: 'versions' });
  assert.match(await sheet.getByRole('listitem').first().innerText(), /version 2[\s\S]*0:12[\s\S]*now/);

  stage = 'hearing the first version';
  await sheet.getByRole('button', { name: 'play version 1' }).click();
  const heard = await page.waitForFunction(() => {
    const media = [...document.querySelectorAll('audio')].find(it => it.src.includes('/v1/versions/') && it.currentTime > 0.5);
    return media ? { src: media.src, duration: media.duration } : null;
  }).then(handle => handle.jsonValue());
  assert.ok(Math.abs(heard.duration - 8) < 1, `version 1 lasts ${heard.duration}s, not 8`);
  await mkdir(output, { recursive: true }).then(() => page.screenshot({ path: `${output}/versions.png` })).catch(() => {});
  const forged = heard.src.replace(/.(?=.{8}$)/, letter => letter === 'A' ? 'B' : 'A');
  const refused = (await fetch(forged, { headers: { range: 'bytes=0-1' } })).status;
  assert.ok(refused >= 400 && refused < 500, `an address nobody signed answered ${refused}`);

  stage = 'putting the first version back';
  await sheet.getByRole('button', { name: 'restore version 1' }).click();
  await sheet.waitFor({ state: 'hidden', timeout: 60_000 });
  await until('the first audio coming back', async () => audioOf(await record(uri)) === audioOf(first), 30_000);
  assert.equal((await record(uri)).title, title);
  stage = 'seeing it marked as the one that plays';
  await until('the list catching up', async () => {
    await page.goto(edit);
    await chip.click();
    return sheet.getByRole('listitem').filter({ hasText: 'version 1' }).getByText('now', { exact: true }).waitFor({ timeout: 6000 }).then(() => true, () => false);
  });
  console.log(`"${title}": replaced, the first version heard and put back`);
} catch (error) {
  const shown = await page?.locator('body').innerText().catch(() => '') ?? '';
  errors.push(new Error(`live versions check failed at ${stage}: ${error.message.split('\n')[0]} (page reads: ${shown.replace(/\s+/g, ' ').slice(0, 400)})`));
  if (page) await mkdir(output, { recursive: true }).then(() => page.screenshot({ path: `${output}/versions-failure.png` })).catch(() => {});
} finally {
  // one still in the background when this fails is left to sweep-live-test-tracks.mjs
  try {
    if (address) {
      await page.goto(address.replace('/track/', '/edit-track/'));
      await page.getByRole('button', { name: 'delete', exact: true }).click();
      await page.getByRole('button', { name: 'delete track', exact: true }).click();
      await page.waitForURL('**/portal', { timeout: 30_000 });
    }
  } catch (error) { errors.push(new Error(`deleting the test track failed (${error.message.split('\n')[0]})`)); }
  try { if (consented) { await page.setViewportSize({ width: 1280, height: 900 }); await account.signOut(page, '/settings'); } }
  catch (error) { errors.push(new Error(`browser sign-out failed: ${error.message.split('\n')[0]}`)); }
  await browser.close().catch(() => {});
}
if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join('; '));
