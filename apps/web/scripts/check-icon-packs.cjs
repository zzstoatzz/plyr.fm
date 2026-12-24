// Icon packs, signed out: today's icons until someone picks a pack, then the pack everywhere from the first
// frame, as drawn or in the accent color. Changing an icon shows at once and makes the pack yours, and it's
// still there after leaving to sign in.
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { chromium } = require('playwright');
const { setup, serve, close } = require('./fixture-catalog.cjs');

const plyr = 'did:plc:vs3hnzq2daqbszxlysywzy54', drawer = 'did:plc:icondrawer';
const packs = 'tech.waow.doodl.iconpack', drawings = 'tech.waow.doodl.drawing';
const slots = ['home', 'search', 'library', 'upload', 'radio', 'atlas', 'stats', 'settings', 'play', 'pause', 'previous', 'next', 'shuffle', 'repeat', 'queue', 'volume', 'muted', 'devices', 'like', 'liked', 'comment', 'share', 'download', 'add_to_queue', 'add_to_playlist', 'more', 'add', 'close', 'done', 'edit', 'refresh'];
const image = slot => `bafkrei${slot.replaceAll('_', '')}`;
const ref = (did, slot) => ({ uri: `at://${did}/${drawings}/3n5c${slot.replaceAll('_', '')}`, cid: `bafyrei${slot.replaceAll('_', '')}` });
const pack = (did, rkey, name, wanted) => ({ uri: `at://${did}/${packs}/${rkey}`, cid: 'bafyreipack', value: {
  $type: packs, name, app: `at://${plyr}/tech.waow.doodl.app/plyr.fm`, createdAt: '2026-12-23T07:00:00Z',
  icons: wanted.map(slot => ({ slot, drawing: ref(plyr, slot), image: image(slot) }))
} });
const ours = pack(plyr, '3n5cyluqj562p', 'painted', slots);
// play without pause: neither is worn
const few = pack(drawer, '3n5cyluqj562q', 'a few', ['home', 'play', 'atlas']);

/** a mint blob with a dark outline, off to one side of the paper */
function png() {
  const size = 96, rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const far = Math.hypot(x - 34, y - 34);
    if (far < 28) rows.set(far < 22 ? [103, 224, 163, 255] : [23, 59, 64, 255], y * (size * 4 + 1) + 1 + x * 4);
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size); head.writeUInt32BE(size, 4); head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const art = () => png();

async function doodl(page) {
  const headers = { 'access-control-allow-origin': '*' };
  const json = (route, body, status = 200) => route.fulfill({ status, json: body, headers });
  await page.route('https://plc.directory/**', route => {
    const did = decodeURIComponent(new URL(route.request().url()).pathname.slice(1));
    return json(route, { id: did, alsoKnownAs: [did === plyr ? 'at://plyr.fm' : 'at://drawer.test'], service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.icons.test' }] });
  });
  await page.route('https://pds.icons.test/**', route => {
    const url = new URL(route.request().url()), repo = url.searchParams.get('repo'), collection = url.searchParams.get('collection'), rkey = url.searchParams.get('rkey');
    if (url.pathname.endsWith('listRecords')) {
      if (collection === packs) return json(route, { records: repo === plyr ? [ours] : [few] });
      return json(route, { records: slots.map(slot => ({ ...ref(repo, slot), value: { image: { ref: { $link: image(slot) } }, name: slot } })) });
    }
    if (collection === packs) { const found = [ours, few].find(item => item.uri === `at://${repo}/${packs}/${rkey}`); return found ? json(route, found) : json(route, { error: 'RecordNotFound' }, 400); }
    const slot = slots.find(item => ref(repo, item).uri.endsWith(`/${rkey}`));
    // the atlas drawing in "a few" and "painted" was deleted by whoever drew it
    if (!slot || slot === 'atlas') return json(route, { error: 'RecordNotFound' }, 400);
    return json(route, { ...ref(repo, slot), value: { image: { ref: { $link: image(slot) } } } });
  });
  await page.route('https://constellation.microcosm.blue/**', route => json(route, { total: 2, records: [{ did: drawer, collection: packs, rkey: '3n5cyluqj562q' }, { did: plyr, collection: packs, rkey: '3n5cyluqj562p' }], cursor: null }));
  await page.route('https://doodl.waow.tech/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/img/')) return route.fulfill({ body: art(url.pathname.split('/')[3]), contentType: 'image/png', headers });
    if (url.pathname === '/pad.html') return route.fulfill({ contentType: 'text/html', headers: { 'access-control-allow-origin': '*' }, body: `<title>doodl pad</title><button onclick="parent.postMessage(JSON.stringify({type:'doodl.pad.drawing',png:'${art('bafkreiedit').toString('base64')}',source:'{}'}),'*')">use it</button><script>parent.postMessage(JSON.stringify({type:'doodl.pad.ready'}),'*')</script>` });
    return json(route, { items: slots.slice(0, 9).map(slot => ({ did: drawer, rkey: `3n5c${slot}`, thumbUrl: `https://doodl.waow.tech/img/${drawer}/${image(slot)}?w=300` })), cursor: null });
  });
}

