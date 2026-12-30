const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { authorizeFixture, fixtureAccounts, fixturePage } = require('./pds-browser-fixture.cjs');
const { tracks, serveAudio } = require('./fixture-catalog.cjs');
const { method, names, trackIdFromUri } = require('./xrpc-fixture.cjs');

const site = 'https://plyr.fm';
const coordinator = 'https://jams.next.plyr.fm';
const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-svelte-jams';
const catalog = tracks.slice(0, 3).map(track => ({
  ...track, record: { ...track.record, cid: 'bafyreib2rxk3rybk3aobmv5cjuql3bm2twh4jo5uxgf5kpqcsgz7soitae' }
}));

async function run(browser, accounts, { delayedSolo = false, startFromQueue = false } = {}) {
  const host = 'sveltejamhost.test';
  const guest = 'sveltejamguest.test';
  const roomOf = key => site + '/jam/' + encodeURIComponent(accounts[host].did + '~' + key);
  // the sheet names the jam; the first join says which
  let key;
  const sockets = new Set();
  const commands = [];
  const soloCommands = [];
  const errors = [];
  let state;
  let joins = 0;
  let rejectFirstPublish = startFromQueue;
  const spaceWrites = [];
  let revisedTrack = false;
  const guestFailures = [500, 403];
  const firstAdd = Promise.withResolvers();
  const guestAdmission = Promise.withResolvers();

  async function setup(width, scheme, isGuest = false) {
    const result = await fixturePage(browser, accounts, {
      dist: path.resolve(__dirname, '../build'),
      context: { viewport: { width, height: 844 }, colorScheme: scheme, isMobile: width === 390, hasTouch: width === 390 },
    });
    const { page, context } = result;
    let roomSocket;
    page.on('pageerror', error => errors.push(error.message));
    await context.route('https://pds.fixture.test/xrpc/com.atproto.space.putRecord', route => {
      if (!rejectFirstPublish) return route.fallback();
      rejectFirstPublish = false;
      return route.fulfill({ status: 503, json: {} });
    });
    page.on('request', request => {
      const [, name] = request.url().match(/com\.atproto\.((?:space|memberspace)\.(?:createSpace|updateSpace|putMembers|putRecord))$/) ?? [];
      if (name) spaceWrites.push({ name, body: request.postDataJSON() });
    });
    await context.route('https://typeahead.waow.tech/**', route => route.fulfill({ json: {
      actors: guest.startsWith(new URL(route.request().url()).searchParams.get('q')) ? [{ did: accounts[guest].did, handle: guest, displayName: 'jam guest' }] : []
    } }));
    await context.route('https://panel-fixture.invalid/**', route => route.request().url().endsWith('/audio.wav')
      ? serveAudio(route) : route.fulfill({ status: 404 }));
    await context.route('https://api.plyr.fm/**', route => {
      const url = new URL(route.request().url());
      const call = method(url);
      const published = ['getTrack', 'getPlayback'].includes(call) ? catalog.find(item => names(url, item.id)) : undefined;
      const track = startFromQueue && published === catalog[0]
        ? { ...published, metadata: { ...published.metadata, duration_seconds: null } }
        : published;
      if (track && call === 'getPlayback') return route.fulfill({ json: {
        availability: { status: 'available', delivery: { url: 'https://panel-fixture.invalid/audio.wav' } }
      } });
      if (revisedTrack && published === catalog[0]) return route.fulfill({ json: {
        ...track, record: { ...track.record, cid: 'revised-cid' },
        metadata: { ...track.metadata, title: 'revised recording', duration_seconds: 60 }
      } });
      if (track) return route.fulfill({ json: track });
      if (call === 'resolveTracks') {
        const ids = route.request().postDataJSON().uris.map(trackIdFromUri);
        const data = catalog.filter(item => ids.includes(item.id));
        return route.fulfill({ json: { data, missing: ids.filter(id => !data.some(item => item.id === id)) } });
      }
      if (call === 'listTracks') return route.fulfill({ json: {
        data: startFromQueue ? [{ ...catalog[0], metadata: { ...catalog[0].metadata, duration_seconds: null } }, ...catalog.slice(1)] : catalog,
        has_more: false
      } });
      return route.fulfill({ json: { data: [], has_more: false } });
    });
    await context.route(coordinator + '/v1/playback/join', route => delayedSolo || startFromQueue ? route.fulfill({ status: 503, json: {} })
      : route.fulfill({ json: { ticket: 'solo-ticket', connectionId: 'solo-connection' } }));
    await context.routeWebSocket('wss://jams.next.plyr.fm/v1/jams/socket?ticket=solo-ticket', socket => {
      const solo = catalog[1];
      socket.send(JSON.stringify({ type: 'state', state: {
        epoch: 'solo', revision: 1, occurrence: 1, index: 0, playing: false, positionMs: 34000, updatedAtMs: Date.now(),
        queue: [{ id: solo.id, uri: solo.record.uri, cid: solo.record.cid, durationMs: solo.metadata.duration_seconds * 1000, key: 'solo-track' }],
        personal: { explicitEnd: 1, tailKind: null, label: null, repeat: 'off', keepPlaying: false, cursor: null, output: null, disconnected: false },
      } }));
      socket.onMessage(payload => {
        const value = JSON.parse(String(payload));
        if (value.type !== 'ping') soloCommands.push(value);
      });
    });
    await context.route(coordinator + '/v1/jams/join', async route => {
      const admission = route.request().postDataJSON();
      assert.equal(admission.host, accounts[host].did);
      key ??= admission.key;
      assert.match(key, /^[a-f\d-]{36}$/);
      assert.equal(admission.key, key);
      assert.equal(typeof admission.serviceToken, 'string');
      assert.equal(typeof admission.delegationToken, 'string');
      if (isGuest && guestFailures.length) {
        await guestAdmission.promise;
        return route.fulfill({ status: guestFailures.shift(), json: {} });
      }
      if (admission.initial) {
        assert.equal(admission.initial.queue[0].id, catalog[0].id);
        state ??= { ...admission.initial, epoch: 'room-epoch', revision: 1, occurrence: 1, updatedAtMs: Date.now() };
      }
      if (!state) return route.fulfill({ status: 409, json: { error: { message: 'The host needs to start this Jam' } } });
      joins++;
      return route.fulfill({ json: { ticket: 'room-ticket' } });
    });
    await context.routeWebSocket('wss://jams.next.plyr.fm/v1/jams/socket?ticket=room-ticket', socket => {
      roomSocket = socket;
      sockets.add(socket);
      socket.onClose(() => sockets.delete(socket));
      const send = data => socket.send(JSON.stringify(data));
      send({ type: 'state', state });
      socket.onMessage(async payload => {
        const command = JSON.parse(String(payload));
        if (command.type === 'ping') {
          send({ type: 'pong', id: command.id, serverTimeMs: Date.now() });
          return;
        }
        if (command.action === 'replaceQueue' && !commands.some(value => value.action === 'replaceQueue')) await firstAdd.promise;
        commands.push(command);
        state = { ...state, revision: state.revision + 1, updatedAtMs: Date.now() };
        if (command.action === 'play' || command.action === 'pause') state.playing = command.action === 'play';
        if (command.action === 'seek') state.positionMs = command.positionMs;
        if (command.action === 'replaceQueue') Object.assign(state, { queue: command.queue, index: command.index });
        if (command.action === 'selectTrack') Object.assign(state, {
          index: command.index, occurrence: state.occurrence + 1, positionMs: 0, playing: command.playing ?? state.playing
        });
        send({ type: 'result', id: command.id, outcome: 'applied', state });
        for (const peer of sockets) if (peer !== socket) peer.send(JSON.stringify({ type: 'state', state }));
      });
    });
    return { ...result, disconnect: () => roomSocket.close({ code: 1012, reason: 'service restart' }) };
  }

  const hostTab = await setup(1280, 'light');
  const guestTab = await setup(390, 'dark', true);
  const hostPage = hostTab.page;
  const guestPage = guestTab.page;
  const nav = hostPage.getByRole('navigation', { name: 'Main navigation' });
  const row = hostPage.getByTestId('home-track-row');
  const sheet = hostPage.getByRole('dialog', { name: /jam/ });
  const openSheet = async () => {
    await hostPage.getByTestId('player-dock').getByRole('button', { name: 'Queue', exact: true }).click();
    await hostPage.getByRole('button', { name: 'Start a jam', exact: true }).click();
  };
  try {
    await hostPage.goto(site + '/login?return_to=%2F');
    await authorizeFixture(hostPage, accounts, host);
    await hostPage.waitForURL(site + '/');
    if (delayedSolo) {
      await verifySoloHandoff(hostTab, row, async () => { await openSheet(); await sheet.getByRole('button', { name: 'start a public jam' }).click(); });
      return;
    }
    await row.first().getByRole('button', { name: /^play/i }).click();
    await hostPage.waitForFunction(() => window.jamAudio.some(audio => !audio.paused && audio.duration > 0));
    if (startFromQueue) {
      await hostTab.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: site });
      await row.nth(1).getByRole('button', { name: /^add .* to queue/i }).click();
      const dock = hostPage.getByTestId('player-dock');
      await dock.getByRole('slider', { name: 'Playback position' }).fill('12');
      await openSheet();
      await sheet.getByRole('button', { name: 'start a public jam' }).click();
      await hostPage.getByText('couldn’t start the jam, so its link won’t work. try again').waitFor();
      await sheet.getByRole('button', { name: 'start a public jam' }).click();
      await sheet.getByRole('status').filter({ hasText: /link copied\s*anyone with it can join/ }).waitFor();
      assert.equal(await hostPage.evaluate(() => navigator.clipboard.readText()), roomOf(key), 'one tap starts the jam and copies its link');
      assert.equal(spaceWrites.findLast(write => write.name === 'space.createSpace').body.policy.publicRead, true);
      // keep playing may have added more after them by now
      assert.deepEqual(state.queue.slice(0, 2).map(track => track.id), catalog.slice(0, 2).map(track => track.id));
      assert.equal(state.queue[0].durationMs, 240_000);
      assert.equal(state.playing, true);
      assert.ok(state.positionMs >= 12_000, 'the Jam starts at the previously audible position');
      await sheet.getByRole('button', { name: 'make it invite only' }).click();
      await sheet.getByText('nobody is invited yet', { exact: true }).waitFor();
      assert.equal(spaceWrites.findLast(write => write.name === 'space.updateSpace').body.policy.publicRead, false);
      await sheet.getByRole('button', { name: /^Close/ }).click();
      const activeRoom = roomOf(key);
      const pinnedQueue = state.queue;
      revisedTrack = true;
      await nav.getByRole('link', { name: 'home', exact: true }).click();
      await row.first().getByRole('link', { name: catalog[0].metadata.title, exact: true }).click();
      await hostPage.getByRole('heading', { name: 'revised recording', exact: true }).waitFor();
      await dock.getByRole('button', { name: 'Pause', exact: true }).waitFor();
      const main = hostPage.locator('main');
      const pause = main.getByRole('button', { name: 'Pause', exact: true });
      assert.equal(await pause.count(), 1, 'the host controls the revision pinned in the Jam');
      await pause.click();
      await main.getByRole('button', { name: 'Play', exact: true }).waitFor({ timeout: 7000 });
      assert.equal(commands.at(-1)?.action, 'pause');
      assert.deepEqual(state.queue, pinnedQueue);
      revisedTrack = false;
      state = undefined;
      await hostPage.goto(activeRoom);
      await hostPage.getByRole('button', { name: 'back to your jam', exact: true }).click();
      await hostPage.getByText(/can join$|is hosting$|is invited yet$/).waitFor();
      assert.equal(state.queue[0].durationMs, 240_000, 'cold recovery probes the original audio duration');
      return;
    }
    await openSheet();
    await sheet.getByRole('combobox', { name: 'invite someone' }).pressSequentially(guest.slice(0, 8));
    await sheet.getByRole('option', { name: /jam guest/ }).click();
    // this browser won't copy, and nothing says it did. asked again, the link is there to take by hand
    await sheet.getByText('jam guest can join', { exact: true }).waitFor();
    assert.equal(await sheet.getByRole('textbox', { name: /couldn’t copy it here/ }).count(), 0);
    await sheet.getByRole('button', { name: 'copy link' }).click();
    assert.equal(await sheet.getByRole('textbox', { name: /couldn’t copy it here/ }).inputValue(), roomOf(key));
    assert.equal(await sheet.getByText('copied').count(), 0);
    soloCommands.length = 0;
    assert.deepEqual(spaceWrites.map(write => write.name), ['space.createSpace', 'memberspace.putMembers', 'space.putRecord'], 'the guest is let in before the jam can be joined');
    assert.equal(spaceWrites[0].body.policy.publicRead, false);
    assert.deepEqual(spaceWrites[1].body.members, [{ did: accounts[guest].did, read: true, write: false }]);
    await sheet.getByRole('button', { name: /^Close/ }).click();
    const room = roomOf(key);
    const hostDock = hostPage.getByTestId('player-dock'), dockOf = page => page.getByTestId('player-dock');
    await hostDock.getByRole('button', { name: 'Pause', exact: true }).click();
    await hostDock.getByRole('button', { name: 'Play', exact: true }).waitFor();

    await guestPage.goto(room);
    await guestPage.getByRole('link', { name: 'sign in to join' }).click();
    const admitting = guestPage.waitForRequest(coordinator + '/v1/jams/join', { timeout: 15_000 });
    await authorizeFixture(guestPage, accounts, guest);
    await guestPage.waitForURL(room);
    await admitting;
    await guestPage.getByRole('button', { name: 'joining…', exact: true }).waitFor();
    await fs.mkdir(output, { recursive: true });
    await guestPage.screenshot({ path: path.join(output, '390-dark-guest-joining.png') });
    guestAdmission.resolve();
    await guestPage.getByRole('alert').getByText('couldn’t join the jam. try again.').waitFor();
    await guestPage.screenshot({ path: path.join(output, '390-dark-guest-retry.png') });
    const guestDock = guestPage.getByTestId('player-dock');
    await guestDock.getByText(catalog[1].metadata.title).waitFor();
    const guestPosition = guestDock.getByRole('slider', { name: 'Playback position' });
    assert.equal(await guestPosition.inputValue(), '34');
    await guestPage.getByRole('button', { name: 'join', exact: true }).click();
    await guestPage.getByRole('alert').getByText('check that the host invited this account.').waitFor();
    await guestPage.getByRole('button', { name: 'join', exact: true }).click();
    await guestPage.getByText(/can join$|is hosting$|is invited yet$/).waitFor();
    assert.equal(joins, 2);
    assert.equal(await guestPosition.isDisabled(), true);
    await hostDock.getByRole('button', { name: 'Play', exact: true }).click();
    await guestPage.waitForFunction(() => window.jamAudio.some(audio => !audio.paused));
    await dockOf(guestPage).getByRole('button', { name: 'Pause', exact: true }).click();
    await hostDock.getByRole('button', { name: 'Play', exact: true }).waitFor();
    await hostPage.waitForFunction(() => window.jamAudio.every(audio => audio.paused));
    await hostPage.getByTestId('player-dock').getByRole('slider', { name: 'Playback position' }).fill('12');
    await guestPage.waitForFunction(() => window.jamAudio.some(audio => audio.currentTime === 12));

    const navigation = guestPage.getByRole('navigation', { name: 'Main navigation' });
    await navigation.getByRole('link', { name: 'home', exact: true }).click();
    const rejoin = guestPage.waitForResponse(response => response.url() === coordinator + '/v1/jams/join' && response.ok());
    await guestTab.disconnect();
    await rejoin;
    const add = index => guestPage.getByTestId('home-track-row').nth(index).getByRole('button', { name: /^add .* to the jam$/i }).click();
    await add(1);
    await add(2);
    firstAdd.resolve();
    await navigation.getByRole('link', { name: 'library', exact: true }).click();
    await guestPage.getByRole('link', { name: 'open queue', exact: true }).click();
    const upcoming = guestPage.getByRole('region', { name: 'up next' });
    await upcoming.getByRole('link', { name: catalog[2].metadata.title }).waitFor();
    assert.deepEqual(await upcoming.locator('a[href^="/track/"]').allTextContents(), catalog.slice(1).map(track => track.metadata.title));
    assert.deepEqual(commands.filter(command => command.action === 'replaceQueue').at(-1).queue.map(item => item.durationMs),
      [240_000, ...catalog.slice(1).map(track => track.metadata.duration_seconds * 1000)], 'the first track keeps the length its audio really has');
    await guestPage.getByRole('region', { name: 'up next' }).getByRole('button', { name: 'Play ' + catalog[1].metadata.title }).click();
    await guestPage.getByRole('region', { name: 'now playing', exact: true }).getByRole('button', { name: 'Pause ' + catalog[1].metadata.title }).waitFor();
    await guestPage.getByRole('link', { name: /’s jam|someone’s jam/ }).click();
    await guestPage.waitForURL(room);
    await guestPage.getByText(/is hosting$/).waitFor();

    await fs.mkdir(output, { recursive: true });
    await hostPage.screenshot({ path: path.join(output, '1280-light-host.png') });
    await guestPage.screenshot({ path: path.join(output, '390-dark-guest.png') });
    await guestPage.getByRole('button', { name: 'leave jam' }).click();
    await guestPage.getByRole('button', { name: 'join', exact: true }).waitFor();
    await guestDock.getByText(catalog[1].metadata.title).waitFor();
    assert.equal(await guestPosition.inputValue(), '34');
    await guestDock.getByRole('button', { name: 'Play', exact: true }).waitFor();
    await hostPage.goto(room);
    await hostPage.getByRole('button', { name: 'back to your jam', exact: true }).click();
    await hostPage.getByText(/can join$|is hosting$|is invited yet$/).waitFor();
    assert.equal(joins, 4);
    assert.deepEqual(commands.map(command => command.action), ['pause', 'play', 'pause', 'seek', 'replaceQueue', 'replaceQueue', 'selectTrack']);
    // each load turns keep playing back on; nothing else reaches the personal queue
    assert.deepEqual(soloCommands.filter(command => command.action !== 'setContinuation'), [], 'room actions do not touch the personal queue');
    assert.deepEqual(errors, []);
    console.log('Jam host created a Space, invited a guest, and both clients followed play, pause and seek.');
  } finally {
    firstAdd.resolve();
    guestAdmission.resolve();
    await hostTab.context.close();
    await guestTab.context.close();
  }
}

