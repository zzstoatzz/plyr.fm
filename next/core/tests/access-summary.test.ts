import assert from 'node:assert/strict';
import test from 'node:test';
import { accessLine } from '../src/access/summary.ts';

test('accessLine says nothing for open tracks and "only you can listen" for owner-only ones', () => {
  assert.equal(accessLine({ state: 'open' }, true), undefined);
  assert.equal(accessLine({ state: 'owner-only' }, true), 'only you can listen');
});

test('accessLine waits while policies load, then names who can listen in a sentence', () => {
  assert.equal(accessLine({ state: 'closed', space: 's' }, true), 'checking who can listen…');
  assert.equal(accessLine({ state: 'closed', space: 's', policies: [] }, true), 'only you can listen');
  assert.equal(accessLine({ state: 'closed', space: 's', error: 'x' }, true), 'closed');
  const bazaar = { rule: { kind: 'receipt', format: 'x.receipt', issuer: 'did:web:shop', good: 'at://a/b/c' } } as never;
  assert.equal(accessLine({ state: 'closed', space: 's', policies: [bazaar] }, true), 'people who bought it on another store can listen');
  const both = [{ rule: { kind: 'supporter' } }, { rule: { kind: 'signedIn' } }, bazaar] as never;
  assert.equal(accessLine({ state: 'closed', space: 's', policies: both }, true), 'supporters, anyone signed in or people who bought it on another store can listen');
});

test('a listener never sees the artist\'s access line, in or not', () => {
  assert.equal(accessLine({ state: 'closed', space: 's', policies: [{ rule: { kind: 'supporter' } }] as never }, false), undefined);
  assert.equal(accessLine({ state: 'owner-only' }, false), undefined);
});
