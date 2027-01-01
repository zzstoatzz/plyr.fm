const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { setup, tracks, serve, sideBySide, close } = require('./fixture-catalog.cjs');

const settled = page => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect?.target?.closest?.('.upcoming-list')));
const titles = locator => locator.evaluateAll(rows => rows.map(row => row.querySelector('.labels a')?.textContent));

async function phone(browser, origin) {
  const { context, page } = await setup(browser, 390, 844, { phone:true, scheme:'dark' });
  await page.goto(origin);
  const rows = page.getByTestId('home-track-row');
  await rows.nth(0).getByTestId('track-play-control').click();
  await rows.nth(1).getByRole('button',{name:/add .* to queue/i}).click();
  await rows.nth(2).getByRole('button',{name:/add .* to queue/i}).click();
  const toast = page.getByTestId('toast').filter({ hasText: tracks[2].metadata.title });
  await toast.getByRole('button', { name: /view queue/ }).click();
  await page.waitForURL(url => url.pathname === '/queue');
  const queued=page.locator('li.upcoming');
  await queued.nth(1).waitFor();
  assert.deepEqual(await titles(queued), [tracks[1].metadata.title, tracks[2].metadata.title]);
  // the gestures are taught once, by a hint that goes away for good after the first drag
  const hint = page.getByTestId('queue-hint');
  await hint.waitFor();
  assert.match(await hint.innerText(), /hold a track to move it, or swipe it away/);

  const first=await queued.nth(0).locator('.drag-handle').boundingBox();
  const second=await queued.nth(1).boundingBox();
  const start=[first.x+first.width/2,first.y+first.height/2];
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(start[0],second.y+second.height*0.8,{steps:8});
  await page.mouse.up();
  await page.waitForFunction(title => document.querySelector('li.upcoming .labels a')?.textContent === title, tracks[2].metadata.title);
  await hint.waitFor({ state: 'detached' });
  assert.equal(await page.getByText('drag a track to move it').count(), 0, 'no reorder copy is left on the page once the hint is learned');

  // the dropped row glides into place before it is measured again
  await settled(page);
  // hold anywhere on the row, then drag it below the next one
  const touch=await context.newCDPSession(page);
  const held=await queued.nth(0).locator('.labels .subtle').boundingBox();
  const below=await queued.nth(1).boundingBox();
  const x=held.x+held.width/2, y=held.y+held.height/2;
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
  await page.waitForTimeout(450);
  assert.equal(await queued.nth(0).evaluate(row => row.classList.contains('lifted')), true, 'holding a row lifts it');
  for (let step = 1; step <= 8; step++) await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y+(below.y+below.height*0.8-y)*step/8}]});
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await page.waitForFunction(title => document.querySelector('li.upcoming .labels a')?.textContent === title, tracks[1].metadata.title);

  await settled(page);
  // a quick sideways swipe still removes
  const row=await queued.nth(0).boundingBox();
  // sent in one go: waiting on each answer from a slow machine turns the swipe into a hold, which lifts the row
  await Promise.all([0,18,40,72,108].map((delta,step) => touch.send('Input.dispatchTouchEvent',{type:step?'touchMove':'touchStart',touchPoints:[{x:row.x+180-delta,y:row.y+2}]})));
  // the row follows the finger, with the red remove strip behind it
  const slid = await queued.nth(0).evaluate(node => ({ swiping: node.classList.contains('swiping'), x: new DOMMatrix(getComputedStyle(node).transform).m41, strip: getComputedStyle(node, '::after').content }));
  assert.ok(slid.swiping && slid.x < -60, `the swiped row follows the finger (${JSON.stringify(slid)})`);
  assert.equal(slid.strip, '"remove"');
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  // it slides out and collapses before it leaves the list
  await page.waitForFunction(()=>document.querySelector('li.upcoming.leaving'), null, { timeout: 500 });
  await page.waitForFunction(()=>document.querySelectorAll('li.upcoming').length===1);
  assert.deepEqual(await titles(queued), [tracks[2].metadata.title]);
  await context.close();
}

