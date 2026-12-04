import assert from 'node:assert/strict';
import test from 'node:test';
import { findLegacyGated, isLegacyGated, legacyGatedCopy } from '../src/publishing/legacy-gated.ts';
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
    { uri: `at://${did}/fm.plyr.track/a`, title: 'part 1' },
    { uri: `at://${did}/fm.plyr.track/c`, title: 'untitled' }
  ]);
  assert.deepEqual(cursors, [undefined, 'b']);
});

test('copy counts its tracks', () => {
  assert.equal(legacyGatedCopy(1).title, 'only you can see 1 track');
  assert.match(legacyGatedCopy(3).detail, /^these 3 tracks had a gate/);
});
