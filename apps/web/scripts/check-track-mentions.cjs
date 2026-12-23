// The line under a track's stats: one mention opens its own page, more open a list that loads as it scrolls.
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
  await page.route(url => url.hostname === 'api.plyr.fm' && method(url) === 'getTrackMentionRecords', route => {
    const query = new URL(route.request().url()).searchParams, from = Number(query.get('cursor') || 0);
    asked.push(`${query.get('group')} ${from}`);
    const all = query.get('group') === 'account' ? [{ uri: 'at://did:plc:fan1/fm.teal.alpha.feed.play/3mszjkvunu622', count: 112 }] : Array.from({ length: 60 }, (_, index) => ({ uri: uri(index), count: 1 }));
    return route.fulfill({ json: { total: all.length, data: all.slice(from, from + 25), ...(from + 25 < all.length ? { cursor: String(from + 25) } : {}) } });
  });
  const author = did => ({ did, handle: `${did.slice(8)}.test`, displayName: `${did.slice(8)} with a name long enough to run past the edge of a phone` });
  await page.route('https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts*', route => route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: {
    posts: new URL(route.request().url()).searchParams.getAll('uris').filter(item => item !== uri(2)).map(item => ({ uri: item, author: author(item.split('/')[2]), record: { text: 'on repeat all week' } })) } }));
  await page.route('https://public.api.bsky.app/xrpc/app.bsky.actor.getProfiles*', route => route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: {
    profiles: new URL(route.request().url()).searchParams.getAll('actors').map(author) } }));
  try {
    await page.goto(origin);
    const track = await page.getByTestId('home-track-row').first().locator('a[href^="/track/"]').first().getAttribute('href');
    await page.goto(origin + track);
    const line = page.locator('.mentions');
    await line.waitFor();
    assert.equal(await line.getByRole('link', { name: '1 document on leaflet.pub' }).getAttribute('href'), 'https://leaflet.pub/p/did:plc:listener/3mbuatofkdk2i');
    await line.getByRole('button', { name: '2 posts on bsky.app' }).click();
    const list = page.getByTestId('mention-list'), rows = list.getByRole('link');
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
    await line.getByRole('button', { name: '112 plays on teal.fm' }).click();
    await rows.getByText('112 plays').waitFor();
    assert.equal(await rows.first().getAttribute('href'), '/u/fan1.test');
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
