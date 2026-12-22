import assert from 'node:assert/strict';
import { test } from 'node:test';
import { albumPublishing } from '../src/collections/album-pds.ts';
import { CollectionOrderConflict, type CollectionItem, type CollectionRevision } from '../src/collections/collection-order.ts';
import { collectionOrdering } from '../src/collections/collection-order-pds.ts';
import { readAlbumUploadPlan } from '../src/publishing/album-upload-plan.ts';
import type { RepoRpc } from '../src/publishing/repo-rpc.ts';

const did = 'did:plc:fixture';
const trackCollection = 'fm.plyr.track';
const collection = 'fm.plyr.list';
const prefix = `at://${did}/${trackCollection}/`;
const missing = '3222222222229';

const blob = (link: string) => ({ $type: 'blob', ref: { $link: link }, mimeType: 'image/jpeg', size: 1 });
const albumCover = blob('bnewcover');

function fixture(ordering?: ReturnType<typeof collectionOrdering>, covers: Record<string, string> = {}) {
  const reads: string[] = [];
  const trackWrites: { rkey: string; swap: string; record: Record<string, unknown> }[] = [];
  const published: { name: string; items: CollectionItem[]; draftId?: string }[] = [];
  let handoffs = 0;
  const rpc: RepoRpc = {
    async get(method, options) {
      assert.equal(method, 'com.atproto.repo.getRecord');
      assert.equal(options.params.repo, did);
      assert.equal(options.params.collection, trackCollection);
      assert.ok('rkey' in options.params);
      const { rkey } = options.params;
      reads.push(rkey);
      if (rkey === missing) return { ok: false, status: 400, data: { error: 'RecordNotFound' } };
      return { ok: true, data: { uri: prefix + rkey, cid: 'current-' + rkey,
        value: { $type: trackCollection, title: rkey, ...(rkey === 'private' ? { visibility: 'private' } : rkey === 'unlisted' ? { visibility: 'unlisted' } : {}),
          ...(rkey === 'closed' ? { audioSpace: `at://${did}/space/fm.plyr.next.audio/3album/${did}/${trackCollection}/closed` } : rkey === 'borrowed' ? { audioSpace: `at://did:plc:another/space/fm.plyr.next.audio/3album/${did}/${trackCollection}/borrowed` } : {}),
          ...(covers[rkey] ? { imageBlob: blob(covers[rkey]) } : {}) } } };
    },
    async post(method, options) {
      // the only track write album publishing makes: the album cover onto a track
      assert.equal(method, 'com.atproto.repo.putRecord');
      const input = options.input as { collection: string; rkey: string; swapRecord: string; record: Record<string, unknown> };
      assert.equal(input.collection, trackCollection);
      if (input.rkey === 'edited') return { ok: false, status: 400, data: { error: 'InvalidSwap' } };
      // the host never answers this one, the way a stalled PDS leaves a request hanging
      if (input.rkey === 'hung') throw Object.assign(new Error('Network request failed'), { statusCode: 500, request: {} });
      trackWrites.push({ rkey: input.rkey, swap: input.swapRecord, record: input.record });
      return { ok: true, data: { uri: prefix + input.rkey, cid: 'covered-' + input.rkey } };
    }
  } as RepoRpc;
  const assertSession = () => {};
  const albums = albumPublishing({
    rpc, did, trackCollection, assertSession,
    ordering: ordering ?? collectionOrdering({ rpc, did, collection, kind: 'album', assertSession, settle: async () => 'indexed' }),
    async uploadCover() { return { imageBlob: albumCover }; },
    async trackCover(imageBlob) { return { imageBlob, imageUrl: 'https://pds.example/cover' }; },
    async publish(name, items, _cover, draft) {
      published.push({ name, items, draftId: draft?.id });
      await draft?.handedOff();
      return { uri: `at://${did}/${collection}/3album`, status: 'pending' };
    },
  });
  const draft = { id: 'album-draft', reservedRkey: '3222222222232', async handedOff() { handoffs++; } };
  return { albums, draft, reads, published, trackWrites, handoffs: () => handoffs };
}

test('a bulk album publishes current PDS references in the selected order', async () => {
  const f = fixture();
  const keys = ['3222222222223', '3222222222222'];
  const tracks = keys.map(key => ({ uri: prefix + key, cid: 'current-' + key }));
  const result = await f.albums.createFromUploads('recordings', tracks, undefined, f.draft);
  assert.equal(result.status, 'pending');
  assert.deepEqual(f.reads, keys);
  assert.deepEqual(f.published, [{ name: 'recordings', items: tracks.map(subject => ({ subject })), draftId: f.draft.id }]);
  assert.equal(f.handoffs(), 1);
});

