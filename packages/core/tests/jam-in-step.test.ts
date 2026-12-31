import assert from 'node:assert/strict';
import test, { mock, type TestContext } from 'node:test';
import type { Track } from '../src/api.ts';
import type { JamSocket } from '../src/jam-connection.ts';
import { JamAccessDenied } from '../src/jam-space.ts';
import { createJamPlayback, type ActiveJam, type JamPlaybackTarget } from '../src/jam-playback.ts';

const host = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const track = {
  object: 'track', id: 'trk_mix', record: { uri: 'at://' + host + '/fm.plyr.track/mix', cid: 'cid', collection: 'fm.plyr.track', rkey: 'mix', revision: null },
  metadata: { title: 'mix', duration_seconds: 1990, created_at: '', description: null, album: null },
  artist: { did: host, profile: null }, media: {}, access: { visibility: 'public' }, metrics: { play_count: 0, like_count: 0 },
} as unknown as Track;

/** One device in a jam, with a server that keeps the time, a speaker that takes a while to start, and a network that can go away. */
async function device(t: TestContext, did: string, { startsAfter = 500, loadsIn = 0 } = {}) {
  let clock = 0, slept = 0, at = 0, playing = false, soundsFrom = 0, silent = 0, blocked = false, stopped = false;
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const now = mock.method(performance, 'now', () => clock);
  const wall = Date.now(), server = () => clock + slept;
  let room = { playing: true, positionMs: 80_000, updatedAtMs: 0, revision: 1 }, queue: Track[] = [], jam: ActiveJam | undefined;
  const jumps: number[] = [], sockets: JamSocket[] = [], seen: (boolean | undefined)[] = [];
  const say = (message: unknown) => { const socket = sockets.at(-1); if (socket?.readyState === 1) socket.onmessage?.call(socket as never, { data: JSON.stringify(message) } as never); };
  const tell = () => say({ type: 'state', serverTimeMs: wall + server(), state: { epoch: 'e', occurrence: 1, index: 0, queue: [{ id: track.id, uri: track.record.uri, cid: 'cid', durationMs: 1_990_000 }], ...room, updatedAtMs: wall + room.updatedAtMs } });
  const where = () => (room.positionMs + (room.playing ? server() - room.updatedAtMs : 0)) / 1000;
  const change = (next: Partial<typeof room>) => { room = { playing: room.playing, positionMs: Math.round(where() * 1000), ...next, updatedAtMs: server(), revision: room.revision + 1 }; tell(); };
  const waiting: { due: number; run(): void }[] = [];
  const target = (): JamPlaybackTarget => ({
    queue, index: 0, current: queue[0], ready: queue.length > 0, buffering: false, position: () => at, playing: () => playing,
    load: tracks => new Promise(resolve => waiting.push({ due: clock + loadsIn, run() { queue = tracks; resolve(true); } })), loaded: async () => {},
    seek: async to => { at = to; jumps.push(to); soundsFrom = clock + startsAfter; },
    play: () => { if (blocked || playing) return; playing = true; soundsFrom = clock + startsAfter; }, pause: () => { playing = false; },
    setQueue: tracks => { queue = tracks; }, clear: () => {},
  });
  const controls = createJamPlayback({ admitTo: async () => ({ ticket: '', websocketUrl: 'ws://jam' }), ended() {}, target, did, track: async () => track, changed: value => { jam = value; seen.push(value?.pausing); },
    socket: () => {
      const socket = { readyState: 1, close() { socket.readyState = 3; }, send(value: string) {
        const said = JSON.parse(value) as { type?: string; id: string; action?: string };
        waiting.push({ due: clock + 40, run() {
          if (socket !== sockets.at(-1)) return;
          if (said.type === 'ping') { say({ type: 'pong', id: said.id, serverTimeMs: wall + server() - 20 }); return; }
          const already = (said.action === 'play') === room.playing;
          if (!already) change({ playing: said.action === 'play' });
          say({ type: 'result', id: said.id, outcome: already ? 'noop' : 'applied' });
        } });
      } } as unknown as JamSocket;
      sockets.push(socket);
      waiting.push({ due: clock + 40, run() { socket.onopen?.call(socket as never, new Event('open')); tell(); } });
      return socket;
    } });
  const settle = async () => { for (let turn = 0; turn < 30; turn++) await Promise.resolve(); };
  async function run(seconds: number) {
    for (let step = 0; step < seconds * 20; step++) {
      clock += 50; t.mock.timers.tick(50);
      if (playing && !stopped && clock > soundsFrom) at += 0.05; else if (room.playing) silent += 50;
      for (const due of waiting.splice(0)) { if (due.due <= clock) due.run(); else waiting.push(due); }
      await settle();
      if (step % 5 === 0) controls.observe();
      await settle();
    }
  }
  controls.join({ host, key: 'k', admit: async () => ({ ticket: '', websocketUrl: 'ws://jam' }) });
  t.after(() => { controls.close(); now.mock.restore(); });
  return {
    controls, run, change, jumps, seen, jam: () => jam, off: () => Math.abs(where() - at), playing: () => playing, room: () => room,
    quiet: () => { const was = silent; silent = 0; return was; },
    /** The app is put to sleep: no code runs, no sound, the connection dies, and its clock may stand still with it. */
    async sleep(seconds: number, clockToo: boolean, meanwhile?: () => void) {
      playing = false; sockets.at(-1)!.readyState = 3 as never;
      meanwhile?.();
      if (clockToo) slept += seconds * 1000; else clock += seconds * 1000;
      const socket = sockets.at(-1)!; socket.onclose?.call(socket as never, { code: 1006, reason: '' } as never);
      await settle();
    },
    lose: async () => { const socket = sockets.at(-1)!; socket.readyState = 3 as never; socket.onclose?.call(socket as never, { code: 1006, reason: '' } as never); await settle(); },
    block: (value: boolean) => { blocked = value; }, stall: (value: boolean) => { stopped = value; }, stopOutside: () => { playing = false; },
  };
}

