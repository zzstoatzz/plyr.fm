const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { fixtureAccounts, fixturePage, authorizeFixture } = require('./pds-browser-fixture.cjs');
const { tracks } = require('./fixture-catalog.cjs');
const { method, names } = require('./xrpc-fixture.cjs');

const origin = 'http://127.0.0.1:5534';
const handle = 'svelteteal.test';
const audioUrl = 'https://panel-fixture.invalid/scrobble.wav';
const collection = 'fm.teal.feed.play';
const audio = Buffer.alloc(44 + 8000 * 4);
audio.write('RIFF', 0); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8);
audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
audio.writeUInt32LE(8000, 24); audio.writeUInt32LE(16000, 28); audio.writeUInt16LE(2, 32);
audio.writeUInt16LE(16, 34); audio.write('data', 36); audio.writeUInt32LE(audio.length - 44, 40);
const track = { ...tracks[0], metadata: { ...tracks[0].metadata, duration_seconds: 2 } };
// the radio song runs long enough for now playing to settle before it ends
const radioUrl = 'https://panel-fixture.invalid/radio.wav';
const radioAudio = Buffer.concat([audio.subarray(0, 44), Buffer.alloc(16000 * 6)]);
radioAudio.writeUInt32LE(radioAudio.length - 8, 4); radioAudio.writeUInt32LE(radioAudio.length - 44, 40);

