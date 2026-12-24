// An album whose tracks open with a store receipt says so before anyone presses play: on its page, in the toast a
// signed-out press gets, and in its embed, each with the way to the store.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { artistDid, collectionTracks, tracks, setup, serve, close } = require('./fixture-catalog.cjs');
const { method } = require('./xrpc-fixture.cjs');

const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-sold-album';
const space = `at://${artistDid}/space/fm.plyr.next.audio/sold1`;
const pds = 'https://pds-fixture.invalid';
const sold = collectionTracks.map(track => ({ ...track, access: { visibility: 'public', space_uri: space } }));
const album = {
  object: 'album', id: 'sold', record: { uri: `at://${artistDid}/fm.plyr.list/sold` }, metadata: { name: 'Sold album', created_at: '2026-11-01T00:00:00Z' },
  owner: { did: artistDid, profile: tracks[0].artist.profile }, members: sold.map((track, position) => ({ position, track, subject: track.record, availability: 'available' })),
  metrics: { member_count: sold.length, available_count: sold.length, total_plays: 0 }, media: { artwork: collectionTracks[0].media.artwork }
};
const policy = { uri: `at://${artistDid}/fm.plyr.policy/p1`, cid: 'bafypolicy', value: { $type: 'fm.plyr.policy', spaces: [space],
  rule: { $type: 'fm.plyr.unspecced.receipt', format: 'diamonds.whereditgo.bazaar.purchase.receipt', issuer: 'did:web:bazaar.whereditgo.diamonds', good: `at://${artistDid}/diamonds.whereditgo.bazaar.catalog.item/1` }, createdAt: '2026-11-01T00:00:00Z' } };

(async () => {
  await require('node:fs/promises').mkdir(output, { recursive: true });
  const origin = await serve();
  const browser = await chromium.launch();
  try {
    for (const width of [390, 1280]) {
      const { context, page, errors } = await setup(browser, width, 860, { phone: width < 500 });
      await page.route('https://plc.directory/**', route => route.fulfill({ json: { id: artistDid, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: pds }] } }));
      await page.route(`${pds}/**`, route => route.fulfill({ json: { records: [policy] }, headers: { 'access-control-allow-origin': '*' } }));
      await page.route('https://api.plyr.fm/**', async route => {
        const call = method(new URL(route.request().url()));
        if (call === 'getAlbum') return route.fulfill({ json: album });
        if (call === 'getPlayback') return route.fulfill({ json: { object: 'playback', track_id: sold[0].id, record: sold[0].record, availability: { status: 'gated', space: { record: `${space}/${artistDid}/fm.plyr.track/${sold[0].record.rkey}` } } } });
        return route.fallback();
      });
      try {
        await page.goto(`${origin}/album/sold`);
        const ways = page.getByRole('region', { name: 'how to listen' });
        const buy = ways.getByRole('link', { name: /^buy/ });
        await buy.waitFor();
        const store = await buy.getAttribute('href');
        await page.screenshot({ path: path.join(output, `${width}-album.png`) });
        await page.locator('.actions').getByRole('button', { name: /^Play / }).click();
        const toast = page.getByTestId('toast').filter({ hasText: 'sells this one' });
        await toast.getByRole('button', { name: /buy it/ }).waitFor();
        await page.goto(`${origin}/embed/album/sold`);
        const closed = page.getByTestId('embed-closed');
        const link = closed.getByRole('link', { name: 'buy it' });
        await link.waitFor();
        assert.equal(await link.getAttribute('href'), store, 'the embed leads to the same store page');
        assert.equal(await page.getByText('playback unavailable').count(), 0, 'no row says only that it is unavailable');
        assert.equal(await page.locator('.row img').count(), sold.length, 'the covers show');
        await page.screenshot({ path: path.join(output, `${width}-embed.png`) });
        assert.deepEqual(errors, []);
        console.log(`${width}px: a sold album says so on its page, in the toast and in its embed`);
      } finally { await context.close(); }
    }
  } finally { await browser.close(); close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
