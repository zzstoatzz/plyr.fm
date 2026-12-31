import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import type { Track } from '../src/api.ts';
import type { JamSocket } from '../src/jam-connection.ts';
import { createJamPlayback, type JamPlaybackTarget } from '../src/jam-playback.ts';

const host = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const track = {
  object: 'track', id: 'trk_long', record: { uri: 'at://' + host + '/fm.plyr.track/long', cid: 'cid', collection: 'fm.plyr.track', rkey: 'long', revision: null },
  metadata: { title: 'long', duration_seconds: 830, created_at: '', description: null, album: null },
  artist: { did: host, profile: null }, media: {}, access: { visibility: 'public' }, metrics: { play_count: 0, like_count: 0 },
} as unknown as Track;

/** A guest's player whose sound starts `startsAfter(jump)` ms after every jump and every play, as real speakers do, in a jam that plays along. */
async function guest(startsAfter: (jump: number) => number, seconds: number, then?: (jam: { pause(): void; play(): void; second: number }) => void) {
  let clock = 0;
  const now = mock.method(performance, 'now', () => clock);
  let at = 0, playing = false, soundsFrom = 0, silent = 0, landed = false;
  const jumps: number[] = [], errors: string[] = [];
  const position = () => at;
  const socket = { readyState: 1, send() {}, close() {} } as unknown as JamSocket;
  const say = (message: unknown) => socket.onmessage?.call(socket as unknown as WebSocket, new MessageEvent('message', { data: JSON.stringify(message) }));
  let room = { playing: true, positionMs: 100_000, updatedAtMs: 0, revision: 1 };
  const wall = Date.now();
  const tell = () => say({ type: 'state', serverTimeMs: wall + clock, state: { epoch: 'e', occurrence: 1, index: 0, queue: [{ id: track.id, uri: track.record.uri, cid: 'cid', durationMs: 830_000 }], ...room, updatedAtMs: wall + room.updatedAtMs } });
  const where = () => (room.positionMs + (room.playing ? clock - room.updatedAtMs : 0)) / 1000;
  let queue: Track[] = [];
  const target = (): JamPlaybackTarget => ({
    queue, index: 0, current: queue[0], ready: queue.length > 0, buffering: false, position, playing: () => playing,
    load: async tracks => { queue = tracks; return true; }, loaded: async () => {},
    // browsers announce the new place at once, long before there is sound
    seek: async to => { at = to; jumps.push(clock); soundsFrom = clock + startsAfter(jumps.length); landed = true; },
    play: () => { playing = true; soundsFrom = Math.max(soundsFrom, clock + startsAfter(jumps.length)); }, pause: () => { playing = false; },
    setQueue: tracks => { queue = tracks; }, clear: () => {},
  });
  const jam = createJamPlayback({ admitTo: async () => ({ ticket: '', websocketUrl: 'ws://jam' }), ended() {}, target, did: 'did:plc:guest', socket: () => socket, track: async () => track, changed: value => { if (value?.error) errors.push(value.error); } });
  jam.join({ host, key: 'k', admit: async () => ({ ticket: '', websocketUrl: 'ws://jam' }) });
  const settle = async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };
  await settle();
  socket.onopen?.call(socket as unknown as WebSocket, new Event('open'));
  tell();
  await settle();
  const change = (next: boolean) => { room = { playing: next, positionMs: Math.round(where() * 1000), updatedAtMs: clock, revision: room.revision + 1 }; tell(); };
  for (let step = 1; step <= seconds * 20; step++) {
    clock += 50;
    if (playing && clock > soundsFrom) at += 0.05; else if (room.playing) silent += 50;
    if (landed || step % 5 === 0) { landed = false; jam.observe(); }
    if (step % 20 === 0) then?.({ pause: () => change(false), play: () => change(true), second: step / 20 });
    await settle();
  }
  const result = { jumps: jumps.length, silent, off: Math.abs(where() - at), errors };
  jam.close();
  now.mock.restore();
  return result;
}

for (const late of [50, 200, 340, 450, 700, 1_500]) {
  test(`a guest whose sound starts ${late} ms after a jump keeps playing, in step`, async () => {
    const heard = await guest(() => late, 120);
    assert.ok(heard.jumps <= 3, `${heard.jumps} jumps in two minutes`);
    assert.ok(heard.silent <= late * 3 + 200, `${heard.silent} ms of silence`);
    assert.ok(heard.off <= 0.35, `ends ${heard.off.toFixed(2)} s off`);
    assert.deepEqual(heard.errors, []);
  });
}

test('sound that starts at a different time after every jump still is not cut to pieces', async () => {
  const heard = await guest(jump => [300, 1_400, 500, 1_900, 200, 1_100, 900][jump % 7], 300);
  assert.ok(heard.jumps <= 10, `${heard.jumps} jumps in five minutes`);
  assert.ok(heard.silent < 12_000, `${heard.silent} ms of silence`);
});

test('pausing and playing again keeps a guest in step', async () => {
  const heard = await guest(() => 600, 120, jam => { if (jam.second % 20 === 10) jam.pause(); if (jam.second % 20 === 13) jam.play(); });
  assert.ok(heard.off <= 0.35, `ends ${heard.off.toFixed(2)} s off`);
  assert.ok(heard.jumps <= 14, `${heard.jumps} jumps`);
});