for (const [who, did] of [['host', host], ['guest', 'did:plc:guest']] as const) {
  const near = 0.36;
  test(`${who}: joining is one jump, or one more to learn how slow this device is, and then it stays`, async t => {
    const d = await device(t, did, { startsAfter: 900, loadsIn: 2_000 });
    await d.run(60);
    assert.ok(d.jumps.length <= 2, `${d.jumps.length} jumps`); assert.ok(d.off() < near, `${d.off()} s off`);
  });

  for (const clockToo of [true, false]) test(`${who}: back from sleep${clockToo ? ', with a clock that stood still' : ''}, then paused and played: in step, no looping`, async t => {
    const d = await device(t, did);
    await d.run(20);
    await d.sleep(80, clockToo); await d.run(10);
    assert.ok(d.playing() && d.off() < near, `${d.off()} s off after coming back`);
    const before = d.jumps.length;
    d.controls.setPlaying(false); await d.run(2);
    assert.equal(d.room().playing, false); assert.ok(d.off() < near);
    d.controls.setPlaying(true); await d.run(30);
    assert.ok(d.jumps.length - before <= 2, `${d.jumps.length - before} jumps after play: ${d.jumps.slice(before)}`);
    assert.ok(d.off() < near, `${d.off()} s off`);
  });

  test(`${who}: coming back to a jam that was paused meanwhile stays quiet, at its place`, async t => {
    const d = await device(t, did);
    await d.run(20);
    await d.sleep(30, true, () => d.change({ playing: false })); await d.run(5);
    assert.equal(d.playing(), false); assert.ok(d.off() < near);
  });

  test(`${who}: losing the connection for a moment is not heard`, async t => {
    const d = await device(t, did);
    await d.run(20); const before = d.jumps.length; d.quiet();
    for (let time = 0; time < 4; time++) { await d.lose(); await d.run(10); }
    assert.equal(d.jumps.length, before); assert.equal(d.quiet(), 0); assert.ok(d.off() < near);
  });

  test(`${who}: someone else pausing and playing, slowly or by accident twice in a second`, async t => {
    const d = await device(t, did);
    await d.run(20);
    for (const pause of [3, 0.3, 0.3, 1]) { d.change({ playing: false }); await d.run(pause); d.change({ playing: true }); await d.run(0.4); }
    const before = d.jumps.length; await d.run(30);
    assert.ok(d.jumps.length - before <= 1); assert.ok(d.off() < near, `${d.off()} s off`);
  });

  test(`${who}: the jam being moved is one jump`, async t => {
    const d = await device(t, did);
    await d.run(20); const before = d.jumps.length;
    d.change({ positionMs: 900_000 }); await d.run(20);
    assert.equal(d.jumps.length - before, 1); assert.ok(d.off() < near);
  });

  test(`${who}: this device's sound stalling for four seconds is caught up with once`, async t => {
    const d = await device(t, did);
    await d.run(40); const before = d.jumps.length;
    d.stall(true); await d.run(4); d.stall(false); await d.run(20);
    assert.equal(d.jumps.length - before, 1); assert.ok(d.off() < near);
  });

  test(`${who}: sound stopped from outside, like a phone call, starts again at the jam's place and not its own`, async t => {
    const d = await device(t, did);
    await d.run(20); d.stopOutside(); await d.run(30);
    const before = d.jumps.length;
    d.controls.toggle(); await d.run(10);
    assert.ok(d.playing()); assert.equal(d.jumps.length - before, 1); assert.ok(d.off() < near);
    assert.equal(d.room().playing, true, 'nobody else is paused by it');
  });

  test(`${who}: pausing says so until the jam does`, async t => {
    const d = await device(t, did);
    await d.run(10); d.seen.length = 0;
    d.controls.setPlaying(false);
    assert.equal(d.jam()!.state!.playing, true); assert.equal(d.jam()!.pausing, true);
    await d.run(1);
    assert.equal(d.jam()!.state!.playing, false); assert.equal(d.jam()!.pausing, undefined);
  });
}

