import assert from 'node:assert/strict';
import test from 'node:test';
import type { Track } from '../src/api.ts';
import type { JamSocket, JamState } from '../src/jam-connection.ts';
import { createJamPlayback, jamTrack, type JamPlaybackTarget } from '../src/jam-playback.ts';

const host = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', guest = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb';
const settled = () => new Promise(resolve => setTimeout(resolve, 0));
const track = (name: string): Track => ({
  object: 'track', id: name, record: { uri: `at://${host}/fm.plyr.track/${name}`, cid: 'cid', collection: 'fm.plyr.track', rkey: name, revision: null },
  metadata: { title: name, duration_seconds: 9, created_at: '', description: null, album: null },
  artist: { did: host, profile: { handle: 'host.test', display_name: 'Host', avatar_url: null } },
  media: {}, access: { visibility: 'public' }, metrics: { play_count: 0, like_count: 0 }
});

/** someone who joined a jam; `state` is the room telling them where it is */
function room() {
  const sent: any[] = [];
  const socket: JamSocket = { readyState: 1, onopen: null, onmessage: null, onclose: null, onerror: null, send: value => { sent.push(JSON.parse(value)); }, close() {} };
  const target: JamPlaybackTarget = { queue: [], index: 0, ready: true, buffering: false, position: () => 0, playing: () => false,
    load: async () => true, loaded: async () => {}, seek: async () => {}, play() {}, pause() {}, setQueue() {}, clear() {} };
  const jam = createJamPlayback({ admitTo: async () => ({ ticket: '', websocketUrl: 'ws://jam' }), ended() {}, target: () => target, did: guest, socket: () => socket, track: async id => track(id), changed() {}, records: () => undefined });
  const state = (state: Partial<JamState>) => socket.onmessage?.call(null as never, new MessageEvent('message', { data: JSON.stringify({ type: 'state', state: {
    epoch: 'e', revision: 1, occurrence: 1, index: 0, playing: false, positionMs: 0, updatedAtMs: Date.now(), queue: [], ...state } }) }));
  jam.join({ host, key: 'room', admit: async () => ({ ticket: 't', websocketUrl: 'wss://fixture.test' }) });
  return { jam, state, sent };
}
const edits = (sent: any[]) => sent.filter(message => message.action === 'replaceQueue');
const queued = (name: string) => jamTrack(track(name))!;
const ids = (command: any) => command.queue.map((item: { id: string }) => item.id);

test('a song someone taps waits its turn, and the one playing is left alone', async () => {
  const { jam, state, sent } = room();
  try {
    await settled();
    assert.equal(jam.add([track('z')])?.outcome, 'offline');
    state({ playing: true, queue: [queued('a'), queued('b')] }); await settled();
    assert.equal(jam.add([track('c')])?.outcome, 'added');
    assert.deepEqual([ids(sent.at(-1)), sent.at(-1).index, 'playing' in sent.at(-1)], [['a', 'b', 'c'], 0, false]);
  } finally { jam.close(); }
});

test('a song already up next isn’t added twice; an only-you song never goes in', async () => {
  const { jam, state, sent } = room();
  try {
    await settled(); state({ queue: [queued('a'), queued('b')] }); await settled();
    assert.equal(jam.add([track('b')])?.outcome, 'there');
    assert.equal(jam.add([{ ...track('c'), access: { visibility: 'private' } } as Track])?.outcome, 'private');
    assert.deepEqual(edits(sent), []);
    // an album with one of its songs up next adds the others
    assert.deepEqual(jam.add([track('b'), track('c'), track('d')]), { outcome: 'added', count: 2 });
    assert.deepEqual(ids(sent.at(-1)), ['a', 'b', 'c', 'd']);
  } finally { jam.close(); }
});

test('with nothing on, an added song starts', async () => {
  for (const [on, queue, index] of [[{ queue: [] }, ['c'], 0], [{ queue: [queued('a')], positionMs: 9_000 }, ['a', 'c'], 1]] as const) {
    const { jam, state, sent } = room();
    try {
      await settled(); state({ ...on, queue: [...on.queue] }); await settled();
      assert.equal(jam.add([track('c')])?.outcome, 'playing');
      assert.deepEqual([ids(sent.at(-1)), sent.at(-1).index, sent.at(-1).playing], [queue, index, true]);
    } finally { jam.close(); }
  }
  // paused partway is somebody's choice, so the song only joins the line
  const { jam, state, sent } = room();
  try {
    await settled(); state({ positionMs: 4_000, queue: [queued('a')] }); await settled();
    assert.equal(jam.add([track('c')])?.outcome, 'added');
    assert.equal(sent.at(-1).index, 0);
  } finally { jam.close(); }
});

test('“play now” skips to the added songs and keeps everyone else’s in line', async () => {
  const { jam, state, sent } = room();
  try {
    await settled(); state({ playing: true, queue: [queued('a'), queued('b'), queued('c')] }); await settled();
    assert.equal(jam.playAdded([track('c')]), true);
    assert.deepEqual([ids(sent.at(-1)), sent.at(-1).index, sent.at(-1).playing], [['a', 'c', 'b'], 1, true]);
  } finally { jam.close(); }
});

test('“play now” on a song someone took out changes nothing', async () => {
  const { jam, state, sent } = room();
  try {
    await settled(); state({ playing: true, queue: [queued('a'), queued('b')] }); await settled();
    jam.playAdded([track('c')]);
    assert.deepEqual([ids(sent.at(-1)), sent.at(-1).index], [['a', 'b'], 0]);
  } finally { jam.close(); }
});

test('songs that are over make room in a full queue', async () => {
  const many = (count: number) => Array.from({ length: count }, (_, at) => queued(`s${at}`));
  const { jam, state, sent } = room();
  try {
    await settled(); state({ index: 5, queue: many(200) }); await settled();
    assert.deepEqual(jam.add([track('c')]), { outcome: 'added', count: 1 });
    assert.deepEqual([sent.at(-1).queue.length, sent.at(-1).index, ids(sent.at(-1))[4], ids(sent.at(-1)).at(-1)], [200, 4, 's5', 'c']);
  } finally { jam.close(); }
  const full = room();
  try {
    await settled(); full.state({ queue: many(200) }); await settled();
    assert.equal(full.jam.add([track('c')])?.outcome, 'full');
    assert.deepEqual(edits(full.sent), []);
  } finally { full.jam.close(); }
});
