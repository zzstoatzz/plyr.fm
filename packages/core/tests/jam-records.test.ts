import assert from 'node:assert/strict';
import test from 'node:test';
import type { Track } from '../src/api.ts';
import type { JamSocket, JamState } from '../src/jam-connection.ts';
import { createJamPlayback, initialJam, jamTrack, type ActiveJam, type JamPlaybackTarget } from '../src/jam-playback.ts';
import { accountRecords, entryOf, jamRecords, JAM_NEEDS, JAM_RECORDS_VERSION } from '../src/jam-records.ts';

const host = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', guest = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb';
const space = `at://${host}/space/fm.plyr.next.jam/room`;
const song = (name: string) => ({ id: name, uri: `at://${host}/fm.plyr.track/${name}`, cid: 'cid', durationMs: 9000 });
const settled = () => new Promise(resolve => setTimeout(resolve, 0));

/** a PDS that keeps what it is sent, answering each write with the next of `answers` */
function pds(answers: (Response | Error)[] = []) {
  const writes: { method: string; body: Record<string, any> }[] = [];
  const agent = { async handle(path: string, init?: RequestInit) {
    writes.push({ method: path.split('.').at(-1)!, body: JSON.parse(String(init?.body)) });
    const answer = answers.shift() ?? Response.json({});
    if (answer instanceof Error) throw answer;
    return answer;
  } };
  return { agent, writes };
}
function counter() { let next = 0; return () => `rkey${++next}`; }

test('someone in a jam says so in their own part of its space, and takes it back when they leave', async () => {
  const { agent, writes } = pds();
  const records = jamRecords({ agent, did: guest, space, newRkey: counter(), now: () => new Date(0) });
  records.arrive();
  records.arrive();
  await settled();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.space, `at:space/${host}/fm.plyr.next.jam/room`);
  assert.equal(writes[0].body.repo, guest);
  assert.deepEqual(writes[0].body.record, { $type: 'fm.plyr.unspecced.jamMember', joinedAt: '1970-01-01T00:00:00.000Z', seenAt: '1970-01-01T00:00:00.000Z', idleTimeoutSeconds: 1800 });
  await records.stop(true);
  assert.deepEqual(writes.map(write => write.method), ['putRecord', 'deleteRecord']);
});

test('closing the app leaves the record to go stale', async () => {
  const { agent, writes } = pds();
  const records = jamRecords({ agent, did: guest, space, newRkey: counter() });
  records.arrive();
  await records.stop(false);
  assert.deepEqual(writes.map(write => write.method), ['putRecord']);
});

test('a song whose record could not be saved is tried again, and one already saved is not lost', async () => {
  const { agent, writes } = pds([new Error('offline'), Response.json({ error: 'RecordAlreadyExists' }, { status: 400 })]);
  const records = jamRecords({ agent, did: guest, space, newRkey: counter() });
  assert.deepEqual(records.add([song('a')]).map(item => item.key), [`${guest}/rkey1`]);
  await settled();
  records.add([song('b')]);
  await settled();
  records.add([song('c')]);
  await settled();
  assert.deepEqual(writes.map(({ body }) => body.writes.map((write: { rkey: string }) => write.rkey)), [['rkey1'], ['rkey1', 'rkey2'], ['rkey3']]);
  assert.deepEqual(writes[2].body.writes[0].value.track, { uri: song('c').uri, cid: 'cid' });
});

test('a key names a person and a record, or nothing', () => {
  assert.deepEqual(entryOf(`${guest}/rkey1`), { did: guest, rkey: 'rkey1' });
  for (const key of [undefined, '', 'rkey1', `${guest}/`, `${guest}/a/b`]) assert.equal(entryOf(key), undefined);
});

const track = (name: string): Track => ({
  object: 'track', id: name, record: { uri: song(name).uri, cid: 'cid', collection: 'fm.plyr.track', rkey: name, revision: null },
  metadata: { title: name, duration_seconds: 9, created_at: '', description: null, album: null },
  artist: { did: host, profile: { handle: 'host.test', display_name: 'Host', avatar_url: null } },
  media: {}, access: { visibility: 'public' }, metrics: { play_count: 0, like_count: 0 }
});

