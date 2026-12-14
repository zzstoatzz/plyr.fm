import assert from 'node:assert/strict';
import { test } from 'node:test';
import { barDetail, barTicks } from '../src/lib/stats/ranges.ts';

const day = 86_400_000;
const start = Date.UTC(2026, 11, 7);

test('weekly bars say which week and label months', () => {
	assert.equal(barDetail(new Date(start).toISOString(), 168), 'week of Dec 7, 2026');
	const weeks = Array.from({ length: 10 }, (_, i) => new Date(Date.UTC(2026, 9, 3) + i * 7 * day).toISOString());
	assert.deepEqual(barTicks(weeks, 168).filter(Boolean), ['Oct', 'Nov', 'Dec']);
});
