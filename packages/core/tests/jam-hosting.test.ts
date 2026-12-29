import assert from 'node:assert/strict';
import test from 'node:test';
import { jamHosting, openJamSpace, whoCanJoin, type JamGuest } from '../src/jam-hosting.ts';

const jam = { host: 'did:plc:host', key: 'party' };
const ana: JamGuest = { did: 'did:plc:ana', name: 'ana', handle: 'ana.test' };
const bo: JamGuest = { did: 'did:plc:bo', name: 'bo', handle: 'bo.test' };
const seed = { queue: [{ id: 'a', uri: 'at://a', cid: 'cid', durationMs: 9000 }], index: 0, playing: true, positionMs: 1200 };

function storage() {
  const kept = new Map<string, string>();
  return { read: (key: string) => kept.get(key), write: (key: string, value: string) => { kept.set(key, value); } };
}

test('a guest is let in before the jam can be joined', async () => {
  const calls: unknown[] = [];
  await openJamSpace({
    async create(open) { calls.push(['create', open]); return true; },
    async invite(did) { calls.push(['invite', did]); return true; },
    async publish(snapshot) { calls.push(['publish', 'trackId' in snapshot && snapshot.trackId]); return true; }
  }, seed, { guest: ana.did, check() {} });
  assert.deepEqual(calls, [['create', false], ['invite', ana.did], ['publish', 'a']]);
});

test('an account change stops a jam from being written', async () => {
  const calls: string[] = [];
  await assert.rejects(openJamSpace({
    async create() { calls.push('create'); return true; },
    async invite() { calls.push('invite'); return true; },
    async publish() { calls.push('publish'); return true; }
  }, seed, { guest: ana.did, check() { throw new Error('account changed'); } }));
  assert.deepEqual(calls, ['create']);
});

test('says who can join, and names each guest once', () => {
  const hosting = jamHosting(storage());
  hosting.started(jam, { guest: ana });
  assert.equal(whoCanJoin(hosting.read(jam)), 'ana can join');
  hosting.invited(jam, bo);
  hosting.invited(jam, bo);
  assert.equal(whoCanJoin(hosting.read(jam)), 'bo and 1 more can join');
  hosting.opened(jam, true);
  assert.equal(whoCanJoin(hosting.read(jam)), 'anyone with the link can join');
});

test('a public jam is still public after a reload, and only that jam', () => {
  const kept = storage();
  jamHosting(kept).started(jam, { open: true });
  assert.equal(jamHosting(kept).read(jam).open, true);
  assert.equal(jamHosting(kept).read({ ...jam, key: 'other' }).open, false);
  const again = jamHosting(kept);
  again.opened(jam, false);
  assert.equal(whoCanJoin(jamHosting(kept).read(jam)), 'people you invited can join');
});
