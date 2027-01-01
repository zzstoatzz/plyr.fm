// A song whose connection drops partway, or before it starts, goes on by itself, unless it was paused meanwhile, and says so when it can't.
const assert = require('node:assert/strict');
const http = require('node:http');
const { mkdir } = require('node:fs/promises');
const path = require('node:path');
const preview = require('./preview.cjs');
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

/** A page whose songs play from an audio server of our own; `line.up` is whether plyr.fm answers where a song's audio is. */
async function listen(browser, origin, name, phone) {
  const audio = await audioServer(), line = { up: true, asked: 0 };
  const { context, page, errors } = await setup(browser, phone ? 390 : 1280, 844, { phone });
  await page.addInitScript(() => {
    const Real = window.Audio;
    window.Audio = function () { const made = new Real(); made.muted = true; window.heard = made; return made; };
  });
  await page.route('https://api.plyr.fm/xrpc/fm.plyr.unspecced.getPlayback?**', route => {
    line.asked++;
    if (!line.up) return route.abort('internetdisconnected');
    const uri = new URL(route.request().url()).searchParams.get('uri'), track = tracks.find(({ record }) => record.uri === uri) ?? tracks[0];
    return route.fulfill({ json: { object: 'playback', track_id: track.id, record: track.record,
      availability: { status: 'available', delivery: { url: `${audio.url}?${track.id}`, media_type: 'audio/wav' } } } });
  });
  // the tracks are still listed
  await page.route('https://api.plyr.fm/xrpc/fm.plyr.unspecced.resolveTracks**', route => route.fulfill({ json: { data: tracks, missing: [] } }));
  await page.goto(origin);
  const press = track => page.getByTestId('home-track-row').getByRole('button', { name: 'Play ' + track.metadata.title }).first().click();
  const dock = page.getByTestId('player-dock');
  const heard = () => page.evaluate(() => ({ at: window.heard.currentTime, paused: window.heard.paused, src: window.heard.src }));
  const shot = words => preview(page, { path: path.join(output, `${name}-${words}.png`) });
  return { audio, line, page, press, dock, heard, shot, done: async () => { assert.deepEqual(errors, []); await context.close(); audio.close(); } };
}
async function breakOff(...args) {
  const made = await listen(...args), { page, audio, press } = made;
  await press(tracks[0]);
  await page.waitForFunction(() => window.heard && window.heard.currentTime > 1);
  audio.set('cut');
  // the browser asks again a few times itself before it says anything
  await page.waitForFunction(() => window.heard.paused || window.heard.error, undefined, { timeout: 40_000 });
  return made;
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
  },
  /** nothing answers when the song is pressed: neither where its audio is, nor the audio itself */
  async unasked(browser, origin, phone) { await neverStarted(browser, origin, 'unasked', phone, ({ line }, up) => { line.up = up; }); },
  async unloaded(browser, origin, phone) { await neverStarted(browser, origin, 'unloaded', phone, ({ audio }, up) => audio.set(up ? 'open' : 'cut')); },
  async 'unasked, paused'(browser, origin) { await neverStarted(browser, origin, 'unasked-paused', false, ({ line }, up) => { line.up = up; }, true); },
  async 'unloaded, paused'(browser, origin) { await neverStarted(browser, origin, 'unloaded-paused', false, ({ audio }, up) => audio.set(up ? 'open' : 'cut'), true); },
  async another(browser, origin) {
    const { line, page, press, heard, done } = await listen(browser, origin, 'another', false);
    line.up = false;
    await press(tracks[0]);
    await page.waitForTimeout(1_500);
    line.up = true;
    await press(tracks[1]);
    await playing(page);
    await page.waitForTimeout(8_000);
    assert.ok((await heard()).src.endsWith(tracks[1].id), 'the song waiting before it never takes over');
    await done();
  },
  async never(browser, origin) {
    const { audio, page, press, shot, done } = await listen(browser, origin, 'never', false);
    audio.set('cut');
    await press(tracks[0]);
    await page.getByText('could not load this audio').first().waitFor({ timeout: 60_000 });
    await shot('gave-up');
    audio.set('open');
    await page.getByTestId('player-dock').getByRole('button', { name: /^(play|resume)/i }).first().click();
    await playing(page);
    await done();
  }
};
async function neverStarted(browser, origin, name, phone, line, paused = false) {
  const made = await listen(browser, origin, `${name}-${phone ? 390 : 1280}`, phone), { page, press, dock, heard, shot, done } = made;
  line(made, false);
  await press(tracks[0]);
  await page.waitForTimeout(3_000);
  await shot('waiting');
  assert.equal(await page.getByText(/could not (load|start)|can't be reached/).count(), 0, 'not an error yet');
  if (paused) await dock.getByRole('button', { name: /^pause/i }).first().click();
  line(made, true);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  if (paused) {
    await page.waitForTimeout(12_000);
    const now = await heard();
    assert.ok(now.paused && now.at === 0, 'a song paused before it started stays paused');
    await dock.getByRole('button', { name: /^(play|resume)/i }).first().click();
  }
  await playing(page, 5_000);
  await shot('playing');
  await done();
}

(async () => {
  await mkdir(output, { recursive: true });
  const origin = process.env.NEXT_WEB_URL || await serve();
  const browser = await chromium.launch();
  try {
    const waiting = process.env.ONLY?.split(';').map(name => [name]) ?? [['back', false], ['back', true], ['gone'], ['never'], ['paused'], ['online'], ['another'],
      ['unasked', false], ['unasked', true], ['unloaded', false], ['unloaded', true], ['unasked, paused'], ['unloaded, paused']];
    const failed = [];
    // Each page needs a renderer and audio threads, even in a single CI lane.
    const workers = Math.min(4, require('node:os').availableParallelism());
    await Promise.all(Array.from({ length: workers }, async () => {
      for (let next; (next = waiting.shift());) {
        const [name, phone] = next;
        try { await checks[name](browser, origin, phone); console.log('ok', name); }
        catch (error) { console.log('failed', name, error.message.slice(0, 300)); failed.push(`${name}: ${error.message}`); }
      }
    }));
    assert.deepEqual(failed, []);
  } finally { await browser.close(); close(); }
  console.log('a dropped connection: the song goes on by itself, stays paused when paused, and says so when it is gone');
})().catch(error => { console.error(error); process.exit(1); }); // a failed check leaves its audio server open
