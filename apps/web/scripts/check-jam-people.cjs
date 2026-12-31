// Three real accounts and two real jams servers: an invited guest joins from the link, someone uninvited is kept out,
// and gets in once the host opens the jam. The host and the guests are on different servers.
// Needs an account server with permissioned spaces on 5197 (PLC on 5296), Redis, a built backend and apps/web/build.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { chromium } = require('playwright');
const { authorizeFixture, fixtureAccounts, fixturePage } = require('./pds-browser-fixture.cjs');
const { tracks, serveAudio } = require('./fixture-catalog.cjs');
const { method, names, trackIdFromUri } = require('./xrpc-fixture.cjs');

const site = 'https://plyr.fm';
const coordinator = 'https://jams.next.plyr.fm';
const cors = { 'access-control-allow-origin': site, 'access-control-allow-headers': 'content-type,authorization', 'access-control-allow-methods': 'GET,POST,PUT,OPTIONS' };
const ports = [5311, 5312];
const catalog = tracks.slice(0, Number(process.env.SONGS) || 3).map(track => ({ ...track, record: { ...track.record, cid: 'bafyreib2rxk3rybk3aobmv5cjuql3bm2twh4jo5uxgf5kpqcsgz7soitae' } }));

function servers() {
  const env = { ...process.env, MODE: 'jams', INDEX_MODE: 'disabled', JAM_REDIS_URL: process.env.PLYR_ZIG_TEST_REDIS_URL || 'redis://:jam-fixture-pass@127.0.0.1:6393/0',
    TRACK_COLLECTION_NSID: 'fm.plyr.track', LIST_COLLECTION_NSID: 'fm.plyr.list', PROFILE_COLLECTION_NSID: 'fm.plyr.actor.profile', LIKE_COLLECTION_NSID: 'fm.plyr.like',
    CORS_ALLOWED_ORIGINS: site, PLC_DIRECTORY_URL: 'http://127.0.0.1:5296', JAM_TEST_MODE: '1', JAM_TEST_PDS_ORIGIN: 'http://127.0.0.1:5197' };
  return ports.map(port => spawn(process.env.BACKEND || path.resolve(__dirname, '../../../services/api/zig-out/bin/plyr-backend'), [], { env: { ...env, PORT: String(port) }, stdio: 'ignore' }));
}

