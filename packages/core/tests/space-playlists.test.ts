import assert from 'node:assert/strict';
import test from 'node:test';
import type { Track } from '../src/api.ts';
import { createAuthConfig } from '../src/auth-config.ts';
import type { Auth } from '../src/auth-state.ts';
import { createOnlyYouPlaylists, createSpacePlaylists, resolveSubjects } from '../src/collections/space-playlists.ts';

const config = createAuthConfig({ siteUrl: 'https://plyr.fm' });
const playlists = createSpacePlaylists(config);
const did = 'did:plc:owner' as const;
const LIST = config.NSID.list;

const track = (uri: string, title = 'song'): Track => ({
  object: 'track', id: uri, record: { uri, cid: 'bafy' + title, collection: config.NSID.track, rkey: uri.split('/').pop()! },
  metadata: { title, artist_name: 'a', created_at: '2026-12-01T00:00:00Z', album: null, description: null, duration_seconds: 60 },
  artist: { did: 'did:plc:a', profile: { handle: 'a', display_name: 'a', avatar_url: null } }, media: {}, access: { visibility: 'public' }, metrics: { play_count: 0, like_count: 0 },
} as unknown as Track);

/** a PDS that keeps spaces and records in memory */
function fakePds() {
  const spaces = new Map<string, Record<string, unknown>>();
  const records = new Map<string, { cid: string; value: unknown }>();
  const calls: string[] = [];
  let n = 0;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const agent = {
    async handle(path: string, init?: RequestInit) {
      const url = new URL(path, 'https://pds.test');
      const method = url.pathname.slice('/xrpc/'.length);
      calls.push(method);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const space = String(url.searchParams.get('space') ?? body.space ?? '');
      if (method === 'com.atproto.space.createSpace') {
        const key = `at:space/${did}/${body.spaceType}/${body.skey}`;
        if (spaces.has(key)) return json(400, { error: 'SpaceAlreadyExists' });
        spaces.set(key, body.policy); return json(200, {});
      }
      if (method === 'com.atproto.space.listSpaces') {
        return json(200, { spaces: [...spaces.keys()].filter(key => key.includes(`/${url.searchParams.get('spaceType')}/`)).map(key => ({ space: key })) });
      }
      if (method === 'com.atproto.space.deleteSpace') {
        if (!spaces.delete(space)) return json(400, { error: 'SpaceNotFound' });
        for (const key of [...records.keys()]) if (key.startsWith(space + '/')) records.delete(key);
        return json(200, {});
      }
      const key = `${space}/${url.searchParams.get('repo') ?? body.repo}/${url.searchParams.get('collection') ?? body.collection}/${url.searchParams.get('rkey') ?? body.rkey}`;
      if (method === 'com.atproto.space.getRecord') {
        const found = records.get(key);
        return found ? json(200, { uri: key, cid: found.cid, value: found.value }) : json(400, { error: 'RecordNotFound' });
      }
      if (method === 'com.atproto.space.createRecord' || method === 'com.atproto.space.putRecord') {
        if (!spaces.has(space)) return json(400, { error: 'SpaceNotFound' });
        const cid = `bafycid${++n}`;
        records.set(key, { cid, value: body.record });
        return json(200, { uri: key, cid });
      }
      return json(400, { error: 'Unknown' });
    },
  };
  return { agent, spaces, records, calls };
}

function session(pds: ReturnType<typeof fakePds>, playlistSpaces = true) {
  const auth = { did, agent: pds.agent, rpc: {}, playlistSpaces } as unknown as Auth<unknown>;
  let rkey = 0;
  return playlists.pds(auth, () => auth, () => `3lplaylist${String(++rkey).padStart(3, '0')}`);
}

test('an only-you playlist is its own managed space, read back only by its owner', async () => {
  const pds = fakePds();
  const mine = session(pds);
  const made = await mine.create('  late night  ', track('at://did:plc:a/fm.plyr.track/one', 'one'));
  assert.equal(made.id, `${did}|3lplaylist001`);
  assert.ok(playlists.isOnlyYou(made));
  assert.equal(made.metadata.name, 'late night');
  assert.deepEqual(pds.spaces.get(`at:space/${did}/${config.PLAYLIST_SPACE_TYPE}/3lplaylist001`), { $type: 'com.atproto.managedspace.policy', managingApp: config.SPACE_MANAGING_APP });
  const listed = await mine.list();
  assert.deepEqual(listed.map(list => list.id), [made.id]);
  assert.equal(listed[0].metrics.member_count, 1);
  // nothing ever asks plyr.fm about it
  assert.ok(pds.calls.every(call => call.startsWith('com.atproto.space.')));
});