async function desktop(browser, origin) {
  const { context, page } = await setup(browser, 1280, 900, { scheme:'dark' });
  await page.goto(origin);
  const rows = page.getByTestId('home-track-row');
  await rows.nth(0).getByTestId('track-play-control').click();
  for (const at of [1, 2]) {
    const meta = await rows.nth(at).locator('.metrics').boundingBox();
    await page.mouse.click(meta.x + meta.width - 4, meta.y + meta.height / 2, { button: 'right' });
    const menu = page.getByRole('group', { name: `Actions for ${tracks[at].metadata.title}` });
    await menu.waitFor();
    const box = await menu.boundingBox();
    assert.ok(Math.abs(box.x - (meta.x + meta.width - 4)) < 12, 'the menu opens at the pointer');
    await menu.getByRole('button', { name: 'play next' }).click();
    await menu.waitFor({ state: 'hidden' });
  }
  await page.getByTestId('toast').filter({ hasText: `playing ${tracks[2].metadata.title} next` }).getByRole('button').click();

  // opening the menu twice in a row must not leave Escape swallowed afterwards
  const again = await rows.nth(3).locator('.metrics').boundingBox();
  for (let time = 0; time < 2; time++) await page.mouse.click(again.x + again.width - 4, again.y + again.height / 2, { button: 'right' });
  await page.keyboard.press('Escape');
  await page.getByRole('group', { name: `Actions for ${tracks[3].metadata.title}` }).waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => { const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true }); document.body.dispatchEvent(event); return event.defaultPrevented; }), false, 'Escape is free once the menu is closed');
  const panel = page.getByTestId('queue-panel');
  await panel.waitFor();
  const queued = panel.locator('li.upcoming');
  await queued.nth(1).waitFor();
  assert.deepEqual(await titles(queued), [tracks[2].metadata.title, tracks[1].metadata.title], 'play next puts the newest pick first');
  const hint = panel.getByTestId('queue-hint');
  assert.match(await hint.innerText(), /^drag a track to move it/, 'a mouse gets the drag hint');
  await hint.getByRole('button', { name: 'got it' }).click();
  await hint.waitFor({ state: 'detached' });
  assert.ok(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('hints:seen:') && localStorage.getItem(key).includes('queue.reorder'))), 'got it is remembered on this device');

  // the wheel over the queue stays with the queue: not when it is too short to scroll, not once it reaches its end
  const at = await panel.boundingBox();
  await page.mouse.move(at.x + at.width / 2, at.y + 150);
  const wheel = async () => { for (let turn = 0; turn < 5; turn++) { await page.mouse.wheel(0, 400); await page.waitForTimeout(150); } };
  const scrolled = () => panel.evaluate(node => ({ page: scrollY, queue: node.scrollTop, end: node.scrollHeight - node.clientHeight, room: document.documentElement.scrollHeight - innerHeight }));
  await page.evaluate(() => scrollTo(0, 0));
  await wheel();
  const short = await scrolled();
  assert.ok(short.room > 100, 'the page behind the queue has somewhere to scroll');
  assert.equal(short.page, 0, 'a short queue does not pass the wheel to the page');
  await page.setViewportSize({ width: 1280, height: 420 });
  await wheel();
  const long = await scrolled();
  assert.ok(long.end > 0 && long.queue >= long.end - 1, `the queue scrolls to its end (${JSON.stringify(long)})`);
  assert.equal(long.page, 0, 'the end of the queue does not pass the wheel to the page');
  await page.setViewportSize({ width: 1280, height: 900 });
  await panel.evaluate(node => node.scrollTo(0, 0));

  // a press released outside the row must not leave a drag armed for the next hover and click
  const stray = await queued.nth(0).locator('.labels .subtle').boundingBox();
  await page.mouse.move(stray.x + 4, stray.y + stray.height / 2);
  await page.mouse.down();
  await page.mouse.move(stray.x - 400, stray.y + stray.height / 2, { steps: 4 });
  await page.mouse.up();
  const next = await queued.nth(1).locator('.labels .subtle').boundingBox();
  await page.mouse.move(next.x + 4, next.y + next.height / 2, { steps: 6 });
  assert.equal(await panel.locator('li.upcoming.lifted').count(), 0, 'no ghost drag after a stray press');
  await page.mouse.click(next.x + 4, next.y + next.height / 2);
  assert.deepEqual(await titles(queued), [tracks[2].metadata.title, tracks[1].metadata.title], 'a plain click does not reorder');

  const from = await queued.nth(0).locator('.labels .subtle').boundingBox();
  const to = await queued.nth(1).boundingBox();
  await page.mouse.move(from.x + 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 2, to.y + to.height * 0.8, { steps: 10 });
  await page.mouse.up();
  await page.waitForFunction(title => document.querySelector('[data-testid=queue-panel] li.upcoming .labels a')?.textContent === title, tracks[1].metadata.title);
  await context.close();
}

