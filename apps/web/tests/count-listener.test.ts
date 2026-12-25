import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countListener } from '../src/lib/radio/count-listener.ts';

test('a player keeps saying it is listening, through a failed beat, until it stops', async t => {
	t.mock.timers.enable({ apis: ['setInterval'] });
	const beats: [string, unknown][] = [];
	t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
		beats.push([url, JSON.parse(init.body as string)]);
		throw new TypeError('offline');
	});
	const stop = countListener('https://jams.test', 'fresh', 'a-session');
	assert.deepEqual(beats, [['https://jams.test/v1/radio/fresh/listeners', { session: 'a-session' }]]);
	t.mock.timers.tick(40_000);
	assert.equal(beats.length, 3);
	stop();
	t.mock.timers.tick(60_000);
	assert.equal(beats.length, 3);
	await new Promise(resolve => setImmediate(resolve)); // an unhandled rejection would fail the run here
});
