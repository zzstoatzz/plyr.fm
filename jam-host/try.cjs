// The real iPhone app hosts a jam on two real jams servers, with a browser beside it as its guest.
// usage: node try.cjs <web checkout> <pictures folder> <simulator>. Needs the account server, Redis and the built jams service.
const http = require('node:http'), net = require('node:net'), fs = require('node:fs'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const [web, shots, device] = process.argv.slice(2);
const OLD = process.env.PART === 'OLD';
const scripts = path.resolve(web, 'apps/web/scripts');
const { chromium } = require(require.resolve('playwright', { paths: [scripts] }));
const { servers, person, sounding, silent, site } = require(scripts + '/check-jam-people.cjs');
const { fixtureAccounts } = require(scripts + '/pds-browser-fixture.cjs');
const { tracks } = require(scripts + '/fixture-catalog.cjs');
const { method, names, trackIdFromUri } = require(scripts + '/xrpc-fixture.cjs');
const LENGTH = 40;
const wait = ms => new Promise(done => setTimeout(done, ms));
const songs = tracks.map(track => ({ ...track, metadata: { ...track.metadata, title: 'song ' + track.metadata.title.match(/number (\d+)/)[1] }, record: { ...track.record, cid: 'bafyreib2rxk3rybk3aobmv5cjuql3bm2twh4jo5uxgf5kpqcsgz7soitae' } }));
// a tone, so there is something to hear
const rate = 22050, audio = Buffer.alloc(44 + rate * LENGTH * 2);
audio.write('RIFF', 0); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8); audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
audio.writeUInt32LE(rate, 24); audio.writeUInt32LE(rate * 2, 28); audio.writeUInt16LE(2, 32); audio.writeUInt16LE(16, 34); audio.write('data', 36); audio.writeUInt32LE(audio.length - 44, 40);
for (let at = 0; at < rate * LENGTH; at++) audio.writeInt16LE(Math.round(2000 * Math.sin(at / rate * 2 * Math.PI * 220)), 44 + at * 2);

let session, app, down = false, gap = 0, orders = [], hands = [], told = [];
const wires = new Set();
const read = request => new Promise(done => { const parts = []; request.on('data', part => parts.push(part)).on('end', () => done(Buffer.concat(parts))); });
function api(url, body) {
  const call = method(url), track = ['getTrack', 'getPlayback'].includes(call) ? songs.find(item => names(url, item.id)) : undefined;
  if (track && call === 'getPlayback') return { availability: { status: 'available', delivery: { url: 'http://localhost:5299/audio/' + track.record.rkey + '.wav' } } };
  if (track) return track;
  if (call === 'resolveTracks') { const ids = JSON.parse(body).uris.map(trackIdFromUri), data = songs.filter(item => ids.includes(item.id)); return { data, missing: ids.filter(id => !data.some(item => item.id === id)) }; }
  return { data: call === 'listTracks' ? songs : [], records: [], has_more: false };
}
const wire = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost:5299'), body = await read(request);
  const json = value => { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
  if (url.pathname === '/session') return json(session);
  if (url.pathname === '/app') {
    const said = JSON.parse(body); if (app) gap = Math.max(gap, said.at - app.at);
    for (const problem of said.problems) log('app said ' + problem);
    if (said.jam?.error && said.jam.error !== app?.jam?.error) log('the jam says on the phone: ' + said.jam.error);
    app = said; return json(orders.splice(0));
  }
  if (url.pathname === '/device') { if (url.searchParams.has('did')) told.push(url.searchParams.get('did')); return response.end(url.searchParams.has('did') ? '' : hands.shift() ?? ''); }
  if (url.pathname.startsWith('/audio/')) {
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? ''), start = range ? +range[1] : 0, end = range?.[2] ? Math.min(+range[2], audio.length - 1) : audio.length - 1;
    response.writeHead(range ? 206 : 200, { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': end - start + 1, ...(range ? { 'content-range': `bytes ${start}-${end}/${audio.length}` } : {}) });
    return response.end(audio.subarray(start, end + 1));
  }
  const [, host, rest] = /^\/at\/([^/]+)(\/.*)$/.exec(request.url) ?? [];
  if (!host) { response.writeHead(404); return response.end(); }
  if (host === 'api.plyr.fm') return json(api(new URL(rest, 'https://api.plyr.fm'), body));
  if (host === 'jams.next.plyr.fm' && down) return request.socket.destroy();
  const headers = { ...request.headers, 'x-forwarded-proto': 'https' }; delete headers.host; delete headers.connection;
  const port = { 'plc.directory': 5296, 'pds.fixture.test': 5197, 'jams.next.plyr.fm': 5311 }[host];
  const on = http.request({ host: '127.0.0.1', port, path: rest, method: request.method, headers }, async answer => { const out = { ...answer.headers }; delete out.connection; delete out['transfer-encoding']; const all = await read(answer); out['content-length'] = all.length; response.writeHead(answer.statusCode, out); response.end(all); });
  on.on('error', () => { response.writeHead(502); response.end(); }); on.end(body);
});
wire.on('upgrade', (request, socket, head) => {
  if (down) return socket.destroy();
  const on = net.connect(5311, '127.0.0.1', () => {
    on.write(`GET ${request.url} HTTP/1.1\r\n` + Array.from({ length: request.rawHeaders.length / 2 }, (_, at) => request.rawHeaders[at * 2] + ': ' + request.rawHeaders[at * 2 + 1]).join('\r\n') + '\r\n\r\n'); on.write(head);
    socket.pipe(on).pipe(socket);
  });
  wires.add(socket); const end = () => { wires.delete(socket); socket.destroy(); on.destroy(); };
  socket.on('error', end).on('close', end); on.on('error', end).on('close', end);
});

