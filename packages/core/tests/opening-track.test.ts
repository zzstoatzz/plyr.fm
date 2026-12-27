import test from 'node:test';
import assert from 'node:assert/strict';
import { createPersonalPlayback, type PersonalPlaybackTarget } from '../src/personal-playback.ts';
import type { Track } from '../src/api.ts';
import type { JamSocket, JamState } from '../src/jam-connection.ts';
import { trackIdFromUri } from '../src/record-ids.ts';

const make = (rkey: string, seconds: number): Track => {
  const uri = `at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/fm.plyr.track/${rkey}`;
  return { object: 'track', id: trackIdFromUri(uri), record: { uri, cid: 'cid-' + rkey, revision: null, collection: 'fm.plyr.track', rkey },
    metadata: { title: rkey, description: null, album: null, duration_seconds: seconds, created_at: '' },
    artist: { did: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', profile: { handle: 'artist.test', display_name: 'Artist', avatar_url: null } },
    media: {}, access: { visibility: 'public' }, metrics: { play_count: 0, like_count: 0 } };
};
const old = make('old', 60), pressed = make('pressed', 200), later = make('later', 90);
const here = { clientId: 'tab', connectionId: 'tab-socket' };
const halfway = (): JamState => ({ epoch: 'personal', revision: 3, occurrence: 1, index: 0, playing: true, positionMs: 30_000, updatedAtMs: Date.now(),
  queue: [{ id: old.id, uri: old.record.uri, cid: old.record.cid!, durationMs: 60_000, key: 'old' }],
  personal: { explicitEnd: 1, tailKind: null, label: null, repeat: 'off', keepPlaying: false, cursor: null, output: here, disconnected: false, devices: [] } });

class Socket implements JamSocket {
  readyState = 1;
  onopen: JamSocket['onopen'] = null;
  onmessage: JamSocket['onmessage'] = null;
  onclose: JamSocket['onclose'] = null;
  onerror: JamSocket['onerror'] = null;
  sent: Record<string, any>[] = [];
  send(value: string) { this.sent.push(JSON.parse(value)); }
  close() { this.readyState = 3; }
  receive(value: object) { this.onmessage?.call(this as unknown as WebSocket, new MessageEvent('message', { data: JSON.stringify(value) })); }
  drop() { this.readyState = 3; this.onclose?.call(this as unknown as WebSocket, { code: 1006, reason: '' } as CloseEvent); }
}
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };

/** A tab whose sound is halfway through `old`, reading its position the way the players do. */
async function listeningTab(opening?: () => Promise<void>) {
  const sockets: Socket[] = [];
  const loads: string[] = [];
  let sound = { uri: '', at: 0, playing: false };
  let ids = 0;
  const target: PersonalPlaybackTarget = {
    ready: true, suspended: false, repeat: 'off', keepPlaying: false,
    position: () => sound.at, duration: () => 60, playing: () => sound.playing, listen: () => undefined, carry: () => {},
    load: async (tracks, index) => { loads.push(tracks[index].metadata.title); await opening?.(); sound = { uri: tracks[index].record.uri, at: 0, playing: false }; return true; },
    loaded: async () => {}, seek: async at => { sound.at = at; },
    play: () => { sound.playing = true; }, pause: () => { sound.playing = false; }, setQueue: () => {}, setRepeat: () => {}, error: () => {},
  };
  const model = createPersonalPlayback({
    target: () => target,
    account: () => ({ did: old.artist.did, ready: true, accountSync: true, join: async () => ({ ticket: 'test', websocketUrl: 'wss://test', connectionId: 'tab-socket' }) }),
    id: () => ids++ ? `id-${ids}` : 'tab',
    storage: { load: async () => null, loadMutations: async () => [], saveMutations: async (_, entries) => entries, save: async () => {}, progress: async () => {} },
    consumeLogin: () => false, socket: () => { const socket = new Socket(); sockets.push(socket); return socket; },
    resolve: async () => ({ data: [old, pressed, later], missing: [] }),
    recent: async () => ({ object: 'list', data: [], has_more: false }),
  });
  const stop = model.start();
  await settle();
  sockets[0].receive({ type: 'state', state: halfway() });
  await settle();
  sound.at = 30;
  const shown = () => { const { state, restoredPosition } = model.getSnapshot();
    return { track: state.entries[state.index]?.track.metadata.title, at: Math.round(restoredPosition ?? sound.at), of: model.duration() }; };
  return { model, sockets, loads, shown, sound: () => sound, stop: () => stop?.() };
}
/** Answers whatever goes out before the press (the coordinator takes one command at a time), then returns the press. */
async function press(socket: Socket) {
  for (let i = 0; i < 10; i++) {
    const last = socket.sent.filter(frame => frame.id).at(-1);
    if (last?.action === 'playContext') return last;
    if (last) socket.receive({ type: 'result', id: last.id, outcome: 'noop' });
    await settle();
  }
  throw new Error('the press never went out');
}
/** What the coordinator answers a press with. */
const accepted = (command: Record<string, any>): JamState => ({ ...halfway(), revision: 4, occurrence: 2, positionMs: 0, queue: command.queue, index: command.index });

