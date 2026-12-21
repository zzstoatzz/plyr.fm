import assert from 'node:assert/strict';
import test from 'node:test';
import { chartArtists, matchingTags, readRecentSearches, rememberSearch } from '../src/search/explore.ts';

test('saved recent searches are cleaned and capped', () => {
  assert.deepEqual(readRecentSearches(JSON.stringify(['ab', 'x', 3, 'cd', 'e'.repeat(101)])), ['ab', 'cd']);
  assert.deepEqual(readRecentSearches('not json'), []);
  assert.deepEqual(readRecentSearches(null), []);
});

test('a remembered search goes first once, whatever its case', () => {
  assert.deepEqual(rememberSearch(['Lofi', 'jazz'], ' lofi '), ['lofi', 'jazz']);
  assert.deepEqual(rememberSearch(['a1', 'a2', 'a3', 'a4', 'a5', 'a6'], 'new'), ['new', 'a1', 'a2', 'a3', 'a4', 'a5']);
  assert.deepEqual(rememberSearch(['jazz'], 'x'), ['jazz']);
});

test('tags match what was typed, from two characters', () => {
  const tags = [{ name: 'Ambient' }, { name: 'dark ambient' }, { name: 'jazz' }];
  assert.deepEqual(matchingTags(tags, 'amb').map(tag => tag.name), ['Ambient', 'dark ambient']);
  assert.deepEqual(matchingTags(tags, 'a'), []);
});

test('chart artists come once each, in order', () => {
  const track = (did: string, id: string) => ({ id, artist: { did } }) as never;
  assert.deepEqual(chartArtists([track('a', '1'), track('b', '2'), track('a', '3')]).map((item: { id: string }) => item.id), ['3', '2']);
});
