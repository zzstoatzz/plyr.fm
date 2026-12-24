import assert from 'node:assert/strict';
import test from 'node:test';
import type { Playback, Track } from '../src/api.ts';
import { createGatedWarmer, isGatedTrack } from '../src/gated-warm.ts';

const track = (id: string, space: string | null): Track => ({
	id, record: { uri: `at://did:plc:artist/fm.plyr.track/${id}`, cid: 'c' }, access: { visibility: 'public', space_uri: space }
} as unknown as Track);

const gated = (record: string): Playback => ({ object: 'playback', track_id: 't', record: { uri: 'u', cid: 'c' },
	availability: { status: 'gated', space: { uri: 's', record, gate: 'g' } } });

test('only gated tracks with an account are warmed, once each, and the answer comes from resolving the record', async () => {
	const warmed: string[] = [];
	let signedIn = false;
	const warmer = createGatedWarmer({
		signedIn: () => signedIn,
		playback: async id => gated(`at://space/${id}`),
		warm: async record => { warmed.push(record); return record.endsWith('bought'); }
	});
	assert.equal(await warmer.warm(track('bought', 'at://did:plc:artist/space/t/x')), null, 'signed out: nothing to warm');
	signedIn = true;
	assert.equal(await warmer.warm(track('open', null)), null, 'a public track is never warmed');
	assert.equal(isGatedTrack(track('open', null)), false);
	assert.equal(await warmer.warm(track('bought', 'at://did:plc:artist/space/t/x')), true);
	assert.equal(await warmer.warm(track('bought', 'at://did:plc:artist/space/t/x')), true);
	assert.equal(await warmer.warm(track('other', 'at://did:plc:artist/space/t/y')), false);
	assert.deepEqual(warmed, ['at://space/bought', 'at://space/other']);
});

test('at most two tracks resolve at once, so a screen of gated rows never floods a PDS', async () => {
	let running = 0, peak = 0;
	const warmer = createGatedWarmer({
		signedIn: () => true,
		playback: async id => gated(id),
		warm: async () => { running += 1; peak = Math.max(peak, running); await new Promise(resolve => setTimeout(resolve, 5)); running -= 1; return true; }
	});
	await Promise.all(Array.from({ length: 6 }, (_, index) => warmer.warm(track(`t${index}`, 'at://space'))));
	assert.equal(peak, 2);
});

test('a failed lookup answers no without throwing', async () => {
	const warmer = createGatedWarmer({ signedIn: () => true, playback: async () => { throw new Error('offline'); }, warm: async () => true });
	assert.equal(await warmer.warm(track('t', 'at://space')), false);
});

test('an answer stands for a minute, then the next ask resolves the record again', async t => {
	t.mock.timers.enable({ apis: ['Date'], now: 0 });
	let asked = 0;
	const warmer = createGatedWarmer({ signedIn: () => true, playback: async id => gated(id), warm: async () => { asked += 1; return true; } });
	await warmer.warm(track('t', 'at://space'));
	t.mock.timers.tick(59_999);
	await warmer.warm(track('t', 'at://space'));
	assert.equal(asked, 1);
	t.mock.timers.tick(1);
	await warmer.warm(track('t', 'at://space'));
	assert.equal(asked, 2);
});
