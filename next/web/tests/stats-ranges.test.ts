import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StatsOverview, StatsPeople } from '@plyr/next-core/api';
import { barDetail, barTicks, foldPlays } from '../src/lib/stats/ranges.ts';

const day = 86_400_000;
const start = Date.UTC(2026, 11, 7);

test('plays in short bars add up into the people view’s longer bars', () => {
	const overview = { series: Array.from({ length: 8 * 4 }, (_, i) => ({ start: new Date(start - day + i * 6 * 3_600_000).toISOString(), plays: 1, uploads: 0 })) } as StatsOverview;
	const people = { bucket_hours: 24, start: new Date(start).toISOString(), series: Array.from({ length: 7 }, (_, i) => ({ start: new Date(start + i * day).toISOString() })) } as StatsPeople;
	assert.deepEqual(foldPlays(overview, people), [4, 4, 4, 4, 4, 4, 4], 'the day before the first bar is left out');
	assert.equal(foldPlays(undefined, people), undefined);
});

test('weekly bars say which week and label months', () => {
	assert.equal(barDetail(new Date(start).toISOString(), 168), 'week of Dec 7, 2026');
	const weeks = Array.from({ length: 10 }, (_, i) => new Date(Date.UTC(2026, 9, 3) + i * 7 * day).toISOString());
	assert.deepEqual(barTicks(weeks, 168).filter(Boolean), ['Oct', 'Nov', 'Dec']);
});
