import test from 'node:test';
import assert from 'node:assert/strict';
import { createKeyedCache, createUnkeptCache } from '../src/keyed-cache.ts';

test('a key is asked for once, shared while in flight, and kept', async () => {
  let calls = 0;
  const cache = createKeyedCache(async key => { calls++; return key.toUpperCase(); });
  assert.equal(cache.peek('a'), undefined);
  const [one, two] = await Promise.all([cache.load('a'), cache.load('a')]);
  assert.equal(one, 'A'); assert.equal(two, 'A');
  assert.equal(cache.peek('a'), 'A');
  await cache.load('a');
  assert.equal(calls, 1);
});

test('a failure is not remembered, and the oldest key goes past the cap', async () => {
  let fail = true;
  const cache = createKeyedCache(async key => { if (fail) throw new Error('down'); return key; }, { max: 2 });
  await assert.rejects(cache.load('a'));
  fail = false;
  assert.equal(await cache.load('a'), 'a');
  await cache.load('b'); await cache.load('c');
  assert.equal(cache.peek('a'), undefined);
  assert.equal(cache.peek('c'), 'c');
});

test('a stale answer still shows while it is asked for again', async () => {
  let clock = 0, calls = 0;
  const cache = createKeyedCache(async () => ++calls, { freshFor: 10, now: () => clock });
  await cache.load('a');
  clock = 11;
  assert.equal(cache.peek('a'), 1);
  assert.equal(await cache.load('a'), 2);
});

test('a change you made makes the kept answer stale, and an older request is not shared after it', async () => {
  let rev = 0, calls = 0;
  const cache = createKeyedCache(async () => ++calls, { revision: () => rev });
  assert.equal(await cache.load('a'), 1);
  assert.equal(cache.fresh('a'), true);
  rev = 1;
  assert.equal(cache.fresh('a'), false);
  assert.equal(cache.peek('a'), 1);
  const before = cache.load('a');
  rev = 2;
  const after = cache.load('a');
  assert.notEqual(before, after);
  assert.equal(await after, 3);
  assert.equal(cache.fresh('a'), true);
});

test('forget drops what was kept', async () => {
  const cache = createKeyedCache(async key => key);
  await cache.load('a'); await cache.load('b');
  cache.forget('a');
  assert.equal(cache.peek('a'), undefined);
  cache.forget();
  assert.equal(cache.peek('b'), undefined);
});

test('an answer forgotten while in flight is not kept over a newer one', async () => {
  const waits: Array<(value: string) => void> = [];
  const cache = createKeyedCache(() => new Promise<string>(resolve => waits.push(resolve)));
  const old = cache.load('a');
  cache.forget('a');
  const fresh = cache.load('a');
  waits[1]('new'); await fresh;
  waits[0]('old'); await old;
  assert.equal(cache.peek('a'), 'new');
});

test('an answer that came with the page counts from when it was read, never from the future', () => {
  let clock = 100;
  const cache = createKeyedCache(async () => 'asked', { freshFor: 10, now: () => clock });
  cache.prime('a', 'given', 95);
  assert.equal(cache.peek('a'), 'given');
  assert.equal(cache.fresh('a'), true);
  clock = 106;
  assert.equal(cache.fresh('a'), false);
  // a clock that runs behind the server's would keep it fresh for as long as it is behind
  cache.prime('b', 'given', 5000);
  clock = 120;
  assert.equal(cache.fresh('b'), false);
});

test('an unkept cache asks every time and shares nothing', async () => {
  let calls = 0;
  const cache = createUnkeptCache(async () => ++calls);
  assert.deepEqual(await Promise.all([cache.load('a'), cache.load('a')]), [1, 2]);
  assert.equal(cache.peek('a'), undefined);
  assert.equal(cache.fresh('a'), false);
});
