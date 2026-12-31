import test from 'node:test';
import assert from 'node:assert/strict';
import type { ListDetail, Track } from '@plyr/next-core/api';
import { SiriRefusal, siriPlay, siriRequest } from '../src/siri/siri-request.ts';

const track = (id: string) => ({ id, metadata: { title: id } }) as Track;
const list = (name: string, ids: (string | null)[]) => ({
  metadata: { name }, members: ids.map((id, position) => ({ position, track: id ? track(id) : null })),
}) as unknown as ListDetail;

function api(calls: string[] = []) {
  return {
    track: async (id: string) => { calls.push(`track ${id}`); return track(id); },
    album: async (id: string) => { calls.push(`album ${id}`); return list('the album', ['a1', null, 'a2']); },
    playlist: async (id: string) => { calls.push(`playlist ${id}`); return list('mix', []); },
    tracks: async (p: { artist_did?: string }) => { calls.push(`tracks ${p.artist_did}`); return { object: 'list', data: [track('t1'), track('t2')], has_more: false } as const; },
  };
}
const keepPlaying = async () => ({ object: 'list' as const, data: [track('k1'), track('k2')], has_more: true });

test('requests from native are checked before anything plays', () => {
  assert.deepEqual(siriRequest({ id: '1', kind: 'album', target: 'alb_x', title: 'x' }), { id: '1', kind: 'album', target: 'alb_x', title: 'x' });
  assert.deepEqual(siriRequest({ id: '2', kind: 'keep-playing', title: 'keep playing' }), { id: '2', kind: 'keep-playing', target: undefined, title: 'keep playing' });
  assert.equal(siriRequest({ id: '3', kind: 'album' }), undefined);
  assert.equal(siriRequest({ id: '4', kind: 'video', target: 'x' }), undefined);
  assert.equal(siriRequest(null), undefined);
});

test('a track plays on its own; an album plays its playable tracks in order under its name', async () => {
  const calls: string[] = [];
  const one = await siriPlay(api(calls), { id: '1', kind: 'track', target: 'trk_a' }, { loaded: false, keepPlaying });
  assert.ok(!('resume' in one));
  assert.equal(one.track.id, 'trk_a');
  assert.deepEqual(one.queue.map(t => t.id), ['trk_a']);
  const album = await siriPlay(api(calls), { id: '2', kind: 'album', target: 'alb_a' }, { loaded: false, keepPlaying });
  assert.ok(!('resume' in album));
  assert.deepEqual(album.queue.map(t => t.id), ['a1', 'a2']);
  assert.equal(album.label, 'the album');
  assert.deepEqual(calls, ['track trk_a', 'album alb_a']);
});

test('an artist plays their tracks; an empty playlist is refused', async () => {
  const artist = await siriPlay(api(), { id: '1', kind: 'artist', target: 'did:plc:x', title: 'vic' }, { loaded: false, keepPlaying });
  assert.ok(!('resume' in artist));
  assert.deepEqual(artist.queue.map(t => t.id), ['t1', 't2']);
  assert.equal(artist.label, 'vic');
  await assert.rejects(siriPlay(api(), { id: '2', kind: 'playlist', target: 'pls_x' }, { loaded: false, keepPlaying }), SiriRefusal);
});

test('"play plyr.fm" carries on with what is loaded, or starts keep playing', async () => {
  assert.deepEqual(await siriPlay(api(), { id: '1', kind: 'keep-playing' }, { loaded: true, keepPlaying }), { resume: true });
  const fresh = await siriPlay(api(), { id: '2', kind: 'keep-playing' }, { loaded: false, keepPlaying });
  assert.ok(!('resume' in fresh));
  assert.deepEqual(fresh.queue.map(t => t.id), ['k1', 'k2']);
  assert.equal(fresh.label, 'your suggestions');
});
