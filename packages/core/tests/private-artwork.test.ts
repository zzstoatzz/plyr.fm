import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createAuthConfig } from '../src/auth-config.ts';
import { artistName } from '../src/artist-name.ts';
import { createPrivateLibrary, drawPrivateCovers, keepPrivateCovers, loadPrivateTracks, type PrivateCreate } from '../src/publishing/private-music.ts';

const library = createPrivateLibrary(createAuthConfig());
const owner = 'did:plc:fixture', space = library.privateSpace(owner);
const audioCid = 'bafkreiaudioaudioaudioaudioaudioaudioaudioaudio', imageCid = 'bafkreiimageimageimageimageimageimageimageimage';
const policy = { $type: 'com.atproto.memberspace.policy', publicRead: false, publicWrite: false, publishPolicy: false, publishMembers: false };
const fixtureImage = (name: string) => new Uint8Array(readFileSync(new URL(`fixtures/images/${name}`, import.meta.url)));
const file = (type: string, size: number) => ({ name: 'song.mp3', type, size, arrayBuffer: async () => new ArrayBuffer(size) });
const picked = fixtureImage('photo.jpg'), drawn = fixtureImage('clean/photo.jpg');
const photo = { name: 'cover.jpg', type: 'image/jpeg', size: picked.length, arrayBuffer: async () => picked.slice().buffer };

function fixture() {
  const edited = new Set<string>();
  const records = new Map<string, unknown>(), blobs: string[] = [], images: Uint8Array[] = [], calls: string[] = [];
  const agent = { async handle(path: string, init: { method: string; body?: unknown; headers?: Record<string, string> }) {
    const method = path.slice('/xrpc/'.length).split('?')[0], params = new URLSearchParams(path.split('?')[1] ?? '');
    calls.push(path);
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (method === 'com.atproto.space.createSpace') return json({ error: 'SpaceAlreadyExists' }, 400);
    if (method === 'com.atproto.space.getSpace') return json({ space, policy });
    if (method === 'com.atproto.repo.uploadBlob') {
      const type = init.headers?.['content-type'] ?? '';
      blobs.push(type);
      if (type.startsWith('image/')) images.push(new Uint8Array(init.body as ArrayBuffer));
      return json({ blob: { $type: 'blob', ref: { $link: type.startsWith('image/') ? imageCid : audioCid }, mimeType: type, size: 1 } });
    }
    if (method === 'com.atproto.space.createRecord') {
      const body = JSON.parse(String(init.body));
      records.set(body.rkey, body.record);
      return json({ uri: `${space}/${owner}/fm.plyr.track/${body.rkey}`, cid: 'bafyrecord' });
    }
    if (method === 'com.atproto.space.putRecord') {
      const body = JSON.parse(String(init.body));
      if (body.space !== `at:space/${owner}/fm.plyr.privateMedia/self`) return json({ error: 'InvalidRequest' }, 400);
      records.set(body.rkey, body.record);
      edited.add(body.rkey);
      return json({ uri: `${space}/${owner}/fm.plyr.track/${body.rkey}`, cid: 'bafyedited' });
    }
    if (method === 'com.atproto.space.getRecord') {
      const value = records.get(params.get('rkey') ?? '');
      return value ? json({ uri: `${space}/${owner}/fm.plyr.track/${params.get('rkey')}`, cid: edited.has(params.get('rkey') ?? '') ? 'bafyedited' : 'bafyrecord', value }) : json({ error: 'RecordNotFound' }, 400);
    }
    if (method === 'com.atproto.space.listRecords') {
      const all = [...records], size = Number(params.get('limit')), from = Number(params.get('cursor') ?? 0);
      const next = from + size < all.length ? String(from + size) : undefined;
      return json({ records: all.slice(from, from + size).map(([rkey, value]) => ({ collection: 'fm.plyr.track', rkey, cid: `bafyrecord${rkey}`, value })), ...(next ? { cursor: next } : {}) });
    }
    return json({ error: 'UnknownMethod' }, 404);
  } };
  const auth = { did: owner, rpc: 'https://pds.fixture', agent, privatePublishing: true, privateDeleting: true, privateEditing: true } as never;
  const stored: PrivateCreate[] = [];
  const storage = {
    load: async () => stored, put: async (operation: PrivateCreate) => { stored.push(operation); },
    archive: async () => {}, delete: async (operation: PrivateCreate) => { stored.splice(stored.indexOf(operation), 1); },
  };
  return { records, blobs, images, calls, auth, storage };
}

