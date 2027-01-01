const preview = require('./preview.cjs');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { artistDid, tracks, setup, serve, close } = require('./fixture-catalog.cjs');
const { method, names, trackIdFromUri, uriFromId } = require('./xrpc-fixture.cjs');

const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-svelte-artist';
const api = 'https://api.plyr.fm';
const artistPath = '/u/sketches.test';
const artistName = 'a rather long name for an artist who records at home';
const album = {
  object: 'album',
  id: 'alb_fixture',
  record: { uri: `at://${artistDid}/fm.plyr.list/catalog`, cid: 'bafyfixture', collection: 'fm.plyr.list', rkey: 'catalog' },
  metadata: { name: 'Porch recordings', created_at: tracks[0].metadata.created_at, updated_at: null },
  owner: { did: artistDid, profile: tracks[0].artist.profile },
  metrics: { member_count: 2, available_count: 1, total_plays: 12 },
  members: [
    { position: 0, subject: tracks[0].record, availability: 'available', track: tracks[0] },
    { position: 1, subject: tracks[1].record, availability: 'unavailable', track: null }
  ]
};
const albumPage = [
  { ...album, id: 'alb_second', metadata: { ...album.metadata, name: 'A second album' } },
  { ...album, id: 'alb_empty', metadata: { ...album.metadata, name: 'A private draft' }, metrics: { member_count: 0, available_count: 0, total_plays: 0 } }
];
const pageOf = (data, cursor) => ({ object: 'list', data, has_more: !!cursor, next_cursor: cursor });
const fail = (route, message) => route.fulfill({ status: 503, json: { error: { message } } });

// The end of a list may be in view already, and is gone once the next page is in: scroll to it, or see that page.
const reach = async (end, next) => {
  await Promise.race([end.scrollIntoViewIfNeeded(), next.waitFor()]).catch(() => {});
  await next.waitFor();
};

