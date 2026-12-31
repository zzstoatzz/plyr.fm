import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

const coordinator = 'https://jams.next.plyr.fm';
const api = 'https://api.plyr.fm';
const jamType = 'fm.plyr.next.jam';
const track = 'Sounds of the Drone Mix';
const artistPath = '/u/did:plc:cqqtuv75m7e5s4uj6nw4czyu';
const { LIVE_CHECK_HANDLE: hostHandle, LIVE_CHECK_PASSWORD: hostPassword, LIVE_CHECK_PDS: hostOrigin,
  LIVE_CHECK_GUEST_HANDLE: guestHandle, LIVE_CHECK_GUEST_PASSWORD: guestPassword } = process.env;
assert.ok(hostHandle && guestHandle && hostHandle !== guestHandle && guestPassword, 'two dedicated accounts are required');

async function fetchJson(url, label) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  assert.ok(response.ok, `${label} returned HTTP ${response.status}`);
  return response.json();
}

const identity = await fetchJson('https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?' + new URLSearchParams({ handle: guestHandle }), 'guest handle lookup');
assert.match(identity.did, /^did:plc:[a-z2-7]{24}$/);
const document = await fetchJson('https://plc.directory/' + identity.did, 'guest DID lookup');
assert.ok(document.id === identity.did && document.alsoKnownAs.includes('at://' + guestHandle), 'guest identity does not match');
const guestOrigin = document.service.find(service => service.id.endsWith('#atproto_pds'))?.serviceEndpoint;
const host = await browserAccount(hostHandle, hostPassword, hostOrigin);
const guest = await browserAccount(guestHandle, guestPassword, guestOrigin);

async function hostRpc(method, body, token) {
  return fetch(new URL('/xrpc/com.atproto.' + method, host.pds), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
}

async function openClient(browser, width, permitSpaceWrite) {
  const context = await browser.newContext({
    viewport: { width, height: 900 }, isMobile: width === 390, hasTouch: width === 390, serviceWorkers: 'block'
  });
  await context.addInitScript(() => {
    const Base = window.Audio;
    window.testAudio = [];
    window.Audio = class extends Base {
      constructor(...args) { super(...args); window.testAudio.push(this); }
    };
  });
  await context.route(`${api}/xrpc/fm.plyr.unspecced.recordPlay*`, route => route.abort());
  await context.route(`${coordinator}/v1/playback/join`, route => route.abort());
  const page = await context.newPage();
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.origin === coordinator && url.pathname === '/v1/jams/join') {
      console.log(`browser ${width}px ${url.pathname}: HTTP ${response.status()}`);
    }
  });
  // what a stall looks like from the page: uncaught errors and failed calls (paths only, no queries)
  page.on('pageerror', error => console.error(`browser ${width}px page error: ${error.message.slice(0, 200)}`));
  page.on('requestfailed', request => {
    const url = new URL(request.url()), reason = request.failure()?.errorText ?? '';
    // net::ERR_FAILED is this check's own route.abort()
    if (reason === 'net::ERR_FAILED' || !(request.isNavigationRequest() || url.origin === api || url.origin === coordinator || url.pathname.startsWith('/xrpc/'))) return;
    console.error(`browser ${width}px request failed: ${url.origin}${url.pathname} ${reason}`);
  });
  page.on('response', response => {
    if (response.status() < 400) return;
    const url = new URL(response.url());
    if (url.origin === app || url.origin === api || url.origin === coordinator || url.pathname.startsWith('/oauth/') || url.pathname.startsWith('/xrpc/'))
      console.error(`browser ${width}px HTTP ${response.status()}: ${url.origin}${url.pathname}`);
  });
  page.setDefaultTimeout(20_000);
  await context.route('**/xrpc/**', route => {
    const request = route.request(), url = new URL(request.url());
    if (request.method() === 'POST' && /^\/xrpc\/com\.atproto\.(repo|space|memberspace)\./.test(url.pathname)
      && !permitSpaceWrite?.(url, request.postDataJSON(), page.url())) return route.abort();
    return route.continue();
  });
  return { context, page };
}

