const assert = require('node:assert/strict');
const { mkdir } = require('node:fs/promises');
const path = require('node:path');
const preview = require('./preview.cjs');
const { chromium } = require('playwright');
const homePagination = require('./home-pagination.cjs');
const { method, names, xrpc } = require('./xrpc-fixture.cjs');
process.env.PLAYER_DIST ??= path.resolve(__dirname, '../build');
const { tracks, collectionTracks, setup, serve, sideBySide, close } = require('./fixture-catalog.cjs');
const { people: statsPeople } = require('./stats-fixture.cjs');

let origin = process.env.NEXT_WEB_URL;
const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-svelte-shell';

// Exercise both palettes at each width on pages the suite already loads.
async function checkPalette(page, scheme) {
  const { mode, background, text, fits } = await page.evaluate(() => {
    const root = document.documentElement;
    const style = getComputedStyle(root);
    return { mode: style.colorScheme, background: style.backgroundColor, text: style.color, fits: root.scrollWidth <= innerWidth };
  });
  assert.equal(mode, scheme);
  assert.equal(background, scheme === 'light' ? 'rgb(250, 250, 250)' : 'rgb(10, 10, 10)');
  assert.equal(text, scheme === 'light' ? 'rgb(23, 23, 23)' : 'rgb(232, 232, 232)');
  assert.ok(fits, `${scheme} home fits the window`);
}

