import assert from 'node:assert/strict';
import test from 'node:test';
import type { ListDetail, Track } from '../src/api.ts';
import { createPlaylistMaking, withAdded } from '../src/collections/playlist-making.ts';

const track = (name: string) => ({ record: { uri: `at://did:plc:a/fm.plyr.track/${name}` }, artist: { did: 'did:plc:a' } }) as Track;
const list = (owner = 'did:plc:me') => ({
  id: 'pls_x', object: 'playlist', owner: { did: owner }, record: { uri: `at://${owner}/fm.plyr.list/x` }, metadata: { name: 'mine' },
  members: [{ position: 0, subject: { uri: track('one').record.uri }, availability: 'available', track: track('one') }]
}) as unknown as ListDetail;

function making(owner?: string) {
  let account = { did: 'did:plc:me' as string | null, rpc: {} as unknown };
  let changed = () => {};
  const made = createPlaylistMaking({
    getAuth: () => account, subscribeAuth: listener => { changed = listener; },
    api: { playlist: async () => list(owner) } as never,
    pds: () => ({ createPlaylist: async () => ({ uri: 'at://did:plc:me/fm.plyr.list/new' }), pendingCreates: async () => [], addToPlaylist: async () => {} }) as never,
    space: () => ({}) as never, onlyYou: { open() {}, put() {} }, onlyYouDetail: async () => undefined, parseId: () => undefined,
    sayError() {}, followed: async () => [], popular: async () => []
  });
  return { ...made, switchTo(did: string | null) { account = { did, rpc: {} }; changed(); } };
}
const settled = () => new Promise(resolve => setTimeout(resolve));

test('the atlas and the playlist page fill the same playlist', async () => {
  const { newPlaylist, playlistFor } = making();
  const maker = newPlaylist();
  maker.add(track('one'));
  await settled();
  assert.equal(await playlistFor(maker.snapshot().made!.id), maker);
  assert.notEqual(newPlaylist(), maker, 'a made playlist is not the next new one');
});

test('someone else\'s playlist cannot be filled, and a switch starts over', async () => {
  assert.equal(await making('did:plc:them').playlistFor('pls_x'), undefined);
  const { newPlaylist, switchTo } = making();
  const maker = newPlaylist();
  maker.rename('mine');
  assert.equal(newPlaylist(), maker);
  switchTo('did:plc:other');
  assert.equal(newPlaylist().snapshot().name, '');
});

test('added tracks follow the ones the catalog has, once each', () => {
  const known = list();
  assert.equal(withAdded(known, [track('one')]), known);
  assert.deepEqual(withAdded(known, [track('one'), track('two')]).members.map(member => member.position), [0, 1]);
});
