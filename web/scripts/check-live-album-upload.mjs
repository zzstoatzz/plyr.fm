// Uploads a large album of real FLACs to live plyr.fm as the dedicated test account, the way an
// artist would, and proves the upload stays in the background: while it runs the app keeps
// navigating, searching and playing without a reload or a stalled main thread, and every track
// converts and lands in the album. First it starts an album and stops it part way, which must hand
// the form straight back with nothing left in recovery. Everything it made is deleted afterwards.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';
import { closedTrackTitles, firstOpenPlay } from './live-open-tracks.mjs';

const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: origin } = process.env;
const tracks = Number(process.env.ALBUM_TRACKS || 10);
const seconds = Number(process.env.ALBUM_SECONDS || 60);
const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-live-album-upload';
const marker = `live album check ${new Date().toISOString()}`;
// a task this long on the main thread is a visible freeze; the upload must never cause one
const LONGEST_TASK_MS = 1000, NAVIGATION_MS = 5000;

const request = (url, init) => fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000) });
async function json(url, init) {
  const response = await request(url, init);
  assert.ok(response.ok, `${new URL(url).pathname} returned HTTP ${response.status}`);
  return response.json();
}

/** Pink noise compresses about as badly as real music, so each file is the size of a real FLAC. */
async function flacs(directory, count, label) {
  const files = [];
  for (let index = 1; index <= count; index++) {
    const file = path.join(directory, `${label}-${String(index).padStart(2, '0')}.flac`);
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `anoisesrc=d=${seconds}:c=pink:a=0.25:seed=${index}`,
      '-f', 'lavfi', '-i', `sine=f=${220 * index}:d=${seconds}`, '-filter_complex', 'amix=inputs=2,pan=stereo|c0=c0|c1=c0',
      '-ar', '44100', '-sample_fmt', 's16', '-y', file]);
    files.push({ name: path.basename(file), mimeType: 'audio/flac', buffer: await readFile(file) });
  }
  return files;
}

async function fillAlbum(page, name, files) {
  await page.getByRole('textbox', { name: 'album name' }).fill(name);
  for (let index = 1; index <= files.length; index++) await page.getByRole('textbox', { name: `title for track ${index}`, exact: true }).fill(`${name} ${index}`);
  await page.getByRole('button', { name: 'upload album' }).click();
  await page.getByRole('heading', { name, exact: true }).waitFor({ timeout: 60_000 });
}

/** The album plan, saved transfers and unsettled creates in the browser, so a stuck track says which one holds it. */
function savedUploads(page) {
  return page.evaluate(async () => {
    const read = (name, store) => new Promise(resolve => {
      const request = indexedDB.open(name);
      request.onerror = () => resolve(`unreadable: ${request.error}`);
      request.onsuccess = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(store)) return resolve([]);
        const all = database.transaction(store).objectStore(store).getAll();
        all.onsuccess = () => resolve(all.result);
        all.onerror = () => resolve(`unreadable: ${all.error}`);
      };
    });
    const brief = ({ draftId, id, rkey, reservedRkey, uploadId, archived, cid, slots }) =>
      ({ draftId, id, rkey, reservedRkey, uploadId, archived, cid: !!cid, ...(slots ? { slots: slots.map(slot => `${slot.id}@${slot.reservedRkey}`) } : {}) });
    const listed = async (name, store) => { const values = await read(name, store); return Array.isArray(values) ? values.map(brief) : values; };
    return {
      albums: await listed('plyr-next-album-uploads', 'albums'),
      transfers: await listed('plyr-next-uploads', 'uploads'),
      drafts: await listed('plyr-next-upload-drafts', 'drafts'),
      creates: await listed('plyr-next-pending-creates', 'operations'),
    };
  });
}

/** Moves within the app by its own links, timing each; a reload would lose an upload still sending bytes. */
async function visit(page, link, ready, label) {
  const started = Date.now();
  await link.click();
  await ready.waitFor({ timeout: NAVIGATION_MS * 2 });
  const took = Date.now() - started;
  assert.ok(took < NAVIGATION_MS, `${label} took ${took} ms while the album uploaded`);
  assert.equal(await page.evaluate(() => window.__albumCheck), true, `${label} reloaded the page`);
  return took;
}

