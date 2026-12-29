// The browser tab names the song while it plays here and the page otherwise, with nothing else in between.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { tracks, setup, serve, close } = require('./fixture-catalog.cjs');

const song = index => `${tracks[index].metadata.title} · replyomatic · plyr.fm`;

(async () => {
  const origin = await serve();
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const { context, page, errors } = await setup(browser, 1280);
  try {
    await page.addInitScript(() => {
      const NativeAudio = window.Audio;
      window.media = [];
      window.Audio = class extends NativeAudio { constructor(...args) { super(...args); window.media.push(this); } };
      window.titles = [];
      new MutationObserver(() => { if (window.titles.at(-1) !== document.title) window.titles.push(document.title); })
        .observe(document, { subtree: true, childList: true, characterData: true });
    });
    const says = title => page.waitForFunction(title => document.title === title, title);
    // every title shown from one song to the next
    const nextSong = async act => {
      const from = await page.title();
      await page.evaluate(() => { window.titles = [document.title]; });
      await act();
      await page.waitForFunction(from => document.title !== from && window.media.some(media => !media.paused && !media.ended && media.currentTime > 0 && media.currentTime < 5), from);
      return page.evaluate(() => window.titles);
    };
    const dock = page.getByTestId('player-dock');
    const press = name => dock.getByRole('button', { name, exact: true }).click();
    const finish = () => page.evaluate(() => { const audio = window.media.find(media => !media.paused); audio.currentTime = audio.duration - 0.3; });

    await page.goto(origin);
    await says('plyr.fm');
    await page.getByTestId('home-track-row').first().getByRole('button', { name: /^Play / }).click();
    await says(song(0));

    // another page keeps the song's name; pausing there gives the page's
    await page.locator('a[href="/library"]').first().click();
    await page.waitForURL('**/library');
    await page.getByRole('heading', { name: 'library', exact: true }).first().waitFor();
    assert.equal(await page.title(), song(0));
    await press('Pause');
    await says('library · plyr.fm');
    await press('Play');
    await says(song(0));

    // from one song to the next, pressed or by itself, the page's name never shows
    const songs = new Set(tracks.map((_, index) => song(index)));
    for (const [how, act] of [['next', () => press('Next track')], ['the end of the song', finish]]) {
      const titles = await nextSong(act);
      assert.ok(titles.length === 2 && titles.every(title => songs.has(title)), `${how}: ${titles.join(' | ')}`);
    }

    // a track's own page says the same thing paused as playing
    await page.goto(`${origin}/track/${tracks[4].id}`);
    await says(song(4));

    assert.deepEqual(errors, []);
    console.log('tab title: the song while it plays, the page when it does not');
  } finally {
    await context.close();
    await browser.close();
    close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
