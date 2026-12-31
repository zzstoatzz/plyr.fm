// A song whose connection drops partway goes on from there by itself, unless it was paused meanwhile, and says so when it can't.
const assert = require('node:assert/strict');
const http = require('node:http');
const { mkdir } = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { tracks, setup, serve, close } = require('./fixture-catalog.cjs');
const output = process.env.SCREENS_OUTPUT || '/tmp/plyr-dropped-audio';

const second = 44_100 * 2, seconds = 60, wav = Buffer.alloc(44 + second * seconds);
wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(44_100, 24);
wav.writeUInt32LE(second, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);

/** `limited` sends the first 5 seconds and holds the rest, `cut` drops every connection and refuses new ones. */
function audioServer() {
  const sockets = new Set(), state = { mode: 'limited', refused: 0, set(mode) { state.mode = mode; if (mode === 'cut') for (const socket of sockets) socket.destroy(); } };
  const server = http.createServer((request, response) => {
    if (state.mode === 'cut') { state.refused++; request.socket.destroy(); return; }
    const range = /bytes=(\d+)-/.exec(request.headers.range ?? ''), from = range ? Number(range[1]) : 0, cap = second * 5;
    response.writeHead(range ? 206 : 200, { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'access-control-allow-origin': '*',
      'content-length': wav.length - from, ...(range && { 'content-range': `bytes ${from}-${wav.length - 1}/${wav.length}` }) });
    if (state.mode === 'limited') { if (from < cap) response.write(wav.subarray(from, cap)); return; }
    response.end(wav.subarray(from));
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(Object.assign(state, { url: `http://127.0.0.1:${server.address().port}/audio.wav`, close: () => { state.set('cut'); server.close(); } }))));
}

async function breakOff(browser, origin, name, phone) {
  const audio = await audioServer();
  const { context, page, errors } = await setup(browser, phone ? 390 : 1280, 844, { phone });
  await page.addInitScript(() => {
    const Real = window.Audio;
    window.Audio = function () { const made = new Real(); made.muted = true; window.heard = made; return made; };
  });
  await page.route('https://api.plyr.fm/xrpc/fm.plyr.unspecced.getPlayback?**', route => route.fulfill({ json: { object: 'playback', track_id: tracks[0].id, record: tracks[0].record,
    availability: { status: 'available', delivery: { url: audio.url, media_type: 'audio/wav' } } } }));
  // the track is still listed
  await page.route('https://api.plyr.fm/xrpc/fm.plyr.unspecced.resolveTracks**', route => route.fulfill({ json: { data: [tracks[0]], missing: [] } }));
  await page.goto(origin);
  await page.getByTestId('home-track-row').first().getByRole('button', { name: 'Play ' + tracks[0].metadata.title }).click();
  await page.waitForFunction(() => window.heard && window.heard.currentTime > 1);
  audio.set('cut');
  // the browser asks again a few times itself before it says anything
  await page.waitForFunction(() => window.heard.paused || window.heard.error, undefined, { timeout: 40_000 });
  const dock = page.getByTestId('player-dock');
  const heard = () => page.evaluate(() => ({ at: window.heard.currentTime, paused: window.heard.paused }));
  const shot = words => page.screenshot({ path: path.join(output, `${name}-${words}.png`) });
  return { audio, page, dock, heard, shot, done: async () => { assert.deepEqual(errors, []); await context.close(); audio.close(); } };
}
const playing = (page, timeout = 30_000) => page.waitForFunction(() => !window.heard.paused && window.heard.currentTime > 0 && window.heard.readyState >= 3, undefined, { timeout });
const near = at => assert.ok(at > 3 && at < 9, `it goes on from about 5 s, not ${at}`);

const checks = {
  async back(browser, origin, phone) {
    const { audio, page, dock, heard, shot, done } = await breakOff(browser, origin, `back-${phone ? 390 : 1280}`, phone);
    await page.waitForTimeout(3_000);
    await shot('gone');
    assert.equal(await dock.getByText('could not load this audio').count(), 0, 'a short drop is not an error');
    assert.ok(audio.refused > 0);
    audio.set('open');
    await playing(page);
    near((await heard()).at);
    await shot('back');
    const { at } = await heard();
    await page.waitForTimeout(2_000);
    assert.ok((await heard()).at > at + 1, 'and keeps going');
    await done();
  },
  async paused(browser, origin) {
    const { audio, page, dock, heard, shot, done } = await breakOff(browser, origin, 'paused', false);
    await dock.getByRole('button', { name: /^pause/i }).first().click();
    audio.set('open');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(12_000);
    assert.equal((await heard()).paused, true, 'a song paused while it waited stays paused');
    await shot('still-paused');
    await dock.getByRole('button', { name: /^(play|resume)/i }).first().click();
    await playing(page);
    near((await heard()).at);
    await done();
  },
  async online(browser, origin) {
    const { audio, page, heard, done } = await breakOff(browser, origin, 'online', false);
    await page.waitForTimeout(6_000); // into the longer waits
    audio.set('open');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await playing(page, 2_500);
    near((await heard()).at);
    await done();
  },
  async gone(browser, origin) {
    const { audio, page, heard, shot, done } = await breakOff(browser, origin, 'gone', false);
    await page.getByText('could not load this audio').first().waitFor({ timeout: 60_000 });
    await shot('gave-up');
    audio.set('open');
    await page.getByTestId('player-dock').getByRole('button', { name: /^(play|resume)/i }).first().click();
    await playing(page);
    near((await heard()).at);
    await done();
  }
};

(async () => {
  await mkdir(output, { recursive: true });
  const origin = process.env.NEXT_WEB_URL || await serve();
  const browser = await chromium.launch();
  try {
    const runs = await Promise.allSettled([['back', false], ['back', true], ['paused'], ['online'], ['gone']].map(async ([name, phone]) => {
      try { await checks[name](browser, origin, phone); console.log('ok', name); } catch (error) { console.log('failed', name, error.message.slice(0, 300)); error.message = `${name}: ${error.message}`; throw error; }
    }));
    const failed = runs.filter(run => run.status === 'rejected').map(run => run.reason.message);
    assert.deepEqual(failed, []);
  } finally { await browser.close(); close(); }
  console.log('a dropped connection: the song goes on by itself, stays paused when paused, and says so when it is gone');
})().catch(error => { console.error(error); process.exitCode = 1; });
