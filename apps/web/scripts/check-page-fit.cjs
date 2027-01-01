// Pages fit the room they have: nothing runs past the side of the screen on a small phone, a phone at the largest
// text or a narrow window, and with the queue open beside the page the track titles still have room to be read.
// The track page's buttons keep their places for everyone who can look at it: play in the middle, like and queue
// beside it, and buying it (or having bought it) on a line of its own.
const assert = require('node:assert/strict');
const path = require('node:path');
const preview = require('./preview.cjs');
const { chromium } = require('playwright');
const { artistDid, setup, serve, sideBySide, close, tracks } = require('./fixture-catalog.cjs');
const { method } = require('./xrpc-fixture.cjs');

const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-svelte-page-fit';
const pages = [
  ['home', '/', '.latest .track'], ['artist', '/u/sketches.test', '.panel:not([hidden]) .track'], ['album', '/album/fixture', '.members .track'],
  ['playlist', '/playlist/fixture', '.members .track'], ['track', `/track/${tracks[0].id}`, '.stage'], ['stats', '/stats', '.day-rows li'], ['settings', '/settings', '.settings'], ['get the app', '/app', '.get li']
];

/** The boxes inside the page that run past its right side, leaving out what scrolls or is clipped on purpose. */
function past() {
  const right = Math.min(document.documentElement.clientWidth, document.querySelector('#main').getBoundingClientRect().right);
  const held = node => {
    for (let up = node; up && up.id !== 'main'; up = up.parentElement) {
      const style = getComputedStyle(up);
      if (style.position === 'fixed' || (up !== node && style.overflowX !== 'visible')) return true;
    }
    return false;
  };
  return [...document.querySelectorAll('#main *')].filter(node => { const box = node.getBoundingClientRect(); return box.width && box.right > right + 1.5 && !held(node); })
    .slice(0, 3).map(node => `${node.tagName.toLowerCase()}.${node.className} +${Math.round(node.getBoundingClientRect().right - right)}px`);
}

// Keep each fixture, text scale, font and input mode independent. Within one
// responsive layout the browser can reflow the same content at both widths.
async function atWidths(page, widths, check) {
  const initial = page.viewportSize();
  for (const width of widths) {
    if (width !== initial.width) await page.setViewportSize({ ...initial, width });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await check(width);
  }
  if (widths.length > 1) await page.setViewportSize(initial);
}

async function verify(browser, origin, { widths, scale = 1, queue = false }) {
  const { context, page, errors } = await setup(browser, widths[0], 900, { phone: widths[0] < 500, scale });
  try {
    for (const [name, url, ready] of pages) {
      await page.goto(origin + url);
      await page.locator(ready).first().waitFor();
      if (queue) {
        await page.keyboard.press('q');
        await page.waitForFunction(() => document.querySelector('#main').getBoundingClientRect().right < innerWidth - 300);
      }
      await atWidths(page, widths, async width => {
        const at = `${width}px${scale > 1 ? `, text ×${scale}` : ''}${queue ? ', queue open' : ''}`;
        await preview(page, { path: path.join(output, `${width}-${scale}${queue ? '-queue' : ''}-${name}.png`) });
        assert.deepEqual(await page.evaluate(past), [], `${name} at ${at}: everything stays inside the page`);
        const titles = await page.locator('.one-line-rows .track .name').evaluateAll(nodes => nodes.map(node => node.clientWidth).filter(Boolean));
        if (titles.length) assert.ok(Math.min(...titles) >= (width < 350 ? 64 : 120), `${name} at ${at}: titles have room (${Math.min(...titles)}px)`);
        const days = await page.locator('.day-rows p').evaluateAll(nodes => nodes.map(node => node.clientWidth));
        if (days.length) assert.ok(Math.min(...days) >= 130, `${name} at ${at}: who did what has room (${Math.min(...days)}px)`);
      });
    }
    assert.deepEqual(errors, []);
    console.log(`pages fit at ${widths.join(' and ')}px`);
  } finally { await context.close(); }
}

const listener = 'did:plc:listener';
const good = { format: 'diamonds.whereditgo.bazaar.purchase.receipt', issuer: 'did:web:bazaar.whereditgo.diamonds', good: `at://${artistDid}/diamonds.whereditgo.bazaar.catalog.item/1` };
const space = `at://${artistDid}/space/fm.plyr.next.audio/some`;
/** who's looking, and what the track is to them; `line` is what sits under the buttons */
const lookers = [
  { name: 'free, signed out' },
  { name: 'free', viewer: listener, likes: 0 },
  { name: 'for sale, signed out', sold: true, line: '.buy' },
  { name: 'for sale', viewer: listener, sold: true, likes: 1234, line: '.buy' },
  { name: 'bought', viewer: listener, sold: true, bought: true, likes: 3, line: '.owned' },
  { name: 'bought and closed', viewer: listener, sold: true, bought: true, closed: true, likes: 1234, line: '.owned' },
  { name: 'closed', viewer: listener, closed: true, line: '.ways' },
  { name: 'closed, signed out', closed: true, line: '.ways' },
  { name: 'your own', viewer: artistDid, sold: true, closed: true }
];

