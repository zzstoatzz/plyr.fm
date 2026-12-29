import assert from 'node:assert/strict';
import test from 'node:test';
import type { Track } from '../src/api.ts';
import { hiddenCopy, madePublic } from '../src/moved-track.ts';
import { createPersonalPlayback, type PersonalPlaybackTarget } from '../src/personal-playback.ts';
import type { QueueCheckpoint, QueueStorage } from '../src/queue-checkpoint.ts';
import { trackIdFromUri } from '../src/record-ids.ts';

const NSID = 'fm.plyr.track', me = `did:plc:${'a'.repeat(24)}`, other = `did:plc:${'b'.repeat(24)}`;
const at = (uri: string, title: string, did: string): Track => ({
  object: 'track', id: uri.includes('/space/') ? `${did}|${uri.split('/').pop()}` : trackIdFromUri(uri),
  record: { uri, cid: 'cid', revision: null, collection: NSID, rkey: uri.split('/').pop()! },
  metadata: { title, description: null, album: null, duration_seconds: 60, created_at: '' },
  artist: { did, profile: { handle: 'artist.test', display_name: 'Artist', avatar_url: null } },
  media: {}, access: { visibility: uri.includes('/space/') ? 'private' : 'public' }, metrics: { play_count: 0, like_count: 0 } });
const listed = (rkey: string, did = me) => at(`at://${did}/${NSID}/${rkey}`, rkey, did);
const hidden = (rkey: string) => at(`at://${me}/space/fm.plyr.private/self/${me}/${NSID}/${rkey}`, `${rkey}, only you`, me);
const wait = async (until: () => boolean, what: string) => { for (let i = 0; i < 200; i++) { if (until()) return; await new Promise(resolve => setTimeout(resolve, 5)); } assert.fail(`never happened: ${what}`); };
const settle = () => new Promise(resolve => setTimeout(resolve, 40));

/** A signed-in or signed-out app with `queue` saved on the device; `gone` are the public tracks that no longer exist. */
async function app({ queue, index = 0, gone = [], only = [], did = me as string | null }: { queue: Track[]; index?: number; gone?: string[]; only?: string[]; did?: string | null }) {
  const lost = new Set(gone), closed = new Set(only), looked: string[] = [], log: string[] = [], errors: string[] = [], saves: QueueCheckpoint[] = [];
  const checkpoint: QueueCheckpoint = { version: 1, owner: did ?? 'anonymous', updatedAt: Date.now(), position: 0, repeat: 'off', keepPlaying: false,
    state: { entries: queue.map((track, n) => ({ key: `k${n}`, track })), index } };
  const storage: QueueStorage = { load: async owner => owner === checkpoint.owner ? checkpoint : null, loadMutations: async () => [], saveMutations: async (_, entries) => entries,
    save: async (_, value) => { saves.push(structuredClone(value)); }, progress: async () => {} };
  let shown: Track[] = [], here = -1, playing = false, ready = false, suspended = false;
  const target: PersonalPlaybackTarget = {
    get current() { return shown[here]; }, get ready() { return ready; }, get suspended() { return suspended; }, repeat: 'off', keepPlaying: false,
    position: () => 0, duration: () => 60, listen: () => undefined, carry: () => {}, playing: () => playing,
    load: async (tracks, n) => { ready = playing = false; if (lost.has(tracks[n].record.rkey)) return 'gone'; ready = true; log.push(tracks[n].record.rkey); return true; },
    loaded: async () => {}, seek: async seconds => { log.push(`at ${seconds}`); }, play: () => { playing = true; }, pause: () => { playing = false; },
    visit: (track, seconds) => { log.push(`visit ${track.record.rkey}`); if (seconds) log.push(`from ${seconds}`); model.suspend(); suspended = true; },
    setQueue: (tracks, n) => { shown = tracks; here = n; }, setRepeat: () => {}, error: message => { errors.push(message); },
  };
  const model = createPersonalPlayback({ target: () => target, account: () => ({ did, ready: true, accountSync: false }), id: (n => () => `id${n++}`)(0), storage,
    consumeLogin: () => false, socket: () => { throw new Error('no account queue here'); },
    resolve: async ids => { const all = queue.filter(track => ids.includes(track.id)); return { data: all.filter(track => !lost.has(track.record.rkey)), missing: all.filter(track => lost.has(track.record.rkey)).map(track => track.id) }; },
    hidden: id => hiddenCopy(id, did, NSID, async rkey => { looked.push(rkey); return closed.has(rkey) ? hidden(rkey) : undefined; }),
    recent: async () => ({ object: 'list', data: [], has_more: false }) });
  const stop = model.start();
  await wait(() => shown.length === queue.length, 'the saved queue shows');
  await settle();
  return { model, log, errors, looked, saves, lost, closed, titles: () => shown.map(track => track.metadata.title), at: () => here, playing: () => playing,
    ids: () => shown.map(track => track.id), back: () => { suspended = false; model.restore(); }, stop: () => stop?.() };
}

