const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const preview = require('./preview.cjs');
const { tracks, setup, serve, sideBySide, close } = require('./fixture-catalog.cjs');
const { method } = require('./xrpc-fixture.cjs');

const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-svelte-player-presentation';

// Long titles and long subtitles (an artist name, or why a press can't play: "sign in to play this track") truncate before
// the heart instead of running under it: the text column shrinks below its text's width, and a narrow pill (larger text in
// settings) drops the cover, then the heart, so the title keeps room and nothing sits on play.
async function dockKeepsTextBesideHeart(page, label) {
  const dock = page.getByTestId('player-dock');
  const subtitles = ['an artist whose name goes on for a really long while', 'sign in to play this track'];
  for (const subtitle of subtitles) {
    const boxes = await dock.evaluate((node, text) => {
      const title = node.querySelector('.description strong');
      const line = node.querySelector('.description .subtitle > .truncate');
      // swap the text nodes in and back out, so the player's own nodes are what it keeps updating
      const keep = [title, line].map(element => [element, [...element.childNodes]]);
      title.replaceChildren('a title long enough to need truncating in any dock');
      line.replaceChildren(text);
      const rect = selector => { const element = node.querySelector(selector); if (!element || !element.offsetParent) return null; const { left, right, width } = element.getBoundingClientRect(); return { left, right, width }; };
      const box = element => ({ ...element.getBoundingClientRect().toJSON(), clipped: element.scrollWidth > element.clientWidth });
      const result = {
        rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
        song: rect('.song'), cover: rect('.cover'), like: rect('.like'), controls: rect('.controls'), title: box(title), line: box(line)
      };
      window.restoreDockText = () => keep.forEach(([element, nodes]) => element.replaceChildren(...nodes));
      return result;
    }, subtitle);
    const facts = JSON.stringify(boxes);
    if (/^390 (light|dark)$/.test(label)) assert.ok(boxes.cover && boxes.like, `${label}: at the default text size a phone dock keeps its cover and heart: ${facts}`);
    const end = boxes.like ? boxes.like.left : boxes.controls.left;
    for (const [name, box] of [['title', boxes.title], ['subtitle', boxes.line]]) {
      assert.ok(box.right <= end + 0.5, `${label}: the dock ${name} ends before the heart and the controls (${subtitle}): ${facts}`);
    }
    assert.ok(boxes.title.width >= 4 * boxes.rem, `${label}: the dock title keeps room to read: ${facts}`);
    assert.ok(boxes.song.right <= boxes.controls.left + 0.5, `${label}: the dock's song side never runs under play: ${facts}`);
    if (boxes.like) assert.ok(boxes.like.width >= 32 && boxes.like.right <= boxes.controls.left + 0.5, `${label}: the heart keeps a full tap target in its own slot: ${facts}`);
    if (subtitle === subtitles.at(-1)) await preview(page, { path: path.join(output, `${label.replace(/ /g, '-')}-dock-long-text.png`) });
    await page.evaluate(() => window.restoreDockText());
  }
}