test('a pressed track starts at its beginning on the scrubber while the account queue has yet to answer', async () => {
  const { model, sockets, loads, shown, sound, stop } = await listeningTab();
  try {
    assert.deepEqual(shown(), { track: 'old', at: 30, of: 60 });
    model.play(pressed);
    assert.deepEqual(shown(), { track: 'pressed', at: 0, of: 200 });
    await settle();
    assert.deepEqual(shown(), { track: 'pressed', at: 0, of: 200 }, 'still waiting');
    const command = await press(sockets[0]);
    sockets[0].receive({ type: 'state', state: accepted(command) });
    sockets[0].receive({ type: 'result', id: command.id, outcome: 'applied' });
    await settle();
    assert.deepEqual(shown(), { track: 'pressed', at: 0, of: 200 });
    assert.equal(loads.at(-1), 'pressed');
    sound().at = 7;
    assert.equal(shown().at, 7, 'the scrubber follows the new sound');
  } finally { stop(); }
});

test('a press the account queue turns down gives the old track its position back', async () => {
  const { model, sockets, shown, stop } = await listeningTab();
  try {
    model.play(pressed);
    await settle();
    const command = await press(sockets[0]);
    sockets[0].receive({ type: 'result', id: command.id, outcome: 'conflict' });
    await settle();
    assert.deepEqual(shown(), { track: 'old', at: 30, of: 60 });
  } finally { stop(); }
});

test('a press while the account queue is away plays here, and coming back does not bring the old track with it', async t => {
  const { model, sockets, loads, shown, sound, stop } = await listeningTab();
  try {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    sockets[0].drop();
    model.play(pressed);
    assert.deepEqual(shown(), { track: 'pressed', at: 0, of: 200 });
    t.mock.timers.tick(5_000);
    await settle();
    assert.equal(loads.at(-1), 'pressed');
    sound().at = 4;
    assert.deepEqual(shown(), { track: 'pressed', at: 4, of: 200 });
    const before = loads.length;
    for (let i = 0; i < 40 && sockets.length < 2; i++) { t.mock.timers.tick(1_000); await settle(); }
    const back = sockets.at(-1)!;
    back.receive({ type: 'state', state: halfway() });
    await settle();
    assert.deepEqual(shown(), { track: 'pressed', at: 4, of: 200 }, 'the queue is back, still on the old track');
    const command = await press(back);
    assert.equal(command.positionMs, 4_000);
    back.receive({ type: 'state', state: { ...accepted(command), positionMs: command.positionMs } });
    back.receive({ type: 'result', id: command.id, outcome: 'applied' });
    await settle();
    assert.ok(!loads.slice(before).includes('old'), 'the old track is not loaded over the new one');
    assert.deepEqual(shown(), { track: 'pressed', at: 4, of: 200 });
  } finally { t.mock.timers.reset(); stop(); }
});

test('a skip made while the account queue is away is the track the queue hears about', async t => {
  const { model, sockets, loads, shown, sound, stop } = await listeningTab();
  try {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    sockets[0].drop();
    model.play(pressed, [pressed, later], 'an album');
    t.mock.timers.tick(5_000);
    await settle();
    model.select(1);
    await settle();
    sound().at = 9;
    assert.deepEqual(shown(), { track: 'later', at: 9, of: 90 });
    for (let i = 0; i < 40 && sockets.length < 2; i++) { t.mock.timers.tick(1_000); await settle(); }
    const back = sockets.at(-1)!;
    back.receive({ type: 'state', state: halfway() });
    await settle();
    assert.deepEqual(shown(), { track: 'later', at: 9, of: 90 });
    const command = await press(back);
    assert.deepEqual([command.queue[command.index].id, command.positionMs], [later.id, 9_000]);
    assert.ok(!loads.slice(1).includes('old'), 'only the first load is the old track');
  } finally { t.mock.timers.reset(); stop(); }
});