test("your track that's only you now plays on the player those have, and the queue goes on after it", async () => {
  const queue = [listed('a'), listed('b'), listed('c')];
  const it = await app({ queue, gone: ['b'], only: ['b'] });
  try {
    it.model.select(1);
    await wait(() => it.log.includes('visit b'), 'the only-you copy plays');
    assert.equal(it.at(), 1, 'the queue waits at it');
    assert.deepEqual(it.errors, []);
    it.back();
    void it.model.goOn(1);
    await wait(() => it.log.includes('c') && it.playing(), 'the next one plays');
    assert.equal(it.at(), 2);
    assert.deepEqual(it.ids(), queue.map(track => track.id), 'the queue itself never holds an only-you address');
    it.model.select(1);
    await wait(() => it.log.filter(entry => entry === 'visit b').length === 2, 'it plays again');
    it.back();
    void it.model.goOn(-1);
    await wait(() => it.log.at(-1) === 'a', 'previous goes to the one before');
  } finally { it.stop(); }
});

test('after a restart the entry keeps its title, and neither that nor its cover is saved with the queue', async () => {
  const it = await app({ queue: [listed('a'), listed('b')], gone: ['b'], only: ['b'] });
  try {
    it.model.select(1);
    await wait(() => it.log.includes('visit b'), 'the only-you copy plays');
    assert.deepEqual(it.titles(), ['a', 'b, only you']);
    it.back();
    it.model.save();
    await settle();
    assert.ok(!JSON.stringify(it.saves.at(-1)).includes('only you'));
    assert.ok(!JSON.stringify(it.saves.at(-1)).includes('/space/'));
  } finally { it.stop(); }
});

test("somebody else's track that's gone is passed over, either way, and nobody looks for where it went", async () => {
  for (const did of [me, null]) {
    const it = await app({ queue: [listed('a', other), listed('b', other), listed('c', other)], gone: ['b'], only: ['b'], did });
    try {
      it.model.select(1);
      await wait(() => it.log.at(-1) === 'c' && it.playing(), 'the next one plays');
      assert.equal(it.titles()[1], 'unavailable track');
      it.model.select(1);
      await wait(() => it.log.at(-1) === 'a', 'going back passes it backwards');
      assert.deepEqual([it.looked, it.errors], [[], []]);
    } finally { it.stop(); }
  }
});

test('with nothing after it, a track that is gone says so once', async () => {
  const it = await app({ queue: [listed('a', other), listed('b', other)], gone: ['b'] });
  try {
    it.model.select(1);
    await wait(() => it.errors.length > 0, 'it says so');
    await settle();
    assert.deepEqual(it.errors, ['this track is unavailable']);
    assert.equal(it.playing(), false);
  } finally { it.stop(); }
});

