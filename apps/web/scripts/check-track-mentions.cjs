// The "in the atmosphere" button counts the rows of its list: one per person and app, with names, faces and icons there
// before the press. One post opens its page, several open in place, plays lead to the person.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { method } = require('./xrpc-fixture.cjs');
const { setup, serve, close } = require('./fixture-catalog.cjs');

const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-svelte-mentions';

async function verify(browser, origin, width) {
  const { page, errors } = await setup(browser, width, 900, { phone: width < 500 });
  const asked = [];
  const words = ['on repeat all week', 'a second one, about the same song', 'gone'];
  const post = (did, at) => `at://${did}/app.bsky.feed.post/3mdvhgetwx${'234'[at]}2u`;
  const plays = (person, count) => ({ did: `did:plc:fan${person}`, app: 'fm.teal', kinds: [{ collection: 'fm.teal.alpha.feed.play', count }], records: [{ uri: `at://did:plc:fan${person}/fm.teal.alpha.feed.play/3mszjkvunu622` }] });
  const posts = (did, count) => ({ did, app: 'app.bsky', kinds: [{ collection: 'app.bsky.feed.post', count }], records: Array.from({ length: count }, (_, at) => ({ uri: post(did, at) })) });
  const blog = (app, record) => ({ did: 'did:plc:fan2', app, kinds: [{ collection: 'site.standard.document', count: 1 }], records: [record] });
  // 60 rows; the 3rd post of the first is gone from bluesky, and the last row of page one comes again on page two
  const all = [plays(1, 112), posts('did:plc:fan1', 3), posts('did:plc:fan2', 1),
    blog('blog.pckt', { uri: 'at://did:plc:fan2/site.standard.document/3mbuatofkdk2i', title: 'songs for a long winter', url: 'https://fan2.pckt.blog/songs-for-a-long-winter' }),
    { did: 'did:plc:listener', app: 'pub.leaflet', kinds: [{ collection: 'pub.leaflet.document', count: 1 }], records: [{ uri: 'at://did:plc:listener/pub.leaflet.document/3mbuatofkdk2i' }] },
    ...Array.from({ length: 55 }, (_, index) => plays(index + 3, 1))];
  await page.route(url => url.hostname === 'api.plyr.fm' && method(url) === 'getTrackMentionAccounts', async route => {
    const from = Number(new URL(route.request().url()).searchParams.get('cursor') || 0);
    asked.push(from);
    if (from) await new Promise(done => setTimeout(done, 300));
    return route.fulfill({ json: { total: 60, data: all.slice(from && from - 1, from + 25), ...(from + 25 < all.length ? { cursor: String(from + 25) } : {}) } });
  });
  const cors = { 'access-control-allow-origin': '*' };
  const author = did => ({ did, handle: `${did.slice(8)}.test`, displayName: did === 'did:plc:fan1' ? 'fan1 with a name long enough to run past the edge of a phone' : did.slice(8) });
  await page.route('https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts*', route => route.fulfill({ headers: cors, json: {
    posts: new URL(route.request().url()).searchParams.getAll('uris').filter(uri => uri !== post('did:plc:fan1', 2)).map(uri => ({ uri, author: author(uri.split('/')[2]), record: { text: words['234'.indexOf(uri.at(-3))] } })) } }));
  await page.route('https://public.api.bsky.app/xrpc/app.bsky.actor.getProfiles*', route => route.fulfill({ headers: cors, json: {
    profiles: new URL(route.request().url()).searchParams.getAll('actors').map(author) } }));
  await page.addInitScript(() => { const now = Date.now; Date.now = () => now() + (window.skew ?? 0); });
  try {
    await page.goto(origin);
    const track = await page.getByTestId('home-track-row').first().locator('a[href^="/track/"]').first().getAttribute('href');
    const icons = new Set();
    await page.route('https://media.plyr.fm/apps/**', route => {
      icons.add(new URL(route.request().url()).pathname);
      return route.request().url().endsWith('/pub.leaflet') ? route.fulfill({ status: 404 })
        : route.fulfill({ contentType: 'image/svg+xml', headers: { 'cache-control': 'max-age=600' }, body: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="teal"/></svg>' });
    });
    await page.locator(`a[href="${track}"]`).first().click();
    await page.waitForURL(origin + track);
    const button = page.getByRole('button', { name: '60 in the atmosphere' }), list = page.getByTestId('mention-list');
    await button.waitFor();
    await page.waitForFunction(() => new Set(performance.getEntriesByType('resource').filter(entry => entry.name.includes('media.plyr.fm/apps/')).map(entry => entry.name)).size === 4);
    assert.deepEqual([...icons].toSorted(), ['/apps/app.bsky', '/apps/blog.pckt', '/apps/fm.teal', '/apps/pub.leaflet'], 'icons are here before the press');
    await button.click();
    // names and words are in the first frame of the list, not filled in later
    assert.equal(await list.evaluate(node => /fan1 with a name.*teal\.fm · 112 plays/s.test(node.innerText)), true);
    const row = text => list.locator(':scope > a, :scope > button').filter({ hasText: text });
    await page.waitForFunction(() => document.querySelectorAll('[data-testid=mention-list] .app-icon img').length === 24);
    assert.deepEqual(await list.locator('.app-icon').evaluateAll(all => all.slice(0, 5).map(icon => !!icon.querySelector('img')?.naturalWidth)), [true, true, true, true, false], 'an app without an icon keeps its letter');
    assert.equal(await list.evaluate(node => node.scrollWidth <= node.clientWidth), true, 'a long name stays inside the sheet');
    await page.screenshot({ path: path.join(output, `${width}-track-mentions.png`) });
    assert.equal(await row('112 plays').getAttribute('href'), '/u/fan1.test', 'plays lead to the person');
    assert.equal(await row('1 post').getAttribute('href'), `https://bsky.app/profile/did:plc:fan2/post/${post('', 0).split('/').pop()}`, 'one post opens');
    assert.equal(await row('songs for a long winter').getAttribute('href'), 'https://fan2.pckt.blog/songs-for-a-long-winter');
    assert.equal(await row('leaflet.pub').getAttribute('href'), 'https://leaflet.pub/p/did:plc:listener/3mbuatofkdk2i');
    // several posts open in place, without the one bluesky no longer has
    await row('2 posts').click();
    const each = list.locator('.each a');
    assert.deepEqual(await each.locator('.text').allInnerTexts(), words.slice(0, 2));
    assert.equal(await row('2 posts').getAttribute('aria-expanded'), 'true');
    await page.screenshot({ path: path.join(output, `${width}-track-mentions-open.png`) });
    await row('2 posts').click();
    await each.first().waitFor({ state: 'detached' });
    assert.deepEqual(asked, [0], 'only the first page loads until someone scrolls');
    const people = list.locator(':scope > a, :scope > button');
    await people.nth(24).scrollIntoViewIfNeeded();
    await people.nth(48).scrollIntoViewIfNeeded();
    await people.nth(59).waitFor();
    assert.equal(await people.count(), 60, 'every row once');
    await page.keyboard.press('Escape');
    // back a minute later: the last count at once, then the new one
    let answer, asks = 0;
    const answered = new Promise(done => { answer = done; });
    await page.route(url => url.hostname === 'api.plyr.fm' && method(url) === 'getTrackMentionAccounts', async route => {
      asks++;
      await answered;
      return route.fulfill({ json: { total: 2, data: all.slice(0, 2) } });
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
    await page.getByRole('button', { name: '2 in the atmosphere' }).waitFor();
    assert.deepEqual(errors, []);
    console.log(`mentions are a row per person and app at ${width}px`);
  } finally { await page.context().close(); }
}
(async () => {
  await require('node:fs/promises').mkdir(output, { recursive: true });
  const origin = await serve();
  const browser = await chromium.launch();
  try { for (const width of [390, 1280]) await verify(browser, origin, width); }
  finally { await browser.close(); close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