test('two quick skips load the track that stays once, even when the first one lands late', async () => {
  const waiting: (() => void)[] = [];
  const { sockets, loads, stop } = await listeningTab(() => new Promise(resolve => { waiting.push(resolve); }));
  try {
    for (const open of waiting.splice(0)) open();
    await settle();
    sockets[0].receive({ type: 'result', id: sockets[0].sent.at(-1)!.id, outcome: 'noop' });
    const before = loads.length;
    const queue = [old, pressed, later].map(track => ({ id: track.id, uri: track.record.uri, cid: track.record.cid!, durationMs: 60_000, key: track.metadata.title }));
    const at = (index: number, revision: number): JamState => ({ ...halfway(), queue, index, revision, occurrence: index + 1, positionMs: 0, personal: { ...halfway().personal!, explicitEnd: 3 } });
    sockets[0].receive({ type: 'state', state: at(1, 4) });
    await settle();
    sockets[0].receive({ type: 'state', state: at(2, 5) });
    await settle();
    waiting.shift()!();
    await settle();
    sockets[0].receive({ type: 'state', state: at(2, 6) });
    await settle();
    assert.deepEqual(loads.slice(before), ['pressed', 'later']);
  } finally { for (const open of waiting) open(); stop(); }
});

/** A signed-out tab: its queue lives only here. `opening` is how the next load goes. */
async function signedOutTab() {
  const saved: { state: { entries: { key: string; track: Track }[]; index: number }; position: number }[] = [], progress: { key: string; position: number }[] = [];
  let sound = { at: 0, playing: false }, opening: () => Promise<boolean> = async () => true, ids = 0;
  const target: PersonalPlaybackTarget = {
    ready: true, suspended: false, repeat: 'off', keepPlaying: false,
    position: () => sound.at, duration: () => 60, playing: () => sound.playing, listen: () => undefined, carry: () => {},
    load: async () => { target.ready = false; if (!await opening()) return false; sound = { at: 0, playing: false }; return target.ready = true; },
    loaded: async () => {}, seek: async at => { sound.at = at; },
    play: () => { sound.playing = true; }, pause: () => { sound.playing = false; }, setQueue: () => {}, setRepeat: () => {}, error: () => {},
  };
  const model = createPersonalPlayback({
    target: () => target, account: () => ({ did: null, ready: true, accountSync: false }), id: () => `id-${ids++}`,
    storage: { load: async () => null, loadMutations: async () => [], saveMutations: async (_, entries) => entries,
      save: async (_, checkpoint) => { saved.push(checkpoint); }, progress: async (_, place) => { progress.push(place); } },
    consumeLogin: () => false, socket: () => new Socket(),
    resolve: async () => ({ data: [old, pressed, later], missing: [] }), recent: async () => ({ object: 'list', data: [], has_more: false }),
  });
  const stop = model.start();
  await settle();
  model.play(old);
  await settle();
  sound.at = 24;
  /** What closing the app now would open again. */
  const kept = async () => { model.save(); model.tick(); await settle(); const { state, position } = saved.at(-1)!, { key, track } = state.entries[state.index];
    return { track: track.metadata.title, saved: position, progress: progress.filter(place => place.key === key).at(-1)?.position }; };
  return { model, kept, sound: () => sound, load: (next: typeof opening) => { opening = next; }, stop: () => stop?.() };
}

test('a song still loading is kept at its start, not at the place of the song before it', async () => {
  const tab = await signedOutTab();
  assert.deepEqual(await tab.kept(), { track: 'old', saved: 24, progress: 24 });
  let here = (_: boolean) => {};
  tab.load(() => new Promise(resolve => { here = resolve; }));
  tab.model.play(pressed);
  assert.deepEqual(await tab.kept(), { track: 'pressed', saved: 0, progress: 0 });
  here(true);
  await settle();
  tab.sound().at = 7;
  assert.deepEqual(await tab.kept(), { track: 'pressed', saved: 7, progress: 7 });
  tab.stop();
});

test('a song that could not load is kept at its start, and a later try at it keeps its own place', async () => {
  const tab = await signedOutTab();
  tab.load(async () => false);
  tab.model.play(pressed);
  await settle();
  assert.deepEqual(await tab.kept(), { track: 'pressed', saved: 0, progress: 0 });
  tab.load(async () => true);
  tab.model.select(0);
  await settle();
  tab.sound().at = 12;
  assert.deepEqual(await tab.kept(), { track: 'pressed', saved: 12, progress: 12 });
  tab.stop();
});
