import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, type Track } from '../src/api.ts';
import type { JamSocket, JamState } from '../src/jam-connection.ts';
import { createJamPlayback, initialJam, jamTrack, type ActiveJam, type JamPlaybackTarget } from '../src/jam-playback.ts';

const host = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const track: Track = {
  object: 'track', id: 'trk_test', record: { uri: 'at://' + host + '/fm.plyr.track/test', cid: 'cid',
    collection: 'fm.plyr.track', rkey: 'test', revision: null },
  metadata: { title: 'test track', duration_seconds: 70, created_at: '', description: null, album: null },
  artist: { did: host, profile: { handle: 'host.test', display_name: 'Host', avatar_url: null } },
  media: {}, access: { visibility: 'public' }, metrics: { play_count: 0, like_count: 0 },
};

test('starting from a queue keeps the active occurrence and playback position', () => {
  const unknown = { ...track, id: 'active_without_duration', metadata: { ...track.metadata, duration_seconds: null } };
  const unavailable = { ...unknown, id: 'unrelated_without_duration', record: { ...track.record, uri: track.record.uri + '-other' } };
  const next = { ...track, id: 'following_track', record: { ...track.record, uri: track.record.uri + '-next' } };
  const seed = initialJam(unknown, { tracks: [track, unknown, unavailable, unknown, next], index: 1,
    duration: 120, position: 21.25, playing: true });

  assert.deepEqual(seed?.queue.map(item => item.id), [track.id, unknown.id, unknown.id, next.id]);
  assert.equal(seed?.index, 1);
  assert.equal(seed?.queue[2].durationMs, 120_000);
  assert.equal(seed?.queue[3].durationMs, 70_000);
  assert.equal(seed?.positionMs, 21250);
  assert.equal(seed?.playing, true);
  assert.equal(initialJam(unknown), null);
});

class Socket implements JamSocket {
  readyState = 1;
  onopen: JamSocket['onopen'] = null;
  onmessage: JamSocket['onmessage'] = null;
  onclose: JamSocket['onclose'] = null;
  onerror: JamSocket['onerror'] = null;
  sent: string[] = [];
  send(value: string) { this.sent.push(value); }
  close() { this.readyState = 3; }
  state(state: JamState) {
    this.onmessage?.call(this as unknown as WebSocket, new MessageEvent('message', { data: JSON.stringify({ type: 'state', state }) }));
  }
}

test('a guest follows the room position and returns to solo playback on leave', async () => {
  const socket = new Socket();
  const seeks: number[] = [];
  let snapshot: ActiveJam | undefined;
  const target: JamPlaybackTarget = {
    queue: [track], index: 0, current: track, ready: true, buffering: false, position: () => 5, playing: () => false,
    load: async () => true, loaded: async () => {},
    seek: async position => { seeks.push(position); }, play: () => {}, pause: () => {}, setQueue: () => {}, clear: () => {},
  };
  const controller = createJamPlayback({ admitTo: async () => ({ ticket: '', websocketUrl: 'ws://jam' }), ended() {},
    target: () => target, did: 'did:plc:guest', socket: () => socket,
    track: async () => track, changed: value => { snapshot = value; },
  });
  const ref = jamTrack(track);
  assert.ok(ref);
  controller.join({ host, key: 'room', admit: async () => ({ ticket: 'ticket', websocketUrl: 'wss://fixture.test' }) });
  try {
    await new Promise(resolve => setTimeout(resolve, 0));
    socket.state({ epoch: 'room', revision: 1, occurrence: 1, queue: [ref],
      index: 0, playing: false, positionMs: 23000, updatedAtMs: Date.now() });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(seeks, [23]);
    assert.equal(controller.command({ action: 'seek', positionMs: 32000 }), true);
    assert.equal(snapshot?.error, 'only the host can seek in this jam');
    assert.deepEqual(socket.sent, []);
    controller.leave();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(seeks, [23, 5]);
    assert.equal(snapshot, undefined);
  } finally { controller.close(); }
});

