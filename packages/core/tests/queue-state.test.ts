import test from 'node:test';
import assert from 'node:assert/strict';
import { appendContinuation, canShuffle, clearPicks, emptyQueue, enqueue, isQueueSource, moveEntry, queueChunks, queueLabel, removeEntries, removeEntry, restoreEntries, shuffleChosen, shuffled, switchContext, trimGenerated, type QueueState } from '../src/queue-state.ts';

let sequence = 0;
const entry = (id: string) => ({ key: String(++sequence), track: { id } });
const ids = (state: QueueState<{ id: string }>) => state.entries.map(item => item.track.id);

test('switching albums preserves explicit picks, replaces the old tail and retains repeated collection occurrences', () => {
  let state = switchContext(emptyQueue(), ['old', 'old-tail'].map(entry), 0, 'Old album');
  state = enqueue(state, entry('my-pick'));
  state = switchContext(state, ['new', 'repeat', 'repeat'].map(entry), 0, 'New album');
  assert.deepEqual(ids(state), ['new', 'my-pick', 'repeat', 'repeat']);
  assert.equal(new Set(state.entries.map(item => item.key)).size, 4);
  assert.deepEqual(state.tail, { from: 2, kind: 'collection', label: 'New album' });
  state = switchContext(state, [entry('single')], 0);
  assert.deepEqual(ids(state), ['single', 'my-pick']);
  assert.equal(state.tail, undefined);
});

test('hand-queued duplicates stay distinct and play before generated music', () => {
  let state = switchContext(emptyQueue(), [entry('current')], 0);
  state = appendContinuation(state, ['current', 'suggested', 'suggested'].map(entry));
  state = enqueue(enqueue(state, entry('pick')), entry('pick'));
  assert.deepEqual(ids(state), ['current', 'pick', 'pick', 'suggested']);
  assert.equal(state.tail?.from, 3);
  state = removeEntry(state, 1);
  assert.deepEqual(ids(state), ['current', 'pick', 'suggested']);
  assert.equal(state.tail?.from, 2);
  assert.equal(removeEntry(state, 0), state);
});

test('clear and shuffle affect conscious picks without vetoing continuation', () => {
  let state = switchContext(emptyQueue(), ['current', 'album-tail'].map(entry), 0, 'Album');
  state = enqueue(enqueue(state, entry('pick-a')), entry('pick-b'));
  state = shuffleChosen(state, () => 0);
  assert.deepEqual(ids(state), ['current', 'pick-b', 'pick-a', 'album-tail']);
  assert.deepEqual(ids(clearPicks(state)), ['current', 'album-tail']);
  assert.equal(trimGenerated(state), state);
  assert.equal(appendContinuation(state, [entry('suggested')]), state);
  state = { ...state, index: state.entries.length - 1 };
  state = appendContinuation(state, [entry('suggested')]);
  assert.deepEqual(ids(trimGenerated(state)), ['current', 'pick-b', 'pick-a', 'album-tail']);
});

test('shuffle reaches the rest of an album, after the picks, and never the suggestions', () => {
  let state = switchContext(emptyQueue(), ['current', 'a', 'b', 'c'].map(entry), 0, 'Album');
  assert.equal(canShuffle(state), true);
  assert.deepEqual(ids(shuffleChosen(state, () => 0)), ['current', 'b', 'c', 'a']);
  state = enqueue(state, entry('pick'));
  assert.deepEqual(ids(shuffleChosen(state, () => 0)), ['current', 'pick', 'b', 'c', 'a']);
  assert.equal(shuffleChosen(state, () => 0).tail?.from, 2);
  const radio = appendContinuation(switchContext(emptyQueue(), [entry('current')], 0), ['x', 'y', 'z'].map(entry));
  assert.equal(canShuffle(radio), false);
  assert.deepEqual(ids(shuffleChosen(radio, () => 0)), ['current', 'x', 'y', 'z']);
});

test('dragging promotes a tail entry to a pick without burying existing picks', () => {
  let state = switchContext(emptyQueue(), ['current', 'tail-a', 'tail-b'].map(entry), 0, 'Album');
  state = enqueue(state, entry('pick'));
  state = moveEntry(state, 3, 1);
  assert.deepEqual(ids(state), ['current', 'tail-b', 'pick', 'tail-a']);
  assert.equal(state.tail?.from, 3);
  assert.deepEqual(ids(moveEntry(state, 1, 3)), ['current', 'pick', 'tail-b', 'tail-a']);
  assert.equal(moveEntry(state, 1, 3).tail?.from, 3);
  assert.equal(moveEntry(state, 0, 2), state);
});

test('repeating the selected authored track later in a collection preserves both occurrences', () => {
  const state = switchContext(emptyQueue(), [{ key: 'first', track: { id: 'same' } }, { key: 'second', track: { id: 'same' } }], 0, 'Album');
  assert.deepEqual(state.entries.map(entry => entry.key), ['first', 'second']);
});

test('continuation compacts played history without discarding current or upcoming occurrences', () => {
  const state = { entries: Array.from({ length: 200 }, (_, at) => entry(String(at))), index: 198 };
  const next = enqueue(state, entry('new'));
  assert.equal(next.entries.length, 200);
  assert.equal(next.entries[next.index].key, state.entries[state.index].key);
  assert.equal(next.entries.at(-1)?.track.id, 'new');
});

test('dragging to the tail boundary promotes a pick even with no explicit future queue', () => {
  const initial = switchContext(emptyQueue(), ['current', 'tail-a', 'tail-b'].map(entry), 0, 'Album');
  const moved = moveEntry(initial, 2, 1);
  assert.deepEqual(ids(moved), ['current', 'tail-b', 'tail-a']);
  assert.equal(moved.tail?.from, 2);
  assert.deepEqual(ids(clearPicks(moved)), ['current', 'tail-a']);
});