async function playing(page) {
  const sample = await page.waitForFunction(() => {
    const audio = window.testAudio.find(item => !item.paused && !item.seeking && item.readyState >= 2);
    return audio && { url: audio.currentSrc, time: audio.currentTime };
  });
  await page.waitForFunction(start => window.testAudio.some(audio => audio.currentSrc === start.url && !audio.paused
    && !audio.seeking && audio.readyState >= 2 && audio.currentTime > start.time + 0.25), await sample.jsonValue());
}

async function openQueue(page) {
  await page.getByTestId('player-dock').getByRole('button', { name: 'Queue', exact: true }).click();
  return page.getByRole('region', { name: 'Queue', exact: true });
}

const browser = await chromium.launch();
let session, space;
let hostClient, guestClient, hostConsented = false, guestConsented = false;
let stage = 'preparing test account cleanup';
const errors = [];

try {
  const response = await hostRpc('server.createSession', { identifier: hostHandle, password: hostPassword });
  assert.ok(response.ok, `fixture cleanup authentication returned HTTP ${response.status}`);
  session = await response.json();
  assert.ok(session.did?.startsWith('did:plc:') && session.did !== identity.did && session.accessJwt && session.refreshJwt, 'invalid host session');

  hostClient = await openClient(browser, 1280, (url, body, currentPage) => {
    if (url.origin !== host.pds.origin) return false;
    if (url.pathname === '/xrpc/com.atproto.space.createSpace') {
      if (body.spaceType !== jamType || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(body.skey)) return false;
      if (new URL(currentPage).origin !== app) return false;
      if (body.policy?.$type !== 'com.atproto.memberspace.policy' || ['publicRead', 'publicWrite', 'publishPolicy', 'publishMembers'].some(field => body.policy[field] !== false)) return false;
      const candidate = `at:space/${session.did}/${jamType}/${body.skey}`; // the PDS form (zds 0.18.3)
      if (space && space !== candidate) return false;
      space = candidate;
      return true;
    }
    // a jam that's over takes its space with it, and so does any older one the account left behind
    if (url.pathname === '/xrpc/com.atproto.space.deleteSpace') return body.space?.startsWith(`at:space/${session.did}/${jamType}/`);
    if (!space || body.space !== space) return false;
    if (url.pathname === '/xrpc/com.atproto.space.putRecord') return body.repo === session.did && body.rkey === 'self'
      && body.collection === 'fm.plyr.next.jamState' && body.record?.$type === body.collection;
    // whoever is let in can write their own records there
    return url.pathname === '/xrpc/com.atproto.memberspace.putMembers' && body.members?.length === 1
      && body.members[0].did === identity.did && body.members[0].read === true && body.members[0].write === true;
  });
  await hostClient.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app });
  guestClient = await openClient(browser, 390);
  const hostPage = hostClient.page, guestPage = guestClient.page;
  const step = label => { stage = label; };

  // signed-out settings has no sign-in link in main; upload does, and returns to itself
  step('opening host upload');
  await hostPage.goto(app + '/upload');
  await host.signIn(hostPage, label => step('host ' + label));
  hostConsented = true;
  await hostPage.waitForURL(app + '/upload');
  await hostPage.goto(app + '/settings');
  await hostPage.getByRole('button', { name: 'sign out', exact: true }).waitFor();

  step('opening an existing public recording in the artist catalog');
  await hostPage.goto(app + artistPath);
  await hostPage.locator('main').getByRole('button', { name: 'Play ' + track, exact: true }).click();
  step('decoding audio in the host browser');
  await playing(hostPage);
  step('reading the host queue and artist continuation');
  const hostQueue = await openQueue(hostPage);
  // the queue's entries (up next and the artist continuation); the now-playing hero
  // and the suggestions under the queue (keep playing, shown outside a jam) aren't shared
  await hostPage.getByTestId('player-dock').getByText(track, { exact: true }).waitFor();
  const hostNext = hostQueue.locator('.upcoming-list a[href^="/track/"]');
  await hostNext.first().waitFor();
  // a long continuation shows its first rows only; the jam shares all of it
  const more = hostQueue.locator('.upcoming-list').getByRole('button', { name: /^show \d+ more$/ });
  if (await more.isVisible()) {
    const total = await hostQueue.locator('.upcoming-list .count').evaluateAll(counts => counts.reduce((sum, count) => sum + Number(count.textContent), 0));
    await more.click();
    await hostNext.nth(total - 1).waitFor();
  }
  const titles = await hostNext.allTextContents();

  step('starting a jam by inviting the dedicated guest');
  await hostQueue.getByRole('button', { name: 'Start a jam', exact: true }).click();
  const sheet = hostPage.getByRole('dialog', { name: /^(start a jam|your jam)$/ });
  await sheet.getByRole('combobox', { name: 'invite someone' }).pressSequentially(guestHandle);
  await sheet.getByRole('option').filter({ hasText: guestHandle }).first().click();
  await sheet.getByRole('status').filter({ hasText: /link copied\s*send it to / }).waitFor();
  assert.ok(space, 'the jam started without its space');
  step('hearing the jam in the host browser');
  await playing(hostPage);

  step('reading the copied link');
  const room = await hostPage.evaluate(() => navigator.clipboard.readText());
  assert.equal(decodeURIComponent(room), `${app}/jam/${session.did}~${space.split('/').at(-1)}`);
  await sheet.getByRole('button', { name: 'Close your jam' }).click();

  step('opening the invite signed out');
  await guestPage.goto(room);
  await guest.signIn(guestPage, label => step('guest ' + label), 'sign in to join');
  guestConsented = true;
  step('joining automatically after the guest signs in');
  await guestPage.waitForURL(room);
  await guestPage.getByText(/can join$|is hosting$|is invited yet$/).waitFor();
  await guestPage.getByText(/ is hosting$/).waitFor();
  await guestPage.getByTestId('player-dock').getByText(track, { exact: true }).waitFor();
  const unlock = guestPage.getByRole('button', { name: 'play audio on this device' });
  await Promise.race([playing(guestPage), unlock.waitFor()]);
  if (await unlock.isVisible()) await unlock.click();
  await playing(guestPage);

  // "it plays" is true of sound that cuts out twice a second too, so listen for a minute
  step('listening to the guest for a minute');
  const heard = await guestPage.evaluate(async () => {
    const audio = window.testAudio.find(item => !item.paused);
    let jumps = 0, moved = 0, last = audio.currentTime;
    audio.addEventListener('seeking', () => { jumps++; });
    const started = performance.now();
    while (performance.now() - started < 60_000) {
      await new Promise(resolve => setTimeout(resolve, 100));
      const step = audio.currentTime - last;
      last = audio.currentTime;
      if (step > 0 && step < 0.5) moved += step;
    }
    return { jumps, moved: Math.round(moved), at: audio.currentTime };
  });
  const hostAt = await hostPage.evaluate(() => window.testAudio.find(item => !item.paused).currentTime);
  console.log(`the guest heard ${heard.moved} of 60 seconds with ${heard.jumps} jumps, ${(hostAt - heard.at).toFixed(2)} s from the host`);
  assert.ok(heard.jumps <= 4 && heard.moved >= 50, `the guest's sound keeps cutting out: ${heard.jumps} jumps, ${heard.moved} of 60 seconds heard`);
  assert.ok(Math.abs(hostAt - heard.at) < 1.5, 'the guest is out of step with the host');

  step('verifying the guest queue matches the host queue');
  await guestPage.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'library', exact: true }).click();
  await guestPage.getByRole('link', { name: 'open queue', exact: true }).click();
  const guestQueue = guestPage.getByRole('region', { name: 'Queue', exact: true });
  const guestNext = guestQueue.getByRole('region', { name: 'up next' }).locator('a[href^="/track/"]');
  await guestNext.first().waitFor();
  assert.deepEqual(await guestNext.allTextContents(), titles);

  step('adding a song as the guest');
  await guestPage.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'home', exact: true }).click();
  const tap = guestPage.getByTestId('home-track-row').getByRole('button', { name: /^Add .* to the jam$/ }).first();
  const added = (await tap.getAttribute('aria-label')).replace(/^Add | to the jam$/g, '');
  await tap.click();
  await guestPage.getByText('added to the jam', { exact: true }).waitFor();
  await hostNext.nth(titles.length).waitFor();
  assert.deepEqual(await hostNext.allTextContents(), [...titles, added], 'the song goes to the end of the jam’s queue');
  await hostPage.getByTestId('player-dock').getByText(track, { exact: true }).waitFor();
  await playing(hostPage);

  step('verifying that host pause reaches the guest');
  await hostPage.getByTestId('player-dock').getByRole('button', { name: 'Pause', exact: true }).click();
  await guestPage.getByTestId('player-dock').getByRole('button', { name: 'Play', exact: true }).waitFor();
  await guestPage.waitForFunction(() => window.testAudio.every(audio => audio.paused));
  await guestPage.goto(room);
  await guestPage.getByRole('button', { name: 'join', exact: true }).click();
  await guestPage.getByText(/can join$|is hosting$|is invited yet$/).waitFor();
  await guestPage.getByRole('button', { name: 'leave jam', exact: true }).click();
  await guestPage.getByRole('button', { name: 'join', exact: true }).waitFor();
  await guestPage.getByRole('button', { name: 'join', exact: true }).click();
  await guestPage.getByText(/can join$|is hosting$|is invited yet$/).waitFor();
  await guestPage.getByTestId('player-dock').getByRole('button', { name: 'Play', exact: true }).waitFor();
  await guestPage.getByRole('button', { name: 'leave jam', exact: true }).click();
  await hostQueue.getByRole('link', { name: /^your jam/ }).click();
  step('the host leaving ends the jam, and its space goes');
  const gone = hostPage.waitForResponse(response => response.url().endsWith('/xrpc/com.atproto.space.deleteSpace') && response.request().postDataJSON().space === space);
  await hostPage.getByRole('button', { name: 'leave jam', exact: true }).click();
  assert.ok((await gone).ok(), 'the app could not delete the space of the jam it ended');
} catch (error) {
  if (stage === 'decoding audio in the host browser') {
    const media = await hostClient.page.evaluate(() => window.testAudio.map(audio => ({
      ready: audio.readyState, network: audio.networkState, error: audio.error?.code ?? null, paused: audio.paused, time: Math.floor(audio.currentTime)
    }))).catch(() => []);
    console.error('host media state', JSON.stringify(media));
  }
  {
    // where it stopped: the page's path and what it says (GitHub masks the account secrets)
    const page = stage.startsWith('guest') ? guestClient?.page : hostClient?.page;
    const at = page ? new URL(page.url()) : null;
    const said = await page?.locator('body').innerText().catch(() => '') ?? '';
    console.error('stopped at', at ? at.origin + at.pathname : '?', '::', said.replace(/\s+/g, ' ').slice(0, 300));
  }
  // assertions here compare public track titles; other errors can carry account details
  const detail = error.name === 'AssertionError' ? `: ${error.message}` : '';
  errors.push(new Error(`live Jam failed at ${stage} (${error.name})${detail}`));
} finally {
  for (const [client, account, consented, role] of [[guestClient, guest, guestConsented, 'guest'], [hostClient, host, hostConsented, 'host']]) {
    try {
      if (consented) await account.signOut(client.page, '/settings');
    } catch (error) {
      errors.push(new Error(`${role} browser sign-out failed (${error.name})`));
    }
    try { await client?.context.close(); } catch (error) { errors.push(new Error(`${role} browser cleanup failed (${error.name})`)); }
  }
  try { await browser.close(); } catch (error) { errors.push(new Error(`browser cleanup failed (${error.name})`)); }
  try {
    if (space) {
      const removed = await hostRpc('space.deleteSpace', { space }, session.accessJwt);
      // the app has usually deleted it by now
      const absent = !removed.ok && (await removed.json().catch(() => ({}))).error === 'SpaceNotFound';
      assert.ok(removed.ok || absent, `fixture Space deletion returned HTTP ${removed.status}`);
      console.log(removed.ok ? 'deleted the exact private fixture Space' : 'fixture Space was already absent');
    }
  } catch (error) { errors.push(error); }
  try {
    if (session?.refreshJwt) {
      const ended = await hostRpc('server.deleteSession', undefined, session.refreshJwt);
      assert.ok(ended.ok, `fixture cleanup session deletion returned HTTP ${ended.status}`);
    }
  } catch (error) { errors.push(error); }
}
if (errors.length) throw new AggregateError(errors, 'live Jam verification failed');
console.log('1280px host and 390px guest passed queue handoff, copied invite, signed-out join, playback, pause, and signed-in rejoin');