test('an album draft distinguishes a missing upload and rejects foreign and protected tracks', async () => {
  const f = fixture();
  assert.equal(await f.albums.readUpload(prefix + missing), null);
  await assert.rejects(f.albums.readUpload(`at://did:plc:another/${trackCollection}/3222222222222`), /your published tracks/);
  await assert.rejects(f.albums.readUpload(`at://${did}/space/private/${trackCollection}/3222222222222`), /your published tracks/);
  await assert.rejects(f.albums.readUpload(prefix + 'private'), /your published tracks/);
  await assert.rejects(f.albums.readUpload(prefix + 'borrowed'), /your published tracks/);
  // closed in the artist's own space, it's still a published track
  assert.deepEqual(await f.albums.readUpload(prefix + 'closed'), { uri: prefix + 'closed', cid: 'current-closed' });
  await assert.rejects(f.albums.createFromUploads('recordings', [{ uri: prefix + missing, cid: 'old' }], undefined, f.draft), /a song is gone/);
  assert.deepEqual(f.published, []);
  assert.equal(f.handoffs(), 0);
});

test('an album takes a track the artist edited since it was picked, at its current version', async () => {
  const f = fixture();
  await f.albums.createFromUploads('recordings', [{ uri: prefix + '3222222222222', cid: 'old' }], undefined, f.draft);
  assert.deepEqual(f.published[0].items, [{ subject: { uri: prefix + '3222222222222', cid: 'current-3222222222222' } }]);
});

test('an album plan preserves the selected order and stays with its original account', () => {
  const slots = ['3222222222223', '3222222222222'].map((reservedRkey, index) => ({
    reservedRkey, owner: did, id: `slot-${index}`, album: 'recordings', artist: 'fixture', title: `song ${index}`,
    audio: { name: `song-${index}.mp3`, type: 'audio/mpeg', size: 1024 },
  }));
  const plan = { id: 'album-draft', owner: did, reservedRkey: '3222222222232', name: 'recordings', coverName: 'scan.jpg', slots };
  const restored = readAlbumUploadPlan(plan, did);
  assert.deepEqual(restored.slots.map(slot => slot.reservedRkey), slots.map(slot => slot.reservedRkey));
  assert.equal(restored.coverName, plan.coverName);
  assert.throws(() => readAlbumUploadPlan(plan, 'did:plc:another'), /could not read/);
  assert.throws(() => readAlbumUploadPlan({ ...plan, slots: [slots[0], slots[0]] }, did), /could not read/);
  assert.throws(() => readAlbumUploadPlan({ ...plan, slots: [{ ...slots[0], reservedRkey: undefined }] }, did), /could not read/);
  // an upload onto one of the artist's albums names it, and only theirs
  assert.equal(readAlbumUploadPlan({ ...plan, into: `at://${did}/${collection}/3album` }, did).into, `at://${did}/${collection}/3album`);
  assert.equal('into' in restored, false);
  assert.throws(() => readAlbumUploadPlan({ ...plan, into: `at://did:plc:another/${collection}/3album` }, did), /could not read/);
});

test('adding a new upload to an album appends it once and retries one conflicting write', async () => {
  const albumUri = `at://${did}/${collection}/3album`;
  const first = { uri: prefix + '3222222222222', cid: 'current-3222222222222' };
  let items: CollectionItem[] = [{ subject: first }];
  const writes: CollectionItem[][] = [];
  let conflicts = 1;
  const ordering = {
    async read(uri: string): Promise<CollectionRevision> {
      return { uri, cid: 'list', value: { $type: collection, name: 'recordings', listType: 'album', items } } as CollectionRevision;
    },
    async write(_revision: CollectionRevision, next: CollectionItem[]) {
      if (conflicts-- > 0) throw new CollectionOrderConflict();
      writes.push(next);
      items = next;
      return { revision: _revision, status: 'indexed' as const };
    },
    async save() { throw new Error('unused'); },
  } as unknown as ReturnType<typeof collectionOrdering>;
  const f = fixture(ordering);
  const added = prefix + '3222222222223';
  await f.albums.appendUpload(albumUri, added);
  await f.albums.appendUpload(albumUri, added);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].map(item => item.subject.uri), [first.uri, added]);
  await assert.rejects(f.albums.appendUpload(albumUri, prefix + missing), /could not find the new track/);
});