// up next and keep playing share one drag: rows cross the keep playing label by moving it, never by covering it
async function sections(browser, origin) {
  const { context, page } = await setup(browser, 390, 844, { phone: true, scheme: 'dark', keepPlaying: true });
  await page.goto(origin);
  const rows = page.getByTestId('home-track-row');
  await rows.nth(0).getByTestId('track-play-control').click();
  const queued = page.locator('li.upcoming');
  const label = page.locator('section[aria-labelledby="queue-keep"] .queue-head');
  // leaving before the click has started anything would leave with no queue to restore
  await page.getByTestId('player-dock').getByRole('button', { name: 'Open now playing' }).waitFor();
  await page.goto(origin + '/queue');
  await label.waitFor();
  await page.goBack();
  await rows.nth(8).getByRole('button', { name: /add .* to queue/i }).click();
  await page.getByTestId('toast').filter({ hasText: tracks[8].metadata.title }).getByRole('button', { name: /view queue/ }).click();
  await page.waitForURL(url => url.pathname === '/queue');
  await page.locator('section[aria-labelledby="queue-picks"] .count').filter({ hasText: '1' }).waitFor();
  await queued.nth(4).waitFor();
  await page.getByTestId('queue-hint').getByRole('button', { name: 'got it' }).click();
  const touch = await context.newCDPSession(page);
  const box = async at => queued.nth(at).boundingBox();
  async function hold(at, toY, check) {
    const row = await box(at);
    const x = row.x + row.width / 2, y = row.y + row.height / 2;
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await page.waitForTimeout(450);
    for (let step = 1; step <= 10; step++) await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (toY - y) * step / 10 }] });
    await page.waitForTimeout(400);
    await check?.();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(100);
    await settled(page);
  }
  const order = async () => (await titles(queued)).slice(0, 4);
  const overlaps = async () => page.evaluate(() => {
    const head = document.querySelector('section[aria-labelledby="queue-keep"] .queue-head').getBoundingClientRect();
    return [...document.querySelectorAll('li.upcoming')].filter(row => { const box = row.getBoundingClientRect(); return box.bottom > head.top + 1 && box.top < head.bottom - 1; }).map(row => row.querySelector('.labels a').textContent);
  });

  // a keep playing row dragged over the label joins up next as its last pick; the label steps down beneath it
  const start = await order();
  const pick = await box(0);
  await hold(2, pick.y + pick.height * 0.9, async () => assert.deepEqual(await overlaps(), [], 'no row covers the keep playing label mid-drag'));
  assert.deepEqual(await order(), [start[0], start[2], start[1], start[3]]);
  assert.equal(await page.locator('section[aria-labelledby="queue-picks"] .count').innerText(), '2');
  assert.deepEqual(await overlaps(), []);

  // one place up inside keep playing, still under the label, stays in keep playing
  const before = await order();
  const first = await box(2);
  await hold(3, first.y + first.height * 0.6, async () => assert.deepEqual(await overlaps(), []));
  assert.deepEqual(await order(), before, 'a row short of the label does not jump into up next');
  assert.equal(await page.locator('section[aria-labelledby="queue-picks"] .count').innerText(), '2');

  // a pick dragged down stays a pick, drawn no lower than the last pick's place
  const last = await box(1);
  await hold(0, last.y + 300, async () => {
    const lifted = await page.locator('li.upcoming.lifted').boundingBox();
    assert.ok(lifted.y > last.y && lifted.y <= last.y + 16, `a pick gives a little past its last place, never into keep playing (${lifted.y} vs ${last.y})`);
  });
  assert.deepEqual(await order(), [before[1], before[0], before[2], before[3]]);
  await context.close();
}

