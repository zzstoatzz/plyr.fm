import assert from 'node:assert/strict';
import test from 'node:test';
import { queueChunks } from '../src/queue-state.ts';
import { queueCheckpoint } from '../src/queue-checkpoint.ts';
import { durableQueueEdit } from '../src/queue-mutation.ts';
import { slowQueue, song } from './fixtures/slow-queue.ts';

type Tab = ReturnType<typeof slowQueue>;
const pieces = (tab: Tab) => { const { state } = tab.model.getSnapshot(); return queueChunks(state).map(({ at, end, label }) => `${label ?? 'yours'}: ${state.entries.slice(at, end).map(entry => entry.track.metadata.title).join(' ')}`); };
const piece = (tab: Tab, label: string | undefined) => { const found = queueChunks(tab.model.getSnapshot().state).find(chunk => chunk.label === label); assert.ok(found, `${label} is up next`); return found; };
const [now, one, two, three, four] = ['now', 'one', 'two', 'three', 'four'].map(name => song(name));

test('an album queued on the account clears by itself, comes back whole, and only once', async () => {
  const tab = slowQueue([now], { known: [now, one, two, three, four] });
  try {
    await tab.start();
    await tab.resolveTracks();
    tab.model.play(now, [now, four], 'latest tracks');
    await tab.settle();
    tab.model.enqueue(one);
    tab.model.enqueueCollection([two, three], 'An album');
    for (let sent = 0; sent < 40 && tab.commands.filter(command => command.action === 'enqueue').length < 3; sent++) { await new Promise(resolve => setTimeout(resolve, 20)); await tab.settle(); }
    await tab.settle();
    const whole = ['yours: one', 'An album: two three', 'latest tracks: four'];
    assert.deepEqual(pieces(tab), whole);
    for (const label of ['An album', 'latest tracks', undefined]) {
      const undo = tab.model.clearChunk(piece(tab, label));
      await new Promise(resolve => setTimeout(resolve, 70));
      assert.equal(pieces(tab).length, 2, `${label ?? 'yours'} is gone before the account answers`);
      await tab.settle();
      assert.equal(pieces(tab).length, 2);
      assert.equal(tab.remote().queue[0].uri, now.record.uri, 'what plays goes on');
      undo!(); undo!();
      for (let round = 0; round < 4; round++) { await new Promise(resolve => setTimeout(resolve, 60)); await tab.settle(); }
      assert.deepEqual(pieces(tab), whole);
    }
    assert.deepEqual(tab.errors, []);
    assert.equal(tab.model.getSnapshot().queueError, undefined);
  } finally { tab.stop(); }
});

test('what a track was queued with outlives the page, and a queue saved before it still opens', () => {
  const from = { id: 'album-1', label: 'An album' };
  const saved = (entry: object) => ({ version: 1, owner: 'me', updatedAt: 1, position: 0, repeat: 'off', keepPlaying: true, state: { index: 0, entries: [{ key: 'a', track: now }, { key: 'b', track: one, ...entry }] } });
  assert.deepEqual(queueCheckpoint(saved({ from }), 'me')?.state.entries[1].from, from);
  for (const entry of [{}, { from: null }, { from: { id: 'no label' } }]) assert.equal(queueCheckpoint(saved(entry), 'me')?.state.entries[1].from, undefined);
  const reference = { id: one.id, uri: one.record.uri, cid: one.record.cid, durationMs: 1000, key: 'b' };
  for (const edit of [{ action: 'enqueue', entry: { ...reference, from } }, { action: 'removeEntries', entryKeys: ['b'] },
    { action: 'restoreEntries', queue: [reference], beforeKey: null, from, tail: true }, { action: 'restoreEntries', queue: [reference], beforeKey: 'a' }]) assert.deepEqual(durableQueueEdit(edit), edit);
  assert.equal(durableQueueEdit({ action: 'removeEntries', entryKeys: ['not a key'] }), null);
  assert.equal(durableQueueEdit({ action: 'restoreEntries', queue: [reference], beforeKey: null, from: { id: 'x' } }), null);
});