async function screen(browser, phone, scheme) {
  const width = phone ? 390 : 1280;
  const { context, page, errors } = await setup(browser, width, phone ? 844 : 960, { phone, scheme });
  const capture = async name => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' fits the window');
    await preview(page, { path: path.join(output, `${width}-${scheme}-${name}.png`) });
  };
  try {
    const featuredTracks = [tracks[0], tracks[1], {
      ...tracks[2],
      artist: { ...tracks[2].artist, did: 'did:plc:otherartist', profile: { ...tracks[2].artist.profile, display_name: 'another artist' } }
    }];
    await page.route('https://api.plyr.fm/xrpc/fm.plyr.unspecced.getTrackChart?**', route => {
      if (new URL(route.request().url()).searchParams.get('period') !== 'all_time') return route.fallback();
      return route.fulfill({ json: { data: featuredTracks.map(track => ({ track })) } });
    });
    const linkedTrack = { ...tracks[0], legacy_id: 1667, metadata: { ...tracks[0].metadata, tags: ['ambient', 'home recordings', 'field & nature'] } };
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'share', { value: async ({ url }) => sessionStorage.setItem('shared-track', url) });
    });
    await page.route(/^https:\/\/api\.plyr\.fm\/xrpc\/fm\.plyr\.unspecced\.listTracks(?:\?|$)/, route => route.fulfill({
      json: { object: 'list', data: [linkedTrack, ...tracks.slice(1)], has_more: false }
    }));
    await page.route(url => url.pathname === xrpc('getTrack') && (names(url, 1667) || names(url, tracks[0].id)), route => route.fulfill({ json: linkedTrack }));
    await page.goto(origin + '/track/' + tracks[0].id + '?ref=fixture');
    await page.waitForURL('**/track/1667?ref=fixture');
    await page.getByRole('heading', { name: linkedTrack.metadata.title, exact: true }).waitFor();
    await page.reload();
    await page.getByRole('heading', { name: linkedTrack.metadata.title, exact: true }).waitFor();
    await Promise.all([page.waitForResponse(response => method(new URL(response.url())) === 'getTrackComments' && names(new URL(response.url()), tracks[3].id)), page.goto(origin + '/track/' + tracks[3].id)]);
    await page.getByRole('heading', { name: tracks[3].metadata.title, exact: true }).waitFor();
    await page.waitForTimeout(250);
    assert.equal(await page.getByRole('region', { name: 'comments', exact: true }).count(), 0, 'no comments when the artist has not opted in');
    await page.goto(origin);
    await page.getByTestId('home-track-row').first().waitFor();
    await page.getByTestId('home-chart').waitFor();
    const featured = page.getByTestId('home-featured');
    const artistPath = await featured.getByRole('link').getAttribute('href');
    const expectedCovers = featuredTracks.filter(track => artistPath === '/u/' + track.artist.did).map(track => track.media.artwork.url);
    assert.ok(expectedCovers.length > 0, 'the spotlight selected a fixture artist');
    await featured.locator('img').first().waitFor();
    assert.deepEqual(await featured.locator('img').evaluateAll(images => images.map(image => image.src)), expectedCovers,
      'the artist spotlight only uses covers from the selected artist');
    await checkPalette(page, scheme);
    await capture('home');
    if (phone) {
      const links = page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link');
      assert.deepEqual((await links.allTextContents()).map(label => label.trim()), ['home', 'search', 'library', 'sign in']);
    }
    await page.getByRole('button', { name: 'Open links menu' }).click();
    const linksMenu = page.getByRole('dialog', { name: 'links' });
    await linksMenu.getByRole('link', { name: 'documentation docs.plyr.fm' }).waitFor();
    await linksMenu.getByRole('link', { name: 'status page' }).waitFor();
    await capture('links-menu');
    await page.keyboard.press('Escape');
    await linksMenu.waitFor({ state: 'hidden' });

    const firstRow = page.getByTestId('home-track-row').first();
    await firstRow.getByRole('link', { name: 'replyomatic', exact: true }).click();
    await page.waitForURL('**/u/' + tracks[0].artist.did);
    await page.goBack();
    const firstTitle = firstRow.getByRole('link', { name: tracks[0].metadata.title, exact: true });
    assert.equal(await firstTitle.getAttribute('href'), '/track/1667');
    await firstTitle.click();
    await page.waitForURL('**/track/1667');
    await page.getByRole('heading', { name: tracks[0].metadata.title, exact: true }).waitFor();
    const tags = page.getByRole('navigation', { name: 'Tags', exact: true });
    const tag = tags.getByRole('link', { name: 'field & nature', exact: true });
    assert.equal(new URL(await tag.getAttribute('href'), origin).searchParams.get('tag'), 'field & nature');
    await page.getByText('A recording made at dawn.', { exact: false }).waitFor();
    const comments = page.getByRole('region', { name: 'comments', exact: true });
    await comments.getByText('I love this moment.').waitFor();
    await comments.getByRole('link', { name: 'A Listener' }).waitFor();
    await capture('track');
    let releaseDelivery;
    let deliveries = 0;
    const waiting = new Promise(resolve => { releaseDelivery = resolve; });
    const playbackUrl = url => url.hostname === 'api.plyr.fm' && url.pathname === xrpc('getPlayback') && names(url, tracks[0].id);
    await page.route(playbackUrl, async route => { deliveries++; await waiting; await route.fallback(); });
    const loading = page.waitForRequest(request => playbackUrl(new URL(request.url())));
    await page.getByRole('article').getByRole('button', { name: 'Play', exact: true }).click();
    await loading;
    await comments.getByRole('button', { name: 'Play from 0:14' }).click();
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'home', exact: true }).click();
    await page.waitForURL(origin + '/');
    releaseDelivery();
    const dock = page.getByTestId('player-dock');
    const slider = dock.getByRole('slider', { name: 'Playback position' });
    await page.waitForFunction(node => node.valueAsNumber >= 14, await slider.elementHandle());
    assert.equal(deliveries, 1, 'choosing a timestamp during delivery does not start it again');
    await page.getByTestId('home-track-row').first().getByRole('link', { name: tracks[0].metadata.title, exact: true }).click();
    await dock.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.getByRole('article').getByRole('button', { name: 'Play', exact: true }).click();
    await dock.getByRole('button', { name: 'Pause', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Add to queue', exact: true }).click();
    await dock.getByRole('button', { name: 'Open now playing' }).click();
    const dialog = page.getByRole('dialog', { name: 'Now playing' });
    await dialog.getByRole('heading', { name: tracks[0].metadata.title }).waitFor();
    await page.waitForFunction(node => getComputedStyle(node).transform === 'none', await dialog.elementHandle());
    const cover = await dialog.getByTestId('now-playing-artwork').boundingBox();
    if (phone) assert.ok(cover.width >= width - 35, 'now playing cover fills the phone');
    if (!phone) await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await dialog.getByRole('button', { name: 'Share track' }).click();
    if (phone) assert.equal(await page.evaluate(() => sessionStorage.getItem('shared-track')), origin + '/track/1667');
    else assert.equal(await page.evaluate(() => navigator.clipboard.readText()), origin + '/track/1667', 'a computer copies the link');
    await page.getByText(phone ? 'link shared' : 'link copied', { exact: true }).waitFor();
    // the message sits where the pull below starts
    if (phone) await page.getByText('link shared', { exact: true }).waitFor({ state: 'hidden' });
    await capture('now-playing');
    await dialog.getByRole('slider', { name: 'Playback position' }).fill('12');
    if (phone) {
      const client = await context.newCDPSession(page);
      const touch = (type, y) => client.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 190, y }] });
      await touch('touchStart', 120);
      await touch('touchMove', 146);
      await page.waitForTimeout(100);
      await touch('touchEnd');
      await dialog.waitFor();
      await page.waitForFunction(node => getComputedStyle(node).transform === 'none', await dialog.elementHandle());
      await touch('touchStart', 120);
      await touch('touchMove', 162);
      await touch('touchMove', 297);
      await page.waitForFunction(node => new DOMMatrix(getComputedStyle(node).transform).m42 > 100, await dialog.elementHandle());
      await touch('touchEnd');
      await dialog.waitFor({ state: 'hidden' });
      assert.ok(Number(await dock.getByRole('slider', { name: 'Playback position' }).inputValue()) >= 11);
    } else await dialog.getByRole('button', { name: 'Close', exact: true }).click();

    if (phone) {
      await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'library', exact: true }).click();
      await page.getByRole('link', { name: 'open queue', exact: true }).click();
    }
    else await dock.getByRole('button', { name: 'Queue', exact: true }).click();
    const queue = page.getByRole('region', { name: 'Queue', exact: true });
    const remove = queue.getByRole('button', { name: `Remove ${tracks[0].metadata.title}` });
    await remove.waitFor();
    await capture('queue');
    await remove.click();
    await remove.waitFor({ state: 'detached' });
    const queueButton = dock.getByRole('button', { name: 'Queue', exact: true }); assert.equal(await queueButton.getAttribute('aria-pressed'), 'true', 'the dock queue button shows the open queue');
    await queueButton.click(); await queue.waitFor({ state: 'hidden' }); assert.equal(await queueButton.getAttribute('aria-pressed'), 'false'); if (phone) assert.equal(new URL(page.url()).pathname, '/library', 'tapping queue again goes back to where you were');
    // the track plays on until the reload, however long the steps above took
    const left = Number(await slider.inputValue()), leaving = Date.now();
    await page.reload();
    const latest = left + (Date.now() - leaving) / 1000 + 1;
    await dock.getByRole('button', { name: 'Open now playing' }).waitFor();
    await dock.getByRole('button', { name: 'Play', exact: true }).waitFor();
    const position = Number(await dock.getByRole('slider', { name: 'Playback position' }).inputValue());
    assert.ok(left >= 11 && position >= left - 1 && position <= latest, `reload restores the seek position without autoplay: left at ${left}, back at ${position}`);
    if (phone) {
      // opened from a link, there is no page of ours behind the queue to go back to
      await page.goto(origin + '/queue');
      await dock.getByRole('button', { name: 'Queue', exact: true }).click();
      await page.waitForURL(origin + '/', { timeout: 5000 });
    }
    await page.goto(origin); const hero = page.getByTestId('home-featured'), heroPlay = hero.getByRole('button', { name: /^Play / }), heroPause = hero.getByRole('button', { name: /^Pause / }); await heroPlay.click(); await heroPause.click(); await heroPlay.waitFor({ timeout: 5000 }); const heroBox = await hero.boundingBox(); await page.mouse.click(heroBox.x + heroBox.width - 24, heroBox.y + heroBox.height - 24); await page.waitForURL(url => url.pathname.startsWith('/u/'));
    for (const [path, thing] of [['/u/missing.example', 'artist'], ['/album/alb_missing', 'album'], ['/playlist/pls_missing', 'playlist'], ['/track/missing-track', 'track']]) {
      await page.goto(origin + path); await page.getByRole('heading', { name: '404', exact: true }).waitFor();
      await page.getByText(`we couldn't find that ${thing}`, { exact: true }).waitFor(); await page.getByRole('link', { name: 'search plyr.fm', exact: true }).waitFor();
    }
    const backHome = page.getByRole('link', { name: 'go home', exact: true });
    await backHome.click();
    await page.waitForURL(origin + '/');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

