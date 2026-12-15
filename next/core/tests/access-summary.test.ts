import assert from 'node:assert/strict';
import test from 'node:test';
import { accessLine } from '../src/access/summary.ts';

test('accessLine says nothing for open tracks and "only you" for owner-only ones', () => {
  assert.equal(accessLine({ state: 'open' }), undefined);
  assert.equal(accessLine({ state: 'owner-only' }), 'only you');
});

test('accessLine waits while policies load, then names who can listen', () => {
  assert.equal(accessLine({ state: 'closed', space: 's' }), 'closed · checking who can listen');
  assert.equal(accessLine({ state: 'closed', space: 's', policies: [] }), 'closed · only the artist can listen');
  assert.equal(accessLine({ state: 'closed', space: 's', error: 'x' }), 'closed');
});