test('adds, removes and renames write the record in its space; a track already there writes nothing', async () => {
  const pds = fakePds();
  const mine = session(pds);
  const made = await mine.create('mix');
  const one = track('at://did:plc:a/fm.plyr.track/one', 'one');
  assert.equal(await mine.add(made.record.rkey, one), 'saved');
  assert.equal(await mine.add(made.record.rkey, one), 'present');
  await mine.add(made.record.rkey, track('at://did:plc:a/fm.plyr.track/two', 'two'));
  await mine.remove(made.record.rkey, one.record.uri);
  await mine.rename(made.record.rkey, 'renamed');
  const found = await mine.read(made.record.rkey);
  assert.equal(found?.value.name, 'renamed');
  assert.deepEqual(found?.value.items.map(item => item.subject.uri), ['at://did:plc:a/fm.plyr.track/two']);
  await assert.rejects(mine.rename(made.record.rkey, '   '), /needs a name/);
});

test('a write keeps fields another app stored on the record and its items', async () => {
  const pds = fakePds();
  const mine = session(pds);
  const made = await mine.create('mix', track('at://did:plc:a/fm.plyr.track/one', 'one'));
  const key = [...pds.records.keys()][0];
  const stored = pds.records.get(key)!;
  const value = stored.value as Record<string, unknown> & { items: Record<string, unknown>[] };
  pds.records.set(key, { cid: stored.cid, value: { ...value, mood: 'late', items: value.items.map(item => ({ ...item, note: 'keep' })) } });
  await mine.rename(made.record.rkey, 'renamed');
  const after = pds.records.get(key)!.value as Record<string, unknown> & { items: Record<string, unknown>[] };
  assert.equal(after.mood, 'late');
  assert.equal(after.items[0].note, 'keep');
  assert.equal(after.name, 'renamed');
});

test('an edit lands in one write, and never over a playlist that changed since', async () => {
  const pds = fakePds();
  const mine = session(pds);
  const [a, b, c] = ['a', 'b', 'c'].map(key => track(`at://did:plc:a/fm.plyr.track/${key}`, key));
  const { record } = await mine.create('mix', a);
  await mine.add(record.rkey, b);
  const held = [a.record.uri, b.record.uri];
  const writes = () => pds.calls.filter(call => call === 'com.atproto.space.putRecord').length;
  const before = writes();
  await mine.edit(record.rkey, { name: ' night mix ', held, entries: [1, c] });
  assert.equal(writes(), before + 1);
  const saved = (await mine.read(record.rkey))!.value;
  assert.equal(saved.name, 'night mix');
  assert.deepEqual(saved.items.map(item => item.subject), [b, c].map(item => ({ uri: item.record.uri, cid: item.record.cid })));
  await assert.rejects(mine.edit(record.rkey, { name: 'late', held, entries: [0] }), /changed elsewhere/);
});

test('a playlist whose record could not be written leaves no space behind', async () => {
  const pds = fakePds();
  const real = pds.agent.handle;
  pds.agent.handle = async (path, init) => path.includes('createRecord') ? new Response('{"error":"Unavailable"}', { status: 500 }) : real(path, init);
  await assert.rejects(session(pds).create('x'));
  assert.equal(pds.spaces.size, 0);
});

test('deleting removes the space; deleteAll clears every one', async () => {
  const pds = fakePds();
  const mine = session(pds);
  const a = await mine.create('a');
  await mine.create('b');
  await mine.delete(a.record.rkey);
  await mine.delete(a.record.rkey);
  assert.equal((await mine.list()).length, 1);
  // a space whose record can't be read is still deleted with the account
  pds.spaces.set(`at:space/${did}/${config.PLAYLIST_SPACE_TYPE}/3lorphan`, {});
  await mine.deleteAll();
  assert.equal(pds.spaces.size, 0);
});

test('without the grant nothing is attempted', async () => {
  const pds = fakePds();
  await assert.rejects(session(pds, false).create('x'), /sign in again/);
  assert.equal(pds.calls.length, 0);
});

test('a playlist id names its owner and rkey; public ids are not only-you', () => {
  assert.deepEqual(playlists.parseId(`${did}|3labc`), { owner: did, rkey: '3labc' });
  assert.equal(playlists.parseId('pls_abc'), undefined);
  assert.equal(playlists.isOnlyYou({ record: { uri: `at://${did}/fm.plyr.list/3labc` } }), false);
});