(async () => {
  const origin = await serve();
  const browser = await chromium.launch();
  const shoot = async (page, name) => { if (process.env.SCREENS_OUTPUT) await page.screenshot({ path: `${process.env.SCREENS_OUTPUT}/icon-packs-${name}.png`, animations: 'disabled' }); };
  if (process.env.SCREENS_OUTPUT) require('node:fs').mkdirSync(process.env.SCREENS_OUTPUT, { recursive: true });
  try {
    for (const [width, height, phone] of [[1280, 800, false], [390, 844, true]]) {
      const size = phone ? 'phone' : 'desktop';
      const { page, errors } = await setup(browser, width, height, { phone });
      await doodl(page);
      // the fixture writes fresh settings on every load; keep the ones chosen here
      await page.addInitScript(() => { const chosen = localStorage.getItem('plyr-next:prefs:active'); if (chosen) localStorage.setItem('plyr-next:prefs', chosen); });
      const nav = page.locator('nav').filter({ visible: true }).first();
      const picture = drawing => drawing.evaluate(node => node.style.getPropertyValue('--drawing'));
      // an ink's color in the middle of a drawing
      const ink = drawing => drawing.evaluate(async node => {
        const image = new Image();
        image.src = node.style.getPropertyValue('--drawing').slice(4, -1).replaceAll('"', '');
        await image.decode();
        const context = Object.assign(document.createElement('canvas'), { width: 128, height: 128 }).getContext('2d');
        context.drawImage(image, 0, 0);
        return [...context.getImageData(64, 64, 1, 1).data];
      });

      // nobody who hasn't asked for a pack loads or sees one
      const wearing = [];
      page.on('request', request => { if (/doodl|constellation|icons\.test/.test(request.url())) wearing.push(request.url()); });
      await page.goto(origin + '/settings');
      await page.getByRole('link', { name: 'icon packs' }).waitFor();
      assert.equal(await page.locator('.doodle').count(), 0);
      assert.deepEqual(wearing, []);

      await page.getByRole('link', { name: 'icon packs' }).click();
      const cards = page.getByTestId('icon-pack');
      const card = name => cards.filter({ has: page.getByRole('button', { name: `wear ${name}`, exact: true }) });
      await card('a few').waitFor();
      assert.equal(await card("plyr.fm's").getByRole('button').getAttribute('aria-pressed'), 'true');
      assert.match(await card('painted').innerText(), /painted\s+plyr\.fm · every icon/);
      await card('painted').locator('.doodle').first().waitFor();
      await shoot(page, `browse-${size}`);
      await card('painted').getByRole('button').click();
      const home = nav.locator('.doodle').filter({ visible: true }).first();
      await home.waitFor();
      const mint = await ink(home);
      assert.ok([103, 224, 163, 255].every((part, at) => Math.abs(part - mint[at]) < 6), `as drawn: ${mint}`);
      const drawn = await picture(home);
      await page.getByRole('radio', { name: 'match my accent' }).check();
      await page.waitForFunction(was => ![...document.querySelectorAll('nav .doodle')].some(node => node.style.getPropertyValue('--drawing') === was), drawn);
      const blue = await ink(home);
      assert.ok(blue[2] > blue[0], `mint became blue: ${blue}`);
      await page.getByRole('radio', { name: 'as drawn' }).check();
      await page.waitForFunction(was => [...document.querySelectorAll('nav .doodle')].some(node => node.style.getPropertyValue('--drawing') === was), drawn);
      await shoot(page, `worn-${size}`);

      // worn from the first frame, without asking anyone again
      wearing.length = 0;
      await page.goto(origin + '/');
      await home.waitFor();
      await page.getByTestId('home-track-row').first().waitFor();
      assert.deepEqual(wearing, []);
      const atlas = page.locator('nav a[href="/atlas"]').filter({ visible: true });
      if (await atlas.count()) assert.equal(await atlas.first().locator('.doodle').count(), 0, 'a deleted drawing is not worn');
      await shoot(page, `home-${size}`);
      // a drawing stays inside its icon's box, so it can't spill over a button or into the words under it
      assert.deepEqual(await page.locator('.doodle').filter({ visible: true }).evaluateAll(nodes => nodes.filter(node => parseFloat(getComputedStyle(node, '::before').width) > node.offsetWidth).map(node => node.dataset.icon)), []);

      // someone else's pack, from its link, then changed: that makes it yours
      await page.goto(origin + `/icon-packs/${drawer}/3n5cyluqj562q`);
      await page.getByRole('heading', { name: 'a few', exact: true }).waitFor();
      await page.getByText('needs pause too').waitFor();
      await shoot(page, `pack-${size}`);
      await page.getByRole('button', { name: 'change icons' }).click();
      const title = page.getByLabel('pack name');
      await title.waitFor();
      assert.equal(await title.inputValue(), 'a few remix');
      await page.getByRole('button', { name: 'change play', exact: true }).click();
      await page.getByText('play shows once pause has a drawing too').waitFor();
      await page.getByRole('button', { name: 'change pause', exact: true }).click();
      await page.getByRole('button', { name: /^use / }).first().click();
      // on a wide screen, clicking an icon out in the app picks it instead of going there; the drawing lands there at once
      const search = nav.locator('a[href="/search"]').first();
      if (size === 'desktop') {
        const spot = await search.locator('[data-icon="search"]').first().boundingBox();
        await page.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2);
      } else await page.getByRole('button', { name: 'change search', exact: true }).click();
      await page.getByRole('region', { name: 'drawings for search' }).waitFor();
      assert.equal(new URL(page.url()).pathname, '/icon-packs/edit');
      await page.getByRole('button', { name: 'draw one' }).click();
      await page.frameLocator('iframe[title="drawing pad"]').getByRole('button', { name: 'use it' }).click();
      await page.locator('[data-slot="search"] .doodle').waitFor();
      if (size === 'desktop') await search.locator('.doodle').waitFor();
      await page.keyboard.press('ArrowRight');
      await page.getByRole('region', { name: 'drawings for library' }).waitFor();
      await page.locator('.tray img').first().waitFor();
      await shoot(page, `edit-${size}`);

      // sharing needs an account; the pack is still on and still yours on the way back
      await page.getByRole('button', { name: 'share', exact: true }).click();
      await page.waitForURL(url => url.pathname === '/login');
      assert.equal(new URL(page.url()).searchParams.get('return_to'), '/icon-packs/edit?share=1');
      await page.goto(origin + '/icon-packs');
      const yours = card('a few remix');
      await yours.getByRole('link', { name: 'change icons' }).waitFor();
      assert.match(await yours.innerText(), /only you can see it/);
      await shoot(page, `yours-${size}`);

      // back to plyr.fm's own
      await page.goto(origin + '/settings');
      await page.getByRole('button', { name: "use plyr.fm's" }).click();
      await page.waitForFunction(() => !document.querySelector('.doodle'));
      await page.reload();
      await page.getByRole('link', { name: 'icon packs' }).waitFor();
      assert.equal(await page.locator('.doodle').count(), 0);
      assert.deepEqual(errors, []);
      await page.context().close();
      console.log(`icon packs ok (${size})`);
    }
  } finally {
    await browser.close();
    close();
  }
})().catch(error => { console.error(error); process.exit(1); });
