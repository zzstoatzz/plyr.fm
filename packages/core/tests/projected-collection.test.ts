import assert from 'node:assert/strict';
import test from 'node:test';
import { applyCollectionRevision } from '../src/collections/projected-collection.ts';
import type { ListDetail, Track } from '../src/api.ts';

const track = (uri: string, cid: string) => ({ record: { uri, cid }, metrics: { play_count: 1 }, metadata: { title: uri } }) as unknown as Track;
const list = { record: { uri: 'at://did:plc:a/fm.plyr.list/x' }, metadata: { name: 'old' }, members: [
  { position: 0, subject: { uri: 'at://t/1', cid: 'v1' }, track: track('at://t/1', 'v1'), availability: 'available' },
], metrics: {} } as unknown as ListDetail;

test('a track rewritten by a new album cover stays available until the catalog has its new version', () => {
  const revision = { uri: list.record.uri, cid: 'c2', value: { name: 'new', listType: 'album', items: [{ subject: { uri: 'at://t/1', cid: 'v2' } }] } } as never;
  const projected = applyCollectionRevision(list, revision);
  assert.equal(projected.members[0].availability, 'available');
  assert.equal(projected.metadata.name, 'new');
});