/** One person's browser. Everything but the jam itself is made up; the jam goes to the real server on `port`. */
async function person(browser, accounts, handle, port, view) {
  const { page, context } = await fixturePage(browser, accounts, { dist: process.env.DIST || path.resolve(__dirname, '../build'), context: view });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await context.route('https://typeahead.waow.tech/**', route => {
    const q = new URL(route.request().url()).searchParams.get('q');
    return route.fulfill({ json: { actors: Object.keys(accounts).filter(item => item.startsWith(q)).map(item => ({ did: accounts[item].did, handle: item, displayName: item.split('-')[0] })) } });
  });
  await context.route('https://panel-fixture.invalid/**', route => route.request().url().endsWith('/audio.wav') ? serveAudio(route) : route.fulfill({ status: 404 }));
  await context.route('https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?*', route => {
    const did = new URL(route.request().url()).searchParams.get('actor');
    const known = Object.keys(accounts).find(item => accounts[item].did === did);
    return route.fulfill({ json: { did, handle: known, displayName: known?.split('-')[0] } });
  });
  await context.route('https://api.plyr.fm/**', route => {
    const url = new URL(route.request().url());
    const call = method(url);
    const track = ['getTrack', 'getPlayback'].includes(call) ? catalog.find(item => names(url, item.id)) : undefined;
    if (track && call === 'getPlayback') return route.fulfill({ json: { availability: { status: 'available', delivery: { url: 'https://panel-fixture.invalid/audio.wav' } } } });
    if (track) return route.fulfill({ json: track });
    if (call === 'resolveTracks') {
      const ids = route.request().postDataJSON().uris.map(trackIdFromUri);
      const data = catalog.filter(item => ids.includes(item.id));
      return route.fulfill({ json: { data, missing: ids.filter(id => !data.some(item => item.id === id)) } });
    }
    return route.fulfill({ json: { data: call === 'listTracks' ? catalog : [], has_more: false } });
  });
  const local = 'http://127.0.0.1:' + port;
  let asleep = false;
  let going = false;
  let proof;
  const connections = new Set();
  await context.route(url => url.origin === coordinator && ['/v1/jams/join', '/v1/jams/door', '/v1/playback/join'].includes(url.pathname), async route => {
    if (asleep) return route.abort();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    proof = route.request().postDataJSON().serviceToken;
    const response = await fetch(local + new URL(route.request().url()).pathname, { method: 'POST', headers: { 'content-type': 'application/json', origin: site }, body: route.request().postData() });
    await route.fulfill({ status: response.status, contentType: 'application/json', headers: cors, body: await response.text() });
  });
  await context.routeWebSocket(url => url.host === 'jams.next.plyr.fm', socket => {
    const target = new URL(socket.url());
    const server = new WebSocket('ws://127.0.0.1:' + port + target.pathname + target.search, { headers: { origin: site } });
    const waiting = [];
    server.onopen = () => { for (const message of waiting.splice(0)) server.send(message); };
    server.onmessage = event => socket.send(event.data);
    server.onclose = event => { void socket.close({ code: event.code === 1006 ? 1011 : event.code, reason: event.reason }).catch(() => {}); };
    socket.onMessage(message => { if (server.readyState === 1) server.send(message); else waiting.push(message); });
    connections.add(server);
    // an app that closes says why, and the server goes by it
    socket.onClose(code => { connections.delete(server); if (going) server.close(4001); else if (code === undefined || code === 1005) server.close(); else server.close(code === 1000 || code >= 3000 ? code : 4001); });
  });
  return { page, context, errors,
    /** The device goes to sleep: its connections end without the page saying it left, and nothing new gets through. */
    sleep() { asleep = true; for (const connection of connections) connection.close(4001); connections.clear(); },
    wake() { asleep = false; },
    /** What the server says about the jam this account hosts, asked with the proof it last came in with. */
    async hosting() { return (await fetch(local + '/v1/jams/hosting', { method: 'POST', headers: { 'content-type': 'application/json', origin: site }, body: JSON.stringify({ serviceToken: proof }) })).json(); },
    /** Another page in the same window. A browser tells the server the page went away, which playwright leaves out. */
    async go(url) { going = true; await page.goto(url); going = false; },
    async signIn(returnTo) {
    await page.goto(site + '/login?return_to=' + encodeURIComponent(returnTo));
    await authorizeFixture(page, accounts, handle);
    await page.waitForURL(site + returnTo);
  } };
}
const sounding = page => page.waitForFunction(() => window.jamAudio.some(audio => !audio.paused && audio.currentTime > 0));
const silent = page => page.waitForFunction(() => window.jamAudio.every(audio => audio.paused));
module.exports = { servers, person, sounding, silent, ports, site };

