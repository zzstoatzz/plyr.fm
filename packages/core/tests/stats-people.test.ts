import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StatsOverview, StatsPeople } from '../src/api.ts';
import { busiestBar, countsAs, didWhat, foldPlays, leftOut, personName } from '../src/stats-people.ts';

const day = 86_400_000;
const start = Date.UTC(2026, 11, 7);
const bar = (likes: number, adds: number) => ({ start: '', likes, adds, top: null, people: [] });

test('plays in short bars add up into the people view’s longer bars', () => {
	const overview = { series: Array.from({ length: 32 }, (_, i) => ({ start: new Date(start - day + i * 6 * 3_600_000).toISOString(), plays: 1, uploads: 0 })) } as StatsOverview;
	const people = { bucket_hours: 24, start: new Date(start).toISOString(), series: Array.from({ length: 7 }, (_, i) => ({ start: new Date(start + i * day).toISOString() })) } as StatsPeople;
	assert.deepEqual(foldPlays(overview, people), [4, 4, 4, 4, 4, 4, 4], 'the day before the first bar is left out');
	assert.equal(foldPlays(undefined, people), undefined);
});

test('the busiest bar is picked, the latest of equals, none when nothing happened', () => {
	assert.equal(busiestBar([bar(3, 1), bar(0, 0), bar(2, 2), bar(1, 0)]), 2);
	assert.equal(busiestBar([bar(0, 0)]), undefined);
});

test('people are named by display name, then a handle that resolves', () => {
	const people = { profiles: { a: { handle: 'a.test', display_name: ' ', avatar: null }, b: { handle: 'handle.invalid', display_name: null, avatar: null } } } as unknown as StatsPeople;
	assert.deepEqual(personName(people, 'a'), { name: 'a.test', handle: 'a.test' });
	assert.deepEqual(personName(people, 'b'), { name: 'someone', handle: undefined });
});

test('a row says what someone liked and where they added tracks', () => {
	const name = (uri: string) => uri === 'p' ? 'late night' : 'faves';
	assert.equal(didWhat({ did: 'x', likes: 1, adds: 0, counted_likes: 1, counted_adds: 0, liked: [], added: [], lists: [] }, name), 'liked a track');
	assert.equal(didWhat({ did: 'x', likes: 3, adds: 2, counted_likes: 3, counted_adds: 2, liked: [], added: [], lists: [{ uri: 'p', tracks: 1 }, { uri: 'q', tracks: 1 }] }, name), 'liked 3 tracks, added 2 to late night and 1 other playlist');
	assert.equal(didWhat({ did: 'x', likes: 0, adds: 1, counted_likes: 0, counted_adds: 1, liked: [], added: [], lists: [{ uri: 'p', tracks: 1 }] }, name), 'added a track to late night');
});

test('a spree says what it counts as, and the totals say what they left out', () => {
	assert.equal(countsAs(1130, 30), ' (counts as 30)');
	assert.equal(countsAs(30, 30), '');
	assert.equal(didWhat({ did: 'x', likes: 1130, adds: 40, counted_likes: 30, counted_adds: 30, liked: [], added: [], lists: [{ uri: 'p', tracks: 40 }] }, () => 'faves'), 'liked 1,130 tracks (counts as 30), added 40 (counts as 30) to faves');
	const over = (likes_over: number, likers_over: number, adds_over: number, adders_over: number) => leftOut({ daily_most: 30, likes_over, likers_over, adds_over, adders_over } as StatsPeople);
	assert.equal(over(0, 0, 0, 0), undefined);
	assert.equal(over(1144, 2, 0, 0), 'counts up to 30 likes a day from each person. 1,144 more from 2 people aren’t included.');
	assert.equal(over(0, 0, 1, 1), 'counts up to 30 playlist adds a day from each person. 1 more from 1 person isn’t included.');
	assert.equal(over(5, 1, 7, 2), 'counts up to 30 likes and 30 playlist adds a day from each person. 5 more likes from 1 person and 7 more adds from 2 people aren’t included.');
	assert.equal(leftOut({} as StatsPeople), undefined, 'an api without the limit says nothing');
});