/** Signs in to the built app: its auth store, found among the modules the page loaded, takes a session with no records. */
const signIn = (page, did) => page.evaluate(async did => {
  const loaded = performance.getEntriesByType('resource').map(entry => entry.name).filter(name => name.startsWith(location.origin) && name.endsWith('.js'));
  const auth = (await Promise.all(loaded.map(url => import(url)))).flatMap(module => Object.values(module)).find(value => value?.setAuth && value.getAuth);
  while (!auth.getAuth().ready) await new Promise(resolve => setTimeout(resolve, 20));
  auth.setAuth(did, { handle: async () => new Response('{"records":[]}', { headers: { 'content-type': 'application/json' } }) }, 'atproto');
}, did);

async function verifyLookers(browser, origin, { widths, scale = 1, font }) {
  const { context, page, errors } = await setup(browser, widths[0], 844, { phone: widths[0] < 500, scale, font });
  let looker;
  await page.route('https://api.plyr.fm/**', route => {
    const call = method(new URL(route.request().url()));
    const track = { ...tracks[1], access: { visibility: 'public', ...(looker.closed && { space_uri: space }) }, metrics: { play_count: 57, like_count: looker.likes ?? 3 } };
    if (call === 'getTrack') return route.fulfill({ json: track });
    if (call === 'getArtist') return route.fulfill({ json: { object: 'artist', did: artistDid, handle: 'sketches.test', display_name: 'replyomatic', bio: null, avatar_url: null, support_url: null,
      offers: looker.sold ? [{ subject: track.record.uri, url: 'https://sketches.bandcamp.com/track/one', amount: 1250, currency: 'USD' }] : [] } });
    if (call === 'getTrackBuyers') return route.fulfill({ json: { data: looker.bought ? [{ did: listener, profile: null }] : [], goods: looker.sold ? [good] : [] } });
    return route.fallback();
  });
  try {
    for (looker of lookers) {
      await page.goto(`${origin}/track/${tracks[1].id}`);
      await page.locator('.stage .play').waitFor();
      if (looker.viewer) await signIn(page, looker.viewer);
      if (looker.line) await page.locator(`.stage ${looker.line}`).waitFor();
      await page.locator('.stage .chips').waitFor();
      await atWidths(page, widths, async width => {
        const at = `${looker.name} at ${width}px${scale > 1 ? `, text ×${scale}` : ''}${font ? `, ${font}` : ''}`;
        await preview(page, { path: path.join(output, `${width}-${scale}-track${font ? `-${font}` : ''}-${looker.name.replace(/\W+/g, '-')}.png`) });
        const [stage, play, like, queue, chips, line] = await page.evaluate(selectors => selectors.map(selector => {
          const { left, right, top, bottom } = document.querySelector(selector).getBoundingClientRect();
          return { left, right, top, bottom, x: (left + right) / 2, y: (top + bottom) / 2 };
        }), ['.stage', ...['.play', '.like-control', '[aria-label="Add to queue"]', '.chips', looker.line].filter(Boolean).map(selector => `.stage ${selector}`)]);
        assert.ok(Math.abs(play.x - stage.x) < 1, `${at}: play is centred (${play.x})`);
        for (const [name, button] of Object.entries({ like, queue })) assert.ok(Math.abs(button.y - play.y) < 1, `${at}: ${name} is on play's line`);
        assert.ok(like.left >= 0 && queue.right <= width, `${at}: like and queue stay on the screen (${like.left})`);
        assert.ok(like.right <= play.left && play.right <= queue.left, `${at}: the buttons don't touch`);
        if (looker.line) assert.ok(line.top >= play.bottom && Math.abs(line.x - play.x) < 1, `${at}: ${looker.line} sits centred under the buttons`);
        assert.equal(await page.locator('.stage :is(.buy, .owned, .ways)').count(), looker.line ? 1 : 0, `${at}: said once, or not at all`);
        assert.ok(chips.top >= play.bottom, `${at}: the chips are under the buttons`);
        assert.deepEqual(await page.evaluate(past), [], `${at}: everything stays inside the page`);
      });
    }
    assert.deepEqual(errors, []);
    console.log(`the track page's buttons keep their places at ${widths.join(' and ')}px${scale > 1 ? `, text ×${scale}` : ''}${font ? `, ${font}` : ''}, for ${lookers.length} lookers`);
  } finally { await context.close(); }
}

(async () => {
  await require('node:fs/promises').mkdir(output, { recursive: true });
  const origin = await serve();
  const browser = await chromium.launch();
  try {
    await sideBySide([{ widths: [320] }, { widths: [320, 390], scale: 1.3 }, { widths: [390], scale: 1.15 }].map(size => () => verify(browser, origin, size)));
    await sideBySide([{ widths: [800] }, { widths: [1280, 1366], queue: true }, { widths: [1440], queue: true, scale: 1.3 }].map(size => () => verify(browser, origin, size)));
    // mono has wider numbers than any font a runner falls back to
    await sideBySide([{ widths: [320, 390] }, { widths: [320], scale: 1.3 }, { widths: [320], scale: 1.3, font: 'mono' }, { widths: [1280] }].map(size => () => verifyLookers(browser, origin, size)));
  } finally { await browser.close(); close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