test("a track that wouldn't play but is still listed is not passed over", async () => {
  const it = await app({ queue: [listed('a'), listed('b')] });
  try {
    it.lost.add('b');
    const asked = it.lost.has.bind(it.lost);
    // the play answer said gone, the listing says it's there
    let loads = 0;
    it.lost.has = rkey => rkey === 'b' ? loads++ === 0 : asked(rkey);
    it.model.select(1);
    await wait(() => it.errors.length > 0, 'it says it could not play');
    assert.match(it.errors[0], /could not play this track/);
    assert.equal(it.at(), 1);
  } finally { it.stop(); }
});

test("a track that's public again plays from the queue as it stands", async () => {
  const queue = [listed('a'), listed('b')];
  const it = await app({ queue });
  try {
    void it.model.playAmong(listed('new'));
    await wait(() => it.log.at(-1) === 'new' && it.playing(), 'it plays');
    assert.deepEqual(it.titles(), ['a', 'new', 'b'], 'right after the one the queue was at');
    void it.model.playAmong(queue[1]);
    await wait(() => it.log.at(-1) === 'b', 'one already queued plays where it is');
    assert.deepEqual(it.titles(), ['a', 'new', 'b']);
  } finally { it.stop(); }
});

test('a track that was gone and is public again plays, by its name', async () => {
  const it = await app({ queue: [listed('a', other), listed('b', other), listed('c', other)], gone: ['b'] });
  try {
    it.model.select(1);
    await wait(() => it.log.at(-1) === 'c', 'it is passed over');
    it.lost.delete('b');
    it.model.select(1);
    await wait(() => it.log.at(-1) === 'b' && it.titles()[1] === 'b', 'it plays');
    assert.deepEqual(it.errors, []);
  } finally { it.stop(); }
});

test('a track made public while it plays privately goes on in the queue where it was, or waits there paused', async () => {
  for (const playing of [true, false]) {
    const it = await app({ queue: [listed('a'), listed('b')] });
    try {
      void it.model.playAmong(listed('b'), { position: 17, playing });
      await wait(() => it.log.includes('b') && it.log.includes('at 17'), 'it is there, at its place');
      await settle();
      assert.deepEqual([it.at(), it.playing()], [1, playing]);
    } finally { it.stop(); }
  }
});

test('plyr.fm is only asked about an only-you track once it has left the private space', async () => {
  const asked: string[] = [];
  const places = (still: boolean) => ({ hidden: async () => still ? hidden('a') : undefined, listed: async (id: string) => { asked.push(id); return listed('a'); } });
  assert.equal(await madePublic(hidden('a'), me, NSID, places(true)), undefined);
  assert.equal(await madePublic(hidden('a'), other, NSID, places(false)), undefined);
  assert.deepEqual(asked, []);
  assert.equal((await madePublic(hidden('a'), me, NSID, places(false)))?.id, listed('a').id);
});

test("a sound that stops partway because its track moved goes on in your private player, or is passed over", async () => {
  const mine = await app({ queue: [listed('a'), listed('b')] });
  try {
    mine.model.select(0);
    await wait(() => mine.playing(), 'it plays');
    assert.equal(await mine.model.brokeOff(21), false, 'still where it was: the player says what went wrong');
    assert.deepEqual(mine.log, ['a', 'at 0'].filter(entry => mine.log.includes(entry)));
    mine.lost.add('a'); mine.closed.add('a');
    assert.equal(await mine.model.brokeOff(21), true);
    assert.deepEqual(mine.log.slice(-2), ['visit a', 'from 21']);
    assert.deepEqual(mine.errors, []);
  } finally { mine.stop(); }
  const theirs = await app({ queue: [listed('a', other), listed('b', other)] });
  try {
    theirs.model.select(0);
    await wait(() => theirs.playing(), 'it plays');
    theirs.lost.add('a');
    assert.equal(await theirs.model.brokeOff(21), true);
    await wait(() => theirs.log.at(-1) === 'b' && theirs.playing(), 'the next one plays');
    assert.deepEqual([theirs.looked, theirs.errors], [[], []]);
  } finally { theirs.stop(); }
});