const account = await browserAccount(handle, password, origin);
const xrpc = method => new URL('/xrpc/com.atproto.' + method, account.pds).href;
const post = (value, token) => ({ method: 'POST', body: JSON.stringify(value), headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) } });
await mkdir(output, { recursive: true });
const scratch = await mkdtemp(path.join(tmpdir(), 'plyr-album-'));
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
const errors = [];
let session, page, consented = false, stage = 'making the FLACs';
const consoleErrors = [], blobsInFlight = new Set();

try {
  const stopping = await flacs(scratch, 3, 'stop');
  const album = await flacs(scratch, tracks, 'album');
  const megabytes = album.reduce((sum, file) => sum + file.buffer.byteLength, 0) / 1_048_576;
  session = await json(xrpc('server.createSession'), post({ identifier: handle, password }));

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  // checks play muted, always
  await context.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...rest) { this.muted = true; this.volume = 0; return play.apply(this, rest); };
  });
  await context.route('https://jams.next.plyr.fm/v1/playback/join', route => route.abort());
  page = await context.newPage();
  // an upload cut off mid-body wedges the PDS (12-18: zds kept spinning on each closed uploadBlob), so the check never closes on one
  page.on('request', request => { if (request.url().includes('/xrpc/com.atproto.repo.uploadBlob')) blobsInFlight.add(request); });
  for (const settled of ['requestfinished', 'requestfailed']) page.on(settled, request => blobsInFlight.delete(request));
  page.setDefaultTimeout(20_000);
  page.on('dialog', dialog => dialog.accept());
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 300)); });
  const shot = name => page.screenshot({ path: path.join(output, `${name}.png`), fullPage: true }).catch(() => {});

  stage = 'signing in';
  await page.goto(app + '/upload');
  await account.signIn(page, label => { stage = label; });
  consented = true;
  await page.waitForURL(app + '/upload');

  stage = 'starting an album to stop';
  await page.locator('form:not([inert])').filter({ has: page.getByLabel('audio file', { exact: true }) }).waitFor();
  await page.getByLabel('audio file', { exact: true }).setInputFiles(stopping);
  await page.waitForURL(app + '/upload?mode=album');
  await fillAlbum(page, `${marker} stopped`, stopping);
  await shot('stop-running');

  stage = 'stopping the album part way';
  await page.getByRole('button', { name: 'stop', exact: true }).click({ timeout: 30_000 });
  await page.getByRole('button', { name: 'stop the album', exact: true }).click();
  // the form comes straight back, ready for a fresh album, with nothing waiting in recovery
  await page.getByRole('textbox', { name: 'album name' }).waitFor({ timeout: 60_000 });
  assert.equal(await page.getByRole('button', { name: /^(cancel transfer|resume upload)$/ }).count(), 0, 'stopping left an upload in recovery');
  // nor anything unseen: a saved transfer or an unsettled create would turn the next album's first track away
  const kept = await savedUploads(page);
  for (const store of ['albums', 'transfers', 'drafts', 'creates']) assert.deepEqual(kept[store], [], `stopping left ${store} behind: ${JSON.stringify(kept[store])}`);
  await shot('stop-done');

  stage = `starting a ${tracks}-track FLAC album`;
  await page.getByLabel('audio files', { exact: true }).setInputFiles(album);
  await fillAlbum(page, marker, album);
  const started = Date.now();
  await page.evaluate(() => {
    window.__albumCheck = true;
    window.__longest = 0;
    new PerformanceObserver(list => { for (const entry of list.getEntries()) window.__longest = Math.max(window.__longest, entry.duration); }).observe({ type: 'longtask' });
  });

  stage = 'using the app while the album uploads';
  const timings = [];
  const playControl = page.getByTestId('track-play-control').first();
  const pause = page.getByRole('button', { name: 'Pause', exact: true }).first();
  const search = page.getByLabel('Search tracks, artists, albums and playlists');
  timings.push(await visit(page, page.locator('a.brand'), playControl, 'going home'));
  // a shelf can lead with a gated release: press a track anyone can hear
  await (await firstOpenPlay(page.getByTestId('track-play-control'), await closedTrackTitles())).control.click();
  await pause.waitFor({ timeout: 20_000 });
  timings.push(await visit(page, page.locator('a.search-field'), search, 'opening search'));
  await search.fill('plyr');
  timings.push(await visit(page, page.locator('a.brand'), page.getByRole('button', { name: 'Pause', exact: true }).first(), 'going home again'));
  await shot('foreground');
  // away from the upload page the album is one ring pill, counting its tracks, and nothing toasts
  await page.locator('.job-pill').waitFor({ timeout: 20_000 });
  const pill = page.locator('.job-pill button.pill');
  // (a fast converter may already have it grown into "up")
  if (await pill.isVisible()) assert.match(await pill.getAttribute('aria-label') ?? '', new RegExp(`: \\d+ of ${tracks} up$| paused$`));
  assert.equal(await page.getByTestId('toast').count(), 0, 'uploading never toasts');
  await page.getByRole('button', { name: 'Pause', exact: true }).first().click();

  stage = 'waiting for every track to convert';
  await visit(page, page.locator('a[href="/upload"]').first(), page.getByRole('heading', { name: marker, exact: true }), 'returning to the upload');
  const uploaded = page.getByText(`${tracks} of ${tracks} tracks uploaded`, { exact: true });
  const stuck = page.getByText(/· choose .+ again$|finish it in upload recovery/);
  await uploaded.or(stuck.first()).waitFor({ timeout: 15 * 60_000 });
  await shot('uploaded');
  if (!await uploaded.isVisible()) {
    const rows = await page.locator('ol.tracks li').allInnerTexts();
    const jobs = await page.locator('[role=alert], .problem').allInnerTexts();
    console.log(`what the browser kept: ${JSON.stringify(await savedUploads(page))}`);
    if (consoleErrors.length) console.log(`console errors: ${consoleErrors.join(' | ')}`);
    assert.fail(`a track did not finish uploading: ${rows.map(row => row.replace(/\s+/g, ' ').trim()).join(' | ')}${jobs.length ? `; problems: ${jobs.join(' | ')}` : ''}`);
  }
  const converted = Date.now() - started;

  stage = 'making the album';
  await page.getByRole('button', { name: 'make the album', exact: true }).click();
  await page.waitForURL(/\/album\//, { timeout: 60_000 });
  const longest = await page.evaluate(() => window.__longest);
  assert.ok(longest < LONGEST_TASK_MS, `the main thread froze for ${Math.round(longest)} ms during the upload`);
  const lists = await json(xrpc('repo.listRecords') + '?' + new URLSearchParams({ repo: session.did, collection: 'fm.plyr.list', limit: '20' }));
  const made = lists.records.find(item => item.value.name === marker);
  assert.equal(made?.value.items?.length, tracks, 'the album does not hold every track');
  await shot('album');
  console.log(`${tracks} FLACs (${megabytes.toFixed(0)} MB) uploaded and converted in ${(converted / 1000).toFixed(0)} s; navigations ${timings.join('/')} ms; longest main-thread task ${Math.round(longest)} ms`);
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failed.png'), fullPage: true }).catch(() => {});
  errors.push(new Error(`live album upload failed at ${stage}: ${error.message.split('\n')[0]}`));
} finally {
  // a failed run stops its album first, so no new track starts sending while the last ones finish
  if (errors.length && page) await (async () => {
    await page.getByRole('button', { name: 'stop', exact: true }).click({ timeout: 5000 });
    await page.getByRole('button', { name: 'stop the album', exact: true }).click({ timeout: 5000 });
  })().catch(() => {});
  for (const deadline = Date.now() + 5 * 60_000; blobsInFlight.size && Date.now() < deadline;) await new Promise(resolve => setTimeout(resolve, 1000));
  if (blobsInFlight.size) console.warn(`::warning::closing with ${blobsInFlight.size} blob upload(s) still sending`);
  try { if (consented) await account.signOut(page, '/settings'); }
  catch (error) { console.warn(`::warning::sign-out did not finish: ${error.message.split('\n')[0]}`); }
  await browser.close().catch(() => {});
  await rm(scratch, { recursive: true, force: true });
  try {
    if (session) {
      // everything this run made: its tracks (the sweep also catches these by title) and its albums
      for (const collection of ['fm.plyr.track', 'fm.plyr.list']) {
        const { records } = await json(xrpc('repo.listRecords') + '?' + new URLSearchParams({ repo: session.did, collection, limit: '100' }));
        for (const record of records.filter(item => String(item.value.title ?? item.value.name ?? '').startsWith(marker))) {
          await json(xrpc('repo.deleteRecord'), post({ repo: session.did, collection, rkey: record.uri.split('/').pop() }, session.accessJwt));
        }
      }
      console.log('deleted the test tracks and albums');
    }
  } catch (error) { errors.push(new Error(`cleanup failed (${error.message})`)); }
}
if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join('; '));
