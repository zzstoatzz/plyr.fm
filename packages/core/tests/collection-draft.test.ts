import assert from 'node:assert/strict';
import test from 'node:test';
import { carryEntries, draftChanged, playlistItems, playlistSteps } from '../src/collections/collection-draft.ts';

const saved = { name: 'night drive', count: 3 };

test('an untouched draft changes nothing', () => {
  assert.equal(draftChanged({ name: 'night drive ', entries: [0, 1, 2], cover: false }, saved), false);
});

test('a rename, a move, a removal or a new cover each count as a change', () => {
  assert.equal(draftChanged({ name: 'day drive', entries: [0, 1, 2], cover: false }, saved), true);
  assert.equal(draftChanged({ name: 'night drive', entries: [1, 0, 2], cover: false }, saved), true);
  assert.equal(draftChanged({ name: 'night drive', entries: [0, 2], cover: false }, saved), true);
  assert.equal(draftChanged({ name: 'night drive', entries: [0, 1, 2], cover: true }, saved), true);
});

test('removing without moving needs no reorder', () => {
  assert.deepEqual(playlistSteps(['a', 'b', 'c'], [0, 2]), { removed: ['b'], order: undefined });
});

test('a move after a removal reorders what is left', () => {
  assert.deepEqual(playlistSteps(['a', 'b', 'c', 'd'], [3, 0, 2]), { removed: ['b'], order: ['d', 'a', 'c'] });
});

test('a saved playlist keeps every item it held as stored, whatever version of the track it names', () => {
  const items = [
    { subject: { uri: 'at://did:plc:a/fm.plyr.track/1', cid: 'long-gone' }, addedBy: 'someone' },
    { subject: { uri: 'at://did:plc:a/fm.plyr.track/2', cid: 'b' } },
  ];
  const added = { access: { visibility: 'public' }, record: { uri: 'at://did:plc:a/fm.plyr.track/3', cid: 'c' } } as never;
  assert.deepEqual(playlistItems(items, [1, 0, added]), [items[1], items[0], { subject: { uri: 'at://did:plc:a/fm.plyr.track/3', cid: 'c' } }]);
});

test('a draft begun before the saved list arrived is carried onto it', () => {
  assert.deepEqual(carryEntries(['a', 'b', 'c'], ['a', 'b', 'c'], [2, 0]), [2, 0], 'nothing changed: the draft is as it was');
  assert.deepEqual(carryEntries(['a', 'b', 'c'], ['b', 'c', 'd'], [2, 0, 1]), [1, 0, 2], 'gone ones leave, new ones join the end');
  assert.deepEqual(carryEntries(['a', 'a'], ['a', 'a'], [1]), [1], 'a track that is in there twice is two places');
  const added = { record: { uri: 'd' } } as Parameters<typeof carryEntries>[2][number];
  assert.deepEqual(carryEntries(['a'], ['a'], [0, added]), [0, added]);
  assert.deepEqual(carryEntries(['a'], ['a', 'd'], [added, 0]), [1, 0], 'one that turns out to be in it already is not added twice');
});
