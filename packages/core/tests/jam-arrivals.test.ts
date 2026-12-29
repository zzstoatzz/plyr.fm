import assert from 'node:assert/strict';
import { test } from 'node:test';
import { jamArrivals, noteStays } from '../src/jam-arrivals.ts';

test('only people who come after you arrive, and a dropped connection is not leaving', () => {
  let now = 0;
  const arrived = jamArrivals(() => now);
  assert.deepEqual(arrived(['ana', 'bo'], 'bo'), []);
  now = 600_000;
  assert.deepEqual(arrived(['ana', 'bo', 'cy'], 'bo'), ['cy']);
  // a server restarts: everyone drops off and comes back
  assert.deepEqual(arrived(['bo'], 'bo'), []);
  now += 5_000;
  assert.deepEqual(arrived(['bo', 'cy', 'ana', 'di'], 'bo'), ['di']);
  arrived(['bo', 'ana', 'di'], 'bo');
  now += 61_000;
  assert.deepEqual(arrived(['bo', 'ana', 'di', 'cy'], 'bo'), ['cy']);
});

test('a note about someone joining leaves in time, even when people keep coming', () => {
  assert.equal(noteStays(0, 0), 3_000);
  assert.equal(noteStays(0, 2_000), 3_000);
  assert.equal(noteStays(0, 5_500), 500);
});
