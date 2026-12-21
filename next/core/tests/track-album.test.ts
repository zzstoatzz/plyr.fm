import assert from 'node:assert/strict';
import test from 'node:test';
import type { ListSummary } from '../src/api.ts';
import { albumFor, createTrackAlbums } from '../src/catalog/track-album.ts';

const album = (id: string, name: string | null, object: 'album' | 'playlist' = 'album'): ListSummary => ({
  object, id, record: { uri: `at://did:plc:a/fm.plyr.list/${id}`, cid: 'c', collection: 'fm.plyr.list', rkey: id },
  metadata: { name, created_at: '2026-01-01T00:00:00Z', updated_at: null },
  owner: { did: 'did:plc:a', profile: null }, metrics: { member_count: 1, available_count: 1, total_plays: 0 },
});
const track = (name: string | null) => ({ artist: { did: 'did:plc:a', profile: { handle: 'a', display_name: 'a', avatar_url: null } }, metadata: { title: 't', description: null, album: name, duration_seconds: null, created_at: '' } });

test('a track finds its album by title, ignoring case and edge spaces', () => {
  assert.deepEqual(albumFor(' Tide Out ', [album('alb_1', 'other'), album('alb_2', 'tide out')]), { id: 'alb_2', uri: 'at://did:plc:a/fm.plyr.list/alb_2', name: 'tide out' });
});

test('no album name, no match, or only a playlist by that name is no album', () => {
  assert.equal(albumFor(null, [album('alb_1', 'x')]), null);
  assert.equal(albumFor('x', [album('alb_1', 'y')]), null);
  assert.equal(albumFor('x', [album('pls_1', 'x', 'playlist')]), null);
});

test('one album list per artist answers every track, and peek knows it after', async () => {
  let calls = 0;
  const albums = createTrackAlbums(async () => { calls++; return [album('alb_1', 'blue')]; });
  assert.equal(albums.peek(track('blue')), undefined);
  assert.equal(albums.peek(track(null)), null);
  assert.equal((await albums.load(track('blue')))?.id, 'alb_1');
  assert.equal(await albums.load(track('green')), null);
  assert.equal(albums.peek(track('blue'))?.id, 'alb_1');
  assert.equal(calls, 1);
});