(async () => {
  const accounts = await fixtureAccounts(['svelteteal']);
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  try {
    const { page, context } = await fixturePage(browser, accounts, {
      origin,
      dist: path.resolve(__dirname, '../build'),
      context: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
    });
    const scrobbles = [];
    const statuses = [];
    page.on('request', request => {
      const pathname = new URL(request.url()).pathname;
      if (pathname.endsWith('/com.atproto.repo.putRecord') && request.postDataJSON().collection === 'fm.teal.actor.status') statuses.push(request.postDataJSON());
      if (!pathname.endsWith('/com.atproto.repo.createRecord')) return;
      const body = request.postDataJSON();
      if (body.collection === collection) scrobbles.push(body);
    });
    await page.route('https://api.plyr.fm/**', route => {
      const url = new URL(route.request().url());
      if (method(url) === 'getPlayback' && names(url, track.id)) return route.fulfill({ json: {
        availability: { status: 'available', delivery: { url: audioUrl } }
      } });
      if (method(url) === 'getTrack' && names(url, track.id)) return route.fulfill({ json: track });
      if (method(url) === 'getRadioState') return route.fulfill({ json: {
        current: {
          id: 1, title: track.metadata.title, artist: track.artist.profile.display_name, artist_handle: track.artist.profile.handle, artist_did: track.artist.did,
          stream_url: radioUrl, duration: 6, artwork_url: null, thumbnail_url: null, atproto_record_uri: track.record.uri, atproto_record_cid: 'fixture-cid',
          created_at: '2026-11-14T00:00:00Z', like_count: 0, play_count: 0
        },
        current_ends_at: new Date(Date.now() + 60_000).toISOString(), progress_seconds: 0, up_next: []
      } });
      if (route.request().method() !== 'GET') return route.abort();
      return route.fulfill({ json: { data: [], has_more: false } });
    });
    await context.route(audioUrl, route => route.fulfill({ contentType: 'audio/wav', body: audio }));
    await context.route(radioUrl, route => route.fulfill({ contentType: 'audio/wav', body: radioAudio }));

    await page.goto(origin + '/login?deviceOnly=true&return_to=%2Fsettings');
    await authorizeFixture(page, accounts, handle);
    await page.waitForURL(origin + '/settings');
    const toggle = page.getByRole('switch', { name: 'teal.fm scrobbling' });
    await toggle.waitFor();
    assert.equal(await toggle.isChecked(), false);
    const consent = page.waitForRequest(request => new URL(request.url()).pathname === '/oauth/par');
    await toggle.click();
    const fields = new URLSearchParams((await consent).postData());
    assert.match(fields.get('scope'), /(?:^| )repo:fm\.teal\.feed\.play\?action=create(?: |$)/);
    assert.match(fields.get('scope'), /(?:^| )repo:fm\.teal\.actor\.status\?action=create&action=update(?: |$)/);
    await page.waitForURL('https://pds.fixture.test/**');
    const password = page.locator('input[name=password]');
    const usePassword = page.getByRole('link', { name: 'Use password' });
    if (await usePassword.isVisible()) await usePassword.click();
    if (await password.isVisible()) {
      await password.fill(accounts[handle].pass);
      const signIn = page.getByRole('button', { name: /^sign in$/i });
      if (await signIn.isVisible()) await signIn.click();
    }
    await page.getByRole('button', { name: /^authorize$/i }).click({ timeout: 9000 }).catch(async error => {
      console.log(await page.locator('body').innerText());
      throw error;
    });
    await page.waitForURL(origin + '/settings');
    await page.locator('input[aria-label="teal.fm scrobbling"]:checked').waitFor();
    if (process.env.SCREENS_OUTPUT) await page.screenshot({ path: path.join(process.env.SCREENS_OUTPUT, 'teal-settings-phone.png') });

    async function listen() {
      await page.goto(origin + '/track/' + track.id);
      await page.locator('main').getByRole('button', { name: 'Play', exact: true }).click();
      await page.waitForFunction(() => window.jamAudio.some(audio => audio.ended));
    }
    const write = page.waitForResponse(response => response.url().endsWith('/com.atproto.repo.createRecord') && response.ok());
    await listen();
    await write;
    assert.equal(scrobbles.length, 1);
    assert.equal(scrobbles[0].repo, accounts[handle].did);
    assert.equal(scrobbles[0].record.trackName, track.metadata.title);

    // a song on the radio logs and shows as now playing like one from the queue
    await page.goto(origin + '/radio/fresh');
    const now = page.getByRole('dialog', { name: 'Now playing' });
    const radioWrite = page.waitForResponse(response => response.url().endsWith('/com.atproto.repo.createRecord') && response.ok());
    await now.getByRole('button', { name: 'Listen live', exact: true }).first().click();
    await radioWrite;
    assert.equal(scrobbles.length, 2, 'a radio song is logged');
    assert.equal(scrobbles[1].record.trackName, track.metadata.title);
    assert.ok(statuses.some(status => status.record.item.trackName === track.metadata.title && status.record.item.originUri.includes('/track/')), 'the radio song shows as now playing');
    await now.getByRole('button', { name: 'leave radio' }).click();
    if (process.env.SCREENS_OUTPUT) await page.screenshot({ path: path.join(process.env.SCREENS_OUTPUT, 'teal-radio.png') });

    // a sign-in without the permission while the switch is on (declined, or from before sign-in asked): say so, with a way to fix it
    const other = await fixturePage(browser, accounts, { origin, dist: path.resolve(__dirname, '../build'), context: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } });
    await other.page.goto(origin + '/login?deviceOnly=true&return_to=%2Fsettings');
    await authorizeFixture(other.page, accounts, handle);
    await other.page.waitForURL(origin + '/settings');
    await other.page.evaluate(did => localStorage.setItem('plyr-next:prefs:' + did, JSON.stringify({ prefs: { tealScrobbling: true }, pending: {} })), accounts[handle].did);
    await other.page.reload();
    const notLogging = other.page.getByRole('group', { name: 'teal.fm scrobbling' });
    await notLogging.getByText('not logging', { exact: true }).waitFor();
    assert.equal(await other.page.getByRole('switch', { name: 'teal.fm scrobbling' }).count(), 0, 'no switch claims to be on while nothing is logged');
    if (process.env.SCREENS_OUTPUT) for (const [width, scheme] of [[390, 'dark'], [390, 'light'], [1280, 'dark'], [1280, 'light']]) {
      await other.page.setViewportSize({ width, height: 844 });
      await other.page.emulateMedia({ colorScheme: scheme });
      await notLogging.scrollIntoViewIfNeeded();
      await other.page.screenshot({ path: path.join(process.env.SCREENS_OUTPUT, `teal-not-logging-${width}-${scheme}.png`) });
    }
    const allowed = other.page.waitForRequest(request => new URL(request.url()).pathname === '/oauth/par');
    await notLogging.getByRole('button', { name: 'allow it' }).click();
    assert.match(new URLSearchParams((await allowed).postData()).get('scope'), /fm\.teal\.feed\.play/);
    await other.context.close();

    // signing out and back in must not drop teal.fm: the sign-in asks for it again, and settings has nothing to reconnect
    await page.goto(origin + '/settings');
    await page.getByRole('button', { name: 'sign out' }).click();
    await page.goto(origin + '/login?deviceOnly=true&return_to=%2Fsettings');
    const again = page.waitForRequest(request => new URL(request.url()).pathname === '/oauth/par');
    await page.getByLabel('your handle').fill(handle);
    await page.getByRole('button', { name: /^(sign in|continue at .+)$/i }).last().click();
    const signInScope = new URLSearchParams((await again).postData()).get('scope');
    assert.match(signInScope, /(?:^| )repo:fm\.teal\.feed\.play\?action=create(?: |$)/, 'sign-in again asks for teal.fm plays');
    assert.match(signInScope, /(?:^| )repo:fm\.teal\.actor\.status\?action=create&action=update(?: |$)/, 'sign-in again asks for teal.fm now playing');
    await page.waitForURL('https://pds.fixture.test/**');
    if (await usePassword.isVisible()) await usePassword.click();
    if (await password.isVisible()) {
      await password.fill(accounts[handle].pass);
      const signIn = page.getByRole('button', { name: /^sign in$/i });
      if (await signIn.isVisible()) await signIn.click();
    }
    await page.getByRole('button', { name: /^authorize$/i }).click({ timeout: 9000 });
    await page.waitForURL(origin + '/settings');
    await page.locator('input[aria-label="teal.fm scrobbling"]:checked').waitFor();
    assert.equal(await page.getByText('not logging', { exact: true }).count(), 0, 'still logging after signing in again');
    if (process.env.SCREENS_OUTPUT) await page.screenshot({ path: path.join(process.env.SCREENS_OUTPUT, 'teal-settings-after-sign-in-again.png') });
    const writeAgain = page.waitForResponse(response => response.url().endsWith('/com.atproto.repo.createRecord') && response.ok());
    await listen();
    await writeAgain;
    assert.equal(scrobbles.length, 3, 'plays log again after signing in again');

    await page.goto(origin + '/settings');
    await toggle.uncheck();
    await listen();
    assert.equal(scrobbles.length, 3, 'opt-out prevents further writes even with a retained grant');
    // a browser this account never used: the account's own switch decides what its sign-in asks for
    for (const [on, answer] of [[true, { teal: true }], [false, { teal: false }]]) {
      const fresh = await fixturePage(browser, accounts, { origin, dist: path.resolve(__dirname, '../build') });
      let asked;
      await fresh.context.route('https://jams.next.plyr.fm/v1/sign-in-grants', route => {
        if (route.request().method() === 'POST') asked = route.request().postDataJSON();
        return route.fulfill({ json: answer, headers: { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'content-type' } });
      });
      await fresh.page.goto(origin + '/login');
      const par = fresh.page.waitForRequest(request => new URL(request.url()).pathname === '/oauth/par');
      await fresh.page.getByLabel('your handle').fill(handle);
      await fresh.page.getByRole('button', { name: /^(sign in|continue at .+)$/i }).last().click();
      const scope = new URLSearchParams((await par).postData()).get('scope');
      assert.deepEqual(asked, { did: accounts[handle].did });
      assert.equal(scope.includes('fm.teal.'), on, `a new browser ${on ? 'asks' : 'does not ask'} for teal.fm`);
      await fresh.context.close();
    }
    console.log('Teal consent, one qualified PDS write, radio logging, opt-out, and new-browser sign-in passed');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
