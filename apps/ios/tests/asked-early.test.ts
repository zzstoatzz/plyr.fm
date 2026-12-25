import assert from 'node:assert/strict';
import test from 'node:test';
import { askEarly, askOnce } from '../src/asked-early.ts';

test('an early answer is used once, then asked for again', async () => {
  let asks = 0;
  askEarly('latest', Promise.resolve('early'));
  assert.equal(await askOnce('latest', async () => { asks++; return 'late'; }), 'early');
  assert.equal(asks, 0);
  assert.equal(await askOnce('latest', async () => { asks++; return 'late'; }), 'late');
  assert.equal(asks, 1);
});

test('an early failure is shown at once, and the retry asks again', async () => {
  askEarly('latest', Promise.reject(new Error('offline')));
  await assert.rejects(askOnce('latest', async () => 'late'), /offline/);
  assert.equal(await askOnce('latest', async () => 'late'), 'late');
});

test('a different question gets its own answer', async () => {
  askEarly('latest []', Promise.resolve('early'));
  assert.equal(await askOnce('latest ["ambient"]', async () => 'tagged'), 'tagged');
});