async function queueGroups(browser, phone, scheme) {
  const width = phone ? 390 : 1280;
  const { context, page, errors } = await setup(browser, width, phone ? 844 : 960, { phone, scheme });
  try {
    await page.goto(origin);
    const navigation = page.getByRole('navigation', { name: 'Main navigation' });
    const dock = page.getByTestId('player-dock');
    await page.getByTestId('home-chart').getByRole('button', { name: `Play ${tracks[0].metadata.title}`, exact: true }).click();
    await dock.getByRole('button', { name: 'Pause', exact: true }).waitFor();
    const picks = page.getByTestId('home-track-row');
    const first = picks.first();
    const marker = first.getByTestId('playing-wave');
    await page.mouse.move(0, 0);
    await marker.waitFor();
    assert.equal(await marker.evaluate(node => getComputedStyle(node.parentElement).opacity), '1');
    const bar = marker.locator('i').first();
    assert.equal(await bar.evaluate(node => getComputedStyle(node).clipPath), 'none', 'the playing bars are independent of the loading wave');
    assert.equal(await picks.nth(1).getByTestId('playing-wave').count(), 0);
    // canned motion, or heights that follow the track's measured levels
    assert.ok(await bar.evaluate(node => getComputedStyle(node).animationName !== 'none' || 'live' in node.parentElement.dataset), 'the playing bars move');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await bar.evaluate(node => getComputedStyle(node).animationName), 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await first.getByRole('button', { name: `Pause ${tracks[0].metadata.title}`, exact: true }).click();
    await marker.waitFor({ state: 'detached' });
    await first.getByRole('button', { name: `Play ${tracks[0].metadata.title}`, exact: true }).click();
    await marker.waitFor();
    for (const index of [0, 1, 2, 3]) {
      await picks.nth(index).getByRole('button', { name: `Add ${tracks[index].metadata.title} to queue` }).click();
    }
    if (phone) {
      await navigation.getByRole('link', { name: 'library', exact: true }).click();
      await page.getByRole('link', { name: 'open queue', exact: true }).click();
    }
    else await dock.getByRole('button', { name: 'Queue', exact: true }).click();
    const queue = page.getByRole('region', { name: 'Queue', exact: true });
    const upNext = queue.getByRole('region', { name: 'your songs', exact: true });
    const continuation = queue.locator('section[aria-labelledby="queue-continuation"]');
    await upNext.getByRole('button', { name: `Remove ${tracks[3].metadata.title}` }).waitFor({ timeout: 3000 });
    await continuation.getByRole('button', { name: /^show \d+ more/ }).click(); await continuation.getByRole('button', { name: `Remove ${tracks[8].metadata.title}` }).waitFor(); // keep playing opens on request
    assert.equal(await upNext.getByRole('listitem').count(), 4);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await preview(page, { path: path.join(output, `${width}-${scheme}-queue-grouped.png`) });

    await upNext.getByRole('button', { name: `Move ${tracks[3].metadata.title} up` }).press('Enter'); // keyboard-only control
    await upNext.getByRole('listitem').nth(2).getByRole('link', { name: tracks[3].metadata.title, exact: true }).waitFor();
    await queue.getByRole('button', { name: 'clear your songs' }).click();
    await upNext.waitFor({ state: 'detached' }); // nothing picked: no empty heading above what follows
    assert.ok(await continuation.getByRole('link', { name: tracks[8].metadata.title, exact: true }).isVisible());
    const promote = continuation.getByRole('button', { name: `Move ${tracks[2].metadata.title} into your songs` });
    await promote.focus();
    await promote.press('Enter');
    const promoted = upNext.getByRole('button', { name: `Play ${tracks[2].metadata.title}`, exact: true });
    await page.waitForFunction(node => document.activeElement === node, await promoted.elementHandle());
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

async function statsScreen(browser, phone, scheme) {
  const width = phone ? 390 : 1280;
  const { context, page, errors } = await setup(browser, width, phone ? 844 : 960, { phone, scheme });
  let overviewReads = 0, peopleReads = 0;
  try {
    await page.route('https://api.plyr.fm/xrpc/fm.plyr.unspecced.getStats', route => route.fulfill({ json: { object: 'platform_stats', plays: 19081, tracks: 1422, artists: 122, duration_seconds: 532800, updated_at_ms: 1794651020000 } }));
    const did = tracks[0].artist.did;
    // the one mapped track is the atlas fixture's point 19
    await page.route(/^https:\/\/api\.plyr\.fm\/xrpc\/fm\.plyr\.unspecced\.listTracks(?:\?|$)/, route => route.fulfill({
      json: { object: 'list', data: [{ ...tracks[0], legacy_id: 19 }, ...tracks.slice(1)], has_more: false } }));
    const artist = { object: 'artist', did, handle: 'sketches.test', display_name: 'replyomatic', bio: null, avatar_url: null, support_url: null };
    const end = Date.UTC(2026, 10, 24);
    const bars = (n, hours) => Array.from({ length: n }, (_, i) => ({ start: new Date(end - (n - i) * hours * 3_600_000).toISOString(), plays: (i * 7) % 23 + (i === n - 3 ? 60 : 0), uploads: i % 4 === 0 ? 2 : 0 }));
    const overview = range => {
      const hours = range === 'week' ? 3 : range === 'month' ? 6 : 24;
      const series = range === 'week' ? bars(56, 3) : range === 'month' ? bars(120, 6) : bars(365, 24);
      const plays = range === 'all' ? 19081 : series.reduce((sum, bar) => sum + bar.plays, 0);
      return { object: 'stats_overview', range, bucket_hours: hours, start: series[0].start, end: new Date(end).toISOString(), plays, dated_plays: plays,
        previous_plays: range === 'week' ? plays * 2 : Math.round(plays / 3), uploads: 9, likes: 357, series,
        tracks: [], artists: [{ did, plays: 2441, tracks: 12 }, { did: 'did:plc:other', plays: 900, tracks: 3 }],
        apps: [{ app: 'web-computer', percent: 62.4 }, { app: 'web-phone', percent: 37.1 }, { app: 'iphone', percent: 0.5 }] };
    };
    await page.route('https://api.plyr.fm/xrpc/fm.plyr.unspecced.getStatsOverview?**', route => {
      const range = new URL(route.request().url()).searchParams.get('range');
      overviewReads += 1;
      return route.fulfill({ json: overview(range) });
    });
    await page.route('https://api.plyr.fm/xrpc/fm.plyr.unspecced.getStatsPeople?**', route => {
      const params = new URL(route.request().url()).searchParams;
      if (++peopleReads === 1) return route.fulfill({ status: 503, json: {} });
      return route.fulfill({ json: statsPeople(params.get('range'), tracks, params.get('artist') || undefined) });
    });
    await page.route('https://api.plyr.fm/xrpc/fm.plyr.unspecced.getTags?**', route => route.fulfill({ json: { object: 'list', has_more: false, data: [
      { name: 'ambient', track_count: 56, total_plays: 1046 }, { name: 'electronic', track_count: 120, total_plays: 2263 }] } }));
    await page.route('https://api.plyr.fm/xrpc/fm.plyr.unspecced.search?**', route => {
      const params = new URL(route.request().url()).searchParams;
      assert.equal(params.get('types'), 'artist');
      const match = { object: 'search_result', type: 'artist', id: did, title: artist.display_name, owner: artist, image_url: null };
      return route.fulfill({ json: { data: params.get('q') === 'sketch' ? [match] : [] } });
    });
    await page.route('https://api.plyr.fm/xrpc/fm.plyr.unspecced.getArtist*', route => {
      const url = new URL(route.request().url());
      if (method(url) !== 'getArtistMetrics') return route.fulfill({ json: artist });
      return route.fulfill({ json: { object: 'artist_metrics', artist_did: did, totals: { tracks: 9, plays: 2441, duration_seconds: 53106 }, top_track: null } });
    });
    await page.goto(origin);
    await page.getByTestId('home-track-row').first().waitFor();
    assert.equal(overviewReads + peopleReads, 0, 'stats do not load in the home shell');
    if (phone) {
      await page.getByRole('button', { name: 'Open links menu' }).click();
      await page.getByText('1,422 tracks · 122 artists', { exact: true }).waitFor();
      await page.getByRole('navigation', { name: 'Explore' }).getByRole('link', { name: 'stats', exact: true }).click();
    } else {
      await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'stats', exact: true }).click();
    }
    await page.waitForURL('**/stats');
    await page.getByRole('heading', { name: 'stats for', exact: true }).waitFor();
    await page.getByRole('alert').getByText('could not load stats.').waitFor();
    await page.getByRole('button', { name: 'try again' }).click();
    const month = overview('month'), people = statsPeople('month', tracks);
    const hero = page.getByRole('region', { name: 'likes and playlist adds', exact: true });
    await hero.getByText(people.likes.toLocaleString('en-US'), { exact: true }).waitFor();
    await hero.getByText('from 3 people').waitFor();
    await hero.getByText(people.added.toLocaleString('en-US'), { exact: true }).waitFor();
    await page.getByText(`${month.plays.toLocaleString('en-US')} plays, 3.0× the 30 days before`).waitFor();
    const chart = page.getByRole('group', { name: 'likes and playlist adds in the last 30 days' });
    await chart.waitFor();
    // the busiest bar is picked first, and says who did what
    await page.getByRole('heading', { name: /^sun, nov 22 24 likes · 5 added$/ }).waitFor();
    await page.getByRole('link', { name: 'Angel 💜💗', exact: true }).first().waitFor();
    await page.getByText(/liked 1,130 tracks \(counts as 23\)/).waitFor();
    await page.getByText('counts up to 30 likes a day from each person. 1,107 more from 1 person aren’t included.').waitFor();
    await chart.press('ArrowLeft');
    await page.getByRole('heading', { name: /^sat, nov 21 / }).waitFor();
    await page.getByRole('region', { name: 'most liked' }).getByRole('link', { name: tracks[0].metadata.title, exact: true }).waitFor();
    await page.getByRole('region', { name: 'in playlists' }).getByRole('link', { name: 'late night' }).first().waitFor();
    await page.getByRole('region', { name: 'people' }).getByRole('link', { name: 'business goose' }).waitFor();
    await page.getByRole('region', { name: 'new playlists' }).getByRole('link', { name: 'faves for the porch' }).waitFor();
    await page.getByRole('heading', { name: 'sounds on plyr.fm' }).waitFor();
    await page.getByRole('table', { name: 'sounds by plays' }).getByRole('row', { name: /field recordings/ }).waitFor();
    await page.getByRole('region', { name: 'tags' }).getByText('2,263').waitFor();
    await page.getByRole('region', { name: 'apps' }).getByText(/iPhone app\s*under 1%/).waitFor();
    await chart.press('End');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'stats fit the window'); await chart.blur();
    await preview(page, { path: path.join(output, `${width}-${scheme}-stats.png`), fullPage: true });

    await page.getByRole('navigation', { name: 'time range' }).getByRole('link', { name: '7 days', exact: true }).click();
    await page.waitForURL('**/stats?range=week');
    assert.equal(await page.getByRole('table', { name: 'sounds by plays' }).count(), 1, 'a range switch keeps the page while the next range loads');
    await page.getByRole('group', { name: 'likes and playlist adds in the last 7 days' }).waitFor();
    await page.getByText(/% fewer than the 7 days before/).waitFor();

    const field = page.locator('#stat-artist');
    await field.fill('nobody');
    await page.getByText('no artists found for “nobody”.').waitFor();
    await field.fill('@sketch');
    await page.getByRole('option', { name: /replyomatic/ }).waitFor();
    await field.press('Enter');
    await page.waitForURL('**/stats?artist=sketches.test');
    await page.getByRole('region', { name: 'likes and playlist adds', exact: true }).waitFor();
    await page.getByText('2,441 plays all time, the most of any artist').waitFor();
    await page.getByRole('region', { name: 'people' }).getByText('who liked or added replyomatic').waitFor();
    await page.getByRole('heading', { name: 'where replyomatic fits' }).waitFor();
    await page.getByText(/most played artist here$/).first().waitFor();
    await page.getByText('8 of replyomatic’s 9 tracks aren’t in a sound yet.').waitFor();
    await page.getByRole('region', { name: 'every track' }).getByText('field recordings').waitFor();
    await page.getByRole('navigation', { name: 'time range' }).getByRole('link', { name: 'year', exact: true }).click();
    await page.waitForURL('**/stats?artist=sketches.test&range=year');
    await page.getByRole('group', { name: 'likes and playlist adds in the last year' }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'artist stats fit the window');
    await preview(page, { path: path.join(output, `${width}-${scheme}-artist-stats.png`), fullPage: true });
    await page.getByRole('link', { name: 'back to everyone' }).click();
    await page.waitForURL(url => url.pathname === '/stats' && !url.search);
    await page.getByRole('group', { name: 'likes and playlist adds in the last 30 days' }).waitFor();
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

async function collectionControls(browser, phone, scheme) {
  const width = phone ? 390 : 1280;
  const kind = phone ? 'album' : 'playlist';
  const title = `Fixture ${kind}`;
  const collectionPath = `/${kind}/fixture`;
  const { context, page, errors } = await setup(browser, width, phone ? 844 : 960, { phone, scheme });
  try {
    await page.addInitScript(() => {
      const NativeAudio = window.Audio;
      window.Audio = class extends NativeAudio {
        constructor() {
          super();
          window.collectionAudio = this;
        }
      };
    });
    const requests = [];
    page.on('request', request => {
      if (method(new URL(request.url())) === 'getPlayback') requests.push(request);
    });
    await page.goto(origin + collectionPath);
    await page.getByRole('heading', { name: title, exact: true }).waitFor();
    await page.getByText('track unavailable', { exact: true }).waitFor();
    await page.getByRole('button', { name: `Add ${title} to queue`, exact: true }).click();
    await page.getByText(`queued ${title}`, { exact: true }).waitFor({ timeout: 5000 });
    const navigation = page.getByRole('navigation', { name: 'Main navigation' });
    if (phone) {
      await navigation.getByRole('link', { name: 'library', exact: true }).click();
      await page.getByRole('link', { name: 'open queue', exact: true }).click();
    } else {
      await page.getByTestId('player-dock').getByRole('button', { name: 'Open now playing' }).click();
      await page.getByRole('dialog', { name: 'Now playing' }).getByRole('link', { name: 'Open queue' }).click();
    }
    const queue = page.getByRole('region', { name: 'Queue', exact: true });
    const current = queue.getByRole('region', { name: 'now playing', exact: true });
    const picks = queue.getByRole('region', { name: /^from / });
    await current.getByRole('link', { name: collectionTracks[0].metadata.title, exact: true }).waitFor({ timeout: 3000 });
    await picks.getByRole('link', { name: collectionTracks[2].metadata.title, exact: true }).waitFor();
    assert.deepEqual(await picks.getByRole('link').allTextContents(), collectionTracks.slice(1).map(track => track.metadata.title));
    assert.equal(requests.length, 0, 'add to queue does not request audio');
    await page.goBack();
    if (phone) {
      await page.waitForURL(origin + '/library');
      await page.goBack();
    }
    const play = page.getByRole('button', { name: `Play ${title}`, exact: true });
    const pause = page.getByRole('button', { name: `Pause ${title}`, exact: true });
    const dock = page.getByTestId('player-dock');
    const position = dock.getByRole('slider', { name: 'Playback position' });
    await play.click();
    await pause.waitFor();
    await position.fill('15');
    await page.waitForFunction(() => window.collectionAudio?.currentTime >= 14);
    await page.evaluate(() => window.collectionAudio.dispatchEvent(new Event('waiting')));
    assert.equal(await pause.isEnabled(), true, 'collection playback can be paused while buffering');
    await pause.click();
    await page.waitForFunction(() => window.collectionAudio.paused);
    await play.click();
    await pause.waitFor();
    assert.ok(Number(await position.inputValue()) >= 14, 'collection play resumes the current position');
    assert.equal(requests.length, 1, 'resuming reuses the current audio');
    if (phone) { // a sideways finger drag across the mini player's title scrubs (touch starts captured by the button), and doesn't open now playing
      const box = await dock.boundingBox(), y = box.y + box.height / 2, cdp = await context.newCDPSession(page);
      const touch = (type, at) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at === undefined ? [] : [{ x: box.x + box.width * at, y, id: 1 }] });
      await touch('touchStart', 0.2); for (let i = 1; i <= 10; i++) await touch('touchMove', 0.2 + 0.05 * i); await touch('touchEnd');
      await page.waitForFunction(() => Math.abs(window.collectionAudio.currentTime - window.collectionAudio.duration * 0.7) < 3); assert.equal(await page.getByRole('dialog', { name: 'Now playing' }).count(), 0, 'a scrub is not a tap');
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await preview(page, { path: path.join(output, `${width}-${scheme}-${kind}.png`) });
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

async function loginScreen(browser) {
  const { context, page, errors } = await setup(browser, 390, 844, { phone: true });
  try {
    await context.route('https://typeahead.waow.tech/**', route => route.fulfill({ json: {
      actors: [{ did: 'did:plc:fixture', handle: 'example.test', displayName: 'Example' }]
    } }));
    await page.goto(origin + '/oauth/callback?error=access_denied');
    await page.waitForURL(origin + '/login');
    await page.getByRole('alert').getByText('sign-in was cancelled.').waitFor();
    const input = page.getByRole('combobox', { name: 'your handle' });
    await input.fill('exa');
    await page.getByRole('option', { name: /example.test/ }).waitFor();
    await input.press('ArrowDown');
    assert.equal(await input.getAttribute('aria-activedescendant'), 'account-match-0');
    await input.press('Escape');
    assert.equal(await input.getAttribute('aria-expanded'), 'false');
    assert.ok(await input.evaluate(element => parseFloat(getComputedStyle(element).fontSize) >= 16));
    await preview(page, { path: path.join(output, '390-login.png') });
    const jam = '/jam/did:plc:fixture~room';
    // links sent before 12-31 have %3A in them, and lead to the same jam
    for (const sent of ['/jam/did%3Aplc%3Afixture~room', jam]) {
      await page.goto(origin + sent);
      const join = page.getByRole('link', { name: 'sign in to join' });
      await join.waitFor();
      assert.equal(await join.getAttribute('href'), '/login?return_to=' + encodeURIComponent(jam + '?join=1'));
    }
    await page.goto(origin + jam + '~invalid');
    await page.getByRole('alert').getByText("this jam link doesn't work. ask whoever sent it for a new one.").waitFor();
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

// restoring a sign-in takes a moment: the sidebar shows whose it is meanwhile, and "sign in" only once there's none to restore
async function returning(browser, phone) {
  const { context, page, errors } = await setup(browser, phone ? 390 : 1280, 844, { phone });
  try {
    await page.addInitScript(() => {
      localStorage.setItem('@@atproto/oauth-client-browser(sub)', 'did:plc:returning');
      localStorage.setItem('plyr-next:recent-accounts', JSON.stringify([{ did: 'did:plc:returning', handle: 'returning.test' }]));
      const list = indexedDB.databases.bind(indexedDB);
      const held = new Promise(done => { window.finishRestoring = done; });
      indexedDB.databases = () => held.then(list);
    });
    await page.goto(origin);
    await page.getByTestId('home-track-row').first().waitFor();
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    const signIn = nav.getByRole('link', { name: 'sign in', exact: true });
    assert.equal(await signIn.count(), 0, 'no "sign in" while a sign-in is restored');
    await nav.locator('.account').filter({ visible: true, hasText: phone ? 'you' : '@returning.test' }).waitFor();
    await preview(page, { path: path.join(output, `returning-${phone ? 'phone' : 'desktop'}.png`) });
    await page.evaluate(() => window.finishRestoring());
    await signIn.waitFor();
    await checkPalette(page, 'dark');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

async function keyboard(browser, phone, scheme) {
  const width = phone ? 390 : 1280;
  const { context, page, errors } = await setup(browser, width, phone ? 844 : 960, { phone, scheme });
  const press = key => page.keyboard.press(key);
  const blur = () => page.evaluate(() => document.activeElement.blur());
  const modifier = phone ? 'Meta' : 'Control';
  const dock = page.getByTestId('player-dock');
  try {
    await page.goto(origin);
    const opener = page.getByTestId('home-track-row').first().getByRole('link', { name: tracks[0].metadata.title, exact: true });
    await opener.focus();
    await press('?');
    const guide = page.getByRole('dialog', { name: 'keyboard shortcuts' });
    await guide.waitFor({ timeout: 3000 });
    assert.ok(await guide.getByText('seek back or forward 10 seconds').isVisible());
    assert.ok((await guide.boundingBox()).height < (phone ? 844 : 960) * 0.8, 'shortcuts fit in a compact dialog');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await preview(page, { path: path.join(output, `${width}-${scheme}-shortcuts.png`) });
    await press('q');
    assert.equal(new URL(page.url()).pathname, '/');
    assert.equal(await page.getByTestId('queue-panel').count(), 0);
    await press('Escape');
    await guide.waitFor({ state: 'hidden' });
    assert.ok(await opener.evaluate(node => document.activeElement === node));

    if (!phone) {
      const links = page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Open links menu' });
      await links.click();
      await page.getByRole('navigation', { name: 'Explore' }).getByRole('button', { name: /^keyboard shortcuts/ }).click();
      await guide.waitFor();
      await press('Escape');
      await guide.waitFor({ state: 'hidden' });
      assert.equal(await links.evaluate(node => document.activeElement === node), true, 'closing shortcuts returns focus to the links menu');
      await opener.focus();
    }

    await press('q');
    const queue = page.getByRole('region', { name: 'Queue', exact: true });
    await queue.getByRole('heading', { name: 'nothing up next' }).waitFor({ timeout: 5000 });
    if (phone) assert.equal(new URL(page.url()).pathname, '/queue');
    await press('q');
    await queue.waitFor({ state: 'hidden' });
    assert.equal(new URL(page.url()).pathname, '/');
    if (phone) {
      await page.goForward();
      await page.waitForURL('**/queue');
      await queue.getByRole('heading', { name: 'nothing up next' }).waitFor();
      await press('q');
      await page.waitForURL(origin + '/');
    }

    const chartOpener = page.getByTestId('home-chart').getByRole('link', { name: tracks[0].metadata.title, exact: true });
    await page.route('https://api.plyr.fm/xrpc/fm.plyr.unspecced.listPlaylists?**', route => route.fulfill({ json: { data: [{
      object: 'playlist', id: 'fixture', metadata: { name: 'At the edge of the day' },
      owner: { did: tracks[0].artist.did, profile: tracks[0].artist.profile }, media: tracks[0].media
    }], has_more: false } }));
    await chartOpener.focus();
    await press(`${modifier}+k`);
    await page.waitForURL('**/search');
    const searchHistoryLength = await page.evaluate(() => history.length);
    const search = page.getByRole('searchbox');
    await search.waitFor();
    assert.ok(await search.evaluate(node => document.activeElement === node));
    const popular = page.getByRole('region', { name: 'popular tracks' });
    const playlists = page.getByRole('region', { name: 'playlists', exact: true });
    await popular.getByRole('link').first().waitFor();
    await page.getByRole('region', { name: 'artists to explore' }).getByRole('link').first().waitFor();
    await playlists.getByRole('link').first().waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await preview(page, { path: path.join(output, `${width}-${scheme}-search-empty.png`) });
    const hit = {
      object: 'search_result', type: 'track', id: tracks[0].id, title: tracks[0].metadata.title,
      record: tracks[0].record, image_url: tracks[0].media.artwork.url,
      owner: { did: tracks[0].artist.did, ...tracks[0].artist.profile }
    };
    const artistHit = { ...hit, type: 'artist', id: hit.owner.did, title: hit.owner.display_name, image_url: hit.owner.avatar_url };
    let searchDown = true;
    await page.route('https://api.plyr.fm/xrpc/fm.plyr.unspecced.search?**', route => {
      const params = new URL(route.request().url()).searchParams;
      const term = params.get('q');
      if (term === 'q?' && searchDown) {
        return route.fulfill({ status: 503, json: { error: 'temporarily unavailable' } });
      }
      return route.fulfill({ json: { object: 'list', data: term === 'sketch' ? [hit, artistHit] : [], has_more: false } });
    });
    await search.fill('🎧');
    await page.getByText('type at least two characters to search.').waitFor();
    await search.fill('sketch');
    const suggestions = page.getByRole('list', { name: 'search suggestions' }).getByRole('link');
    const suggestion = suggestions.first();
    await suggestion.waitFor();
    await page.waitForFunction(() => {
      const images = [...document.querySelectorAll('[aria-label="search suggestions"] img')];
      return images.length === 2 && images.every(image => image.complete && image.naturalWidth > 0);
    });
    assert.equal(await suggestions.nth(1).locator('img').getAttribute('src'), artistHit.image_url);
    assert.equal(new URL(page.url()).search, '', 'suggestions do not submit the query');
    await search.press('ArrowDown');
    assert.ok(await suggestion.evaluate(node => document.activeElement === node));
    await suggestion.press('ArrowUp');
    assert.ok(await search.evaluate(node => document.activeElement === node));
    await preview(page, { path: path.join(output, `${width}-${scheme}-search-suggestions.png`) });
    await search.fill('');
    await press('q');
    await press('?');
    assert.equal(await search.inputValue(), 'q?');
    assert.equal(await guide.isVisible(), false);
    await search.press('Enter');
    await page.waitForURL('**/search?q=q%3F');
    await page.getByText('could not search.').waitFor();
    searchDown = false;
    await page.getByRole('button', { name: 'try again' }).click();
    await page.getByText('no results for “q?”.').waitFor();
    await page.route('https://api.plyr.fm/xrpc/fm.plyr.unspecced.getTrackChart?**', async route => {
      if (new URL(route.request().url()).searchParams.get('period') === 'month') {
        await new Promise(resolve => setTimeout(resolve, 1800));
      }
      await route.fallback();
    }, { times: 2 });
    await press('Escape');
    await page.waitForURL(origin + '/');
    await opener.waitFor();
    await page.waitForFunction(node => document.activeElement === node, await chartOpener.elementHandle());
    assert.ok(await chartOpener.evaluate(node => {
      const { top, bottom } = node.getBoundingClientRect();
      return top >= 0 && bottom <= innerHeight;
    }), 'the restored link is in view');
    assert.equal(await page.evaluate(() => history.length), searchHistoryLength, 'search and its query share one browser entry');
    await page.goForward();
    await page.waitForURL('**/search?q=q%3F');
    await page.getByText('no results for “q?”.').waitFor();
    await press('Escape');
    await page.waitForURL(origin + '/');
    const navigation = page.getByRole('navigation', { name: 'Main navigation' });
    await chartOpener.waitFor();
    await chartOpener.focus();
    await press(`${modifier}+k`);
    await page.waitForURL(origin + '/search');
    const recent = page.getByRole('region', { name: 'recent searches' });
    const recentQuery = recent.getByRole('link', { name: 'q?', exact: true });
    await recentQuery.waitFor();
    const recentHistory = await page.evaluate(() => history.length);
    await recentQuery.click();
    await page.waitForURL('**/search?q=q%3F');
    await press('Escape');
    await page.waitForURL(origin + '/');
    assert.equal(await page.evaluate(() => history.length), recentHistory);
    await navigation.getByRole('link', { name: 'search', exact: true }).click();
    await page.waitForURL(origin + '/search'); await recent.waitFor();
    if (phone) {
      await page.waitForTimeout(300);
      assert.equal(await search.evaluate(node => document.activeElement === node), false, 'opening search on a phone leaves the keyboard down');
      await navigation.getByRole('link', { name: 'search', exact: true }).click();
    }
    await page.waitForFunction(() => document.activeElement?.id === 'search-query', null, { timeout: 2000 });
    await recent.getByRole('button', { name: 'clear', exact: true }).click();
    await recent.waitFor({ state: 'hidden' });
    assert.ok(await search.evaluate(node => document.activeElement === node));
    await navigation.getByRole('link', { name: 'home', exact: true }).click();
    await page.waitForURL(origin + '/');

    await press(`${modifier}+Comma`);
    await page.waitForURL('**/settings');
    await page.getByRole('heading', { name: 'settings', exact: true }).waitFor();
    await press(`${modifier}+k`); await page.waitForURL('**/search');
    await press(`${modifier}+k`); await page.waitForURL('**/settings');
    await page.locator('#search-query').waitFor({ state: 'detached' }); await press('/'); await page.waitForURL('**/search');
    await page.waitForFunction(() => document.activeElement?.id === 'search-query', null, { timeout: 2000 }); await press('Escape'); await page.waitForURL('**/settings');

    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'home', exact: true }).click();
    const row = page.getByTestId('home-track-row').first();
    await row.scrollIntoViewIfNeeded();
    const artistLink = row.getByRole('link', { name: 'replyomatic', exact: true });
    const artistBounds = await artistLink.boundingBox();
    const nameBounds = await row.locator('.name').boundingBox();
    const x = artistBounds.x + artistBounds.width + Math.min(10, (nameBounds.x + nameBounds.width - artistBounds.x - artistBounds.width) / 2);
    const y = artistBounds.y + artistBounds.height / 2;
    assert.ok(x > artistBounds.x + artistBounds.width, 'artist link ends before the blank part of the row');
    if (phone) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
    assert.equal(new URL(page.url()).pathname, '/', 'the blank part of the row does not navigate');
    await dock.getByRole('button', { name: 'Pause', exact: true }).waitFor();
    await page.getByTestId('home-track-row').nth(1).getByRole('button', { name: `Add ${tracks[1].metadata.title} to queue` }).click();
    await blur();
    await press('Space');
    await dock.getByRole('button', { name: 'Play', exact: true }).waitFor();
    const position = dock.getByRole('slider', { name: 'Playback position' });
    await position.fill('12');
    await blur();
    const actualPosition = () => position.inputValue().then(Number);
    await press('ArrowRight');
    assert.equal(await actualPosition(), 22);
    await press('ArrowLeft');
    assert.equal(await actualPosition(), 12);
    await press('J');
    assert.equal(await actualPosition(), 0);

    const volume = dock.getByRole('slider', { name: 'Volume', includeHidden: true });
    if (!phone) {
      await volume.fill('0.35');
      await volume.focus();
      await press('m');
      assert.equal(await volume.inputValue(), '0.35', 'volume slider keeps its focus');
      await press('Space');
      await dock.getByRole('button', { name: 'Pause', exact: true }).waitFor();
      await press('Space');
      await dock.getByRole('button', { name: 'Play', exact: true }).waitFor();
    }
    const beforeMute = await volume.inputValue();
    await dock.getByRole('button', { name: 'Play', exact: true }).focus();
    await press('m');
    assert.equal(await volume.inputValue(), '0');
    await press('M');
    assert.equal(await volume.inputValue(), beforeMute);
    await press('l');
    await dock.getByText(tracks[1].metadata.title, { exact: true }).waitFor();
    await press('j');
    await dock.getByText(tracks[0].metadata.title, { exact: true }).waitFor();
    if (!phone) {
      const before = new URL(page.url()).pathname; await dock.getByRole('button', { name: 'Open now playing' }).click();
      await page.getByRole('dialog', { name: 'Now playing' }).getByRole('link', { name: 'Open queue' }).click();
      await page.waitForURL('**/queue'); const dockQueue = dock.getByRole('button', { name: 'Queue', exact: true, pressed: true });
      await dockQueue.waitFor({ timeout: 3000 }); assert.equal(new URL(page.url()).pathname, '/queue'); await dockQueue.click(); await page.waitForURL(url => url.pathname === before); await dock.getByRole('button', { name: 'Queue', exact: true, pressed: false }).waitFor({ timeout: 3000 });
    }
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

async function textFields(browser) {
  const { context, page } = await setup(browser, 390, 664, { phone: true, scheme: 'light', scale: 0.9 });
  try {
    for (const [path, field] of [
      ['/search', '#search-query'],
      ['/stats', '#stat-artist'],
      ['/login', '#account-handle']
    ]) {
      await page.goto(origin + path);
      const input = page.locator(field);
      await input.tap();
      assert.ok(await input.evaluate(node => parseFloat(getComputedStyle(node).fontSize)) >= 16,
        `${path}: a focused text field below 16px triggers iOS Safari zoom`);
    }
  } finally { await context.close(); }
}

(async () => {
  await mkdir(output, { recursive: true });
  const staticBuild = !origin;
  if (staticBuild) origin = await serve();
  const browser = await chromium.launch();
  try {
    // Each width and scheme has its own contexts, so they run side by side.
    await sideBySide([() => textFields(browser), () => homePagination(browser, origin), () => require('./home-pull-refresh.cjs')(browser, origin, output), () => require('./theme-boot.cjs')(browser, origin), () => require('./sidebar-collapse.cjs')(browser, origin), () => loginScreen(browser), () => returning(browser, true), () => returning(browser, false),
      ...[true, false].flatMap(phone => preview.schemes.map(scheme => async () => {
        await screen(browser, phone, scheme);
        await queueGroups(browser, phone, scheme);
        await collectionControls(browser, phone, scheme);
        await keyboard(browser, phone, scheme);
        await statsScreen(browser, phone, scheme);
      }))
    ]);
    console.log(`Svelte shell, queue, shortcuts and sign-in passed at phone and desktop widths → ${output}`);
  } finally { await browser.close(); if (staticBuild) close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
