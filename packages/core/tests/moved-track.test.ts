import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, type Track } from '../src/api.ts';
import { settleMove } from '../src/access/track-choice.ts';
import { catalogRevision } from '../src/catalog/changes.ts';
import { movedTrackId, type TrackPlaces } from '../src/moved-track.ts';

const NSID = 'fm.plyr.track', did = `did:plc:${'a'.repeat(24)}`, other = `did:plc:${'b'.repeat(24)}`;
const open = `trk_${'a'.repeat(24)}.song`, hidden = `${did}|song`;
const gone = new ApiError(404, 'gone');
const places = (at: 'hidden' | 'listed' | 'nowhere', asked: string[] = []): TrackPlaces => ({
  hidden: async rkey => { asked.push(rkey); return at === 'hidden' ? { id: `${did}|${rkey}` } as Track : undefined; },
  listed: async id => { asked.push(id); if (at !== 'listed') throw gone; return { id } as Track; },
});

test('an address from before a move leads to where the track is now, both ways', async () => {
  assert.equal(await movedTrackId(open, did, NSID, places('hidden')), hidden);
  assert.equal(await movedTrackId(hidden, did, NSID, places('listed')), open);
  const long = `trk_${Buffer.from(`at://${did}/${NSID}/song`).toString('base64url')}`;
  assert.equal(await movedTrackId(long, did, NSID, places('hidden')), hidden);
});

test('a deleted track is in neither place', async () => {
  assert.equal(await movedTrackId(open, did, NSID, places('nowhere')), undefined);
  assert.equal(await movedTrackId(hidden, did, NSID, places('nowhere')), undefined);
});

test("nobody else's track is looked for, signed in or out", async () => {
  const asked: string[] = [];
  for (const [id, who] of [[open, other], [hidden, other], [open, null], [hidden, null], ['1667', did], [`alb_${'a'.repeat(24)}.song`, did]] as const) {
    assert.equal(await movedTrackId(id, who, NSID, places('hidden', asked)), undefined);
  }
  assert.deepEqual(asked, []);
});

test("a place that can't be asked is not a deleted track", async () => {
  const down = { hidden: async () => { throw new Error('offline'); }, listed: async () => { throw new ApiError(503, 'busy'); } };
  await assert.rejects(movedTrackId(open, did, NSID, down), /offline/);
  await assert.rejects(movedTrackId(hidden, did, NSID, down), /busy/);
});

test('lists kept from before a move are read again after it, however the catalog answers', async () => {
  for (const status of ['indexed', 'deleted', 'pending'] as const) {
    const before = catalogRevision(did, 'tracks');
    let during = -1;
    await settleMove(async () => { during = catalogRevision(did, 'tracks'); return { status }; }, `at://${did}/${NSID}/song`, 'cid', 1);
    assert.equal(during, before);
    assert.ok(catalogRevision(did, 'tracks') > before);
  }
});