test('a private upload keeps its cover as a blob in the private record, never as a public url', async () => {
  const { records, blobs, images, auth, storage } = fixture();
  const seen: unknown[] = [];
  const pds = library.privatePds(auth, () => auth, storage, () => '3jzfcijpj2z2a', async artwork => { seen.push(artwork); return 'blob:cover'; });
  const { result } = await pds.upload({ file: file('audio/mpeg', 10), artwork: photo, title: 'song', artist: 'me', description: '', tags: [] }, () => {});
  assert.equal(result.state, 'accepted');
  assert.deepEqual(blobs, ['audio/mpeg', 'image/jpeg']);
  assert.deepEqual(images, [drawn]);
  const record = records.get('3jzfcijpj2z2a') as Record<string, unknown>;
  assert.deepEqual((record.imageBlob as { ref: unknown }).ref, { $link: imageCid });
  assert.equal('imageUrl' in record, false);
  const [covered] = await (await pds.list()).covered;
  assert.equal(covered.media.artwork?.url, 'blob:cover');
  assert.deepEqual(seen[0], { space, repo: owner, cid: imageCid, mimeType: 'image/jpeg' });
  assert.equal((await pds.track('3jzfcijpj2z2a'))?.media.artwork?.url, 'blob:cover');
});

test('an only-you track saved under an old name shows the current one, and the saved one when that cannot be read', async () => {
  const { records, auth, storage } = fixture();
  const named = (accountName?: () => Promise<string | undefined>) => library.privatePds(auth, () => auth, storage, () => '3jzfcijpj2z2a', undefined, accountName);
  const pds = named(async () => 'new me');
  await pds.upload({ file: file('audio/mpeg', 10), artwork: null, title: 'song', artist: 'me', description: '', tags: [] }, () => {});
  assert.equal(artistName((await (await pds.list()).covered)[0]), 'new me');
  assert.equal(artistName((await pds.track('3jzfcijpj2z2a'))!), 'new me');
  assert.equal((records.get('3jzfcijpj2z2a') as { artist: string }).artist, 'me');
  for (const other of [named(), named(async () => undefined), named(async () => { throw new Error('offline'); })])
    assert.equal(artistName((await other.track('3jzfcijpj2z2a'))!), 'me');
});

test('a cover that cannot be read leaves the private track listed without art', async () => {
  const { auth, storage } = fixture();
  const pds = library.privatePds(auth, () => auth, storage, () => '3jzfcijpj2z2a', async () => { throw new Error('offline'); });
  await pds.upload({ file: file('audio/mpeg', 10), artwork: photo, title: 'song', artist: 'me', description: '', tags: [] }, () => {});
  const tracks = await (await pds.list()).covered;
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].media.artwork, undefined);
});

test('a private upload without a cover writes no image, and an unsupported cover is refused before any upload', async () => {
  const { records, blobs, auth, storage } = fixture();
  const pds = library.privatePds(auth, () => auth, storage, () => '3jzfcijpj2z2a');
  await assert.rejects(pds.upload({ file: file('audio/mpeg', 10), artwork: file('image/heic', 5), title: 'song', artist: 'me', description: '', tags: [] }, () => {}), /cover/);
  assert.deepEqual(blobs, []);
  await pds.upload({ file: file('audio/mpeg', 10), artwork: null, title: 'song', artist: 'me', description: '', tags: [] }, () => {});
  assert.equal('imageBlob' in (records.get('3jzfcijpj2z2a') as object), false);
});

test('a private create carrying a public image url is rejected', () => {
  const rkey = '3jzfcijpj2z2a';
  assert.throws(() => library.privateCreate({ owner, rkey, uri: `${space}/${owner}/fm.plyr.track/${rkey}`, record: { $type: 'fm.plyr.track', audioBlob: {}, imageUrl: 'https://x.invalid/a.jpg' } }, owner));
});

