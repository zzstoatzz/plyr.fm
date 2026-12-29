import assert from 'node:assert/strict';
import test from 'node:test';
import type { Track } from '../src/api.ts';
import { createFreshTracks } from '../src/fresh-track.ts';

const queued: Track = {
  object: 'track', id: 'trk_a.1', record: { uri: 'at://did:plc:a/fm.plyr.track/1', cid: 'bafy', revision: null, collection: 'fm.plyr.track', rkey: '1' },
  metadata: { title: 'sketch', description: null, album: null, duration_seconds: 120, created_at: '' },
  artist: { did: 'did:plc:a', profile: { handle: 'a.test', display_name: 'a', avatar_url: null } },
  media: {}, access: { visibility: 'public' }, metrics: { play_count: 3, like_count: 0 }
};
const now = { ...queued, metadata: { ...queued.metadata, title: 'sketch (final)' }, metrics: { play_count: 21, like_count: 2 } };

test('the queued copy shows what the appview has now, read once per window', async () => {
  let clock = 0;
  let reads = 0;
  const tracks = createFreshTracks({ fetchTrack: async () => { reads++; return now; }, now: () => clock });
  let heard = 0;
  tracks.subscribe(() => { heard++; });
  assert.equal(tracks.fresh(queued), queued);
  const [first, second] = await Promise.all([tracks.load(queued), tracks.load(queued)]);
  assert.equal(first, now);
  assert.equal(second, now);
  assert.equal(tracks.fresh(queued).metrics.play_count, 21);
  assert.equal(tracks.fresh(queued).metadata.title, 'sketch (final)');
  assert.equal(heard, 1);
  await tracks.load(queued);
  assert.equal(reads, 1);
  clock += 31_000;
  await tracks.load(queued);
  assert.equal(reads, 2);
});

test('a failed read keeps showing the copy it had', async () => {
  const tracks = createFreshTracks({ fetchTrack: async () => { throw new Error('offline'); } });
  await assert.rejects(tracks.load(queued));
  assert.equal(tracks.fresh(queued), queued);
});

test('a read from before the moment asked for is made again, and can not land on top of the newer one', async () => {
  let clock = 0;
  const answers: ((track: Track) => void)[] = [];
  const tracks = createFreshTracks({ fetchTrack: () => new Promise<Track>(done => { answers.push(done); }), now: () => clock });
  const slow = tracks.load(queued);
  clock = 1_000;
  const wanted = tracks.load(queued, 500);
  assert.equal(answers.length, 2);
  answers[1](now);
  assert.equal(await wanted, now);
  answers[0](queued);
  assert.equal(await slow, now);
  await tracks.load(queued, 900);
  assert.equal(answers.length, 2);
});