test('closing during queue hydration discards the late result and permits a fresh admission', async () => {
  const first = new Socket();
  const second = new Socket();
  const other = { ...track, id: 'trk_other', record: { ...track.record, uri: track.record.uri + '-other' } };
  let resolveOther!: (track: Track) => void;
  let admissions = 0;
  let updates = 0;
  let writes = 0;
  const target: JamPlaybackTarget = {
    queue: [track], index: 0, current: track, ready: true, buffering: false, position: () => 0, playing: () => false,
    load: async () => true, loaded: async () => {}, seek: async () => {}, play: () => {}, pause: () => {},
    setQueue: () => { writes++; }, clear: () => {},
  };
  const controller = createJamPlayback({ admitTo: async () => ({ ticket: '', websocketUrl: 'ws://jam' }), ended() {},
    target: () => target, did: host, socket: () => admissions === 1 ? first : second,
    track: () => new Promise(resolve => { resolveOther = resolve; }), changed: () => { updates++; },
  });
  const join = { host, key: 'room', admit: async () => {
    admissions++;
    return { ticket: 'ticket', websocketUrl: 'wss://fixture.test' };
  } };
  const mainRef = jamTrack(track);
  const otherRef = jamTrack(other);
  assert.ok(mainRef && otherRef);
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  controller.join(join);
  try {
    await tick();
    first.state({ epoch: 'room', revision: 1, occurrence: 1, queue: [mainRef, otherRef],
      index: 0, playing: false, positionMs: 0, updatedAtMs: Date.now() });
    await tick();
    assert.ok(resolveOther, 'secondary track verification has started');
    const before = updates;
    controller.close();
    assert.equal(updates, before);
    assert.equal(controller.active(), false);
    resolveOther(other);
    await tick();
    assert.equal(writes, 0);
    controller.join(join);
    await tick();
    assert.equal(admissions, 2);
    assert.equal(first.readyState, 3);
  } finally { controller.close(); }
});

test('a host seek keeps its preview until the local audio lands, not just until the room echoes it', async () => {
  const socket = new Socket();
  let position = 23;
  let land: (() => void) | undefined;
  let snapshot: ActiveJam | undefined;
  const target: JamPlaybackTarget = {
    queue: [track], index: 0, current: track, ready: true, buffering: false, position: () => position, playing: () => false,
    load: async () => true, loaded: async () => {},
    seek: seconds => new Promise<void>(resolve => { land = () => { position = seconds; resolve(); }; }),
    play: () => {}, pause: () => {}, setQueue: () => {}, clear: () => {},
  };
  const controller = createJamPlayback({ admitTo: async () => ({ ticket: '', websocketUrl: 'ws://jam' }), ended() {},
    target: () => target, did: host, socket: () => socket,
    track: async () => track, changed: value => { snapshot = value; },
  });
  const ref = jamTrack(track);
  assert.ok(ref);
  const room = (revision: number, positionMs: number): JamState => ({ epoch: 'room', revision, occurrence: 1, queue: [ref],
    index: 0, playing: false, positionMs, updatedAtMs: Date.now() });
  controller.join({ host, key: 'room', admit: async () => ({ ticket: 'ticket', websocketUrl: 'wss://fixture.test' }) });
  try {
    await new Promise(resolve => setTimeout(resolve, 0));
    socket.state(room(1, 23000));
    await new Promise(resolve => setTimeout(resolve, 0));
    land?.();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(controller.command({ action: 'seek', positionMs: 60000 }), true);
    assert.equal(snapshot?.pendingSeekMs, 60000);
    socket.state(room(2, 60000));
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(position, 23, 'the local seek is still in flight');
    assert.equal(snapshot?.pendingSeekMs, 60000, 'the echo alone must not drop the preview back to 23s');
    land?.();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(position, 60);
    assert.equal(snapshot?.pendingSeekMs, undefined);
  } finally { controller.close(); }
});