const lines = []; let failed = 0;
const log = words => { lines.push(words); console.log('TRY ' + new Date().toISOString().slice(11, 19) + ' ' + words); };
const check = (ok, words) => { if (!ok) failed++; log((ok ? 'PASS ' : 'FAIL ') + words); };
const until = async (test, seconds) => { const end = Date.now() + seconds * 1000; while (Date.now() < end) { try { const got = await test(); if (got) return got; } catch { /* not yet */ } await wait(200); } return false; };
const hand = async word => { const from = told.length; hands.push(word); const how = await until(() => told.slice(from).find(said => said.startsWith(word)), 30); if (how !== word + ' ok') log('hands: ' + word + ' -> ' + how); return how === word + ' ok'; };
const order = said => orders.push(said);
let picture = 0;
const photo = async (name, page) => { try { execFileSync('xcrun', ['simctl', 'io', device, 'screenshot', `${shots}/${String(++picture).padStart(2, '0')}-${name}-phone.png`], { stdio: 'ignore', timeout: 20000 }); } catch { /* without a phone */ } await page?.screenshot({ path: `${shots}/${String(picture).padStart(2, '0')}-${name}-laptop.png`, timeout: 15000 }).catch(() => {}); };
/** What the browser plays, and how far it is from the phone right now. */
const beside = page => page.evaluate(() => { const on = window.jamAudio.find(item => !item.paused); return { at: Date.now(), playing: !!on, position: (on ?? window.jamAudio.at(-1))?.currentTime ?? 0, title: document.querySelector('[data-testid="player-dock"] .title, [data-testid="player-dock"]')?.innerText.split('\n')[0] }; });
const song = said => Number(/(?:song|number) (\d+)/.exec(said ?? '')?.[1]);
/** Where the service has the jam at a time: everything here runs on one clock. */
const room = at => { const jam = app.jam; return jam ? Math.min(LENGTH, (jam.from + (jam.playing ? at - jam.since : 0)) / 1000) : NaN; };
const signed = number => (number >= 0 ? '+' : '') + number.toFixed(2);
/** How far each of them is from the jam, once a second. */
async function drift(page, what, times = 8) { const said = []; for (let turn = 0; turn < times; turn++) { const guest = await beside(page), phone = app; said.push(`${signed(phone.position - room(phone.at))}/${signed(guest.position - room(guest.at))}`); await wait(1000); } log(`${what}, seconds off the jam (phone/laptop): ${said.join(' ')}`); }
/** Both on this song, making sound, and at the same place. */
async function together(page, least, what, { phone = true, seconds = 20 } = {}) {
  const started = Date.now();
  let number = least;
  const got = await until(async () => { const guest = await beside(page); number = song(guest.title); if (!(number >= least)) return false; if (!guest.playing || guest.position < 0.3) return false;
    if (!phone) return { off: 0 };
    if (Date.now() - app.at > 1500 || !app.playing || song(app.title) !== number || app.position < 0.3) return false;
    const off = app.position + (guest.at - app.at) / 1000 - guest.position; return Math.abs(off) < 1.2 && { off }; }, seconds);
  const guest = await beside(page);
  check(!!got, `${what}: ${got ? `both on song ${number}${phone ? `, ${Math.abs(got.off).toFixed(2)} s apart` : ''}, after ${((Date.now() - started) / 1000).toFixed(1)} s` : `phone ${JSON.stringify({ title: app.title, playing: app.playing, position: app.position, heard: Date.now() - app.at, jam: app.jam, app: app.app })}, laptop ${JSON.stringify(guest)}`}`);
  if (phone) await drift(page, what, got ? 3 : 10);
  return got ? number : least;
}
/** Waits for the song that's on to end, by the laptop's own sound. */
const over = async page => { const { position } = await beside(page); await wait(Math.max(0, LENGTH - position) * 1000 + 300); };