async function main() {
  const suffix = Date.now().toString(36);
  const [ana, bo, cy] = ['ana', 'bo', 'cy'].map(name => name + '-' + suffix + '.test');
  const accounts = await fixtureAccounts([ana, bo, cy].map(handle => handle.replace('.test', '')));
  const running = servers();
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' };
  const opened = [];
  try {
    const host = await person(browser, accounts, ana, ports[0], { viewport: { width: 1280, height: 844 }, colorScheme: 'light' });
    const guest = await person(browser, accounts, bo, ports[1], phone);
    const stranger = await person(browser, accounts, cy, ports[1], phone);
    opened.push(host, guest, stranger);
    await host.signIn('/');
    await host.page.getByTestId('home-track-row').first().getByRole('button', { name: /^play/i }).click();
    await sounding(host.page);
    await host.page.getByTestId('player-dock').getByRole('button', { name: 'Queue', exact: true }).click();
    await host.page.getByRole('button', { name: 'Start a jam', exact: true }).click();
    await host.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: site });
    const sheet = host.page.getByRole('dialog', { name: /jam/ });
    await sheet.getByRole('combobox', { name: 'invite someone' }).pressSequentially('bo');
    await sheet.getByRole('option').first().click();
    // picking someone is the only tap: the jam is on and its link is copied
    await sheet.getByRole('status').filter({ hasText: /link copied\s*send it to bo/ }).waitFor();
    const link = new URL(await host.page.evaluate(() => navigator.clipboard.readText()));
    assert.match(link.pathname, /^\/jam\//);

    // alone on the jam's page, the first to join lands there: no note about it on top
    await host.page.keyboard.press('Escape');
    await host.page.getByRole('link', { name: /^your jam/ }).click();
    await host.page.getByText('nobody else is here yet.').waitFor();
    await host.page.evaluate(() => { window.notes = 0; new MutationObserver(() => { if (document.querySelector('.arrival')) window.notes++; }).observe(document.body, { childList: true, subtree: true }); });
    await Promise.all([guest, stranger].map(({ page }) => page.goto(link.href)));
    await guest.page.getByRole('heading', { name: 'ana’s jam' }).waitFor();
    assert.equal(await guest.page.getByText(/playing now|listening together/).count(), 0, 'signed out, the invite only says whose jam it is');
    await Promise.all([guest, stranger].map(async (item, at) => {
      await item.page.getByRole('link', { name: 'sign in to join' }).click();
      await authorizeFixture(item.page, accounts, [bo, cy][at]);
    }));
    await guest.page.getByText('ana is hosting', { exact: true }).waitFor();
    await sounding(guest.page);
    await host.page.getByRole('list', { name: '2 in this jam' }).waitFor();
    assert.equal(await host.page.evaluate(() => window.notes), 0, 'the jam’s page shows who came, so no note covers it');
    console.log('invited guest joined from the link and hears the jam, on another server');
    await stranger.page.getByRole('alert').getByText('check that the host invited this account.').waitFor();
    await stranger.page.reload();
    await stranger.page.getByText('this account isn’t invited yet. ask ana to let you in.').waitFor();
    assert.equal(await stranger.page.getByText('playing now').count(), 0, 'nobody uninvited learns what’s on');
    console.log('someone uninvited was kept out');

    await host.page.getByRole('button', { name: 'invite', exact: true }).click();
    await sheet.getByRole('button', { name: 'let anyone with the link join' }).click();
    await sheet.getByRole('status').filter({ hasText: /link copied\s*anyone with it can join/ }).waitFor();
    assert.equal(await host.page.evaluate(() => navigator.clipboard.readText()), link.href);
    await stranger.page.reload();
    await stranger.page.getByText('2 people are listening together').waitFor();
    await stranger.page.getByText('playing now').waitFor();
    console.log('at the door: who is there and what is on, only for someone let in');
    await stranger.page.getByRole('button', { name: /^(join|check again)$/ }).click();
    await stranger.page.getByText('ana is hosting', { exact: true }).waitFor();
    await sounding(stranger.page);
    console.log('they joined once the jam was public');

    // off the jam's page, the player says you're in one, and the queue says who with and who added what
    await guest.page.getByTestId('player-dock').getByRole('link', { name: 'jam', exact: true }).waitFor();
    await host.page.keyboard.press('Escape');
    await host.page.getByRole('link', { name: 'home', exact: true }).first().click();
    const queue = host.page.locator('aside');
    if (!await queue.getByRole('link', { name: /^your jam/ }).isVisible()) await host.page.getByTestId('player-dock').getByRole('button', { name: 'Queue', exact: true }).click();
    await queue.getByRole('link', { name: 'your jam you, bo and cy' }).waitFor();
    await host.page.getByTestId('player-dock').getByRole('link', { name: 'jam with bo +1' }).waitFor();
    await guest.page.getByRole('link', { name: 'home', exact: true }).first().click();
    // a tap on a song puts it in line and leaves the one that's on alone
    const song = guest.page.getByTestId('home-track-row').nth(1);
    await song.getByRole('button', { name: /^add .* to the jam$/i }).click();
    await song.getByRole('button', { name: /is up next in the jam$/ }).waitFor();
    await host.page.getByTestId('player-dock').getByText(catalog[0].metadata.title).first().waitFor();
    await sounding(host.page);
    await queue.getByText('you added this').waitFor();
    await queue.getByLabel('bo added this').waitFor();
    await guest.page.getByTestId('player-dock').getByRole('link', { name: 'jam', exact: true }).click();
    await guest.page.getByText('ana is hosting', { exact: true }).waitFor();
    console.log('the queue says who is in the jam and who added each song');

    await host.page.keyboard.press('Escape');
    await host.page.goto(link.href);
    await host.page.getByRole('button', { name: 'back to your jam' }).click();
    const everyone = page => page.getByRole('list', { name: '3 in this jam' });
    await Promise.all([host, guest, stranger].map(({ page }) => everyone(page).waitFor()));
    assert.equal(await guest.page.getByRole('button', { name: /show everyone as/ }).count(), 0, 'only the host picks');
    await host.page.getByRole('button', { name: 'show everyone as marbles' }).click();
    await Promise.all([host, guest, stranger].map(({ page }) => page.locator('.bowl').waitFor()));
    await host.page.getByRole('button', { name: 'show everyone as faces' }).click();
    await Promise.all([host, guest, stranger].map(({ page }) => page.locator('.bowl').waitFor({ state: 'detached' })));
    console.log('the host turned everyone into marbles and back, across two servers');

    await stranger.page.getByTestId('player-dock').getByRole('button', { name: 'Pause', exact: true }).click();
    await Promise.all([host, guest, stranger].map(({ page }) => silent(page)));
    console.log('a pause reached everyone');

    const faces = (page, count, away) => page.waitForFunction(({ count, away }) => {
      const list = document.querySelector(`ul[aria-label="${count} in this jam"]`);
      return !!list && [...list.querySelectorAll('li')].filter(item => item.querySelector('small')?.textContent === 'away').length === away;
    }, { count, away }, { timeout: 30_000 });
    const place = host.page.getByTestId('player-dock').getByRole('slider', { name: 'Playback position' });
    await place.fill(String(Number(await place.getAttribute('max')) - 6));
    await guest.page.waitForFunction(() => { const slider = document.querySelector('[data-testid="player-dock"] input[type="range"]'); return slider && slider.max - slider.value < 8; });
    host.sleep();
    await Promise.all([guest, stranger].map(({ page }) => faces(page, 3, 1)));
    console.log('the host’s phone went to sleep: still in the jam, and away');
    // the song that's on runs out with nobody but guests to hear it
    const next = await guest.page.getByRole('button', { name: /^Up next: / }).getAttribute('aria-label');
    await guest.page.getByTestId('player-dock').getByRole('button', { name: 'Play', exact: true }).click();
    const on = page => page.getByTestId('player-dock').getByText(/^Up next: (.*)\. Open/.exec(next)[1]).first().waitFor({ timeout: 30_000 });
    await Promise.all([guest, stranger].map(({ page }) => on(page)));
    await Promise.all([guest, stranger].map(({ page }) => sounding(page)));
    assert.equal(await guest.page.getByText('the jam changed').count(), 0);
    console.log('the jam went on to the next song without the host');
    host.wake();
    await Promise.all([host, guest, stranger].map(({ page }) => faces(page, 3, 0)));
    console.log('it woke up: back, on another server too');

    // everyone is at the end of a song, and it stopped there: play goes on from it, for a guest too
    const dock = page => page.getByTestId('player-dock');
    await dock(host.page).getByRole('button', { name: 'Pause', exact: true }).click();
    await silent(guest.page);
    await guest.page.getByRole('link', { name: 'home', exact: true }).first().click();
    await guest.page.getByTestId('home-track-row').nth(2).getByRole('button', { name: /^add .* to the jam$/i }).click();
    await guest.page.getByText('added to the jam').first().waitFor();
    await dock(guest.page).getByRole('link', { name: 'jam', exact: true }).click();
    await place.press('End');
    // the file goes on for longer than the song says it is, so the end is where the service says, not the slider's
    await guest.page.waitForFunction(end => document.querySelector('[data-testid="player-dock"] input[type="range"]')?.value >= end - 0.3, catalog[1].metadata.duration_seconds);
    const after = await guest.page.getByRole('button', { name: /^Up next: / }).getAttribute('aria-label');
    await dock(guest.page).getByRole('button', { name: 'Play', exact: true }).click();
    await Promise.all([host, guest, stranger].map(({ page }) => dock(page).getByText(/^Up next: (.*)\. Open/.exec(after)[1]).first().waitFor()));
    await Promise.all([host, guest, stranger].map(({ page }) => sounding(page)));
    console.log('play at the end of a song started the next one');

    await stranger.page.getByRole('button', { name: 'leave jam' }).click();
    await Promise.all([host, guest].map(({ page }) => faces(page, 2, 0)));
    console.log('someone who leaves is gone, not away');

    // the same account in a second window is one person, there until the last one leaves
    const second = await guest.context.newPage();
    await second.goto(link.origin);
    opened.push({ page: second, errors: [] });
    await second.getByTestId('jam-elsewhere').getByText('you’re in a jam').waitFor();
    if (process.env.SHOTS) { await second.screenshot({ path: process.env.SHOTS + '/bare-phone.png' }); await second.setViewportSize({ width: 1280, height: 844 }); await second.waitForTimeout(500); await second.screenshot({ path: process.env.SHOTS + '/bare-desktop.png' }); await second.setViewportSize({ width: 390, height: 844 }); }
    await second.getByRole('link', { name: 'join here' }).click();
    await faces(second, 2, 0);
    await second.getByRole('button', { name: 'leave jam' }).click();
    await second.waitForTimeout(1_500);
    assert.equal(await second.getByTestId('jam-elsewhere').count(), 0, 'nobody is asked back into the jam they just left');
    await second.close();
    await host.page.waitForTimeout(2_500);
    await faces(host.page, 2, 0);
    console.log('two windows of one account are one person, still there when one leaves');

    // everyone's phone asleep: whoever is left is never told that nobody came
    guest.sleep();
    await faces(host.page, 2, 1);
    assert.equal(await host.page.getByText('nobody else is here yet.').count(), 0);
    guest.wake();
    await faces(host.page, 2, 0);
    // a window closed without leaving: the next one offers the jam, or a way out of it
    await guest.go(link.origin);
    await faces(host.page, 2, 1);
    await guest.page.getByTestId('jam-elsewhere').getByRole('button', { name: 'leave the jam' }).click();
    await guest.page.getByTestId('jam-elsewhere').waitFor({ state: 'detached' });
    await host.page.getByText('nobody else is here yet.').waitFor();
    console.log('alone only once everyone has left');

    // the host starts another jam without leaving the first, from a second window: a host has one jam, so everyone goes along
    for (const { page } of [guest, stranger]) {
      await page.goto(link.href);
      await page.getByRole('button', { name: 'join', exact: true }).click();
      await page.getByText('ana is hosting', { exact: true }).waitFor();
    }
    await Promise.all([host, guest, stranger].map(({ page }) => faces(page, 3, 0)));
    const start = async (page, open) => {
      await page.goto(site + '/');
      await page.getByTestId('home-track-row').first().getByRole('button', { name: /^play/i }).click();
      await sounding(page);
      if (!await page.getByRole('button', { name: 'Start a jam', exact: true }).isVisible()) await dock(page).getByRole('button', { name: 'Queue', exact: true }).click();
      await page.getByRole('button', { name: 'Start a jam', exact: true }).click();
      const sheet = page.getByRole('dialog', { name: /jam/ });
      if (open) await sheet.getByRole('button', { name: /public jam/ }).click();
      else { await sheet.getByRole('combobox', { name: 'invite someone' }).pressSequentially('bo'); await sheet.getByRole('option').first().click(); }
      await sheet.getByRole('status').filter({ hasText: /link copied/ }).waitFor();
      return new URL(await page.evaluate(() => navigator.clipboard.readText()));
    };
    const laptop = await host.context.newPage();
    opened.push({ page: laptop, errors: [] });
    const newer = await start(laptop, true);
    assert.notEqual(newer.pathname, link.pathname);
    await Promise.all([host, guest, stranger].map(({ page }) => page.waitForURL(newer.href)));
    await Promise.all([host, guest, stranger].map(({ page }) => faces(page, 3, 0)));
    await Promise.all([host, guest, stranger].map(({ page }) => sounding(page)));
    console.log('starting another jam took everyone along: a host has one');

    // only bo is invited to the next one: cy hears that the jam ended, and the first jam's link leads to it
    const third = await start(laptop, false);
    await guest.page.waitForURL(third.href);
    await stranger.page.getByText('the jam has ended').waitFor();
    if (process.env.SHOTS) await stranger.page.screenshot({ path: process.env.SHOTS + '/ended-phone.png' });
    await stranger.page.getByText('this account isn’t invited yet. ask ana to let you in.').waitFor();
    await guest.page.getByRole('button', { name: 'leave jam' }).click();
    await guest.go(link.href + '?join=1');
    await guest.page.waitForURL(third.href);
    await faces(guest.page, 2, 0);
    assert.deepEqual(await host.hosting(), { state: 'hosting', key: decodeURIComponent(third.pathname).split('~')[1] });
    assert.deepEqual(await guest.hosting(), { state: 'unknown' });
    console.log('an old link leads to the jam the host has now');

    // the host leaves on one device and is still there on the other; then on that one too, and it's over
    await host.page.getByRole('button', { name: 'leave jam' }).click();
    await guest.page.waitForTimeout(6_000);
    await faces(guest.page, 2, 0);
    await laptop.keyboard.press('Escape');
    await laptop.goto(third.href);
    await laptop.getByRole('button', { name: 'back to your jam' }).click();
    await laptop.getByRole('button', { name: 'leave jam' }).click();
    await guest.page.getByText('the jam has ended').waitFor();
    await guest.page.getByText('the music stopped and everyone went home.').waitFor();
    if (process.env.SHOTS) await guest.page.screenshot({ path: process.env.SHOTS + '/over-phone.png' });
    await silent(guest.page);
    assert.deepEqual(await host.hosting(), { state: 'none' });
    console.log('the host leaving ended the jam for everyone');
    for (const { errors } of opened) assert.deepEqual(errors, []);
  } catch (error) {
    for (const [at, { page }] of opened.entries()) await page.screenshot({ path: `/tmp/jam-people-${at}.png` }).catch(() => {});
    throw error;
  } finally {
    await browser.close();
    for (const child of running) child.kill('SIGTERM');
  }
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