test('shuffled keeps every value and never starts on the avoided one', () => {
  const values = [1, 2, 3, 4];
  for (let run = 0; run < 50; run++) {
    const order = shuffled(values, value => value === 1);
    assert.deepEqual([...order].sort(), values);
    assert.notEqual(order[0], 1);
  }
  assert.deepEqual(shuffled([1], value => value === 1), [1]);
});

const album = (name: string, ids: string[]) => ids.map(id => ({ key: id, track: { id }, from: { id: name, label: `album ${name}` } }));
const loose = (id: string) => ({ key: id, track: { id } });
const chunkState = () => {
  let state: QueueState<{ id: string }> = switchContext(emptyQueue(), ['current', 'tail1', 'tail2'].map(loose), 0, 'latest tracks');
  for (const item of [loose('mine'), ...album('A', ['a1', 'a2', 'a3']), ...album('B', ['b1'])]) state = enqueue(state, item);
  return state;
};
const pieces = (state: QueueState<{ id: string }>) => queueChunks(state).map(({ at, end, label }) => `${label ?? 'yours'}: ${state.entries.slice(at, end).map(item => item.key).join(' ')}`);

test('the queue shows the pieces it arrived in, in the order they play', () => {
  const state = chunkState();
  assert.deepEqual(pieces(state), ['yours: mine', 'album A: a1 a2 a3', 'album B: b1', 'latest tracks: tail1 tail2']);
  assert.deepEqual(pieces({ ...state, index: 3 }), ['album A: a3', 'album B: b1', 'latest tracks: tail1 tail2'], 'what has played is no longer in a piece');
  assert.deepEqual(pieces({ ...state, index: 6 }), ['latest tracks: tail2']);
  // the same album queued twice is two pieces
  assert.deepEqual(pieces(enqueue(enqueue(emptyQueue(), loose('now')), album('A', ['x'])[0])), ['album A: x']);
});

test('clearing a piece and undoing it leaves the queue as it was', () => {
  const state = chunkState();
  for (const chunk of queueChunks(state)) {
    const entries = state.entries.slice(chunk.at, chunk.end);
    const cleared = removeEntries(state, new Set(entries.map(item => item.key)));
    assert.equal(cleared.entries.length, state.entries.length - entries.length);
    assert.equal(cleared.entries[0].key, 'current');
    assert.equal(cleared.tail === undefined, !!chunk.tail);
    const place = { from: chunk.tail ? { id: 'undo', label: chunk.label! } : entries[0].from, beforeKey: state.entries[chunk.end]?.key ?? null, tail: !!chunk.tail };
    assert.deepEqual(restoreEntries(cleared, entries, place), state);
    assert.equal(restoreEntries(state, entries, place), state, 'putting back what is there changes nothing');
  }
});

test('undo finds its place in a queue that has moved on', () => {
  const state = chunkState();
  const a = state.entries.slice(2, 5);
  const cleared = removeEntries(state, new Set(a.map(item => item.key)));
  const place = { from: a[0].from, beforeKey: 'b1' };
  assert.deepEqual(pieces(restoreEntries({ ...cleared, index: 2 }, a, place)), ['album A: a1 a2 a3', 'latest tracks: tail1 tail2'], 'b1 is playing');
  assert.deepEqual(pieces(restoreEntries(removeEntries(cleared, new Set(['b1'])), a, place)), ['yours: mine', 'album A: a1 a2 a3', 'latest tracks: tail1 tail2'], 'b1 is gone');

  const tail = state.entries.slice(6);
  const back = { from: { id: 'undo', label: 'latest tracks' }, tail: true };
  const suggested = appendContinuation(removeEntries(state, new Set(['tail1', 'tail2'])), [loose('idea')]);
  assert.equal(suggested.tail?.kind, 'generated');
  assert.deepEqual(restoreEntries(suggested, tail, back), state, 'the list comes back over the suggestions that took its place');
  const other = switchContext(suggested, ['x', 'y'].map(loose), 0, 'other');
  assert.deepEqual(pieces(restoreEntries(other, tail, back)).slice(-2), ['latest tracks: tail1 tail2', 'other: y'], 'a list started since keeps playing');
  assert.equal(removeEntries(state, new Set(['current'])), state, 'the current track is never cleared');
});

test('a track dragged out of its album is a pick, and shuffle keeps every piece in its place', () => {
  const state = chunkState();
  assert.deepEqual(pieces(moveEntry(state, 4, 2)), ['yours: mine', 'album A: a3 a1 a2', 'album B: b1', 'latest tracks: tail1 tail2']);
  assert.deepEqual(pieces(moveEntry(state, 4, 1)), ['yours: a3 mine', 'album A: a1 a2', 'album B: b1', 'latest tracks: tail1 tail2']);
  assert.deepEqual(pieces(moveEntry(state, 6, 3)), ['yours: mine', 'album A: a1', 'yours: tail1', 'album A: a2 a3', 'album B: b1', 'latest tracks: tail2']);
  assert.deepEqual(pieces(shuffleChosen(state, () => 0)), ['yours: mine', 'album A: a2 a3 a1', 'album B: b1', 'latest tracks: tail2 tail1']);
  assert.equal(canShuffle({ entries: [loose('now'), loose('mine'), ...album('A', ['a1'])], index: 0 }), false);
});

test('a name fits what the account queue keeps', () => {
  assert.equal(queueLabel(' latest tracks '), 'latest tracks');
  const long = queueLabel('🎹'.repeat(80));
  assert.ok(new TextEncoder().encode(long).length <= 200 && long.endsWith('…') && isQueueSource({ id: 'a', label: long }));
  assert.equal(isQueueSource({ id: 'a', label: '' }), false);
});
