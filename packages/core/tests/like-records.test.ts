import assert from 'node:assert/strict';
import test from 'node:test';
import type { Track } from '../src/api.ts';
import { likeRecords } from '../src/publishing/like-records.ts';
import type { RepoRpc } from '../src/publishing/repo-rpc.ts';

const did = 'did:plc:me';
const collection = 'fm.plyr.like';
const song = (rkey: string) => ({ record: { uri: `at://did:plc:artist/fm.plyr.track/${rkey}`, cid: `bafy${rkey}` }, access: { visibility: 'public' } }) as unknown as Track;

/** one account's repo, opened by several tabs: each has its own rpc, all see the same records */
function repo() {
  const records = new Map<string, { cid: string; value: unknown }>();
  let next = 0;
  const uri = (rkey: string) => `at://${did}/${collection}/${rkey}`;
  const save = (value: unknown) => { const rkey = `r${next++}`; records.set(rkey, { cid: `cid${rkey}`, value }); return { uri: uri(rkey), cid: `cid${rkey}` }; };
  function tab() {
    const rpc = {
      async get() { return { ok: true, data: { records: [...records].reverse().map(([rkey, { cid, value }]) => ({ uri: uri(rkey), cid, value })) } }; },
      async post(method: string, { input }: { input: { rkey: string; swapRecord: string; record: unknown } }) {
        if (method === 'com.atproto.repo.createRecord') return { ok: true, data: save(input.record) };
        if (records.get(input.rkey)?.cid !== input.swapRecord) return { ok: false, status: 400, data: { error: 'InvalidSwap' } };
        records.delete(input.rkey);
        return { ok: true, data: {} };
      }
    } as unknown as RepoRpc;
    return likeRecords({ session: () => ({ rpc, did }), collection, settle: async (_uri, cid) => cid ? 'indexed' : 'deleted' });
  }
  return { records, save, tab };
}

test('a track liked in another tab is not liked a second time', async () => {
  const account = repo();
  const old = account.tab();
  assert.equal((await old.myLikes()).size, 0);
  assert.equal(await account.tab().like(song('a'), { waitForIndex: false }), 'pending');
  assert.equal(await old.like(song('a'), { waitForIndex: false }), 'indexed');
  assert.equal(account.records.size, 1);
  assert.equal((await old.myLikes()).has(song('a').record.uri), true);
});

test('a like taken back in another tab is saved again here', async () => {
  const account = repo();
  const old = account.tab();
  await old.like(song('a'));
  await account.tab().unlike(song('a'));
  assert.equal(await old.like(song('a'), { waitForIndex: false }), 'pending');
  assert.equal(account.records.size, 1);
});

test('unliking removes every copy of the like and no other like', async () => {
  const account = repo();
  const { uri, cid } = song('a').record;
  for (let copy = 0; copy < 2; copy++) account.save({ $type: collection, subject: { uri, cid } });
  const tab = account.tab();
  await tab.like(song('b'));
  assert.equal(await tab.unlike(song('a')), 'deleted');
  assert.deepEqual([...(await tab.myLikes()).keys()], [song('b').record.uri]);
  assert.equal(account.records.size, 1);
  assert.equal(await tab.unlike(song('a')), 'absent');
});