/** A jam of two songs and its service, which takes the first to ask. Devices play along until their song ends. */
async function party(t: TestContext, dids: string[], asleep: string[]) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let clock = 0; const now = mock.method(performance, 'now', () => clock), wall = Date.now();
  t.after(() => now.mock.restore());
  const second = { ...track, id: 'trk_two', record: { ...track.record, uri: 'at://' + host + '/fm.plyr.track/two' } } as Track;
  const songs = [track, second].map(song => ({ id: song.id, uri: song.record.uri, cid: 'cid', durationMs: 60_000 }));
  let room = { epoch: 'e', revision: 1, occurrence: 1, index: 0, queue: songs, playing: true, positionMs: 0, updatedAtMs: wall };
  const outcomes: string[] = [], errors: string[] = [];
  const devices = dids.map(did => {
    const socket = { readyState: 1, close() {}, send(value: string) {
      const said = JSON.parse(value);
      if (said.type === 'ping') { setTimeout(() => say({ type: 'pong', id: said.id, serverTimeMs: wall + clock }), 40); return; }
      setTimeout(() => {
        const taken = said.occurrence === room.occurrence;
        // as the service's own transition does
        if (taken) { const position = Math.min(60_000, room.positionMs + (room.playing ? wall + clock - room.updatedAtMs : 0));
          const index = said.action === 'selectTrack' ? said.index : said.action === 'play' && position >= 59_750 ? Math.min(room.index + 1, room.queue.length - 1) : room.index;
          const again = index !== room.index || said.action === 'play' && position >= 59_750;
          room = { ...room, index, playing: said.action === 'selectTrack' ? said.playing ?? room.playing : said.action === 'play', occurrence: room.occurrence + Number(again), revision: room.revision + 1, positionMs: again ? 0 : position, updatedAtMs: wall + clock }; }
        outcomes.push(taken ? 'applied' : 'conflict');
        if (taken) for (const device of devices) device.say({ type: 'state', state: room, serverTimeMs: wall + clock });
        say({ type: 'result', id: said.id, outcome: outcomes.at(-1), state: room, serverTimeMs: wall + clock });
      }, 40);
    } } as unknown as JamSocket;
    const say = (message: unknown) => socket.onmessage?.call(socket as never, { data: JSON.stringify(message) } as never);
    let queue: Track[] = [];
    const jam = createJamPlayback({ admitTo: async () => ({ ticket: '', websocketUrl: 'ws://jam' }), ended() {}, did, socket: () => socket, track: async id => id === track.id ? track : second, changed: value => { if (value?.error) errors.push(value.error); },
      target: () => ({ queue, index: 0, current: queue[0], ready: queue.length > 0, buffering: false, position: () => 0, playing: () => true, load: async tracks => { queue = tracks; return true; },
        loaded: async () => {}, seek: async () => {}, play() {}, pause() {}, setQueue() {}, clear() {} }) });
    jam.join({ host, key: 'k', admit: async () => ({ ticket: '', websocketUrl: 'ws://jam' }) });
    t.after(() => jam.close());
    return { jam, say, open: () => socket.onopen?.call(socket as never, new Event('open')), did };
  });
  const settle = async () => { for (let turn = 0; turn < 30; turn++) await Promise.resolve(); };
  await settle(); for (const device of devices) { device.open(); device.say({ type: 'state', state: room, serverTimeMs: wall }); } await settle();
  const run = async (ms: number) => { for (let at = 0; at < ms; at += 50) { clock += 50; t.mock.timers.tick(50); await settle(); } };
  const over = () => { for (const device of devices) if (!asleep.includes(device.did)) device.jam.ended(); };
  return { run, over, room: () => room, jams: devices.map(device => device.jam), outcomes, errors };
}