function room(did: string, allowed = true, recordsVersion: number | null = JAM_RECORDS_VERSION) {
  const sent: any[] = [];
  let started: any, jamNow: ActiveJam | undefined;
  const socket: JamSocket = { readyState: 1, onopen: null, onmessage: null, onclose: null, onerror: null, send: value => { sent.push(JSON.parse(value)); }, close() {} };
  const target: JamPlaybackTarget = { queue: [], index: 0, ready: true, buffering: false, position: () => 0, playing: () => false,
    load: async () => true, loaded: async () => {}, seek: async () => {}, play() {}, pause() {}, setQueue() {}, clear() {} };
  const { agent, writes } = pds();
  const jam = createJamPlayback({ admitTo: async () => ({ ticket: '', websocketUrl: 'ws://jam' }), ended() {}, target: () => target, did, socket: () => socket, track: async id => track(id), changed: value => { jamNow = value; },
    records: at => accountRecords({ did: did as typeof host, agent, jamRecords: allowed }, 'fm.plyr.next.jam', at, counter()) });
  const state = (state: Partial<JamState>) => socket.onmessage?.call(null as never, new MessageEvent('message', { data: JSON.stringify({ type: 'state', state: {
    epoch: 'e', revision: 0, occurrence: 1, index: 0, playing: false, positionMs: 0, updatedAtMs: Date.now(), recordsVersion: 1, queue: [{ ...jamTrack(track('a')), key: `${host}/first` }], ...state } }) }));
  jam.join({ host, key: 'room', admit: async named => { if (did === host) started = named({ ...initialJam(track('a'))!, recordsVersion: recordsVersion ?? undefined }); return { ticket: 't', websocketUrl: 'wss://fixture.test' }; } });
  return { jam, state, sent, writes, started: () => started, now: () => jamNow };
}
const edits = (sent: any[]) => sent.filter(message => message.action === 'replaceQueue');

test('a jam starts with every song recorded as its host’s', async () => {
  const { jam, started, writes } = room(host);
  try {
    await settled();
    assert.equal(started().recordsVersion, 1);
    assert.deepEqual(started().queue.map((item: { key?: string }) => item.key), [`${host}/rkey1`]);
    assert.equal(writes.filter(write => write.method === 'applyWrites').length, 1);
  } finally { jam.close(); }
});

test('a jam started without records asks for nothing and writes nothing', async () => {
  const { jam, started, writes, now } = room(host, false, null);
  try {
    await settled();
    assert.deepEqual(started().queue.map((item: { key?: string }) => item.key), [undefined]);
    assert.deepEqual([now()?.error ?? null, writes], [null, []]);
  } finally { jam.close(); }
});

test('a jam doesn’t start without the permission to record it', async () => {
  const { jam, started, now } = room(host, false);
  try { await settled(); assert.equal(started(), undefined); assert.equal(now()?.error, JAM_NEEDS.permission.words); } finally { jam.close(); }
});

test('an added song carries its record, and one already in the jam keeps who added it', async () => {
  const { jam, state, sent } = room(guest);
  try {
    await settled(); state({ revision: 3 }); await settled();
    // the `a` that's on is the host's; adding it again is a new one, so it is the guest's
    assert.deepEqual(jam.add([track('b'), track('a'), track('b')]), { outcome: 'added', count: 2 });
    const last = sent.at(-1);
    assert.deepEqual(last.queue.map((item: { key?: string }) => item.key), [`${host}/first`, `${guest}/rkey1`, `${guest}/rkey2`]);
    assert.deepEqual([last.index, last.playing], [0, undefined]);
  } finally { jam.close(); }
});

test('without the permission, or in a jam newer than the app, you listen but add nothing, and it says why', async () => {
  for (const [allowed, recordsVersion, needs] of [[false, 1, 'permission'], [true, 2, 'update']] as const) {
    const { jam, state, sent, writes, now } = room(guest, allowed);
    try {
      await settled(); state({ recordsVersion }); await settled();
      assert.equal(now()?.needs, needs);
      for (const add of [() => jam.add([track('b')]), () => jam.playNext([track('b')])]) {
        add();
        assert.equal(now()?.error, JAM_NEEDS[needs].words);
      }
      assert.deepEqual([edits(sent), writes], [[], []]);
      jam.toggle();
      assert.equal(sent.at(-1).action, 'play');
    } finally { jam.close(); }
  }
});

test('a jam from before records takes songs as it always did', async () => {
  const { jam, state, sent, writes, now } = room(guest);
  try {
    await settled(); state({ recordsVersion: undefined, queue: [song('a')] }); await settled();
    jam.add([track('b')]);
    assert.deepEqual(edits(sent).at(-1).queue.map((item: { id: string; key?: string }) => [item.id, item.key]), [['a', undefined], ['b', undefined]]);
    assert.deepEqual([now()?.needs, writes], [undefined, []]);
  } finally { jam.close(); }
});

test('a jam that ends leaves nothing of anyone in its space, not even a song still on its way', async () => {
  const { agent, writes } = pds();
  const records = jamRecords({ agent, did: guest, space, newRkey: counter() });
  records.arrive();
  await settled();
  const ending = records.over();
  await ending;
  assert.deepEqual(writes.map(({ method }) => method), ['putRecord', 'clearRecords']);
  assert.deepEqual(writes[1].body, { space: `at:space/${host}/fm.plyr.next.jam/room`, repo: guest });
});