test('play pressed in a paused jam whose connection is gone leaves the sound alone and says why', async () => {
  const socket = new Socket();
  let sounding = false, snapshot: ActiveJam | undefined;
  const target: JamPlaybackTarget = {
    queue: [track], index: 0, current: track, ready: true, buffering: false, position: () => 23, playing: () => sounding,
    load: async () => true, loaded: async () => {}, seek: async () => {}, play: () => { sounding = true; }, pause: () => { sounding = false; }, setQueue: () => {}, clear: () => {},
  };
  const controller = createJamPlayback({ admitTo: async () => ({ ticket: '', websocketUrl: 'ws://jam' }), ended() {}, target: () => target, did: host, socket: () => socket, track: async () => track, changed: value => { snapshot = value; } });
  const ref = jamTrack(track);
  assert.ok(ref);
  controller.join({ host, key: 'room', admit: async () => ({ ticket: 'ticket', websocketUrl: 'wss://fixture.test' }) });
  try {
    await new Promise(resolve => setTimeout(resolve, 0));
    socket.state({ epoch: 'room', revision: 1, occurrence: 1, queue: [ref], index: 0, playing: false, positionMs: 23000, updatedAtMs: Date.now() });
    await new Promise(resolve => setTimeout(resolve, 0));
    socket.readyState = 2;
    controller.setPlaying(true);
    assert.deepEqual([sounding, snapshot?.phase, snapshot?.error], [false, 'reconnecting', 'the jam is reconnecting']);
  } finally { controller.close(); }
});

test("a jam goes past a track that's gone: the host's player moves on, a guest waits for it", async () => {
  const gone = { ...track, id: 'trk_gone', record: { ...track.record, uri: track.record.uri + '-gone' } };
  const refs = [jamTrack(track)!, jamTrack(gone)!, jamTrack({ ...track, id: 'trk_after', record: { ...track.record, uri: track.record.uri + '-after' } })!];
  for (const did of [host, 'did:plc:guest']) {
    const socket = new Socket();
    let snapshot: ActiveJam | undefined, shown: Track[] = [];
    const target: JamPlaybackTarget = {
      queue: [], index: 0, current: undefined, ready: true, buffering: false, position: () => 0, playing: () => false,
      load: async () => true, loaded: async () => {}, seek: async () => {}, play: () => {}, pause: () => {}, setQueue: tracks => { shown = tracks; }, clear: () => {},
    };
    const controller = createJamPlayback({ admitTo: async () => ({ ticket: '', websocketUrl: 'ws://jam' }), ended() {}, target: () => target, did, socket: () => socket, changed: value => { snapshot = value; },
      track: async id => { if (id === gone.id) throw new ApiError(404, 'not found'); return { ...track, id, record: { ...track.record, uri: refs.find(ref => ref.id === id)!.uri } }; } });
    controller.join({ host, key: 'room', admit: async () => ({ ticket: 'ticket', websocketUrl: 'wss://fixture.test' }) });
    const tick = () => new Promise(resolve => setTimeout(resolve, 5));
    try {
      await tick();
      const state = { epoch: 'room', revision: 1, occurrence: 1, queue: refs, index: 0, playing: true, positionMs: 0, updatedAtMs: Date.now() };
      socket.state(state);
      await tick();
      assert.deepEqual(shown.map(item => item.metadata.title), ['test track', 'unavailable track', 'test track'], 'the rest of the queue still shows');
      assert.equal(snapshot?.error, undefined);
      socket.state({ ...state, revision: 2, occurrence: 2, index: 1 });
      await tick();
      assert.equal(snapshot?.error, 'this track is unavailable');
      const selects = socket.sent.map(frame => JSON.parse(frame)).filter(frame => frame.action === 'selectTrack');
      assert.deepEqual(selects.map(frame => frame.index), did === host ? [2] : []);
    } finally { controller.close(); }
  }
});
