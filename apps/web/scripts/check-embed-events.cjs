const preview = require('./preview.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');
process.env.PLAYER_DIST ??= path.resolve(__dirname, '../build');
const { tracks, setup, serve, close } = require('./fixture-catalog.cjs');
const { method, names, trackIdFromUri } = require('./xrpc-fixture.cjs');
const protocol = 'fm.plyr.embed.experimental.v1';
const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-embed-screens';

(async () => {
  await fs.mkdir(output, { recursive: true });
  const origin = process.env.EMBED_SITE_ORIGIN || await serve();
  const host = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><html><body><iframe title="embed" style="width:600px;height:150px"></iframe></body></html>'); });
  await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
  const parent = `http://127.0.0.1:${host.address().port}`;
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  try {
    const { context, page, errors } = await setup(browser, 1280, 800);
    await context.addInitScript(() => {
      window.media = [];
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () { if (!window.media.includes(this)) window.media.push(this); return play.call(this); };
    });
    await page.goto(parent);
    await page.evaluate(({ origin, protocol, id }) => {
      window.messages = [];
      const iframe = document.querySelector('iframe');
      window.addEventListener('message', event => {
        if (event.origin === origin && event.source === iframe.contentWindow && event.data.protocol === protocol) window.messages.push(event.data);
      });
      iframe.src = origin + '/embed/track/' + id;
    }, { origin, protocol, id: tracks[0].id });
    const embed = page.frameLocator('iframe');
    await embed.getByRole('button', { name: 'Play', exact: true }).click();
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => window.messages.length), 0, 'no unsolicited messages');
    const sourceFrame = page.frames().find(frame => frame.url().includes('/embed/track/'));
    await sourceFrame.evaluate(protocol => window.postMessage({ protocol, type: 'subscribe', subscription: 'not-parent', hz: 10 }, window.location.origin), protocol);
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => window.messages.length), 0, 'reject non-parent window');
    const post = data => page.evaluate(({ origin, data }) => document.querySelector('iframe').contentWindow.postMessage(data, origin), { origin, data });
    await post({ protocol, type: 'subscribe', subscription: 'test', hz: 999 });
    await page.waitForFunction(() => window.messages.some(message => message.state === 'playing'));
    const first = await page.evaluate(() => window.messages.find(message => message.state === 'playing'));
    assert.equal(first.track.uri, tracks[0].record.uri);
    assert.equal(first.analysis, null);
    assert.equal(await page.evaluate(() => window.messages.find(message => message.type === 'ready').hz), 10);
    await embed.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.waitForFunction(() => window.messages.at(-1).state === 'paused');
    await embed.getByRole('slider', { name: 'Playback position' }).fill('10');
    await page.waitForFunction(() => window.messages.at(-1).position >= 9.5);
    assert.ok((await page.evaluate(() => window.messages.at(-1).discontinuity)) > first.discontinuity);
    const child = page.frames().find(frame => frame.url().includes('/embed/track/'));
    await child.evaluate(() => { window.media[0].playbackRate = 1.5; });
    await page.waitForFunction(() => window.messages.at(-1).rate === 1.5);
    // counted against the time that really passed, so a busy machine's late timer doesn't read as too many updates
    const { before, sent, elapsed } = await page.evaluate(() => new Promise(resolve => {
      const before = window.messages.length, start = performance.now();
      setTimeout(() => resolve({ before, sent: window.messages.length - before, elapsed: performance.now() - start }), 520);
    }));
    assert.ok(sent <= elapsed / 100 + 1, `bounded updates: ${sent} in ${Math.round(elapsed)}ms`);
    await post({ protocol, type: 'unsubscribe', subscription: 'wrong' });
    await page.waitForTimeout(150);
    assert.ok((await page.evaluate(() => window.messages.length)) > before);
    await post({ protocol, type: 'unsubscribe', subscription: 'test' });
    await page.waitForTimeout(150);
    const stopped = await page.evaluate(() => window.messages.length);
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(() => window.messages.length), stopped);
    await embed.getByRole('button', { name: 'Play', exact: true }).click();
    assert.equal(await child.evaluate(() => window.media[0].paused), false, 'unsubscribe preserves audio');
    await page.screenshot({ path: path.join(output, 'cross-origin-embed.png') });
    const failedPath = url => url.hostname === 'api.plyr.fm' && method(url) === 'getPlayback' && names(url, tracks[1].id);
    await page.route(failedPath, async route => {
      await new Promise(resolve => setTimeout(resolve, 600));
      await route.fulfill({ status: 503, json: { error: { code: 'unavailable' } } });
    });
    await page.evaluate(({ origin, id }) => {
      window.messages = [];
      document.querySelector('iframe').src = origin + '/embed/track/' + id;
    }, { origin, id: tracks[1].id });
    await embed.getByRole('button', { name: 'Play', exact: true }).waitFor();
    await post({ protocol, type: 'subscribe', subscription: 'test', hz: 10 });
    await embed.getByRole('button', { name: 'Play', exact: true }).click();
    await page.waitForFunction(() => window.messages.some(message => message.state === 'buffering'));
    await page.waitForFunction(() => window.messages.at(-1).state === 'error');
    await page.unroute(failedPath);
    await embed.getByRole('button', { name: 'Retry playback' }).click();
    await page.waitForFunction(() => window.messages.at(-1).state === 'playing');
    const replacement = await page.evaluate(() => window.messages.at(-1));
    assert.equal(replacement.track.uri, tracks[1].record.uri);
    assert.notEqual(replacement.instance, first.instance);
    assert.deepEqual(errors, []);
    await context.close();

    // anyone with the link can play an unlisted track where it's embedded; a closed one says no and never asks for its audio
    const space = `at://${tracks[1].artist.did}/space/fm.plyr.audio/closed`;
    for (const [access, plays] of [[{ visibility: 'unlisted' }, true], [{ visibility: 'unlisted', space_uri: space }, false], [{ visibility: 'public', gate: { type: 'any' } }, false], [{ visibility: 'private', space_uri: space }, false]]) {
      const { context, page, errors } = await setup(browser, 400, 165);
      let asked = 0;
      await page.route(url => url.hostname === 'api.plyr.fm' && method(url) === 'getTrack', route => route.fulfill({ json: { ...tracks[1], access } }));
      page.on('request', request => { if (method(new URL(request.url())) === 'getPlayback') asked++; });
      await page.goto(`${origin}/embed/track/${tracks[1].id}?autoplay=1`);
      if (plays) await page.getByRole('button', { name: 'Pause', exact: true }).waitFor();
      else {
        await page.getByTestId('track-embed').getByRole('link', { name: tracks[1].metadata.title }).waitFor();
        assert.equal(await page.getByRole('button').count(), 0, `nothing to press on a track that can't play here: ${JSON.stringify(access)}`);
        await page.waitForTimeout(500);
        assert.equal(asked, 0, `a closed track's audio is never asked for: ${JSON.stringify(access)}`);
      }
      assert.deepEqual(errors, []);
      await context.close();
    }

    // a collection plays, pauses, seeks and moves on without leaving the page that embeds it
    for (const kind of ['album', 'playlist']) for (const [width, height, phone] of [[363, 373, true], [400, 380, false], [700, 380, false], [400, 165, false], [280, 380, false]]) {
      const { context, page, errors } = await setup(browser, 1280, 800, { phone });
      await page.goto(parent);
      await page.evaluate(({ src, width, height }) => {
        const iframe = document.querySelector('iframe');
        iframe.style.cssText = `border:0;width:${width}px;height:${height}px`;
        iframe.src = src;
      }, { src: `${origin}/embed/${kind}/fixture`, width, height });
      const embed = page.frameLocator('iframe');
      const bar = embed.getByTestId('embed-bar');
      const name = `Fixture ${kind}`;
      const press = locator => phone ? locator.tap() : locator.click();
      const at = `${kind} ${width}x${height}`;
      const shot = state => page.locator('iframe').screenshot({ path: path.join(output, `${kind}-${width}x${height}-${state}.png`) });
      const play = bar.getByRole('button', { name: `Play ${name}`, exact: true });
      await play.waitFor();
      await shot('idle');
      const box = await play.boundingBox(), frame = await page.locator('iframe').boundingBox();
      assert.ok(box.y >= frame.y && box.y + box.height <= frame.y + height && box.x + box.width <= frame.x + width, `play button on screen without scrolling: ${at}`);
      const child = page.frames().find(item => item.url().includes(`/embed/${kind}/`));
      assert.deepEqual(await child.evaluate(() => [document.documentElement.scrollHeight > innerHeight, document.documentElement.scrollWidth > innerWidth]), [false, false], `the frame itself never scrolls: ${at}`);
      await press(play);
      await bar.getByText(/^0:0[1-9] \//).waitFor();
      await shot('playing');
      await press(bar.getByRole('button', { name: 'Next track' }));
      await bar.getByRole('link', { name: tracks[0].metadata.title }).waitFor();
      await press(bar.getByRole('button', { name: `Pause ${name}`, exact: true }));
      await play.waitFor();
      await bar.getByRole('slider', { name: 'Playback position' }).fill('60');
      await bar.getByText(/^1:00 \//).waitFor();
      if (height > 200) {
        const row = title => embed.getByRole('button', { name: title, exact: true });
        await press(row(`Play ${tracks[1].metadata.title}`));
        await row(`Pause ${tracks[1].metadata.title}`).waitFor();
        await bar.getByRole('link', { name: tracks[1].metadata.title }).waitFor();
        assert.ok(await bar.getByRole('button', { name: 'Next track' }).isDisabled(), `nothing after the last track: ${at}`);
        assert.equal(await embed.getByRole('heading', { name }).getByRole('link').getAttribute('href'), `/${kind}/fixture`);
      }
      assert.equal(page.url(), `${parent}/`, `stayed on the page: ${at}`);
      assert.deepEqual(errors, []);
      await context.close();
    }

    // a track's player stays whole and on screen at every size people embed it, from a strip to a tall panel
    for (const [width, height] of [[360, 165], [624, 165], [400, 152], [400, 140], [360, 88], [280, 165], [624, 351], [360, 352], [400, 432]]) {
      const { context, page, errors } = await setup(browser, width, height);
      await page.goto(`${origin}/embed/track/${tracks[0].id}`);
      const embed = page.getByTestId('track-embed');
      for (const control of [embed.getByRole('button', { name: 'Play', exact: true }), embed.getByRole('slider', { name: 'Playback position' }), embed.getByRole('link', { name: tracks[0].metadata.title }), embed.getByRole('link', { name: 'replyomatic' })]) {
        await control.waitFor();
        const box = await control.boundingBox();
        assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height, `${width}x${height} shows ${control}`);
      }
      const seek = await embed.getByRole('slider').boundingBox(), by = await embed.getByRole('link', { name: 'replyomatic' }).boundingBox();
      assert.ok(seek.width >= 100, `${width}x${height} leaves room to seek: ${seek.width}`);
      if (seek.y > by.y) assert.ok(by.y + by.height <= seek.y + 1, `${width}x${height} keeps the artist clear of the seek bar`);
      assert.deepEqual(await page.evaluate(() => [document.documentElement.scrollHeight > innerHeight, document.documentElement.scrollWidth > innerWidth]), [false, false], `${width}x${height} never scrolls`);
      await page.screenshot({ path: path.join(output, `track-${width}x${height}.png`) });
      assert.deepEqual(errors, []);
      await context.close();
    }

    for (const width of [390, 1280]) for (const scheme of preview.schemes) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin + '/experiments/embed');
      const audioFrame = page.frameLocator('iframe');
      await audioFrame.locator('audio').waitFor();
      await audioFrame.locator('audio').evaluate(audio => audio.play());
      await page.getByRole('status').filter({ hasText: 'playing' }).waitFor();
      await audioFrame.getByRole('button', { name: 'enable live comparison' }).click();

      await page.waitForFunction(() => Number(document.querySelectorAll('output')[1].textContent) > 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await preview(page, { path: path.join(output, `experiment-${width}-${scheme}.png`), fullPage: true });
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log('cross-origin handshake, bounded updates, pause, seek, rate, teardown, unchanged playback, albums and playlists, and two consumers passed');
  } finally { await browser.close(); host.close(); close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
