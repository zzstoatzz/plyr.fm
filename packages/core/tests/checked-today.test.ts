import assert from 'node:assert/strict';
import test from 'node:test';
import { checkedToday, markChecked } from '../src/checked-today.ts';

test('a check rests for a day, and never on a missing, broken or future time', () => {
  const saved = new Map<string, string>();
  const store = { read: (key: string) => saved.get(key) ?? null, write: (key: string, value: string) => { saved.set(key, value); } };
  const now = 1_800_000_000_000, hour = 60 * 60_000;
  assert.equal(checkedToday(store, 'a', now), false);
  markChecked(store, 'a', now);
  assert.equal(checkedToday(store, 'a', now + 23 * hour), true);
  assert.equal(checkedToday(store, 'a', now + 24 * hour), false);
  assert.equal(checkedToday(store, 'a', now - hour), false);
  assert.equal(checkedToday(store, 'b', now), false);
  saved.set('a', 'yesterday');
  assert.equal(checkedToday(store, 'a', now), false);
});
