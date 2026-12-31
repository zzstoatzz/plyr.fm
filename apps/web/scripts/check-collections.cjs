const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { authorizeFixture, fixtureAccounts, fixturePage } = require('./pds-browser-fixture.cjs');
const { serveAudio } = require('./fixture-catalog.cjs');
const { method, names, trackIdFromUri, uriFromId } = require('./xrpc-fixture.cjs');

const origin = 'https://plyr.fm';
const pds = 'http://127.0.0.1:5197/xrpc/';
const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-svelte-collections';
const time = '2026-11-09T12:00:00Z';
const trackCollection = 'fm.plyr.track';
const listCollection = 'fm.plyr.list';
const likeCollection = 'fm.plyr.like';
const typePrefix = { track: 'trk', playlist: 'pls', album: 'alb' };
const itemId = (kind, uri) => typePrefix[kind] + '_' + Buffer.from(uri).toString('base64url');

async function xrpc(method, { token, params, input } = {}) {
  const response = await fetch(pds + method + (params ? '?' + new URLSearchParams(params) : ''), {
    method: input ? 'POST' : 'GET',
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(input ? { 'content-type': 'application/json' } : {}) },
    body: input ? JSON.stringify(input) : undefined
  });
  const data = await response.json();
  if (!response.ok && data.error !== 'RecordNotFound') throw new Error(`${method} failed: ${response.status} ${data.error}`);
  return data;
}

