// The versions of a track, in its editor: hearing one, putting back one plyr.fm holds and one that was a blob on the
// artist's PDS, with an unsaved edit in the form. Wants the disposable PDS of pds-browser-fixture.cjs and a build.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { authorizeFixture, fixtureAccounts, fixturePage } = require('./pds-browser-fixture.cjs');
const { serveAudio } = require('./fixture-catalog.cjs');
const { method, names } = require('./xrpc-fixture.cjs');

const origin = 'https://plyr.fm', pds = 'http://127.0.0.1:5197/xrpc/', collection = 'fm.plyr.track';
const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-track-versions';
const upload = id => `https://media.plyr.fm/media/${'0'.repeat(64)}/01234567-89ab-4def-8123-456789abcde${id}`;
const door = id => `https://plyr-next-audio.fixture.invalid/v1/versions/${id}`;

async function call(name, token, params, input) {
  const response = await fetch(pds + name + (params ? '?' + new URLSearchParams(params) : ''), { method: input ? 'POST' : 'GET',
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(input ? { 'content-type': 'application/json' } : {}) }, body: input ? JSON.stringify(input) : undefined });
  assert.ok(response.ok, `${name}: ${response.status}`);
  return response.json();
}

async function run(browser, accounts, handle, { width, theme }, mp3) {
  const did = accounts[handle].did, rkey = `versions-${width}-${theme}-${Date.now().toString(36)}`;
  const { accessJwt } = await call('com.atproto.server.createSession', undefined, undefined, { identifier: handle, password: accounts[handle].pass });
  const { uri } = await call('com.atproto.repo.putRecord', accessJwt, undefined, { repo: did, collection, rkey, record: { $type: collection, title: 'late recording', artist: 'versions', fileType: 'flac',
    audioUrl: upload(3), downloadPolicy: 'open', duration: 830, createdAt: '2026-12-28T04:22:00Z', unseen: { preserved: true } } });
  const saved = async () => (await call('com.atproto.repo.getRecord', accessJwt, { repo: did, collection, rkey })).value;
  const id = 'trk_' + Buffer.from(uri).toString('base64url');
  const row = record => ({ object: 'track', id, record: { uri, cid: 'fixture', collection, rkey, revision: null },
    metadata: { title: record.title, artist_name: 'versions', album: null, duration_seconds: record.duration, description: null, created_at: record.createdAt },
    artist: { did, profile: { handle, display_name: 'versions' } }, media: { artwork: null }, access: { visibility: 'public', gate: null }, metrics: { play_count: 3, like_count: 1 } });

  // the coordinator's list, following the record as the ingester would
  const known = [
    { id: 3, since: Date.UTC(2026, 11, 29, 6, 25), audioUrl: upload(3), fileType: 'flac', contentType: 'audio/flac', sizeBytes: 138_081_176, durationSeconds: 830 },
    { id: 2, since: Date.UTC(2026, 11, 29, 5, 5), audioUrl: upload(2), fileType: 'flac', contentType: 'audio/flac', sizeBytes: 133_741_914, durationSeconds: 831 },
    { id: 1, since: Date.UTC(2025, 5, 2, 18, 0), blobCid: 'bafkfixture', fileType: 'mp3', contentType: 'audio/mpeg', sizeBytes: mp3.length, durationSeconds: 1 }
  ];
  const { context, page } = await fixturePage(browser, accounts, { dist: path.resolve(__dirname, '../build'),
    context: { viewport: { width, height: width < 500 ? 844 : 900 }, deviceScaleFactor: 2, isMobile: width < 500, hasTouch: width < 500, colorScheme: theme, timezoneId: 'America/Chicago' } });
  await context.addInitScript(() => { const play = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function () { this.muted = true; return play.call(this); }; });
  const errors = [], asked = [];
  page.on('pageerror', error => errors.push(error.message));
  await context.route('https://typeahead.waow.tech/**', route => route.fulfill({ json: { actors: [] } }));
  await context.route(url => url.hostname.endsWith('plyr.fm') && url.hostname !== 'plyr.fm' && url.hostname !== 'api.plyr.fm', route => route.abort());
  await context.route('https://jams.next.plyr.fm/**', async route => {
    if (!route.request().url().endsWith('/v1/tracks/versions')) return route.fulfill({ status: 403, json: {} });
    const body = route.request().postDataJSON();
    assert.equal(body.recordUri, uri);
    assert.ok(body.serviceToken);
    asked.push(body);
    const record = await saved();
    const playing = record.audioUrl ? known.find(it => it.audioUrl === record.audioUrl) : known[2];
    return route.fulfill({ json: { versions: known.map(it => ({ ...it, current: it === playing, url: door(it.id) })), usedBytes: known.filter(it => it !== playing).reduce((sum, it) => sum + it.sizeBytes, 0), roomBytes: 10 * 1024 ** 3 } });
  });
  await context.route('https://plyr-next-audio.fixture.invalid/**', route => route.request().url() === door(1)
    ? route.fulfill({ body: mp3, contentType: 'audio/mpeg', headers: { 'access-control-allow-origin': '*' } }) : serveAudio(route));
  await context.route('https://api.plyr.fm/**', async route => {
    const url = new URL(route.request().url());
    if (method(url) === 'getTrack' && names(url, id)) return route.fulfill({ json: row(await saved()) });
    if (method(url) === 'awaitRecord') return route.fulfill({ json: { status: 'indexed' } });
    if (route.request().method() !== 'GET') return route.abort();
    return route.fulfill({ json: { object: 'list', data: [], has_more: false } });
  });

  const main = page.locator('main'), sheet = page.getByRole('dialog', { name: 'versions' });
  const capture = async name => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' fits the window');
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(output, `${width}-${theme}-${name}.png`) });
  };
  try {
    await page.goto(`${origin}/edit-track/${id}`);
    await page.getByRole('link', { name: /^sign in$/ }).first().waitFor();
    await page.waitForTimeout(500);
    assert.equal(asked.length, 0, 'signed out, nothing asks for versions');
    assert.equal(await page.getByText(/versions/).filter({ visible: true }).count(), 0);
    await capture('signed-out');
    await page.getByRole('link', { name: /^sign in$/ }).first().click();
    await authorizeFixture(page, accounts, handle);
    await page.waitForURL(`${origin}/edit-track/**`);
    const title = main.getByRole('textbox', { name: 'title', exact: true });
    await title.waitFor();
    const chip = main.getByRole('button', { name: '3 versions' });
    await chip.waitFor();
    await capture('editor');
    await title.fill('a title nobody saved yet');

    await chip.click();
    await sheet.getByText('version 3').waitFor();
    assert.equal(await sheet.getByText('now', { exact: true }).count(), 1);
    assert.match(await sheet.innerText(), /version 2\s+Dec 28, 11:05 PM\s+13:51 · FLAC · 128 MB/);
    assert.match(await sheet.innerText(), /take up 128 MB of 10 GB/);
    await capture('sheet');

    // one at a time, and pressing it again pauses
    await sheet.getByRole('button', { name: 'play version 2' }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('audio')].some(it => !it.paused && it.currentTime > 0.2));
    await sheet.getByRole('button', { name: 'pause version 2' }).waitFor();
    await capture('playing');
    await sheet.getByRole('button', { name: 'play version 3' }).click();
    await sheet.getByRole('button', { name: 'pause version 3' }).waitFor();
    assert.equal(await sheet.getByRole('button', { name: /^pause/ }).count(), 1);
    await sheet.getByRole('button', { name: 'pause version 3' }).click();
    await sheet.getByRole('button', { name: 'play version 3' }).waitFor();

    // one plyr.fm holds: its address goes back, and nothing is uploaded
    await sheet.getByRole('button', { name: 'restore version 2' }).click();
    await sheet.waitFor({ state: 'hidden' });
    await page.getByText('version 2 is back').first().waitFor();
    let record = await saved();
    assert.deepEqual([record.audioUrl, record.fileType, record.duration, record.title, record.audioBlob], [upload(2), 'flac', 831, 'late recording', undefined]);
    assert.deepEqual(record.unseen, { preserved: true });
    assert.equal(await title.inputValue(), 'a title nobody saved yet');
    await main.getByText('13:51', { exact: true }).waitFor();
    await capture('restored');

    // one that was a blob: its bytes go up again in the background
    await chip.click();
    await sheet.getByRole('listitem').filter({ hasText: 'version 2' }).getByText('now', { exact: true }).waitFor();
    await sheet.getByRole('button', { name: 'restore version 1' }).click();
    await sheet.waitFor({ state: 'hidden' });
    for (let left = 50; left && !(await saved()).audioBlob; left--) await page.waitForTimeout(100);
    record = await saved();
    assert.deepEqual([record.audioUrl, record.audioBlob?.size, record.fileType], [undefined, mp3.length, 'mp3']);
    await chip.click();
    await sheet.getByRole('listitem').filter({ hasText: 'version 1' }).getByText('now', { exact: true }).waitFor();
    await page.keyboard.press('Escape');

    // what was typed before all that still saves, on top of it
    await main.getByRole('button', { name: 'save', exact: true }).click();
    await page.waitForURL(`${origin}/track/**`); // its short address, or the long one
    record = await saved();
    assert.deepEqual([record.title, record.audioBlob?.size], ['a title nobody saved yet', mp3.length]);
    assert.deepEqual(errors, []);
    console.log(`${width} ${theme}: heard, restored twice, saved`);
  } catch (error) {
    await page.screenshot({ path: path.join(output, `${width}-${theme}-failed.png`) }).catch(() => {});
    throw error;
  } finally { await context.close(); }
}

(async () => {
  await fs.mkdir(output, { recursive: true });
  const mp3 = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=430:duration=1', '-f', 'mp3', 'pipe:1']);
  const looks = [{ width: 390, theme: 'dark' }, { width: 1280, theme: 'light' }];
  const stamp = Date.now().toString(36);
  const accounts = await fixtureAccounts(looks.map((_, index) => `v${index}${stamp}`));
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try { await Promise.all(looks.map((look, index) => run(browser, accounts, `v${index}${stamp}.test`, look, mp3))); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
