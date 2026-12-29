// The "in the atmosphere" button: a row per app with its icon there before the press; one mention opens its own page,
// more open a list that loads as it scrolls. A blog post is listed under the app it was written in.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { method } = require('./xrpc-fixture.cjs');
const { setup, serve, close } = require('./fixture-catalog.cjs');

const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-svelte-mentions';

async function verify(browser, origin, width) {
  const { page, errors } = await setup(browser, width, 900, { phone: width < 500 });
  const asked = [];
  // 60 posts, the 3rd gone from bluesky
  const uri = index => `at://did:plc:fan${index}/app.bsky.feed.post/3mdvhgetwx${'234567abcdefghijklmnopqrstuvwxyz'[index % 32]}2${index < 32 ? 'u' : 'v'}`;
  await page.route(url => url.hostname === 'api.plyr.fm' && method(url) === 'getTrackMentionRecords', async route => {
    const query = new URL(route.request().url()).searchParams, from = Number(query.get('cursor') || 0);
    asked.push(`${query.get('group')} ${from}`);
    if (query.get('app') === 'blog.pckt') return route.fulfill({ json: { total: 1, data: [{ uri: 'at://did:plc:fan2/site.standard.document/3mbuatofkdk2i', count: 1, title: 'songs for a long winter', url: 'https://fan2.pckt.blog/songs-for-a-long-winter' }] } });
    await new Promise(done => setTimeout(done, 300));
    const all = query.get('group') === 'account' ? [{ uri: 'at://did:plc:fan1/fm.teal.alpha.feed.play/3mszjkvunu622', count: 112 }] : Array.from({ length: 60 }, (_, index) => ({ uri: uri(index), count: 1 }));
    return route.fulfill({ json: { total: all.length, data: all.slice(from, from + 25), ...(from + 25 < all.length ? { cursor: String(from + 25) } : {}) } });
  });
  const author = did => ({ did, handle: `${did.slice(8)}.test`, displayName: `${did.slice(8)} with a name long enough to run past the edge of a phone` });
  await page.route('https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts*', route => route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: {
    posts: new URL(route.request().url()).searchParams.getAll('uris').filter(item => item !== uri(2)).map(item => ({ uri: item, author: author(item.split('/')[2]), record: { text: 'on repeat all week' } })) } }));
  await page.route('https://public.api.bsky.app/xrpc/app.bsky.actor.getProfiles*', route => route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: {
    profiles: new URL(route.request().url()).searchParams.getAll('actors').map(author) } }));
  await page.addInitScript(() => { const now = Date.now; Date.now = () => now() + (window.skew ?? 0); });
  try {
    await page.goto(origin);
    const track = await page.getByTestId('home-track-row').first().locator('a[href^="/track/"]').first().getAttribute('href');
    const icons = [];
    await page.route('https://media.plyr.fm/apps/**', route => {
      icons.push(new URL(route.request().url()).pathname);
      return route.request().url().endsWith('/pub.leaflet') ? route.fulfill({ status: 404 })
        : route.fulfill({ contentType: 'image/svg+xml', headers: { 'cache-control': 'max-age=600' }, body: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="teal"/></svg>' });
    });
    await page.locator(`a[href="${track}"]`).first().click();
    await page.waitForURL(origin + track);
    const button = page.getByRole('button', { name: '116 in the atmosphere' }), line = page.getByTestId('mention-apps');
    await button.waitFor();
    await page.waitForFunction(() => performance.getEntriesByType('resource').filter(entry => entry.name.includes('media.plyr.fm/apps/')).length === 4);
    assert.deepEqual(icons.toSorted(), ['/apps/app.bsky', '/apps/blog.pckt', '/apps/fm.teal', '/apps/pub.leaflet'], 'icons are here before the press');
    await button.click();
    await line.waitFor();
    assert.deepEqual(await line.locator('.app-icon').evaluateAll(all => all.map(icon => !!icon.querySelector('img')?.naturalWidth)), [true, true, false, true], 'an app without an icon keeps its letter');
    await page.screenshot({ path: path.join(output, `${width}-mention-apps.png`) });
    assert.equal(await line.getByRole('link', { name: /leaflet\.pub/ }).getAttribute('href'), 'https://leaflet.pub/p/did:plc:listener/3mbuatofkdk2i');
    const sheet = page.locator('dialog.sheet[open]'), before = (await sheet.boundingBox()).height;
    await line.getByRole('button', { name: /bsky\.app/ }).click();
    const list = page.getByTestId('mention-list'), rows = list.getByRole('link');
    assert.ok((await sheet.boundingBox()).height >= before - 1, 'the sheet keeps its height while a list loads');
    await rows.first().waitFor();
    assert.equal(await rows.first().getAttribute('href'), `https://bsky.app/profile/did:plc:fan0/post/${uri(0).split('/').pop()}`);
    assert.equal(await list.evaluate(node => node.scrollWidth <= node.clientWidth), true, 'a long name stays inside the sheet');
    await page.screenshot({ path: path.join(output, `${width}-track-mentions.png`) });
    assert.deepEqual(asked, ['record 0'], 'only the first page loads until someone scrolls');
    await rows.nth(23).scrollIntoViewIfNeeded();
    await rows.nth(48).scrollIntoViewIfNeeded();
    await rows.nth(58).waitFor();
    assert.equal(await rows.count(), 59, 'every post but the one bluesky no longer has');
    await page.keyboard.press('Escape');
    await button.click();
    await line.getByRole('button', { name: /teal\.fm/ }).click();
    await rows.getByText('112 plays').waitFor();
    assert.equal(await rows.first().getAttribute('href'), '/u/fan1.test');
    await page.keyboard.press('Escape');
    await button.click();
    await line.getByRole('button', { name: /pckt\.blog/ }).click();
    await rows.getByText('songs for a long winter').waitFor();
    assert.equal(await rows.first().getAttribute('href'), 'https://fan2.pckt.blog/songs-for-a-long-winter');
    await page.screenshot({ path: path.join(output, `${width}-blog-mentions.png`) });
    await page.keyboard.press('Escape');
    // back a minute later: the last count at once, then the new one
    let answer, asks = 0;
    const answered = new Promise(done => { answer = done; });
    await page.route(url => url.hostname === 'api.plyr.fm' && method(url) === 'getTrackMentions', async route => {
      asks++;
      await answered;
      return route.fulfill({ json: { mentions: [{ collection: 'fm.teal.alpha.feed.play', count: 112 }, { collection: 'app.bsky.feed.post', count: 5 }] } });
    });
    await page.goBack();
    await page.getByTestId('home-track-row').first().waitFor();
    await page.goForward();
    await button.waitFor();
    assert.equal(asks, 0, 'a count under a minute old is used as it is');
    await page.goBack();
    await page.getByTestId('home-track-row').first().waitFor();
    await page.evaluate(() => { window.skew = 61_000; });
    await page.goForward();
    await button.waitFor();
    await page.waitForTimeout(200);
    assert.equal(asks, 1, 'an older one is asked for again');
    assert.equal(await button.isVisible(), true, 'the last count stays while the new one loads');
    answer();
    await page.getByRole('button', { name: '117 in the atmosphere' }).waitFor();
    assert.deepEqual(errors, []);
    console.log(`mentions open their page or their list at ${width}px`);
  } finally { await page.context().close(); }
}
(async () => {
  await require('node:fs/promises').mkdir(output, { recursive: true });
  const origin = await serve();
  const browser = await chromium.launch();
  try { for (const width of [390, 1280]) await verify(browser, origin, width); }
  finally { await browser.close(); close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