async function verifySoloHandoff({ page, context }, row, start) {
  const solo = Promise.withResolvers();
  const jam = Promise.withResolvers();
  const soloPlayback = url => url.hostname === 'api.plyr.fm' && method(url) === 'getPlayback' && names(url, catalog[1].id);
  const join = coordinator + '/v1/jams/join';
  await context.route(soloPlayback, async route => { await solo.promise; await route.fallback(); });
  await context.route(join, async route => { await jam.promise; await route.fallback(); });
  try {
    const requested = page.waitForRequest(request => soloPlayback(new URL(request.url())));
    await row.nth(1).getByRole('button', { name: /^play/i }).click();
    await requested;
    const admitting = page.waitForRequest(join);
    await start();
    await admitting;
    solo.resolve();
    const leaked = await page.waitForFunction(() => window.jamAudio.some(audio => !audio.paused), undefined, { timeout: 4000 })
      .then(() => true, error => { if (error.name !== 'TimeoutError') throw error; return false; });
    assert.equal(leaked, false, 'a late personal audio load must not start while the Jam is connecting');
    console.log('A delayed personal audio load stayed paused during Jam admission.');
  } finally { solo.resolve(); jam.resolve(); }
}

(async () => {
  const accounts = await fixtureAccounts(['sveltejamhost', 'sveltejamguest']);
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  try {
    await Promise.all([run(browser, accounts), run(browser, accounts, { delayedSolo: true }), run(browser, accounts, { startFromQueue: true })]);
  }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