async function check(browser, accounts, width, scheme) {
  const handle = `col${width}${scheme}.test`;
  const did = accounts[handle].did;
  const { accessJwt: token } = await xrpc('com.atproto.server.createSession', { input: { identifier: handle, password: accounts[handle].pass } });
  const read = uri => xrpc('com.atproto.repo.getRecord', { token, params: { repo: did, collection: uri.split('/').at(-2), rkey: uri.split('/').at(-1) } });
  const list = collection => xrpc('com.atproto.repo.listRecords', { token, params: { repo: did, collection } });
  const put = (collection, key, record) => xrpc('com.atproto.repo.putRecord', { token, input: { repo: did, collection, rkey: key, record } });
  const avatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMTsAAAAASUVORK5CYII=';
  const identity = { handle, display_name: 'Fixture Artist', avatar_url: avatar };
  const tracks = [];
  for (const [index, title] of ['Alpha', 'Beta', 'Gamma'].entries()) {
    const rkey = 'demo-' + (index + 1);
    const { uri, cid } = await put(trackCollection, rkey, { $type: trackCollection, title, fileType: 'mp3', audioUrl: 'https://fixture.invalid/audio.wav', createdAt: time });
    tracks.push({
      object: 'track', id: itemId('track', uri), record: { uri, cid, collection: trackCollection, rkey, revision: null },
      metadata: { title, created_at: time, duration_seconds: 240, artist_name: identity.display_name },
      artist: { did, profile: identity }, access: { visibility: 'public' }, media: { artwork: null },
      metrics: { play_count: 1, like_count: 0 }
    });
  }
  const subject = track => ({ uri: track.record.uri, cid: track.record.cid });
  const staleCid = tracks[1].record.cid;
  const stale = await put(listCollection, 'outdated', {
    $type: listCollection, listType: 'playlist', name: 'Unavailable recordings', createdAt: time, items: [{ subject: { uri: tracks[0].record.uri, cid: staleCid } }]
  });
  const projection = new Map([[stale.uri, await read(stale.uri)]]);
  let deferred = new Set();
  const listPage = rows => ({ object: 'list', data: rows, has_more: false });
  function listDetail({ uri, cid, value }) {
    const id = itemId(value.listType, uri);
    const members = value.items.map(({ subject }, position) => {
      const track = tracks.find(track => track.record.uri === subject.uri && track.record.cid === subject.cid) ?? null;
      return { position, subject, track, availability: track ? 'available' : 'unavailable' };
    });
    return {
      object: value.listType, id, record: { uri, cid, collection: listCollection, rkey: uri.split('/').at(-1) },
      metadata: { name: value.name, created_at: time, cover_blob_cid: value.imageBlob?.ref?.$link }, owner: { did, profile: identity },
      media: { artwork: null }, members,
      metrics: { member_count: members.length, available_count: members.filter(member => member.track).length, total_plays: 0 }
    };
  }
  let loseCreate = true, loseDelete = false, creates = 0, playlistUri, albumUri, playlistReads = 0;
  let createBody;
  const { page, context } = await fixturePage(browser, accounts, {
    dist: path.resolve(__dirname, '../build'), context: { viewport: { width, height: 900 }, hasTouch: width === 390, isMobile: width === 390, colorScheme: scheme },
    discardPdsResponse(endpoint) {
      if (loseDelete && endpoint === '/xrpc/com.atproto.repo.deleteRecord') {
        loseDelete = false;
        return true;
      }
      if (!loseCreate || endpoint !== '/xrpc/com.atproto.repo.createRecord' || createBody?.record?.listType !== 'playlist') return false;
      loseCreate = false;
      return true;
    }
  });
  const errors = [];
  page.setDefaultTimeout(15_000);
  page.on('pageerror', error => errors.push(error.message));
  await context.route('https://typeahead.waow.tech/**', route => route.fulfill({ json: { actors: [] } }));
  await context.route('https://public.api.bsky.app/xrpc/app.bsky.graph.getFollows?*', route => route.fulfill({ json: { follows: [] }, headers: { 'access-control-allow-origin': '*' } }));
  await context.route('https://jams.next.plyr.fm/**', route => route.fulfill({ status: 403, json: {} }));
  await context.route('https://pds.fixture.test/xrpc/com.atproto.repo.createRecord', route => {
    createBody = route.request().postDataJSON();
    if (createBody.collection === listCollection) {
      creates++;
      const uri = `at://${did}/${listCollection}/${createBody.rkey}`;
      if (createBody.record.listType === 'album') albumUri = uri;
      else playlistUri = uri;
    }
    return route.fallback();
  });
  await context.route('https://fixture.invalid/audio.wav', serveAudio);
  await context.route('https://api.plyr.fm/**', async route => {
    const url = new URL(route.request().url());
    if (method(url) === 'resolveTracks') {
      const ids = route.request().postDataJSON().uris.map(trackIdFromUri);
      return route.fulfill({ json: { data: tracks.filter(track => ids.includes(track.id)), missing: [] } });
    }
    assert.equal(route.request().method(), 'GET', 'the AppView only receives reads');
    if (method(url) === 'awaitRecord') {
      const uri = url.searchParams.get('uri');
      if (deferred.has(uri)) return route.fulfill({ json: { status: 'pending' } });
      if (uri.includes('/' + listCollection + '/')) {
        const record = await read(uri);
        if (record.error === 'RecordNotFound') { projection.delete(uri); return route.fulfill({ json: { status: 'deleted' } }); }
        assert.equal(record.cid, url.searchParams.get('cid'));
        projection.set(uri, record);
      }
      return route.fulfill({ json: { status: 'indexed' } });
    }
    if (method(url) === 'listPlaylists' || method(url) === 'listAlbums') {
      if (method(url) === 'listPlaylists') playlistReads++;
      const kind = method(url) === 'listAlbums' ? 'album' : 'playlist';
      return route.fulfill({ json: listPage([...projection.values()].filter(record => record.value.listType === kind).map(listDetail)) });
    }
    if (method(url) === 'getAlbum' || method(url) === 'getPlaylist') {
      const detail = [...projection.values()].map(listDetail).find(item => names(url, item.id));
      return detail ? route.fulfill({ json: detail }) : route.fulfill({ status: 404, json: {} });
    }
    if (method(url) === 'getActorLikes') {
      const likes = (await list(likeCollection)).records;
      return route.fulfill({ json: listPage(tracks.filter(track => likes.some(({ value }) => value.subject.uri === track.record.uri))) });
    }
    if (method(url) === 'getPlayback') return route.fulfill({ json: { availability: { status: 'available', delivery: { url: 'https://fixture.invalid/audio.wav' } } } });
    if (method(url) === 'getTrackChart') return route.fulfill({ json: { period: 'month', data: tracks.map((track, index) => ({ rank: index + 1, track })) } });
    if (method(url) === 'getPlaylistSuggestions') {
      const seeds = url.searchParams.getAll('seed');
      const via = tracks.find(track => track.record.uri === seeds.at(-1));
      const data = tracks.filter(track => !seeds.includes(track.record.uri)).map(track => ({ track, liked_by: [], reason: { kind: 'sound', list: null, track: { uri: via?.record.uri, title: via?.metadata.title }, tag: null } }));
      return route.fulfill({ json: { object: 'playlist_suggestions', data: via ? data : [] } });
    }
    if (method(url) === 'search') {
      const q = url.searchParams.get('q');
      return route.fulfill({ json: listPage(tracks.filter(track => track.metadata.title.toLowerCase().includes(q)).map(track => ({ object: 'search_result', type: 'track', id: track.id, record: track.record, title: track.metadata.title, owner: { did, ...identity }, image_url: null }))) });
    }
    if (method(url) === 'listTracks') return route.fulfill({ json: listPage(tracks) });
    const track = method(url) === 'getTrack' ? tracks.find(item => names(url, item.id)) : undefined;
    if (track) return route.fulfill({ json: track });
    return route.fulfill({ json: listPage([]) });
  });

  // covers come through plyr.fm's copy, which reads them from the account
  let coversGone = false;
  await context.route(/\/images\/baf[a-z0-9]+\?did=/, async route => {
    const url = new URL(route.request().url());
    const blob = coversGone ? undefined : await fetch(pds + 'com.atproto.sync.getBlob?' + new URLSearchParams({ did, cid: url.pathname.split('/').at(-1) }));
    return blob?.ok ? route.fulfill({ body: Buffer.from(await blob.arrayBuffer()), contentType: blob.headers.get('content-type') }) : route.fulfill({ status: 404 });
  });
  let goneTrack = false, slowRead;
  await context.route('https://pds.fixture.test/xrpc/com.atproto.repo.getRecord?*', async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('collection') === listCollection) await slowRead?.promise;
    if (!goneTrack || url.searchParams.get('collection') !== trackCollection) return route.fallback();
    return route.fulfill({ status: 400, json: { error: 'RecordNotFound', message: 'gone' } });
  });

  let failCover = false;
  let holdCover;
  await context.route('https://pds.fixture.test/xrpc/com.atproto.repo.uploadBlob', async route => {
    if (holdCover) await holdCover();
    if (!failCover) return route.fallback();
    return route.fulfill({ status: 503, json: { error: 'Unavailable', message: 'cover upload unavailable' } });
  });

  const main = page.locator('main');
  const cover = main.locator('header .cover img');
  const image = async (name, color) => {
    const data = await page.evaluate(color => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 32;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 32, 32);
      return canvas.toDataURL('image/png').split(',')[1];
    }, color);
    return { name, mimeType: 'image/png', buffer: Buffer.from(data, 'base64') };
  };
  async function readCover(width = 32) {
    const ref = (await read(albumUri)).value.imageBlob?.ref?.$link;
    assert.ok(ref, 'the signed album has a cover blob');
    await cover.waitFor();
    await page.waitForFunction(({ cid, width }) => [...document.querySelectorAll('main header .cover img')].some(img =>
      img.complete && img.naturalWidth === width && img.currentSrc.includes('/images/' + cid)), { cid: ref, width });
    return ref;
  }
  const until = async (check) => {
    for (let tries = 0; !await check(); tries++) {
      assert.ok(tries < 50, 'timed out waiting for the write');
      await page.waitForTimeout(100);
    }
  };
  const button = name => main.getByRole('button', { name, exact: true });
  // tracks are edited on the rows the page already has, with the queue's drag
  const row = title => main.locator('.members li').filter({ hasText: title });
  const order = () => main.locator('.members li .title').allInnerTexts();
  const settled = () => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect?.target?.closest?.('.members')));
  async function dragOnto(title, over, { handle = false, midway } = {}) {
    await settled();
    await row(title).scrollIntoViewIfNeeded();
    const from = await (handle ? row(title).locator('.drag-handle') : row(title)).boundingBox(), to = await row(over).boundingBox();
    const x = handle ? from.x + from.width / 2 : from.x + 20, y = from.y + from.height / 2, end = to.y + to.height * (to.y > from.y ? 0.8 : 0.2);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, end, { steps: 8 });
    await capture('dragging');
    await midway?.();
    await page.mouse.move(x, end + 1);
    await page.mouse.up();
    await settled();
  }
  async function holdOnto(title, over) {
    await settled();
    const touch = await context.newCDPSession(page);
    const from = await row(title).boundingBox(), to = await row(over).boundingBox();
    const x = from.x + 20, y = from.y + from.height / 2, end = to.y + to.height * (to.y > from.y ? 0.8 : 0.2);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await page.waitForTimeout(600);
    assert.equal(await main.locator('.members li.lifted').count(), 1, 'holding a row lifts it');
    assert.equal(await page.getByRole('group', { name: /^Actions for/ }).filter({ visible: true }).count(), 0, 'and opens no menu');
    for (let step = 1; step <= 8; step++) await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (end - y) * step / 8 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await settled();
  }
  const capture = async label => {
    await page.screenshot({ path: path.join(output, `${width}-${scheme}-${label}.png`) });
    // a phone's innerWidth grows with whatever sticks out, so measure against the real width
    assert.deepEqual(await page.evaluate(width => document.documentElement.scrollWidth <= width ? [] : [...document.querySelectorAll('main *')].filter(node => node.getBoundingClientRect().right > width).map(node => `${node.tagName}.${node.className} ${node.getBoundingClientRect().right}`).slice(0, 8), width), [], label + ' fits');
  };
  try {
    await page.goto(origin + '/library');
    await main.getByText('sign in to see your liked tracks and playlists.').waitFor();
    await capture('signed-out');
    await main.getByRole('link', { name: 'sign in', exact: true }).click();
    await authorizeFixture(page, accounts, handle);
    await page.waitForURL(origin + '/library');
    await main.locator('a[href^="/playlist/pls_"]').click();
    await main.getByText('track unavailable').waitFor();
    assert.ok(await button('Play Unavailable recordings').isDisabled(), 'a superseded CID cannot play another version');
    await page.goBack();

    await main.getByRole('link', { name: 'new playlist', exact: true }).click();
    await main.getByRole('textbox', { name: 'playlist name' }).fill('Ordered playlist');
    await main.getByRole('heading', { name: 'start with one of these' }).waitFor();
    await capture('new-playlist');
    assert.equal(creates, 0, 'a name alone saves nothing');
    const picks = main.getByRole('list', { name: 'start with one of these' });
    await picks.getByText('popular this month').waitFor();
    // the first track makes the playlist
    await button('Add Alpha').click();
    await page.waitForURL(url => url.pathname.startsWith('/playlist/pls_'));
    assert.equal(creates, 1, 'recovering a lost create response uses the same record address');
    assert.equal(loseCreate, false);
    await main.getByRole('list', { name: 'goes with these' }).getByText('sounds like Alpha').first().waitFor();
    await button('Add Beta').click();
    await main.getByRole('searchbox', { name: 'find a track to add' }).fill('gam');
    await button('Add Gamma').click();
    await button('Gamma is in this playlist').waitFor();
    await capture('new-playlist-filled');
    const madeOf = async () => (await read(playlistUri)).value.items.map(item => item.subject);
    await until(async () => (await madeOf()).length === 3);
    assert.deepEqual(await madeOf(), tracks.map(subject), 'tracks are saved in the order they were added');
    await main.getByRole('textbox', { name: 'playlist name' }).fill('Named later');
    await page.keyboard.press('Enter');
    await until(async () => (await read(playlistUri)).value.name === 'Named later');

    // its own page adds to it too
    await page.reload();
    await main.getByRole('heading', { name: 'Named later' }).waitFor();
    await button('edit playlist').click();
    for (const title of ['Alpha', 'Beta', 'Gamma']) await button('Remove ' + title).click();
    await main.getByRole('textbox', { name: 'playlist name' }).fill('Ordered playlist');
    await button('save').click();
    await button('edit playlist').waitFor();
    await main.getByRole('heading', { name: 'Ordered playlist' }).waitFor();
    await main.getByRole('searchbox', { name: 'find a track to add' }).fill('alp');
    await button('Add Alpha').click();
    await main.getByRole('region', { name: 'Ordered playlist tracks' }).getByText('Alpha').waitFor();
    await until(async () => (await madeOf()).length === 1);
    await capture('playlist-adding');
    await xrpc('com.atproto.repo.putRecord', { token, input: { repo: did, collection: listCollection, rkey: playlistUri.split('/').at(-1), record: { ...(await read(playlistUri)).value, items: [] } } });
    projection.set(playlistUri, await read(playlistUri));
    for (const [at, track] of tracks.slice(0, 2).entries()) {
      await page.goto(origin + '/track/' + track.id);
      const sheet = page.getByRole('dialog', { name: 'add to playlist' });
      await button('add to playlist').click();
      await sheet.getByRole('button', { name: /^Ordered playlist, / }).click();
      await page.getByText('added to Ordered playlist', { exact: true }).waitFor();
      // the picker opens again on the playlists it had, with this add already counted, and asks for nothing
      const reads = playlistReads;
      await button('add to playlist').click();
      await sheet.getByRole('button', { name: `Ordered playlist, ${at + 1} ${at ? 'tracks' : 'track'}`, exact: true }).waitFor({ timeout: 2000 });
      assert.equal(playlistReads, reads, 'reopening add to playlist does not load the playlists again');
      await sheet.getByRole('button', { name: /^Ordered playlist, / }).click();
      await page.getByText('already in Ordered playlist', { exact: true }).waitFor();
    }
    assert.deepEqual((await read(playlistUri)).value.items.map(item => item.subject), tracks.slice(0, 2).map(subject));

    await page.goto(origin + '/track/' + tracks[0].id);
    await button('Like track').click();
    await button('Unlike track').waitFor();
    await until(async () => (await list(likeCollection)).records.length === 1);
    await page.goto(origin + '/liked');
    await main.getByRole('link', { name: 'Alpha', exact: true }).click();
    await button('Unlike track').click();
    await button('Like track').waitFor();
    await until(async () => (await list(likeCollection)).records.length === 0);

    await page.goto(origin + '/playlist/' + itemId('playlist', playlistUri));
    // the rows move before what's saved has been read; only saving waits for it
    slowRead = Promise.withResolvers();
    await button('edit playlist').click();
    await dragOnto('Beta', 'Alpha');
    assert.deepEqual(await order(), ['Beta', 'Alpha'], 'a drag straight after pressing edit counts');
    assert.ok(await button('save').isDisabled());
    await dragOnto('Alpha', 'Beta', { midway: async () => {
      slowRead.resolve();
      await page.waitForFunction(() => [...document.querySelectorAll('main button')].some(node => node.textContent.trim() === 'save' && node.offsetParent && !node.disabled));
      assert.deepEqual(await order(), ['Beta', 'Alpha'], 'it is kept once the read arrives');
      assert.equal(await main.locator('.members li.lifted').count(), 1, 'and a row in the air stays there');
    } });
    await main.getByRole('textbox', { name: 'playlist name' }).fill('Their order');
    // a version of a track the playlist doesn't name is still that track
    assert.deepEqual(await order(), ['Alpha', 'Beta']);
    await capture('playlist-editor');
    if (width === 390) assert.ok(await main.locator('.bar').evaluate(bar => [...document.querySelectorAll('.members .remove, .members .drag-handle')].every(node => node.getBoundingClientRect().left >= bar.getBoundingClientRect().right)),
      'the floating save and cancel never cover a row\'s own controls');
    await dragOnto('Beta', 'Alpha');
    assert.deepEqual(await order(), ['Beta', 'Alpha'], 'a mouse drags the row itself');
    await dragOnto('Beta', 'Alpha', { handle: true });
    assert.deepEqual(await order(), ['Alpha', 'Beta'], 'the handle drags it too');
    if (width === 390) { await holdOnto('Beta', 'Alpha'); assert.deepEqual(await order(), ['Beta', 'Alpha'], 'a held finger drags it'); await holdOnto('Alpha', 'Beta'); }
    if (width === 390) assert.deepEqual(await order(), ['Alpha', 'Beta']);
    assert.equal(await page.getByTestId('player-dock').count(), 0, 'pressing a row being edited plays nothing');
    await button('Move Beta up').focus();
    await page.keyboard.press('Enter');
    await settled();
    assert.deepEqual(await order(), ['Beta', 'Alpha'], 'a keyboard moves it');
    await button('cancel').click();
    await page.getByRole('button', { name: 'keep editing' }).click();
    assert.deepEqual(await order(), ['Beta', 'Alpha']);
    deferred = new Set([playlistUri]);
    await button('save').click();
    await button('edit playlist').waitFor();
    await main.getByRole('heading', { name: 'Their order' }).waitFor();
    const expected = tracks.slice(0, 2).reverse().map(subject);
    assert.deepEqual((await read(playlistUri)).value.items.map(item => item.subject), expected);
    assert.deepEqual((projection.get(playlistUri)).value.items.map(item => item.subject), tracks.slice(0, 2).map(subject));
    await button('Play Their order').click();
    await page.getByTestId('player-dock').getByText('Beta').waitFor();
    await page.waitForFunction(() => window.jamAudio.some(audio => !audio.paused && audio.currentTime > 0.01));
    await capture('playlist');
    deferred.clear();
    await button('edit playlist').click();
    await button('delete playlist').click();
    await button('delete it').click();
    await page.waitForURL(origin + '/library');
    assert.equal((await read(playlistUri)).error, 'RecordNotFound');

    await page.goto(origin + '/create-album');
    await button('add those tracks').click();
    await main.getByRole('textbox', { name: 'album name' }).fill('Chosen tracks');
    await main.getByRole('searchbox', { name: 'find your tracks' }).fill('a');
    await button('Add Alpha').click();
    await button('Add Beta').click();
    await dragOnto('Beta', 'Alpha');
    const albumCover = main.locator('input[type=file][aria-label="album cover"]');
    await albumCover.setInputFiles({ name: 'bad.png', mimeType: 'image/png', buffer: Buffer.from('not a PNG') });
    await main.getByText('could not open this image.', { exact: false }).waitFor();
    assert.equal(await main.getByRole('textbox', { name: 'album name' }).inputValue(), 'Chosen tracks');
    await albumCover.setInputFiles(await image('first.png', '#f6635f'));
    await main.getByRole('img', { name: 'selected cover preview' }).waitFor();
    const beforeAlbum = creates;
    const coverEntered = Promise.withResolvers();
    const coverReleased = Promise.withResolvers();
    holdCover = () => {
      coverEntered.resolve();
      return coverReleased.promise;
    };
    await button('make the album').click();
    await coverEntered.promise;
    goneTrack = true;
    coverReleased.resolve();
    await main.getByText('a selected track is gone.', { exact: false }).waitFor();
    assert.equal(creates, beforeAlbum, 'a track that is gone cannot publish an album');
    assert.equal(await main.getByRole('textbox', { name: 'album name' }).inputValue(), 'Chosen tracks');
    await main.getByRole('img', { name: 'selected cover preview' }).waitFor();
    goneTrack = false;
    holdCover = undefined;
    await button('make the album').click();
    await main.getByRole('heading', { name: 'Chosen tracks' }).waitFor();
    assert.deepEqual((await read(albumUri)).value.items.map(item => item.subject), expected);
    const originalCover = await readCover();
    await button('edit album').click();
    const replacementFile = { name: 'replacement.heic', mimeType: 'image/heic', buffer: await fs.readFile(path.join(__dirname, 'fixtures/cover.heic')) };
    await albumCover.setInputFiles(replacementFile);
    await button('keep current cover').click();
    assert.equal(await main.getByRole('img', { name: 'selected cover preview' }).count(), 0);
    assert.ok(await button('save').isDisabled());
    await albumCover.setInputFiles(replacementFile);
    await main.getByRole('img', { name: 'selected cover preview' }).waitFor();
    await capture('album-cover-editor');
    failCover = true;
    await button('save').click();
    await page.getByText('could not upload the cover. try saving again', { exact: true }).waitFor();
    assert.equal((await read(albumUri)).value.imageBlob.ref.$link, originalCover);
    failCover = false;
    await button('save').click();
    await button('edit album').waitFor();
    const replacement = await readCover(96);
    assert.notEqual(replacement, originalCover);
    assert.equal((await read(albumUri)).value.imageBlob.mimeType, 'image/jpeg');
    await page.reload();
    assert.equal(await readCover(96), replacement);
    await button('edit album').click();
    await button('Remove Beta').click();
    await main.getByRole('searchbox', { name: 'find your tracks' }).fill('gamma');
    await button('Add Gamma').click();
    await button('save').click();
    await button('edit album').waitFor();
    assert.deepEqual((await read(albumUri)).value.items.map(item => item.subject), [tracks[0], tracks[2]].map(subject));
    await main.getByRole('link', { name: 'Gamma', exact: true }).waitFor();
    assert.equal(await readCover(96), replacement, 'membership-only edits preserve the cover');
    for (const track of tracks) assert.equal((await read(track.record.uri)).cid, track.record.cid, 'album edits leave track metadata alone');
    await capture('album');
    coversGone = true;
    const unavailableCover = page.waitForResponse(response => response.url().includes('/images/baf') && response.status() === 404);
    await page.reload();
    await unavailableCover;
    await page.waitForFunction(avatar => {
      const image = document.querySelector('main header .cover img');
      return image?.currentSrc === avatar && image.complete && image.naturalWidth === 1;
    }, avatar);
    await button('edit album').click();
    await button('delete album').click();
    await main.getByText('delete this album? its tracks stay published.', { exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent.trim() === 'keep album');
    await capture('album-delete-confirmation');
    await button('keep album').click();
    await page.waitForFunction(() => document.activeElement?.textContent.trim() === 'delete album');
    const beforeDelete = await read(albumUri);
    assert.ok(beforeDelete.cid);
    await button('delete album').click();
    const changedAlbum = await put(listCollection, albumUri.split('/').at(-1), { ...beforeDelete.value, name: 'Changed elsewhere' });
    await button('delete it').click();
    await main.getByRole('alert').filter({ hasText: 'this album changed elsewhere. reload it before deleting.' }).waitFor();
    assert.equal((await read(albumUri)).cid, changedAlbum.cid);
    await button('try again').click();
    await button('delete album').click();
    if (width === 390) {
      loseDelete = true;
    } else {
      await xrpc('com.atproto.repo.deleteRecord', { token, input: {
        repo: did, collection: listCollection, rkey: albumUri.split('/').at(-1), swapRecord: changedAlbum.cid
      } });
    }
    await button('delete it').click();
    await page.waitForURL(origin + '/library');
    assert.equal(loseDelete, false);
    assert.equal((await read(albumUri)).error, 'RecordNotFound');
    assert.equal(projection.has(albumUri), false);
    for (const track of tracks) assert.equal((await read(track.record.uri)).cid, track.record.cid, 'album deletion leaves tracks published');
    assert.deepEqual(errors, []);
    console.log(`library, likes, playlist and album writes passed at ${width}px (${scheme})`);
  } catch (error) {
    await page.screenshot({ path: path.join(output, `${width}-${scheme}-failed.png`) }).catch(() => {});
    throw error;
  } finally { await context.close(); }
}

(async () => {
  await fs.mkdir(output, { recursive: true });
  const widths = (process.env.WIDTHS ?? '390,1280').split(',').map(Number), themes = (process.env.THEMES ?? 'light,dark').split(',');
  const accounts = await fixtureAccounts(widths.flatMap(width => themes.map(scheme => `col${width}${scheme}`)));
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  try {
    for (const width of widths) for (const scheme of themes) await check(browser, accounts, width, scheme);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
