import assert from 'node:assert/strict';
import test, { mock, type TestContext } from 'node:test';
import type { Track } from '../src/api.ts';
import type { JamSocket } from '../src/jam-connection.ts';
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
  const controls = createJamPlayback({ target, did, track: async () => track, changed: value => { jam = value; seen.push(value?.pausing); },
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