/** A slow machine can lose a press that comes before the page is ready. */
async function signIn(who) {
  who.page.setDefaultTimeout(60000);
  for (let turn = 1; ; turn++) try { await who.page.goto(site + '/'); await who.signIn('/'); return; } catch (error) { if (turn === 3) throw error; log('signing in again'); }
}

// never waits forever: says how far it got and stops
setTimeout(() => { log('FAIL stuck for good: ' + JSON.stringify(app)); fs.writeFileSync(shots + '/result.txt', lines.join('\n') + '\n'); process.exit(1); }, 18 * 60000);
(async () => {
  const suffix = Date.now().toString(36), [ana, bo] = ['ana', 'bo'].map(name => name + '-' + suffix + '.test');
  const accounts = await fixtureAccounts([ana, bo].map(handle => handle.replace('.test', '')));
  const signed = await (await fetch('http://127.0.0.1:5197/xrpc/com.atproto.server.createSession', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: ana, password: accounts[ana].pass }) })).json();
  session = { did: signed.did, token: signed.accessJwt };
  const running = servers();
  setInterval(async () => { const from = Date.now(); await fetch('http://127.0.0.1:5197/xrpc/com.atproto.server.describeServer', { signal: AbortSignal.timeout(20000) }).catch(() => {}); const took = Date.now() - from; if (took > 3000) log(`the account server took ${took} ms`); }, 5000).unref();
  for (const port of [5311, 5312]) setInterval(async () => { const from = Date.now(); await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(20000) }).catch(() => {}); const took = Date.now() - from; if (took > 3000) log(`jams server ${port} took ${took} ms`); }, 5000).unref();
  setInterval(() => { const from = Date.now(); setTimeout(() => { const late = Date.now() - from - 500; if (late > 2000) log(`this whole machine stood still for ${late} ms, load ${require('node:os').loadavg()[0].toFixed(1)}`); }, 500); }, 1000).unref(); await wait(1000); wire.listen(5299);
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const desk = { viewport: { width: 1100, height: 800 }, colorScheme: 'light' };
  const host = accounts[ana].did, link = key => '/jam/' + encodeURIComponent(host + '~' + key);
  try {
    check(!!await until(() => app?.did === host, 240), 'the app opened, signed in as the host');
    const guest = await person(browser, accounts, bo, 5312, desk), page = guest.page;
    await signIn(guest);
    const laptop = await person(browser, accounts, ana, 5311, desk);
    await signIn(laptop); await laptop.page.goto('about:blank');
    check(!!await until(() => hand('open'), 240), 'the hands are ready'); await wait(3000);
    for (let turn = 1; turn < 4; turn++) { order({ do: 'play', ids: songs.map(song => song.id) }); if (await until(() => app.playing && app.position > 0.5, 25)) break; log('no sound yet: ' + JSON.stringify(app)); }
    check(app.playing && app.position > 0.5, 'the phone plays song 1');
    order({ do: 'jam', key: 'first' + suffix });
    check(!!await until(() => app.jam?.phase === 'connected' && app.jam.playing, 30), 'the phone hosts a jam');
    await guest.go(site + link('first' + suffix)); await page.getByRole('button', { name: 'join', exact: true }).click();
    await page.getByText('ana is hosting', { exact: true }).waitFor(); await photo('joined', page);
    let on = app.jam.index + 1;
    on = await together(page, on, 'the laptop joined');
    await over(page); on++;
    on = await together(page, on, 'the song ran out, app open'); await photo('ran-out', page);

    await hand('home'); await wait(3000); gap = 0;
    await over(page); on++;
    on = await together(page, on, 'the song ran out, app in the background');
    await over(page); on++;
    on = await together(page, on, 'and the next one too, still in the background'); log(`longest the phone was silent on the wire in the background: ${gap} ms (${app.app})`);
    await hand('open'); await wait(1500);

    await hand('lock'); await wait(3000); gap = 0; await photo('locked', page);
    await over(page); on++;
    on = await together(page, on, 'the song ran out, phone locked'); log(`longest the phone was silent on the wire while locked: ${gap} ms (${app.app})`);
    await hand('unlock'); await wait(2000); on = await together(page, on, 'unlocked'); await photo('unlocked', page);

    // the phone loses its connection a little before the song ends, and gets it back in the middle of the next
    const { position } = await beside(page); await wait(Math.max(0, LENGTH - 8 - position) * 1000);
    down = true; for (const one of wires) one.destroy(); log('the phone lost its connection');
    await over(page); on++;
    if (!OLD) on = await together(page, on, 'the jam went on for the laptop', { phone: false, seconds: 12 });
    await wait(4000); down = false; log('it is back');
    if (OLD) on = (await until(() => app.jam?.phase === 'connected', 30), app.jam.index + 1);
    on = await together(page, on, 'the phone has its connection back', { seconds: 30 }); await photo('back', page);

    // stopped at the end of a song: a press of play on the phone
    order({ do: 'pause' }); await until(async () => !app.playing && !(await beside(page)).playing, 10);
    order({ do: 'seek', to: LENGTH }); await until(() => app.position > LENGTH - 0.6, 10); await wait(1000); await photo('at-the-end', page);
    await hand('tap:Play');
    on = on < songs.length ? on + 1 : on; on = await together(page, on, 'pressed play on the phone at the end of a song');
    await photo('played-on', page);
    { // and at the end of the last one, which starts over
      while (app.jam.index < songs.length - 1) { const from = app.jam.index; order({ do: 'next' }); if (!await until(() => app.jam.index > from, 15)) break; }
      await together(page, songs.length, 'skipped to the last song');
      order({ do: 'pause' }); await until(async () => !app.playing && !(await beside(page)).playing, 10);
      order({ do: 'seek', to: LENGTH }); await until(() => app.position > LENGTH - 0.6, 10); await wait(1000);
      await hand('tap:Play'); await together(page, songs.length, 'pressed play at the end of the last song');
      check(room(Date.now()) < 38, 'and the jam itself started it over');
    }

    // the host starts another jam on a laptop: one jam, so the phone and the guest go along
    const own = laptop.page; await own.goto(site + '/');
    await own.getByTestId('home-track-row').first().getByRole('button', { name: /^play/i }).click(); await sounding(own);
    if (!await own.getByRole('button', { name: 'Start a jam', exact: true }).isVisible()) await own.getByTestId('player-dock').getByRole('button', { name: 'Queue', exact: true }).click();
    await laptop.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: site });
    await own.getByRole('button', { name: 'Start a jam', exact: true }).click();
    await own.getByRole('dialog', { name: /jam/ }).getByRole('button', { name: /public jam/ }).click();
    await own.getByRole('dialog', { name: /jam/ }).getByRole('status').filter({ hasText: /link copied/ }).waitFor();
    const second = decodeURIComponent(new URL(await own.evaluate(() => navigator.clipboard.readText())).pathname).split('~')[1];
    check(second !== 'first' + suffix, 'the laptop started a second jam');
    check(!!await until(() => page.url().includes(second), 20), 'the guest went along to it');
    if (OLD) { check(!!await until(() => !app.playing, 15), 'build 79 stops playing the jam that ended'); log('build 79 in a jam that ended: ' + JSON.stringify(app.jam)); await photo('old-ended', page); }
    else { check(!!await until(() => app.jam?.key === second && app.jam.phase === 'connected' && app.playing, 20), 'the phone went along to it: ' + JSON.stringify(app.jam)); await photo('second-jam', page); await own.close(); await wait(7000);
      check(!!await until(async () => { const guest = await beside(page); return guest.playing && app.playing && Math.abs(app.position + (guest.at - app.at) / 1000 - guest.position) < 1.2; }, 15), 'phone and guest are together in it');
      // the host leaves on the phone: over for everyone
      order({ do: 'leave' });
      check(!!await until(() => page.getByText('the music stopped and everyone went home.').isVisible(), 20), 'the host left on the phone, and the guest sees that the jam is over');
      check(!(await beside(page)).playing, 'and hears nothing'); await photo('over', page); }
    if (!OLD) { order({ do: 'expand' }); await wait(6000); await photo('now-playing'); }
    for (const error of guest.errors) check(false, 'the guest’s page broke: ' + error);
  } catch (error) { check(false, 'stopped: ' + error.stack); await photo('stopped'); }
  hands.push('end'); await wait(3000);
  log(failed ? failed + ' FAILED' : 'ALL PASSED');
  fs.writeFileSync(shots + '/result.txt', lines.join('\n') + '\n');
  await browser.close(); for (const child of running) child.kill('SIGTERM'); process.exit(0);
})();
