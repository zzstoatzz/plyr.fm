import assert from 'node:assert/strict';
import test from 'node:test';
import { bringOverLegacyGated, findLegacyGated, isLegacyGated, legacyAudience } from '../src/publishing/legacy-gated.ts';
import type { RepoRpc } from '../src/publishing/repo-rpc.ts';

const did = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';

test('a legacy gate without a space is owner-only; a space track or a public one is not', () => {
  assert.equal(isLegacyGated({ supportGate: { type: 'signed_in' }, audioUrl: 'https://api.plyr.fm/audio/x' }), true);
  assert.equal(isLegacyGated({ supportGate: { type: 'any' }, audioSpace: 'at://x/space/y/z/a/b/c' }), false);
  assert.equal(isLegacyGated({ audioUrl: 'https://audio.plyr.fm/audio/x.m4a' }), false);
});

test('finds every legacy-gated track across pages, titled', async () => {
  const pages = [
    { records: [
      { uri: `at://${did}/fm.plyr.track/a`, cid: 'bafyreia', value: { title: 'part 1', supportGate: { type: 'signed_in' } } },
      { uri: `at://${did}/fm.plyr.track/b`, cid: 'bafyreib', value: { title: 'open' } }
    ], cursor: 'b' },
    { records: [{ uri: `at://${did}/fm.plyr.track/c`, cid: 'bafyreic', value: { title: ' ', supportGate: { type: 'owner' } } }] }
  ];
  const cursors: (string | undefined)[] = [];
  const rpc = { async get(_: string, { params }: { params: { cursor?: string } }) { cursors.push(params.cursor); return { ok: true, data: pages[cursors.length - 1] }; } } as unknown as RepoRpc;
  assert.deepEqual(await findLegacyGated(rpc, did, 'fm.plyr.track'), [
    { uri: `at://${did}/fm.plyr.track/a`, rkey: 'a', title: 'part 1', audience: 'supporters', rules: [{ kind: 'signedIn' }] },
    { uri: `at://${did}/fm.plyr.track/c`, rkey: 'c', title: 'untitled', audience: 'only-you', rules: [] }
  ]);
  assert.deepEqual(cursors, [undefined, 'b']);
});

test('old gates map onto who can listen now', async () => {
  assert.deepEqual(await legacyAudience({ type: 'signed_in' }), { audience: 'supporters', rules: [{ kind: 'signedIn' }] });
  assert.deepEqual(await legacyAudience({ type: 'any' }), { audience: 'supporters', rules: [{ kind: 'supporter' }] });
  assert.deepEqual(await legacyAudience({ type: 'owner' }), { audience: 'only-you', rules: [] });
});

test('one track that fails or has no old audio doesn’t stop the rest', async () => {
  const tracks = ['a', 'b', 'c'].map(rkey => ({ uri: `at://${did}/fm.plyr.track/${rkey}`, rkey, title: rkey, audience: 'only-you' as const, rules: [] }));
  const moved: string[] = [], failed: string[] = [];
  const count = await bringOverLegacyGated(tracks,
    async track => track.rkey === 'b' ? undefined : { bytes: new ArrayBuffer(1), type: 'audio/mpeg', fileType: 'mp3' },
    { async bringOver(rkey) { if (rkey === 'a') throw new Error('pds down'); moved.push(rkey); return undefined; } },
    track => failed.push(track.rkey));
  assert.equal(count, 1);
  assert.deepEqual(moved, ['c']);
  assert.deepEqual(failed, ['a']);
});