test('a private upload is labeled by its bytes, not its name', async () => {
  const { records, blobs, auth, storage } = fixture();
  const pds = library.privatePds(auth, () => auth, storage, () => '3jzfcijpj2z2a');
  const wav = new Uint8Array(64);
  wav.set(new TextEncoder().encode('RIFF'), 0);
  wav.set(new TextEncoder().encode('WAVE'), 8);
  const renamed = { name: 'merch shop.m4a', type: 'audio/mp4', size: wav.byteLength, arrayBuffer: async () => wav.buffer };
  await pds.upload({ file: renamed, artwork: null, title: 'song', artist: 'me', description: '', tags: [] }, () => {});
  assert.deepEqual(blobs, ['audio/wav']);
  assert.equal((records.get('3jzfcijpj2z2a') as Record<string, unknown>).fileType, 'wav');
});

test('your private tracks list as soon as the records are in, and covers follow without holding it back', async () => {
  const { records, calls, auth, storage } = fixture();
  const cover = { $type: 'blob', ref: { $link: imageCid }, mimeType: 'image/jpeg', size: 1 };
  for (let at = 0; at < 150; at++) records.set(`3jzfcijpj2z${String(at).padStart(3, 'a')}`, { $type: 'fm.plyr.track', title: `song ${at}`, artist: 'me', createdAt: '2026-12-16T00:00:00Z', audioBlob: {}, imageBlob: cover });
  let release!: () => void;
  const stuck = new Promise<void>(resolve => { release = resolve; });
  const pds = library.privatePds(auth, () => auth, storage, () => '3jzfcijpj2z2a', async () => { await stuck; return 'blob:cover'; });
  const { tracks, covered } = await loadPrivateTracks(cursor => pds.list(cursor));
  assert.equal(tracks.length, 150);
  assert.ok(tracks.every(track => !track.media.artwork));
  // one policy read for the whole load, and pages of 100 rather than 20
  assert.equal(calls.filter(path => path.includes('getSpace')).length, 1);
  assert.equal(calls.filter(path => path.includes('listRecords')).length, 2);
  release();
  const withCovers = await covered;
  assert.equal(withCovers.length, 150);
  assert.ok(withCovers.every(track => track.media.artwork?.url === 'blob:cover'));
});

test('covers are read a few at a time and drawn as they arrive', async () => {
  const { records, auth, storage } = fixture();
  for (let at = 0; at < 20; at++) records.set(`3jzfcijpj2z${String(at).padStart(3, 'a')}`, { $type: 'fm.plyr.track', title: `song ${at}`, artist: 'me', createdAt: '2026-12-16T00:00:00Z', audioBlob: {},
    imageBlob: { $type: 'blob', ref: { $link: imageCid }, mimeType: 'image/jpeg', size: 1 } });
  let reading = 0, most = 0;
  const pds = library.privatePds(auth, () => auth, storage, () => '3jzfcijpj2z2a', async () => {
    most = Math.max(most, ++reading);
    await new Promise(resolve => setTimeout(resolve, 1));
    reading--;
    return 'blob:cover';
  });
  const drawn: number[] = [];
  const { covered } = await pds.list(undefined, some => { assert.ok(some.every(track => track.media.artwork)); drawn.push(some.length); });
  assert.equal((await covered).length, 20);
  assert.equal(most, 8);
  assert.deepEqual(drawn, [8, 8, 4]);
});

test('a reload keeps covers already drawn for the same records', () => {
  const track = (cid: string, url?: string) => ({ record: { cid }, media: url ? { artwork: { url } } : {} }) as never;
  const [kept, fresh] = keepPrivateCovers([track('a'), track('b')], [track('a', 'blob:a'), track('c', 'blob:c')]);
  assert.equal((kept as { media: { artwork?: { url: string } } }).media.artwork?.url, 'blob:a');
  assert.equal((fresh as { media: { artwork?: unknown } }).media.artwork, undefined);
});

test('covers that arrive late draw into the list as it is now', () => {
  const track = (cid: string, url?: string) => ({ record: { cid }, media: url ? { artwork: { url } } : {} }) as never;
  const drawn = drawPrivateCovers([track('a'), track('b', 'blob:b'), track('edited')], [track('a', 'blob:a'), track('b'), track('deleted', 'blob:c')]);
  assert.deepEqual(drawn.map(item => [item.record.cid, item.media.artwork?.url]), [['a', 'blob:a'], ['b', 'blob:b'], ['edited', undefined]]);
});