test('the host\'s device moves the jam to the next song, and nobody else asks', async t => {
  const p = await party(t, [host, 'did:plc:one', 'did:plc:two'], []);
  await p.run(60_000); p.over(); await p.run(200);
  assert.equal(p.room().index, 1); await p.run(5_000);
  assert.deepEqual([p.outcomes, p.errors, p.room().index], [['applied'], [], 1]);
});

test('with the host\'s phone asleep the jam goes on, once, however many are listening, and nobody hears about it', async t => {
  const p = await party(t, [host, 'did:plc:one', 'did:plc:two'], [host]);
  await p.run(60_000); p.over(); await p.run(5_000);
  assert.equal(p.room().index, 1); assert.equal(p.room().occurrence, 2);
  assert.equal(p.outcomes.filter(outcome => outcome === 'applied').length, 1); assert.deepEqual(p.errors, []);
});

test('a guest whose song ends early waits for the jam to get there', async t => {
  const p = await party(t, ['did:plc:one'], []);
  await p.run(40_000); p.over(); await p.run(20_000);
  assert.equal(p.room().index, 0); await p.run(2_000);
  assert.equal(p.room().index, 1);
});

for (const did of [host, 'did:plc:one']) test(`${did === host ? 'host' : 'guest'}: play after a song has run out goes on to the next one, and after the last one starts it over`, async t => {
  const p = await party(t, [did], []);
  // it stopped at the end: whoever was in the jam had gone by then
  await p.run(60_000); p.jams[0].setPlaying(false); await p.run(200);
  assert.deepEqual([p.room().index, p.room().playing, p.room().positionMs], [0, false, 60_000]);
  p.jams[0].setPlaying(true); await p.run(200);
  assert.deepEqual([p.room().index, p.room().playing, p.room().positionMs], [1, true, 0]);
  await p.run(61_000);
  p.jams[0].setPlaying(true); await p.run(200);
  assert.deepEqual([p.room().index, p.room().playing, p.room().positionMs, p.room().occurrence], [1, true, 0, 3]);
  assert.deepEqual(p.errors, []);
});

for (const [what, answer, room] of [['someone let in goes along', undefined, 'k2'], ['someone not let in hears that it ended', new JamAccessDenied(''), undefined], ['a bad connection is tried again', new Error('offline'), 'k2']] as const)
  test(`a jam whose host started another: ${what}`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const sockets: JamSocket[] = [], asked: string[] = []; let jam: ActiveJam | undefined, ended = 0, played = 0;
    const target = (): JamPlaybackTarget => ({ queue: [], index: 0, current: undefined, ready: false, buffering: false, position: () => 0, playing: () => false, load: async () => true, loaded: async () => {},
      seek: async () => {}, play() { played++; }, pause() {}, setQueue() {}, clear() {} });
    const controls = createJamPlayback({ target, did: 'did:plc:guest', track: async () => track, records: () => undefined, changed: value => { jam = value; }, ended() { ended++; },
      admitTo: async (_, key) => { asked.push(key); if (answer && asked.length === 1) throw answer; return { ticket: '', websocketUrl: 'ws://jam' }; },
      socket: () => { const socket = { readyState: 1, close() {}, send() {} } as unknown as JamSocket; sockets.push(socket); return socket; } });
    t.after(() => controls.close());
    const settle = async () => { for (let turn = 0; turn < 30; turn++) await Promise.resolve(); };
    controls.join({ host, key: 'k1', admit: async () => ({ ticket: '', websocketUrl: 'ws://jam' }) }); await settle();
    sockets[0].onopen?.call(sockets[0] as never, new Event('open'));
    sockets[0].onmessage?.call(sockets[0] as never, { data: JSON.stringify({ type: 'ended', moved: 'k2' }) } as never);
    await settle(); t.mock.timers.tick(5_000); await settle();
    assert.deepEqual([asked[0], ended, sockets.length, played], ['k2', room ? 0 : 1, room ? 2 : 1, 0]);
    if (room) assert.deepEqual([jam?.host, jam?.key], [host, room]);
  });
