// The first screen (src/lib/first-screen.ts): home arrives with its tracks drawn, before any of the app's scripts, and
// the app takes its place without a visible change. Runs the built edge worker itself, on fixture answers.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');
const { setup, tracks } = require('./fixture-catalog.cjs');
const { method } = require('./xrpc-fixture.cjs');
const dist = path.resolve(__dirname, '../build');

const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.ttf': 'font/ttf', '.png': 'image/png' };
const asset = request => {
  let file = path.join(dist, new URL(request.url ?? request).pathname);
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html');
  return new Response(fs.readFileSync(file), { headers: { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' } });
};
let down = false;
const network = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input.url ?? input);
  if (url.hostname !== 'api.plyr.fm') return network(input, init);
  if (down) return new Response('{}', { status: 503 });
  const call = method(url);
  if (call === 'listTracks') return Response.json({ object: 'list', data: tracks, has_more: false });
  if (call === 'getTrackChart') return Response.json({ period: 'month', data: tracks.map((track, index) => ({ rank: index + 1, track, plays: 1, likes: 3 })) });
  return Response.json({ object: 'list', data: [], has_more: false });
};

async function serve() {
  const { default: worker } = await import(path.join(dist, '_worker.js'));
  const server = http.createServer(async (request, response) => {
    const url = `http://${request.headers.host}${request.url}`;
    // Request drops sec-fetch headers, as a browser's fetch would, so the worker gets a plain look-alike
    const seen = { url, method: request.method, headers: new Headers(Object.entries(request.headers).filter(([name]) => !name.startsWith(':'))) };
    // a headless browser says so, and the worker sends those the link-preview page
    seen.headers.set('user-agent', (request.headers['user-agent'] ?? '').replace('Headless', ''));
    const answer = request.headers['sec-fetch-dest'] === 'document' || request.url === '/'
      ? await worker.fetch(seen, { ASSETS: { fetch: async asked => asset(asked) } }, { waitUntil() {} })
      : asset({ url });
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    response.end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

(async () => {
  const { server, origin } = await serve();
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  // the share of pixels that changed; a tilted cover's edge can land a shade apart between two paints
  const compare = await browser.newPage();
  const differing = (before, after) => compare.evaluate(async shots => {
    const [a, b] = await Promise.all(shots.map(async shot => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot}`)).blob());
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    }));
    let count = 0;
    for (let at = 0; at < a.length; at += 4) if (a[at] !== b[at] || a[at + 1] !== b[at + 1] || a[at + 2] !== b[at + 2]) count++;
    return count / (a.length / 4);
  }, [before.toString('base64'), after.toString('base64')]);
  const open = async (width = 390, options = { phone: true }) => {
    const { page, context, errors } = await setup(browser, width, 844, options);
    let release;
    const held = new Promise(done => { release = done; });
    // the app's scripts wait until the check lets them go
    await page.route('**/_app/**/*.js', async route => { await held; await route.continue(); });
    const asked = [];
    page.on('request', request => { if (request.url().startsWith('https://api.plyr.fm/xrpc/')) asked.push(method(new URL(request.url()))); });
    const painted = () => page.evaluate(() => 'painted' in document.documentElement.dataset);
    const taken = () => page.waitForFunction(() => document.querySelector('#app #main') && !('painted' in document.documentElement.dataset));
    return { page, context: context ?? page.context(), errors, release, asked, painted, taken };
  };
  try {
    for (const [width, options] of [[390, { phone: true }], [390, { phone: true, scheme: 'light' }], [1440, {}]]) {
      const { page, errors, release, asked, painted, taken, context } = await open(width, options);
      await page.goto(origin + '/', { waitUntil: 'commit' });
      const rows = page.locator('#first-screen').getByTestId('home-track-row');
      await rows.first().waitFor();
      assert.equal(await rows.count(), tracks.length, 'every track is drawn without a script');
      assert.equal(await rows.first().locator('.title').getAttribute('href'), `/track/${tracks[0].id}`, 'and links to its page');
      await page.waitForFunction(() => [...document.querySelectorAll('#first-screen img')].filter(image => {
        const box = image.getBoundingClientRect();
        return box.width && box.top < innerHeight && box.left < innerWidth;
      }).every(image => image.complete && image.naturalWidth));
      await page.evaluate(() => scrollTo(0, 200));
      const clip = { x: 0, y: 0, width: Math.min(width, 1000), height: 700 };
      const before = await page.screenshot({ clip, animations: 'disabled' });
      release();
      await taken();
      assert.equal(await page.evaluate(() => scrollY), 200, 'the page stays where you scrolled it');
      const after = await page.screenshot({ clip, animations: 'disabled' });
      const changed = await differing(before, after);
      if (changed > 0.0005) { fs.writeFileSync('/tmp/first-screen-before.png', before); fs.writeFileSync('/tmp/first-screen-after.png', after); }
      assert.ok(changed <= 0.0005, `the switch to the app shows at ${width}: ${(changed * 100).toFixed(2)}% of it changed (/tmp/first-screen-before.png, -after.png)`);
      assert.equal(await page.locator('#main').count(), 1);
      assert.equal(await page.locator('#first-screen, #first-styles').count(), 0);
      for (const call of ['listTracks', 'getTags']) assert.ok(!asked.includes(call), `the app asked for ${call} again`);
      assert.equal(await painted(), false);
      assert.deepEqual(errors, []);
      await context.close();
    }

    {
      const { page, release, taken, errors, context } = await open();
      await page.goto(origin + '/', { waitUntil: 'commit' });
      const title = tracks[1].metadata.title;
      await page.locator('#first-screen').getByTestId('home-track-row').nth(1).getByTestId('track-play-control').click();
      release();
      await taken();
      await page.getByTestId('home-track-row').getByRole('button', { name: `Pause ${title}` }).waitFor();
      assert.deepEqual(errors, []);
      await context.close();
    }

    for (const [name, stored] of [
      ['signed in', { '@@atproto/oauth-client-browser(sub)': 'did:plc:someone' }],
      ['with a setting the first screen has not heard of', { 'plyr-next:prefs:active': JSON.stringify({ rowSize: 'huge' }) }],
      ['with other hidden tags', { 'plyr-next:prefs:active': JSON.stringify({ hiddenTags: ['noise'] }) }],
      ['with a worn icon pack', { 'plyr-next:icon-pack': '{}' }],
      ['with the sidebar collapsed', { 'plyr-next:nav': 'collapsed' }],
      ['with an icon pack', { 'plyr-next:prefs:active': JSON.stringify({ iconPack: 'at://did:plc:x/pack/1' }) }]
    ]) {
      const { page, release, painted, context } = await open();
      await page.addInitScript(values => { for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value); }, stored);
      await page.goto(origin + '/', { waitUntil: 'commit' });
      await page.locator('#first-answers').waitFor({ state: 'attached' });
      assert.equal(await painted(), false, `${name}, the page is the app's to draw`);
      assert.equal(await page.locator('#boot').isVisible(), true, `${name}, the loading mark shows as before`);
      assert.equal(await page.locator('#first-screen, #first-styles').count(), 0, `${name}, nothing painted is left`);
      release();
      await page.locator('#app #main').waitFor();
      await context.close();
    }

    const read = async (pathname, headers) => (await new Promise(done => http.get(origin + pathname, { headers }, response => {
      let text = ''; response.on('data', part => { text += part; }); response.on('end', () => done(text));
    })));
    const browserHeaders = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'user-agent': 'Mozilla/5.0 Safari' };
    assert.ok((await read('/', browserHeaders)).includes('id="first-screen"'));
    const unfurled = await read('/', { 'user-agent': 'Discordbot/2.0' });
    assert.ok(!unfurled.includes('id="first-screen"') && unfurled.includes('og:title'), 'link previews get their tags and nothing else');
    assert.ok(!(await read('/?tag=ambient', browserHeaders)).includes('id="first-screen"'), 'a picked tag is drawn by the app');
    down = true;
    const plain = await read('/', browserHeaders);
    assert.ok(!plain.includes('home-track-row') && plain.includes('kit.start'), 'with the api down the page is the app as before');
    console.log('first screen: drawn before scripts, taken over without a change, only where the app would draw the same');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