test('a track kept out of feeds can still join an album', async () => {
  const f = fixture();
  assert.deepEqual(await f.albums.readUpload(prefix + 'unlisted'), { uri: prefix + 'unlisted', cid: 'current-unlisted' });
  await assert.rejects(f.albums.readUpload(prefix + 'private'), /published tracks/);
});

const artwork = { name: 'cover.jpg', type: 'image/jpeg', size: 1 } as never;

test('an uploaded album puts its cover on each track that has none', async () => {
  const f = fixture(undefined, { '3222222222223': 'bowncover' });
  const tracks = ['3222222222222', '3222222222223', 'edited'].map(key => ({ uri: prefix + key, cid: 'current-' + key }));
  await f.albums.createFromUploads('recordings', tracks, artwork, f.draft);
  assert.deepEqual(f.trackWrites.map(write => [write.rkey, write.swap]), [['3222222222222', 'current-3222222222222']]);
  assert.deepEqual(f.trackWrites[0].record, { $type: trackCollection, title: '3222222222222', imageBlob: albumCover, imageUrl: 'https://pds.example/cover' });
  // the album names each track's revision; a track edited meanwhile keeps the one it had
  assert.deepEqual(f.published[0].items.map(item => item.subject.cid), ['covered-3222222222222', 'current-3222222222223', 'current-edited']);
});

test('an album without a cover writes no track', async () => {
  const f = fixture();
  await f.albums.createFromUploads('recordings', [{ uri: prefix + '3222222222222', cid: 'current-3222222222222' }], undefined, f.draft);
  assert.deepEqual(f.trackWrites, []);
});

test('a new album cover replaces the old one only on tracks wearing it', async () => {
  const albumUri = `at://${did}/${collection}/3album`;
  const keys = ['3222222222222', '3222222222223', '3222222222224'];
  const items: CollectionItem[] = keys.map(key => ({ subject: { uri: prefix + key, cid: 'current-' + key } }));
  const writes: CollectionItem[][] = [];
  const ordering = {
    async write(_revision: CollectionRevision, next: CollectionItem[]) { writes.push(next); return { revision: _revision, status: 'indexed' as const }; },
  } as unknown as ReturnType<typeof collectionOrdering>;
  const f = fixture(ordering, { '3222222222222': 'boldcover', '3222222222223': 'bowncover' });
  const revision = { uri: albumUri, cid: 'list', value: { $type: collection, name: 'recordings', listType: 'album', items, imageBlob: blob('boldcover') } } as CollectionRevision;
  await f.albums.save(revision, [0, 1, 2], undefined, artwork);
  assert.deepEqual(f.trackWrites.map(write => write.rkey), ['3222222222222']);
  assert.deepEqual(writes[0].map(item => item.subject.cid), ['covered-3222222222222', 'current-3222222222223', 'current-3222222222224']);
});

test('album picks offer only albums, with their cover and size', async () => {
  const { albumPicks } = await import('../src/publishing/album-picks.ts');
  const list = (object: 'album' | 'playlist', name: string | null, cover?: string) => ({
    object, id: name ?? 'x', record: { uri: `at://${did}/${collection}/${name}`, cid: 'c', collection, rkey: 'r' },
    metadata: { name, created_at: '', updated_at: null }, owner: { did, profile: null },
    media: cover ? { artwork: { url: cover } } : undefined, metrics: { member_count: 3, available_count: 3, total_plays: 0 }
  });
  assert.deepEqual(albumPicks([list('album', 'demos', 'https://cover'), list('playlist', 'mix'), list('album', null)]), [
    { uri: `at://${did}/${collection}/demos`, name: 'demos', cover: 'https://cover', count: 3 },
    { uri: `at://${did}/${collection}/null`, name: 'untitled album', cover: undefined, count: 3 }
  ]);
});

test('a cover write the host never answers still makes the album, with the track as it is', async () => {
  const f = fixture();
  const tracks = ['3222222222222', 'hung', '3222222222223'].map(key => ({ uri: prefix + key, cid: 'current-' + key }));
  await f.albums.createFromUploads('recordings', tracks, { name: 'cover.jpg', type: 'image/jpeg', size: 1, arrayBuffer: async () => new ArrayBuffer(1) }, f.draft);
  assert.equal(f.published.length, 1);
  assert.deepEqual(f.published[0].items.map(item => item.subject.cid), ['covered-3222222222222', 'current-hung', 'covered-3222222222223']);
  assert.deepEqual(f.trackWrites.map(write => write.rkey), ['3222222222222', '3222222222223']);
});