async function verify(browser, origin, width, scheme) {
  const phone = width === 390;
  const { context, page, errors } = await setup(browser, width, phone ? 844 : 960, { phone, scheme, scale: phone && scheme === 'dark' ? 2 : 1 });
  const reads = { tracks: 0, albums: 0, metrics: 0, playback: 0, likes: 0 };
  let whitespace = false;
  let listening = true;
  try {
    await page.addInitScript(() => {
      const NativeAudio = window.Audio;
      window.createdAudio = [];
      window.Audio = class extends NativeAudio {
        constructor(...args) { super(...args); window.createdAudio.push(this); }
      };
    });
    page.on('request', request => {
      const call = method(new URL(request.url()));
      if (call === 'getPlayback') reads.playback++;
      if (call === 'getActorLikes') reads.likes++;
    });
    await page.route(url => url.origin === api && method(url) === 'getArtist' && url.searchParams.get('actor') === 'sketches.test', route => route.fulfill({ json: {
      object: 'artist', did: artistDid, handle: 'sketches.test', display_name: whitespace ? ' \t ' : artistName,
      bio: 'Recordings from an afternoon at home.', avatar_url: 'https://panel-fixture.invalid/avatar.jpg',
      support_url: whitespace ? 'javascript:alert(1)' : 'https://example.test/support'
    } }));
    await page.route(url => url.origin === api && method(url) === 'getArtistMetrics' && url.searchParams.get('actor') === artistDid, route => {
      reads.metrics++;
      if (reads.metrics === 1) return fail(route, 'totals unavailable');
      return route.fulfill({ json: { object: 'artist_metrics', artist_did: artistDid, totals: { tracks: 2, plays: 1, duration_seconds: 180 }, top_track: null } });
    });
    await page.route(`${api}/xrpc/fm.plyr.unspecced.listTracks?**`, route => {
      const params = new URL(route.request().url()).searchParams;
      if (params.get('artistDid') !== artistDid) return route.fallback();
      reads.tracks++;
      return route.fulfill({ json: params.has('cursor') ? pageOf([tracks[1]]) : pageOf([tracks[0]], 'next-track') });
    });
    await page.route(`${api}/xrpc/fm.plyr.unspecced.listAlbums?**`, route => {
      reads.albums++;
      if (reads.albums === 1) return fail(route, 'album catalog unavailable');
      const params = new URL(route.request().url()).searchParams;
      return route.fulfill({ json: params.has('cursor') ? pageOf(albumPage) : pageOf([album], 'next-album') });
    });
    await page.route(url => url.origin === api && method(url) === 'getAlbum' && names(url, album.id), route => route.fulfill({ json: album }));
    await page.route(`https://plc.directory/${artistDid}`, route => route.fulfill({ json: {
      id: artistDid, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.fixture.invalid' }]
    } }));
    await page.route('https://pds.fixture.invalid/xrpc/com.atproto.repo.getRecord?**', route => {
      const params = new URL(route.request().url()).searchParams;
      if (params.get('collection') !== 'fm.teal.actor.status' || params.get('rkey') !== 'self') return route.fulfill({ status: 400, json: { error: 'RecordNotFound' } });
      const started = Date.now() - 65_000;
      return route.fulfill({ json: { uri: `at://${artistDid}/fm.teal.actor.status/self`, value: {
        $type: 'fm.teal.actor.status', time: new Date(started).toISOString(), expiry: new Date(listening ? started + 600_000 : started + 1000).toISOString(),
        item: { trackName: 'Morning drone', artists: [{ artistName: 'Field Band' }], releaseName: 'Tapes', duration: 200,
          playedTime: new Date(started).toISOString(), originUri: `https://plyr.fm/track/${tracks[0].id}` }
      } } });
    });

    // a visitor asking for likes the artist hasn't shown gets the first tab, and likes are never read
    await page.goto(origin + artistPath + '?tab=likes');
    await page.getByRole('heading', { name: artistName, exact: true }).waitFor();
    const nowListening = page.getByRole('link', { name: `${artistName} is listening to Morning drone by Field Band`, exact: true });
    await nowListening.waitFor();
    assert.equal(await nowListening.getAttribute('href'), `/track/${tracks[0].id}`);
    assert.match(await nowListening.innerText(), /^listening to Morning drone\s·\sField Band$/);
    const support = page.getByRole('link', { name: /^Support .+ at example\.test\/support$/ });
    assert.equal(await support.getAttribute('href'), 'https://example.test/support');
    assert.equal(await page.getByRole('link', { name: 'edit profile' }).count(), 0);
    await page.getByText('could not load totals.', { exact: false }).waitFor();
    await page.getByRole('button', { name: 'try again' }).click();
    await page.getByText('of audio', { exact: false }).waitFor();
    assert.equal(await page.locator('.hero-chip').allTextContents().then(chips => chips.join(' | ')), '1 play | 2 tracks | 3m of audio');
    const tabs = page.getByRole('tablist', { name: 'Artist catalog' });
    const tab = name => tabs.getByRole('tab', { name, exact: true });
    const panel = name => page.getByRole('tabpanel', { name, exact: true });
    assert.equal(await tab('tracks').getAttribute('aria-selected'), 'true');
    // a visitor sees only sections with something in them: no playlists, and no likes unless shown
    assert.deepEqual(await tabs.getByRole('tab').allTextContents(), ['tracks', 'albums']);
    assert.equal(await page.getByRole('group', { name: 'see your page as' }).count(), 0);
    const firstTrack = panel('tracks').getByRole('link', { name: tracks[0].metadata.title, exact: true });
    await firstTrack.waitFor();
    assert.equal(reads.albums, 1, 'a visitor reads the first album page once, to know whether albums exist');

    // the next page loads as the end of the list comes into view; there is no "more" button
    assert.equal(await page.getByRole('button', { name: 'more tracks', exact: true }).count(), 0);
    const secondTrack = panel('tracks').getByRole('link', { name: tracks[1].metadata.title, exact: true });
    await reach(panel('tracks').getByTestId('load-more'), secondTrack);
    await page.getByRole('button', { name: `Play ${artistName}`, exact: true }).click();
    await page.waitForFunction(() => window.createdAudio.some(audio => audio.currentTime > 0 && !audio.paused));
    await page.evaluate(() => { window.catalogAudio = window.createdAudio.find(audio => !audio.paused); });
    // the artist's own Play knows the artist is on: it reads Pause, pauses, and resumes the same audio
    const heroPause = page.getByRole('button', { name: `Pause ${artistName}`, exact: true });
    await heroPause.waitFor();
    assert.equal(await heroPause.getAttribute('data-play-state'), 'playing');
    await heroPause.click();
    await page.waitForFunction(() => window.catalogAudio.paused);
    await page.getByRole('button', { name: `Play ${artistName}`, exact: true }).click();
    await page.waitForFunction(() => !window.catalogAudio.paused);
    await heroPause.waitFor();
    const continuity = async () => {
      const position = await page.evaluate(() => window.catalogAudio.currentTime);
      await page.waitForFunction(before => window.catalogAudio.currentTime > before && !window.catalogAudio.paused, position);
      assert.equal(reads.playback, 1, 'route and tab changes leave the playing delivery alone');
    };
    await preview(page, { path: path.join(output, `${width}-${scheme}-tracks.png`) });

    await tab('albums').click();
    await panel('albums').getByText('album catalog unavailable').waitFor();
    await panel('albums').getByRole('button', { name: 'try again', exact: true }).click();
    await panel('albums').getByRole('link', { name: /Porch recordings/ }).waitFor();
    await reach(panel('albums').getByTestId('load-more'), panel('albums').getByRole('link', { name: /A second album/ }));
    assert.equal(await panel('albums').getByRole('link', { name: /A private draft|new album/ }).count(), 0);
    await tab('albums').press('Home');
    await secondTrack.waitFor();
    assert.equal(await tab('tracks').getAttribute('tabindex'), '0');
    assert.equal(await tab('albums').getAttribute('tabindex'), '-1');
    await page.keyboard.press('ArrowRight');
    await panel('albums').getByRole('link', { name: /A second album/ }).waitFor();
    assert.equal(await tab('albums').evaluate(node => document.activeElement === node), true);
    assert.deepEqual({ tracks: reads.tracks, albums: reads.albums }, { tracks: 2, albums: 3 }, 'tab changes reuse the two loaded pages');
    assert.equal(new URL(page.url()).searchParams.get('tab'), 'albums');
    await continuity();
    await preview(page, { path: path.join(output, `${width}-${scheme}-albums.png`) });

    await panel('albums').getByRole('link', { name: /Porch recordings/ }).click();
    await page.getByRole('heading', { name: 'Porch recordings' }).waitFor();
    await page.getByText('track unavailable', { exact: true }).waitFor();
    await continuity();
    await page.goBack();
    await page.waitForURL(origin + artistPath + '?tab=albums');
    await panel('albums').getByRole('link', { name: /A second album/ }).waitFor();
    assert.deepEqual({ tracks: reads.tracks, albums: reads.albums }, { tracks: 2, albums: 3 }, 'Back restores the section and its loaded pages');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'the catalog fits the viewport');
    await continuity();

    whitespace = true;
    listening = false;
    await page.reload();
    await page.getByRole('heading', { name: 'sketches.test', exact: true }).waitFor();
    assert.equal(await page.title(), 'sketches.test · plyr.fm');
    assert.equal(await support.count(), 0, 'only a web URL renders as a support link');
    assert.equal(await page.getByText('listening to').count(), 0, 'an expired status shows nothing');
    await panel('albums').getByRole('link', { name: /Porch recordings/ }).waitFor();
    assert.equal(reads.likes, 0, 'hidden likes are never fetched for a visitor');
    assert.deepEqual(errors, []);
    console.log(`${width}px ${scheme}: artist paging, retries, keyboard tabs, Back and playback continuity passed`);
  } finally {
    await context.close();
  }
}

(async () => {
  const origin = await serve();
  const browser = await chromium.launch();
  try {
    // CI runs each width as its own job; locally both run
    const widths = process.env.CATALOG_WIDTHS ? process.env.CATALOG_WIDTHS.split(',').map(Number) : [390, 1280];
    for (const width of widths) {
      for (const scheme of width === 390 ? ['light', 'dark'] : preview.schemes) await verify(browser, origin, width, scheme);
    }
  } finally {
    await browser.close();
    close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
