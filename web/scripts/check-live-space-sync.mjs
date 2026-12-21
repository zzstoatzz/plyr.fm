// Uploads a "people you choose" track (anyone signed in) to live Next as the dedicated test
// account and proves plyr's space syncer reads the space it lives in, as plyr itself: the api's
// ingest status must show the space consumer applying a space event after the upload. That only
// happens when the space's PDS verified the syncer's client attestation and plyr's checkAccess
// let the syncer in, with no account and no delegation. The track is deleted afterwards, whatever
// happened.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: origin } = process.env;
const api = 'https://api.plyr.fm';
const title = `live space sync check ${new Date().toISOString()}`;
// the consumer re-lists spaces every minute, then the stream replays the space from the start
const syncDeadlineMs = 4 * 60_000;
// eight seconds of quiet 8 kHz mono WAV
const audio = Buffer.alloc(44 + 8000 * 2 * 8);
audio.write('RIFF', 0); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8);
audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
audio.writeUInt32LE(8000, 24); audio.writeUInt32LE(16000, 28); audio.writeUInt16LE(2, 32);
audio.writeUInt16LE(16, 34); audio.write('data', 36); audio.writeUInt32LE(audio.length - 44, 40);

async function spaceSync() {
  const response = await fetch(`${api}/xrpc/fm.plyr.unspecced.getIngestStatus`, { signal: AbortSignal.timeout(15_000) });
  assert.ok(response.ok, `ingest status answered ${response.status}`);
  const { spaces } = await response.json();
  assert.ok(spaces && typeof spaces.synced === 'number', 'ingest status has no space sync section');
  return spaces;
}

// delete lives in edit track: open the track from the portal, then its edit page
async function deleteTrack() {
  await page.goto(app + '/portal');
  // each you page tile is named by its title (then who can listen and plays); its sheet opens the track
  await page.getByRole('button', { name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(,|$)`) }).first().click();
  await page.getByRole('dialog').getByRole('link', { name: 'open the track' }).click();
  await page.waitForURL(/\/track\//);
  await page.goto(page.url().replace('/track/', '/edit-track/'));
  await page.getByRole('button', { name: 'delete', exact: true }).click();
  await page.getByRole('button', { name: 'delete track', exact: true }).click();
  await page.waitForURL('**/portal', { timeout: 30_000 });
}

const account = await browserAccount(handle, password, origin);
const browser = await chromium.launch();
const errors = [];
let page, consented = false, uploaded = false, deleted = false, stage = 'reading the space sync status';

try {
  const before = await spaceSync();
  const since = Date.now();
  const context = await browser.newContext({ viewport: { width: 390, height: 850 }, hasTouch: true, serviceWorkers: 'block' });
  await context.route('https://jams.next.plyr.fm/v1/playback/join', route => route.abort());
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('dialog', dialog => dialog.accept());

  stage = 'signing in to the test account';
  await page.goto(app + '/upload');
  await account.signIn(page, label => { stage = label; });
  consented = true;
  await page.waitForURL(app + '/upload');

  stage = 'uploading a track anyone signed in can play';
  const editor = page.locator('form:visible');
  await editor.getByLabel('audio file', { exact: true }).setInputFiles({ name: 'space sync check.wav', mimeType: 'audio/wav', buffer: audio });
  await editor.getByRole('textbox', { name: 'title', exact: true }).fill(title);
  await editor.getByRole('radiogroup', { name: 'who can listen' }).getByRole('radio', { name: /^people you choose/ }).check();
  // people you choose starts with supporters ticked, and the last tick can't be taken off
  const ticks = editor.getByRole('list', { name: 'who can play it' });
  await ticks.getByRole('checkbox', { name: /^anyone signed in/ }).check();
  await ticks.getByRole('checkbox', { name: /^people who support you/ }).uncheck();
  await page.getByRole('button', { name: 'upload', exact: true }).click();
  // a track others can play stays on the upload page and says it is up (only-you ones go to /portal)
  await page.getByText(`${title} is up`, { exact: false }).waitFor({ timeout: 90_000 });
  uploaded = true;

  stage = 'waiting for the space syncer to read the space';
  let now = before;
  while (true) {
    now = await spaceSync();
    const latest = now.latest?.at ? Date.parse(now.latest.at) : 0;
    if (latest >= since - 1000) break;
    if (Date.now() - since > syncDeadlineMs) {
      throw new Error(`the space syncer applied nothing in ${syncDeadlineMs / 60_000} minutes (spaces held ${now.synced}, last read ${now.latest?.at ?? 'never'})`);
    }
    await new Promise(resolve => setTimeout(resolve, 5_000));
  }

  stage = 'deleting the track';
  await deleteTrack();
  deleted = true;
  console.log(`plyr's space syncer read the space of "${title}" as itself (spaces held ${now.synced}, last read ${now.latest.at})`);
} catch (error) {
  const shown = await page?.locator('body').innerText().catch(() => '') ?? '';
  errors.push(new Error(`live space sync check failed at ${stage}: ${error.message.split('\n')[0]} (page reads: ${shown.replace(/\s+/g, ' ').slice(0, 400)})`));
  if (page) await mkdir('/tmp/plyr-live-playback', { recursive: true }).then(() => page.screenshot({ path: '/tmp/plyr-live-playback/space-sync-failure.png' })).catch(() => {});
}
finally {
  try {
    if (uploaded && !deleted) {
      await deleteTrack();
    }
  } catch (error) { errors.push(new Error(`deleting the test track failed (${error.message.split('\n')[0]})`)); }
  try { if (consented) { await page.setViewportSize({ width: 1280, height: 900 }); await account.signOut(page, '/settings'); } }
  catch (error) { errors.push(new Error(`browser sign-out failed: ${error.message.split('\n')[0]}`)); }
  try { await browser.close(); }
  catch (error) { errors.push(new Error(`browser cleanup failed (${error.name})`)); }
}
if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join('; '));