// each piece of the queue has its name and its own clear; clearing one leaves the rest and what's playing alone, and undo brings it back
async function pieces(browser, origin, phone) {
  const { context, page, errors } = await setup(browser, phone ? 390 : 1280, phone ? 844 : 900, { phone, scheme: phone ? 'dark' : 'light' });
  const shot = name => process.env.PIECES_SHOTS ? page.screenshot({ path: `${process.env.PIECES_SHOTS}/${phone ? 390 : 1280}-${name}.png` }) : undefined;
  // A toast confirms the edit before IndexedDB commits it. Keep the hard
  // navigations below, but don't tear down the page mid-write.
  const saved = picks => page.waitForFunction(async expected => {
    const read = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (!(await indexedDB.databases()).some(db => db.name === 'plyr-next-queue')) return false;
    const db = await read(indexedDB.open('plyr-next-queue'));
    try {
      const snapshots = await read(db.transaction('checkpoints').objectStore('checkpoints').getAll());
      return snapshots.some(({ state }) => state?.tail && state.tail.from - state.index - 1 === expected);
    } finally { db.close(); }
  }, picks, { timeout: 5000, polling: 50 });
  await page.goto(`${origin}/u/${tracks[0].artist.did}`);
  await page.getByRole('button', { name: /^play /i }).first().click();
  await page.getByTestId('player-dock').getByRole('button', { name: 'Open now playing' }).waitFor();
  await saved(0);
  await page.goto(`${origin}/playlist/fixture`);
  await page.getByRole('button', { name: 'Add Fixture playlist to queue' }).click();
  await page.getByText('queued Fixture playlist', { exact: true }).waitFor();
  await saved(3);
  await page.goto(origin);
  await page.getByTestId('home-track-row').nth(4).getByRole('button', { name: /add .* to queue/i }).click();
  await page.getByTestId('toast').filter({ hasText: 'queued' }).waitFor();
  await saved(4);
  await page.goto(`${origin}/queue`);
  const queue = page.getByRole('region', { name: 'Queue', exact: true });
  const heads = () => queue.locator('.queue-head[data-at]').evaluateAll(nodes => nodes.map(node => `${node.querySelector('h2, strong').textContent} ${node.querySelector('.count')?.textContent ?? ''}`.trim()));
  const is = async (wanted, why) => { for (let wait = 0; String(await heads()) !== String(wanted) && wait < 40; wait++) await page.waitForTimeout(50); assert.deepEqual(await heads(), wanted, why); await settled(page); };
  const rows = () => titles(queue.locator('li.upcoming'));
  const clear = name => queue.getByRole('button', { name: `clear ${name}`, exact: true });
  const undo = async count => { const said = page.getByTestId('toast').filter({ hasText: count }); assert.match(await said.innerText(), /undo$/, 'undo is not drawn as a way to another page'); await shot(`cleared-${count.split(' ').at(-1)}`); await said.getByRole('button').click(); await said.waitFor({ state: 'detached' }); };
  await queue.getByRole('button', { name: 'got it' }).click();
  await queue.getByRole('button', { name: /^show \d+ more/ }).click();
  const whole = ['from Fixture playlist 3', 'your songs 1', 'from replyomatic 8'];
  await is(whole, 'each piece says what it came from');
  assert.equal(await queue.getByRole('button', { name: 'clear your queued tracks' }).count(), 0, 'no trash for all of it');
  await shot('pieces');
  const before = await rows(), playing = await queue.locator('.hero-title').textContent();
  for (const [name, words, left] of [['from Fixture playlist', 'cleared 3 from Fixture playlist', whole.slice(1)], ['your songs', 'cleared 1 from your songs', [whole[0], whole[2]]], ['from replyomatic', 'cleared 8 from replyomatic', whole.slice(0, 2)]]) {
    const box = await clear(name).boundingBox();
    assert.ok(box.height >= 44 && box.width >= 44, `clear is big enough to press (${box.width} by ${box.height})`);
    await clear(name).click();
    await is(left, `only ${name} is cleared`);
    assert.equal(await queue.locator('.hero-title').textContent(), playing);
    await undo(words);
    await is(whole, `undo brings ${name} back`);
    assert.deepEqual(await rows(), before, 'in the same places');
  }
  // a song dragged out of its album over another heading is one of your songs
  if (!phone) {
    const from = await queue.locator('li.upcoming').nth(5).locator('.drag-handle').boundingBox(), to = await queue.locator('#queue-continuation-head').boundingBox();
    const x = from.x + from.width / 2;
    await page.mouse.move(x, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, to.y, { steps: 10 });
    await page.waitForTimeout(400);
    await shot('drag');
    await page.mouse.up();
    await is([whole[0], 'your songs 2', 'from replyomatic 7'], 'a song that leaves its list is yours');
    // the keyboard goes on to the next clear
    await clear('from Fixture playlist').focus();
    await page.keyboard.press('Enter');
    await is(['your songs 2', 'from replyomatic 7']);
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'clear your songs');
  }
  // keep playing is a button beside shuffle: on, it follows the list; off, its songs go
  for (const name of phone ? ['from Fixture playlist', 'your songs', 'from replyomatic'] : ['your songs', 'from replyomatic']) await clear(name).click();
  const keep = queue.getByRole('button', { name: 'keep playing', exact: true });
  assert.equal(await keep.getAttribute('aria-pressed'), 'false');
  await is([]);
  await shot('empty');
  await keep.click();
  await queue.locator('section[aria-labelledby="queue-keep"] li.upcoming').first().waitFor();
  await settled(page);
  await shot('keep-playing');
  assert.equal(await keep.getAttribute('aria-pressed'), 'true');
  await page.getByText('keeps playing when your queue ends').waitFor();
  await keep.click();
  await queue.locator('li.upcoming').first().waitFor({ state: 'detached' });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  await context.close();
}