const saved = { $type: 'fm.plyr.track', title: 'dumbojazz', artist: 'me', album: 'soundcloud', description: 'from soundcloud', tags: ['jazz'], fileType: 'wav', visibility: 'unlisted', downloadPolicy: 'off',
  features: [{ did: 'did:plc:friend' }], audioBlob: { $type: 'blob', ref: { $link: audioCid }, mimeType: 'audio/wav', size: 9 }, createdAt: '2026-12-16T00:00:00.000Z', duration: 61 };
const asIs = { title: saved.title, album: saved.album, description: saved.description };

test('an only-you track takes every edit a public one does, and keeps what the form does not show', async () => {
  const { records, blobs, images, auth, storage } = fixture();
  records.set('3jzfcijpj2z2a', saved);
  const pds = library.privatePds(auth, () => auth, storage, () => '3jzfcijpj2z2b', async () => 'blob:cover');
  const first = (await pds.open('3jzfcijpj2z2a'))!;
  await pds.edit('3jzfcijpj2z2a', { title: ' renamed ', album: '', description: 'new notes', tags: ['Ambient'], explicit: true, artwork: photo }, first.revision);
  assert.deepEqual(blobs, ['image/jpeg']);
  assert.deepEqual(images, [drawn]);
  const { imageBlob, album: _album, ...kept } = { ...saved, ...records.get('3jzfcijpj2z2a') as Record<string, unknown> } as Record<string, unknown>;
  assert.equal('album' in (records.get('3jzfcijpj2z2a') as object), false);
  assert.deepEqual((imageBlob as { ref: unknown }).ref, { $link: imageCid });
  const { album: _was, ...rest } = saved;
  assert.deepEqual(kept, { ...rest, title: 'renamed', description: 'new notes', tags: ['ambient'], labels: { $type: 'com.atproto.label.defs#selfLabels', values: [{ val: 'explicit' }] } });

  const second = (await pds.open('3jzfcijpj2z2a'))!;
  assert.equal(second.track.media.artwork?.url, 'blob:cover');
  await pds.edit('3jzfcijpj2z2a', { ...asIs, artwork: null }, second.revision);
  assert.equal('imageBlob' in (records.get('3jzfcijpj2z2a') as object), false);
});

test('editing an only-you track needs the edit grant, a title, a supported cover, and the latest version', async () => {
  const { records, blobs, auth, storage } = fixture();
  records.set('3jzfcijpj2z2a', saved);
  const pds = library.privatePds(auth, () => auth, storage, () => '3jzfcijpj2z2b');
  const { revision } = (await pds.open('3jzfcijpj2z2a'))!;
  await assert.rejects(pds.edit('3jzfcijpj2z2a', { ...asIs, title: '  ' }, revision), /title/);
  await assert.rejects(pds.edit('3jzfcijpj2z2a', { ...asIs, artwork: file('image/heic', 5) }, revision), /cover/);
  await assert.rejects(pds.edit('3jzfcijpj2z2a', { ...asIs, title: 'x' }, { ...revision, cid: 'bafyolder' }), /changed elsewhere/);
  await assert.rejects(pds.edit('3jzfcijpj2z2c', { ...asIs, title: 'x' }, revision), /couldn’t find/);
  assert.equal(await pds.open('3jzfcijpj2z2c'), undefined);
  const withoutGrant = { ...(auth as object), privateEditing: false } as never;
  const older = library.privatePds(withoutGrant, () => withoutGrant, storage, () => 'x');
  await assert.rejects(older.edit('3jzfcijpj2z2a', { ...asIs, title: 'x' }, revision), /sign in again/);
  // changing nothing writes nothing, so an older sign-in can still change who can listen
  assert.equal(await older.edit('3jzfcijpj2z2a', { ...asIs, explicit: false, sexual: false, listed: false }, revision), revision);
  assert.deepEqual(records.get('3jzfcijpj2z2a'), saved);
  assert.deepEqual(blobs, []);
});
