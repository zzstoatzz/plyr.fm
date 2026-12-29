import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slowQueue, song, turn } from './fixtures/slow-queue.ts';

// Pressing play after a pause, however long it was and whatever became of the account queue's connection meanwhile.

const tracks = () => [song('one', 200), song('two', 100)];
type Tab = ReturnType<typeof slowQueue>;
async function paused(options: Parameters<typeof slowQueue>[1] = {}): Promise<Tab> {
  const tab = slowQueue(tracks(), { positionMs: 40_000, ...options });
  await tab.start(); tab.hear(40); await tab.settle();
  tab.model.command({ action: 'pause' }); await tab.settle();
  assert.equal(tab.target.playing(), false);
  return tab;
}
const waits = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('a short pause: play goes on at once and the queue hears of it', async () => {
  const tab = await paused();
  try {
    tab.model.command({ action: 'play' });
    assert.equal(tab.target.playing(), true);
    await tab.settle();
    assert.deepEqual([tab.target.playing(), tab.remote().playing, tab.errors], [true, true, []]);
  } finally { tab.stop(); }
});

test('back after a long pause, while the old connection is still closing: play goes on and the queue hears of it later', async () => {
  const tab = await paused();
  try {
    tab.closing();
    tab.model.command({ action: 'play' }); await turn();
    assert.deepEqual([tab.target.playing(), Math.round(tab.target.position()), tab.errors, tab.model.getSnapshot().waiting], [true, 40, [], false]);
    await tab.reconnect(); await tab.settle();
    assert.deepEqual([tab.target.playing(), tab.remote().playing, tab.errors, tab.loads.length], [true, true, [], 1], 'the sound is never loaded again');
  } finally { tab.stop(); }
});

test('back after a long pause, then paused again before the queue is back: it stays paused', async () => {
  const tab = await paused();
  try {
    tab.closing();
    tab.model.command({ action: 'play' }); await turn();
    tab.model.command({ action: 'pause' }); await turn();
    assert.equal(tab.target.playing(), false);
    await tab.reconnect(); await tab.settle();
    assert.deepEqual([tab.target.playing(), tab.remote().playing], [false, false]);
  } finally { tab.stop(); }
});

test('another device took the sound during a long pause: nothing starts here by itself, and play here brings it back', async () => {
  for (const presses of [false, true]) {
    const tab = await paused();
    try {
      if (presses) { tab.closing(); tab.model.command({ action: 'play' }); await turn(); } else tab.drop();
      tab.elsewhere({ playing: true }, { output: { clientId: 'phone', connectionId: 'phone-1' } });
      await tab.reconnect(); await tab.settle();
      const output = tab.remote().personal!.output!.clientId;
      assert.deepEqual([tab.target.playing(), output === 'phone', tab.errors], [presses, !presses, []]);
    } finally { tab.stop(); }
  }
});

test('a queue that never answers after the app opens: play waits a moment, then plays here from where it was left', async () => {
  const tab = slowQueue(tracks(), { playing: false, positionMs: 50_000, saved: 0 });
  try {
    tab.unreachable(); await tab.begin();
    tab.model.command({ action: 'play' }); await turn();
    assert.equal(tab.model.getSnapshot().waiting, true);
    await waits(3_200);
    assert.deepEqual([tab.target.playing(), Math.round(tab.target.position()), tab.model.getSnapshot().waiting, tab.errors], [true, 50, false, []]);
    tab.hear(56);
    await tab.reconnect(); await tab.settle();
    assert.deepEqual([tab.target.playing(), Math.round(tab.target.position()), tab.remote().playing, tab.loads.length, tab.errors], [true, 56, true, 1, []]);
    assert.ok(Math.abs(tab.remote().positionMs / 1000 - 56) < 2, 'the queue hears where the sound is');
  } finally { tab.stop(); }
});

test('pausing while play waits for a queue that is away: nothing starts', async () => {
  const tab = slowQueue(tracks(), { playing: false, positionMs: 50_000, saved: 0 });
  try {
    tab.unreachable(); await tab.begin();
    tab.model.command({ action: 'play' }); await turn();
    tab.model.command({ action: 'pause' });
    await waits(3_200);
    assert.deepEqual([tab.target.playing(), tab.loads.length, tab.errors], [false, 0, []]);
  } finally { tab.stop(); }
});