// shuffle reaches the rest of the album you started, and isn't offered when only suggestions are left
async function shuffle(browser, origin) {
  const { context, page } = await setup(browser, 1280, 900, { scheme: 'dark' });
  await page.goto(`${origin}/u/${tracks[0].artist.did}`);
  await page.getByRole('button', { name: /^play /i }).first().click();
  await page.getByTestId('player-dock').getByRole('button', { name: 'Open now playing' }).click();
  const button = page.getByRole('dialog').getByRole('button', { name: 'Shuffle queue' }).first();
  await button.waitFor();
  assert.equal(await button.isEnabled(), true, 'an album has an order to change');
  await button.click();
  await page.waitForTimeout(300);
  await page.goto(`${origin}/queue`);
  const rows = page.locator('li.upcoming');
  await rows.nth(1).waitFor();
  await page.getByRole('button', { name: /^show \d+ more/ }).click();
  const before = await titles(rows);
  await page.getByRole('button', { name: 'shuffle up next' }).first().click();
  for (let press = 0; press < 5 && String(await titles(rows)) === String(before); press++) await page.getByRole('button', { name: 'shuffle up next' }).first().click();
  const after = await titles(rows);
  assert.notDeepEqual(after, before, 'the album plays in a new order');
  assert.deepEqual([...after].sort(), [...before].sort(), 'and nothing is lost');
  await context.close();
}

(async()=>{
 const browser = await chromium.launch({args:['--autoplay-policy=no-user-gesture-required']});
 try {
  const origin = await serve();
  await phone(browser, origin);
  console.log('phone: queued toast opens the queue, handle drag, hold-and-drag and swipe removal passed');
  await sections(browser, origin);
  console.log('phone: rows cross the keep playing label without covering it and land where the drag showed');
  await sideBySide([true, false].map(phone => () => pieces(browser, origin, phone)));
  console.log('phone + desktop: each piece of the queue clears by itself and comes back whole, and keep playing is a button');
  await shuffle(browser, origin);
  console.log('desktop: shuffle reaches the rest of an album or artist page');
  await desktop(browser, origin);
  console.log('desktop: right-click menu, play next, toast opens the panel, row drag passed');
 } finally {await close();await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