test('tracks resolve from the appview when public and the owner’s space when only-you; the rest are unavailable', async () => {
  const open = track('at://did:plc:a/fm.plyr.track/one', 'one');
  const closedUri = `at://${did}/space/${config.PRIVATE_SPACE_TYPE}/self/${did}/${config.NSID.track}/two`;
  const asked: string[][] = [];
  const found = await resolveSubjects([{ uri: open.record.uri, cid: 'x' }, { uri: closedUri, cid: 'y' }, { uri: 'at://did:plc:a/fm.plyr.track/gone', cid: 'z' }], {
    tracks: async uris => { asked.push(uris); return uris.includes(open.record.uri) ? [open] : []; },
    privateTrack: async uri => uri === closedUri ? track(closedUri, 'two') : undefined,
  });
  assert.deepEqual(asked, [[open.record.uri, 'at://did:plc:a/fm.plyr.track/gone']]);
  assert.equal(found.size, 2);
  const detail = await playlists.detail(did, { rkey: 'r', cid: 'c', value: { $type: LIST, name: 'n', listType: 'playlist', createdAt: '2026-12-01T00:00:00Z',
    items: [{ subject: { uri: open.record.uri, cid: 'x' } }, { subject: { uri: 'at://did:plc:a/fm.plyr.track/gone', cid: 'z' } }] } }, async () => new Map([[open.record.uri, open]]));
  assert.deepEqual(detail.members.map(member => member.availability), ['available', 'unavailable']);
  assert.equal(detail.metrics.available_count, 1);
});

test("the owner's track stays in an only-you playlist after it goes in or out of only you", async () => {
  const listed = `at://${did}/${config.NSID.track}/`, hidden = `at://${did}/space/${config.PRIVATE_SPACE_TYPE}/self/${did}/${config.NSID.track}/`;
  const elsewhere = `at://did:plc:a/${config.NSID.track}/one`;
  const closed: string[] = [];
  const found = await resolveSubjects([listed + 'one', hidden + 'two', hidden + 'three', elsewhere].map(uri => ({ uri, cid: 'x' })), {
    tracks: async uris => uris.filter(uri => uri === listed + 'two').map(uri => track(uri, 'two')),
    privateTrack: async uri => { closed.push(uri); return uri === hidden + 'one' ? track(uri, 'one') : undefined; },
    own: { listed, hidden },
  });
  assert.deepEqual([...found].map(([uri, { record }]) => [uri, record.uri]).sort(), [[hidden + 'two', listed + 'two'], [listed + 'one', hidden + 'one']].sort());
  assert.ok(!closed.some(uri => uri.includes('did:plc:a/')), "nobody else's track is looked for");
});

test('the in-memory list is per account and cleared on demand', async () => {
  let loads = 0;
  const store = createOnlyYouPlaylists(async () => { loads++; return [playlists.summary(did, { rkey: 'r', cid: 'c', value: { $type: LIST, name: 'n', listType: 'playlist', items: [], createdAt: '2026-12-01T00:00:00Z' } })]; });
  assert.equal(store.snapshot(did).loading, true);
  await store.open(did);
  await store.open(did);
  assert.equal(loads, 1);
  assert.equal(store.snapshot(did).data.length, 1);
  assert.equal(store.snapshot('did:plc:other').data.length, 0);
  store.drop(did, `${did}|r`);
  assert.equal(store.snapshot(did).data.length, 0);
  store.clear();
  assert.equal(store.snapshot(did).data.length, 0);
  assert.equal(store.snapshot(did, false).loading, false);
  assert.equal(store.snapshot(did), store.snapshot(did));
});

test('the playlist grant needs every action, on the owner’s own spaces', () => {
  assert.ok(config.hasPlaylistGrant(config.PLAYLIST_SCOPE, did));
  assert.ok(config.hasPlaylistGrant(config.PLAYLIST_SCOPE.replace('authority=self', `authority=${did}`), did));
  assert.ok(!config.hasPlaylistGrant(config.PLAYLIST_SCOPE.replace('authority=self', 'authority=did:plc:else'), did));
  assert.ok(!config.hasPlaylistGrant(config.PLAYLIST_SCOPE.replace('&manage=delete', ''), did));
  assert.ok(config.GRANULAR_SCOPE_PARTS.includes(config.PLAYLIST_SCOPE));
});
