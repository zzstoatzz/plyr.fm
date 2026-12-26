import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refetchBadScripts, staleBuild } from '../src/lib/stale-build.ts';

test('every browser\'s wording for a script that did not load', () => {
	for (const message of [
		"'text/html' is not a valid JavaScript MIME type.",
		'Importing a module script failed.',
		'Failed to fetch dynamically imported module: https://plyr.fm/_app/immutable/nodes/1.js',
		'error loading dynamically imported module: https://plyr.fm/_app/immutable/nodes/1.js'
	]) assert.equal(staleBuild(new TypeError(message)), true, message);
	assert.equal(staleBuild(new TypeError("undefined is not an object (evaluating 'a.b')")), false);
});

test('only scripts kept as something else are asked for again', async () => {
	const good = 'https://plyr.fm/_app/immutable/nodes/good.js';
	const bad = 'https://plyr.fm/_app/immutable/nodes/bad.js';
	const asked: string[] = [];
	const get = (async (url: string, init: RequestInit) => {
		asked.push(`${init.cache} ${url}`);
		return new Response('', { headers: { 'content-type': url === bad ? 'text/html' : 'application/javascript' } });
	}) as unknown as typeof fetch;
	await refetchBadScripts([good, bad, bad, 'https://images.plyr.fm/a.js', 'https://plyr.fm/_app/immutable/assets/a.css'], get);
	assert.deepEqual(asked.sort(), [`force-cache ${bad}`, `force-cache ${good}`, `reload ${bad}`]);
});