// every text size settings offers, at a phone's width
async function dockAtTextSizes(browser, origin) {
  for (const scale of [1.15, 1.3]) for (const scheme of ['light', 'dark']) {
    const { context, page, errors } = await setup(browser, 390, 760, { phone: true, scheme, scale });
    try {
      await page.goto(origin);
      await page.getByTestId('home-track-row').first().getByRole('button', { name: /^Play / }).click();
      await page.getByTestId('player-dock').waitFor();
      await dockKeepsTextBesideHeart(page, `390 ${scheme} text ${scale}`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
  console.log('390px larger text sizes: the dock keeps its title readable beside the heart');
}

// the row and the dock agree about a press: pause while its audio is on its way, play after it failed, and the next press tries again
async function dockFollowsPress(browser, origin) {
  const { context, page, errors } = await setup(browser, 390, 760, { phone: true, scheme: 'light' });
  let answer;
  const arrives = () => new Promise(resolve => { answer = resolve; });
  let next = arrives();
  try {
    await page.route(url => url.pathname === '/audio.wav', async route => { if (await next) await route.fallback(); else await route.fulfill({ status: 403 }); });
    await page.goto(origin);
    const row = page.getByTestId('home-track-row').first();
    const dock = page.getByTestId('player-dock');
    const agree = async (name, when) => {
      await row.getByRole('button', { name: new RegExp(`^${name} `) }).waitFor();
      assert.equal(await dock.locator('.toggle').getAttribute('aria-label'), name, `the dock says ${name} like the row does ${when}`);
    };
    await row.getByRole('button', { name: /^Play / }).click();
    await dock.waitFor();
    await agree('Pause', 'while a pressed track loads');
    await dock.locator('.toggle').click();
    await agree('Play', 'after a pause before it started');
    await page.waitForTimeout(300);
    assert.equal(await page.getByText('could not start playback').count(), 0, 'a pause before the first sound is not a failure');
    await dock.locator('.toggle').click();
    await agree('Pause', 'when it is pressed again');
    answer(false);
    await agree('Play', 'after it failed to load');
    next = Promise.resolve(true);
    await dock.locator('.toggle').click();
    await page.waitForFunction(() => /0:0[1-9]/.test(document.querySelector('.mobile-time')?.textContent ?? ''));
    await agree('Pause', 'once the next press plays it');
    await page.getByTestId('toast').waitFor({ state: 'detached', timeout: 1000 });
    // a phone's player bar covers the end of a long track page, so a failure there is told in the toast too
    next = Promise.resolve(false);
    await page.goto(`${origin}/track/${tracks[0].id}`);
    await page.locator('.play[data-play-state]').click();
    await page.getByTestId('toast').getByText(/^could not/).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    answer(true);
    await context.close();
  }
  console.log('390px: the dock and the row agree while a pressed track loads, is paused, fails and is tried again');
}

async function verify(browser, origin, width, scheme) {
  const phone = width === 390;
  const height = phone ? 760 : 900;
  const { context, page, errors } = await setup(browser, width, height, { phone: true, scheme, scale: phone && scheme === 'dark' ? 1.5 : 1 });
  try {
    const chaptered = { ...tracks[0], metadata: { ...tracks[0].metadata, title: 'Somewhere Beyond the Render Distance, Where the Longest Titles Live', album: 'Sketches at Dawn', description: 'A recording made at dawn on the porch. '.repeat(80) + '\n\n0:00 morning\n0:25 field\n1:00 porch' } };
    await page.route(url => url.hostname === 'api.plyr.fm' && method(url) === 'listTracks', route => route.fulfill({ json: {
      object: 'list', has_more: false, data: [chaptered, ...tracks.slice(1)]
    } }));
    // now playing reads the playing track again, so the read answers with the same track
    await page.route(url => url.hostname === 'api.plyr.fm' && method(url) === 'getTrack' && url.searchParams.get('uri') === chaptered.record.uri, route => route.fulfill({ json: chaptered }));
    await page.addInitScript(() => {
      const NativeAudio = window.Audio;
      window.createdAudio = [];
      window.Audio = class extends NativeAudio {
        constructor(...args) { super(...args); window.createdAudio.push(this); }
      };
    });
    await page.goto(origin);
    await page.getByTestId('home-track-row').first().getByRole('button', { name: /^Play / }).click();
    await page.waitForFunction(() => window.createdAudio.some(audio => audio.currentTime > 0 && !audio.paused));
    await page.evaluate(() => { window.playingAudio = window.createdAudio.find(audio => !audio.paused); });
    const dock = page.getByTestId('player-dock');
    const opener = dock.getByRole('button', { name: 'Open now playing' });
    // at the default text size the dock has a like at every width, like the iOS player bar (a much larger text size gives it up for the title)
    if (!(phone && scheme === 'dark')) assert.ok(await dock.getByLabel(/^(like|unlike|sign in to like) /i).isVisible(), 'the dock has a like at every width, like the iOS player bar');
    await dockKeepsTextBesideHeart(page, `${width} ${scheme}${phone && scheme === 'dark' ? ' text 1.5' : ''}`);
    const dialog = page.getByRole('dialog', { name: 'Now playing' });
    const panel = page.getByTestId('now-playing-dismiss-region');
    const hero = page.getByTestId('now-playing-hero');
    const details = page.getByTestId('now-playing-details');
    const artwork = page.getByTestId('now-playing-artwork');
    const hint = page.getByTestId('coachmark');
    const header = page.getByTestId('now-playing-header');
    const condensed = page.getByTestId('now-playing-condensed');
    const slider = dialog.getByRole('slider', { name: 'Playback position', exact: true });
    const waitAtRest = () => page.waitForFunction(() => !document.querySelector('dialog.now-sheet')?.style.transform);
    // The mouse leaves the dock after opening, so content scrolling under a parked pointer can't open a hover card.
    const open = async () => { await opener.click(); await page.mouse.move(1, 1); await dialog.waitFor(); await waitAtRest(); };
    const capture = name => preview(page, { path: path.join(output, `${width}-${scheme}-${name}.png`) });
    const drag = await context.newCDPSession(page);
    const touch = (type, points = [], timestamp) => drag.send('Input.dispatchTouchEvent', {
      type, touchPoints: points.map(([x, y], id) => ({ x, y, id })), timestamp
    });
    const setScroll = y => dialog.evaluate((node, scroll) => { node.scrollTop = scroll; }, y);
    const scrollTop = () => dialog.evaluate(node => node.scrollTop);
    const offset = () => dialog.evaluate(node => new DOMMatrix(getComputedStyle(node).transform).m42);
    const present = async () => { await waitAtRest(); assert.ok(await dialog.isVisible()); };
    const continuity = async () => {
      const previous = await page.evaluate(() => window.playingAudio.currentTime);
      await page.waitForFunction(before => window.playingAudio.currentTime > before && !window.playingAudio.paused, previous);
      assert.equal(await page.evaluate(() => window.createdAudio.filter(audio => audio.src).length), 1);
    };
    await open();
    await dialog.getByText('now: morning', { exact: true }).waitFor();
    // the track's ⋯ menu sits in the header like iOS now playing's: playlist, download, artist, report all live there
    const more = header.getByRole('button', { name: /^More actions for / });
    // waits rather than snapshots: the header can settle a frame after the chapter line paints (it failed that way in CI once)
    await more.waitFor({ state: 'visible', timeout: 5000 }).catch(() => assert.fail(`${width} ${scheme}: now playing has the track's ⋯ menu in its header`));
    const [jamBox, moreBox] = await Promise.all([header.getByRole('button', { name: 'Start a jam', exact: true }).boundingBox(), more.boundingBox()]);
    assert.ok(jamBox.x + jamBox.width <= moreBox.x + 1, `${width} ${scheme}: the jam button is left of the ⋯ menu, like iOS: ${JSON.stringify({ jamBox, moreBox })}`);
    await more.click();
    await page.getByRole('group', { name: /^Actions for / }).getByText(/^(add to playlist|sign in to save)$/).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('group', { name: /^Actions for / }).waitFor({ state: 'hidden' });
    assert.ok(await dialog.isVisible(), `${width} ${scheme}: closing the ⋯ menu leaves now playing open`);
    await dialog.getByText(/^−[0-9]+:[0-9]{2}$/).waitFor();
    // no track takes more room than another: a title or name wider than its line keeps one line and glides through it
    const lines = await dialog.evaluate(node => [...node.querySelectorAll('.copy .marquee')].map(element => ({
      height: element.getBoundingClientRect().height, size: parseFloat(getComputedStyle(element).fontSize), moving: element.classList.contains('moving')
    })));
    assert.ok(lines.length === 3 && lines.every(({ height, size }) => height <= size * 1.6), `title, artist and album each keep one line: ${JSON.stringify(lines)}`);
    assert.deepEqual(lines.map(({ moving }) => moving), [true, false, false], 'only the name wider than its line glides');
    if (phone) {
      await hint.waitFor();
      const from = await artwork.boundingBox();
      const [bubble, first, below] = await Promise.all([hint.boundingBox(), hero.boundingBox(), details.boundingBox()]);
      await capture('first-open');
      const buttons = await Promise.all([dialog.locator('.utilities .like > :first-child'), dialog.getByTestId('comments-toggle'), dialog.getByRole('button', { name: 'Share track', exact: true }),
        dialog.getByRole('link', { name: 'Open queue', exact: true })].map(button => button.boundingBox()));
      const centers = buttons.map(box => box.x + box.width / 2);
      const gaps = centers.slice(1).map((center, at) => center - centers[at]);
      assert.ok(Math.max(...gaps) - Math.min(...gaps) <= 2, `like, comments, share and queue are evenly spaced: ${JSON.stringify(gaps)}`);
      const shareBox = buttons[2];
      assert.ok(below.y >= height - 1 && first.y + first.height >= height - 1, 'details start below the fold');
      assert.ok(bubble.y >= shareBox.y + shareBox.height && bubble.y + bubble.height <= height, `the more-below hint fits after the controls: ${JSON.stringify({ bubble, shareBox, height })}`);
      // The sheet itself is opaque, so Safari's bounce past either end shows the sheet, never the tab bar and dock under it.
      const sheetAlpha = () => dialog.evaluate(node => {
        const probe = document.createElement('canvas').getContext('2d');
        probe.fillStyle = getComputedStyle(node).backgroundColor;
        probe.fillRect(0, 0, 1, 1);
        return probe.getImageData(0, 0, 1, 1).data[3];
      });
      assert.equal(await sheetAlpha(), 255, 'the sheet at rest is opaque');
      await hint.getByRole('button', { name: 'got it', exact: true }).click();
      await hint.waitFor({ state: 'detached' });
      // the controls take back the hint's room, like iOS: what's left under them is a margin, not a gap
      const roomUnder = async () => { const box = await dialog.getByRole('link', { name: 'Open queue', exact: true }).boundingBox(); return height - box.y - box.height; };
      for (let tries = 0; tries < 40 && await roomUnder() > 24; tries += 1) await page.waitForTimeout(50);
      const under = await roomUnder();
      assert.ok(under >= 8 && under <= 24, `a seen hint leaves no gap under the buttons: ${under}px`);
      const cover = await artwork.boundingBox();
      assert.ok(cover.width >= from.width && cover.y >= first.y, `dismissing the hint never shrinks the cover: ${JSON.stringify({ from, cover })}`);
      assert.deepEqual(await details.boundingBox(), below, 'dismissing the hint does not move details');
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await open();
      assert.equal(await hint.count(), 0, 'a seen hint stays dismissed');

      const headerBox = await header.boundingBox();
      const x = headerBox.x + headerBox.width / 2, y = headerBox.y + headerBox.height / 2;
      await touch('touchStart', [[x, y]]);
      await touch('touchMove', [[x, y + 24]]);
      await page.waitForTimeout(120);
      await touch('touchEnd');
      await present();
      await touch('touchStart', [[x, y]]);
      await touch('touchMove', [[x + 90, y + 24]]);
      await touch('touchMove', [[x + 2, y + 160]]);
      await touch('touchEnd');
      await present();
      await touch('touchStart', [[x, y]]);
      await touch('touchMove', [[x, y + 150]]);
      await page.waitForFunction(() => document.querySelector('[data-testid="now-playing-dismiss-region"]').getBoundingClientRect().top > 100);
      assert.ok((await dialog.boundingBox()).y > 100, 'a pulled sheet slides down whole and shows the page above it');
      await touch('touchStart', [[x, y + 150], [x + 30, y]]);
      await touch('touchEnd');
      await present();
      await touch('touchStart', [[x, y]]);
      await touch('touchMove', [[x, y + 150]]);
      await touch('touchCancel');
      await present();
      await touch('touchStart', [[x, y]]);
      await touch('touchMove', [[x, y + 150]]);
      await page.setViewportSize({ width, height: height + 30 });
      await touch('touchEnd');
      await present();
      await page.setViewportSize({ width, height });

      const range = await slider.boundingBox();
      const before = await page.evaluate(() => window.playingAudio.currentTime);
      await touch('touchStart', [[range.x + 7, range.y + range.height / 2]]);
      await touch('touchMove', [[range.x + range.width * 0.55, range.y + range.height / 2 + 5]]);
      await touch('touchEnd');
      await page.waitForFunction(previous => window.playingAudio.currentTime > previous + 20, before);
      await present();

      await setScroll(600);
      await condensed.waitFor();
      assert.ok(await condensed.getByRole('button', { name: 'Pause', exact: true }).isVisible());
      await capture('scrolled');
      // Pulling the header of a scrolled sheet slides the whole sheet down as it looks; the header stays on top of its content.
      const scrolledHeader = await header.boundingBox();
      const [hx, hy] = [scrolledHeader.x + scrolledHeader.width / 2, scrolledHeader.y + scrolledHeader.height / 2];
      await touch('touchStart', [[hx, hy]]);
      for (const distance of [20, 60, 120, 150]) await touch('touchMove', [[hx, hy + distance]]);
      await page.waitForFunction(() => new DOMMatrix(getComputedStyle(document.querySelector('dialog.now-sheet')).transform).m42 >= 140);
      const [pulledSheet, pulledHeader] = await Promise.all([dialog.boundingBox(), header.boundingBox()]);
      assert.ok(Math.abs(pulledHeader.y - pulledSheet.y) <= 1, `the header rides the top of the sliding sheet: ${JSON.stringify({ pulledSheet, pulledHeader })}`);
      assert.equal(await scrollTop(), 600, 'a header pull keeps the sheet scrolled where it was');
      await capture('scrolled-header-pull');
      await touch('touchMove', [[hx, hy + 40]]);
      await page.waitForTimeout(150);
      await touch('touchEnd');
      await present();
      assert.equal(await scrollTop(), 600, 'a header pull that settles back leaves the scroll alone');
      const flick = async start => {
        await setScroll(start);
        // a flick is as fast as its timestamps say, so a busy machine can't slow it into a drag
        const began = Date.now() / 1000;
        await touch('touchStart', [[10, 260]], began);
        for (const [index, distance] of [25, 50, 75, 100].entries()) await touch('touchMove', [[10, 260 + distance]], began + (index + 1) * 0.012);
        await touch('touchEnd', [], began + 0.06);
        await page.waitForFunction(initial => document.querySelector('dialog.now-sheet').scrollTop < initial - 110, start, { timeout: 1500 });
        await present();
      };
      await flick(950);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await open();
      await flick(250);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await open();
      await setScroll(110);
      await page.waitForFunction(() => document.querySelector('dialog.now-sheet').scrollTop === 110);
      const body = [10, 260];
      await touch('touchStart', [body]);
      await touch('touchMove', [[body[0], body[1] + 50]]);
      const remainingScroll = await scrollTop();
      assert.ok(Math.abs(remainingScroll - 60) <= 8, `a downward content pull first scrolls (scrollTop ${remainingScroll})`);
      assert.equal(await offset(), 0, 'the sheet stays still before reaching the top');
      await touch('touchMove', [[body[0], body[1] + 150]]);
      await page.waitForFunction(() => {
        const sheet = document.querySelector('dialog.now-sheet');
        const offset = new DOMMatrix(getComputedStyle(sheet).transform).m42;
        return sheet.scrollTop === 0 && offset >= 30 && offset <= 50;
      });
      await touch('touchMove', [[body[0], body[1] + 220]]);
      await touch('touchEnd');
      await dialog.waitFor({ state: 'hidden' });
      await continuity();
      await open();
      assert.equal(await scrollTop(), 0, 'reopening resets scroll');
      // the scrubber's raised times stay under the compact header when the sheet scrolls past them
      const time = dialog.getByText(/^−[0-9]+:[0-9]{2}$/);
      await setScroll((await time.boundingBox()).y - 20);
      const timeBox = await time.boundingBox();
      assert.ok(timeBox.y > 10 && timeBox.y < 40, `the time sits under the header: ${JSON.stringify(timeBox)}`);
      assert.ok(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-testid="now-playing-header"]'), [timeBox.x + timeBox.width / 2, timeBox.y + timeBox.height / 2]), 'the compact header covers the scrubber times');
      // a sheet dismissed while scrolled reopens at its cover
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await open();
      assert.equal(await scrollTop(), 0, 'a sheet closed while scrolled reopens at the top');
      // Safari can open or settle the sheet at a new scroll without a scroll event reaching it: the compact header follows the title anyway
      await dialog.evaluate(node => { window.muteSheetScroll = event => event.stopImmediatePropagation(); node.addEventListener('scroll', window.muteSheetScroll, { capture: true }); });
      await setScroll(600);
      await condensed.waitFor();
      await setScroll(0);
      await condensed.waitFor({ state: 'hidden' });
      await dialog.evaluate(node => node.removeEventListener('scroll', window.muteSheetScroll, { capture: true }));
    } else {
      const [art, controls] = await Promise.all([artwork.boundingBox(), slider.boundingBox()]);
      assert.ok(art.x + art.width < controls.x, 'desktop artwork and controls sit side by side');
      assert.ok(art.y >= 50 && art.y + art.height <= height, 'long descriptions keep the artwork visible on open');
      assert.deepEqual(await dialog.boundingBox(), { x: 0, y: 0, width, height }, 'desktop player fills the viewport');
      await dialog.getByRole('slider', { name: 'Volume', exact: true }).fill('0.35');
      await page.waitForFunction(() => window.playingAudio.volume === 0.35);
      await capture('wide');
      await setScroll(500);
      await condensed.waitFor();
      const closeBox = await dialog.getByRole('button', { name: 'Close', exact: true }).boundingBox();
      assert.ok(closeBox.x > width - 80, 'Close stays at the top right after scrolling');
      await setScroll(0);
      await condensed.waitFor({ state: 'hidden' });
      const x = art.x + art.width / 2, y = art.y + 20;
      await touch('touchStart', [[x, y]]);
      await touch('touchMove', [[x, y + 180]]);
      await touch('touchEnd');
      await present();
    }
    // The chapter wheel: browsing and escaping never seek; a pick or a released drag does.
    await setScroll(0);
    await page.evaluate(() => { window.playingAudio.currentTime = 2; });
    const line = dialog.getByRole('combobox', { name: /^now: morning/ });
    const wheel = dialog.getByRole('listbox', { name: 'Tracklist' });
    const at = () => page.evaluate(() => window.playingAudio.currentTime);
    const before = await at();
    await line.click();
    await wheel.waitFor();
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(400);
    await capture('chapter-wheel');
    assert.equal(await wheel.getByRole('option', { selected: true }).getAttribute('aria-label'), '0:25, field');
    await page.keyboard.press('Escape');
    await wheel.waitFor({ state: 'hidden' });
    assert.ok(await dialog.isVisible(), 'Escape closes the wheel, not the player');
    assert.ok(Math.abs(await at() - before) < 3, 'escaping the wheel leaves playback alone');
    await line.click();
    // the wheel blooms open; a click mid-bloom lands on a row that is still moving
    await wheel.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
    await wheel.getByRole('option', { name: '1:00, porch' }).click();
    await wheel.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => window.playingAudio.currentTime >= 59.9);
    await dialog.getByText('now: porch', { exact: true }).waitFor();
    await setScroll(0);
    const box = await dialog.getByRole('combobox', { name: /^now: porch/ }).boundingBox();
    const [lx, ly] = [box.x + box.width / 2, box.y + box.height / 2];
    await touch('touchStart', [[lx, ly]]);
    await touch('touchMove', [[lx, ly + 20]]);
    await touch('touchMove', [[lx + 140, ly + 40]]);
    await touch('touchEnd');
    await wheel.waitFor({ state: 'hidden' });
    assert.ok(await at() >= 59.9, 'sliding off the wheel sideways cancels');
    await touch('touchStart', [[lx, ly]]);
    await touch('touchMove', [[lx, ly + 20]]);
    await touch('touchMove', [[lx, ly + 38]]);
    await touch('touchEnd');
    await page.waitForFunction(() => window.playingAudio.currentTime < 30);
    await dialog.getByText('now: field', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.ok(await opener.evaluate(node => node === document.activeElement), 'Escape returns focus to the dock');
    await continuity();
    // a track page draws the same tracklist: times start in one column and titles in the next, whatever their length
    await page.goto(`${origin}/track/${chaptered.id}`);
    const rows = page.getByTestId('track-notes').getByRole('listitem');
    await rows.first().waitFor();
    const starts = await rows.evaluateAll(rows => rows.map(row => [...row.querySelectorAll('span')].map(part => {
      const words = document.createRange();
      words.selectNodeContents(part);
      return Math.round(words.getBoundingClientRect().left);
    })));
    assert.equal(starts.length, 3);
    for (const start of starts) assert.deepEqual(start, starts[0], 'the tracklist lines up');
    assert.deepEqual(errors, []);
    console.log(`${width}px ${scheme}: player layout, tracklist, scrub, chapter wheel, gesture arbitration, Escape and continued audio passed`);
  } finally {
    await context.close();
  }
}

// A long tracklist rests on the chapters around the playing one, and opening it unrolls it in place. Beside the cover it
// never moves the controls from where a track without chapters has them, and never makes the sheet scroll.
async function tracklistKeepsItsPlace(browser, origin, width, height) {
  const beside = width >= 800;
  const list = Array.from({ length: 12 }, (_, index) => `${Math.floor(index / 6)}:${index % 6}0 part ${index + 1}`).join('\n');
  const plays = {};
  for (const [kind, description] of [['none', ''], ['long', list]]) {
    const { context, page, errors } = await setup(browser, width, height, { phone: !beside, scheme: 'dark' });
    try {
      const track = { ...tracks[1], metadata: { ...tracks[1].metadata, description, duration_seconds: 240 } };
      await page.route(url => url.hostname === 'api.plyr.fm' && method(url) === 'listTracks', route => route.fulfill({ json: { object: 'list', has_more: false, data: [track, ...tracks.slice(2)] } }));
      await page.route(url => url.hostname === 'api.plyr.fm' && method(url) === 'getTrack', route => route.fulfill({ json: { ...track, metadata: { ...track.metadata, tags: ['ambient'] } } }));
      await page.addInitScript(() => {
        const NativeAudio = window.Audio;
        window.createdAudio = [];
        window.Audio = class extends NativeAudio { constructor(...args) { super(...args); window.createdAudio.push(this); } };
      });
      await page.goto(origin);
      await page.getByTestId('home-track-row').first().getByRole('button', { name: /^Play / }).click();
      await page.waitForFunction(() => window.createdAudio.some(audio => audio.currentTime > 0 && !audio.paused));
      const seek = seconds => page.evaluate(to => { window.createdAudio.find(audio => !audio.paused).currentTime = to; }, seconds);
      await seek(41);
      await page.getByTestId('player-dock').getByRole('button', { name: 'Open now playing' }).click();
      const dialog = page.getByRole('dialog', { name: 'Now playing' });
      await dialog.getByRole('link', { name: 'ambient' }).waitFor();
      await page.waitForTimeout(700);
      const facts = () => dialog.evaluate(node => ({ scrolls: node.scrollHeight - node.clientHeight, play: Math.round(node.querySelector('.commands .toggle').getBoundingClientRect().top + node.scrollTop) }));
      plays[kind] = (await facts()).play;
      if (kind === 'none') continue;
      const section = dialog.getByTestId('now-playing-chapters');
      const seen = () => section.evaluate(node => {
        const view = node.querySelector('.view').getBoundingClientRect();
        return [...node.querySelectorAll('li')].filter(row => { const box = row.getBoundingClientRect(); return box.top >= view.top - 1 && box.bottom <= view.bottom + 1; }).map(row => row.querySelectorAll('span')[1].textContent);
      });
      const label = `${width}x${height}`;
      assert.deepEqual(await seen(), ['part 4', 'part 5', 'part 6'], `${label}: rests around the playing chapter`);
      if (beside) assert.equal((await facts()).scrolls, 0, `${label}: a long tracklist never makes the sheet scroll`);
      assert.equal(plays.long, plays.none, `${label}: a tracklist leaves the controls where they were`);
      await preview(page, { path: path.join(output, `${label}-tracklist.png`) });
      await seek(81);
      await page.waitForFunction(() => document.querySelector('[data-testid="now-playing-chapters"] [aria-current]')?.textContent.includes('part 9'));
      await page.waitForTimeout(700);
      assert.deepEqual(await seen(), ['part 8', 'part 9', 'part 10'], `${label}: follows the song`);
      await section.getByRole('button', { name: 'show all 12' }).click();
      await page.waitForTimeout(500);
      const open = await seen();
      assert.ok(open.includes('part 9') && open.length >= (beside ? 5 : 12), `${label}: opens around the playing chapter: ${open}`);
      if (beside) assert.equal((await facts()).scrolls, 0, `${label}: the open list scrolls inside itself, not the sheet`);
      await preview(page, { path: path.join(output, `${label}-tracklist-open.png`) });
      await section.getByRole('button', { name: 'show less' }).click();
      await page.waitForTimeout(500);
      assert.deepEqual(await seen(), ['part 8', 'part 9', 'part 10'], `${label}: folds back to the playing chapter`);
      assert.equal((await facts()).play, plays.none, `${label}: folding puts the controls back`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
  console.log(`${width}x${height}: a long tracklist rests, follows, opens and folds in place`);
}

(async () => {
  const origin = await serve();
  const browser = await chromium.launch();
  try {
    await dockAtTextSizes(browser, origin);
    await dockFollowsPress(browser, origin);
    const sizes = [[390, 760], [1280, 860], [1650, 1359]];
    await sideBySide(sizes.map(size => () => tracklistKeepsItsPlace(browser, origin, ...size)));
    // The dark phone also tests 150% text. Desktop themes only change the previews.
    for (const scheme of ['light', 'dark']) await verify(browser, origin, 390, scheme);
    for (const scheme of preview.schemes) await verify(browser, origin, 1280, scheme);
  } finally {
    await browser.close();
    close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
