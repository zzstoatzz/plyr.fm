import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AT_CLIENTS, DEFAULT_AT_CLIENT, isAtClient, profileUrl } from '../src/at-clients.ts';

test('profile links open in the chosen app', () => {
	assert.equal(profileUrl('dawn.plyr.fm', 'blacksky'), 'https://blacksky.community/profile/dawn.plyr.fm');
	assert.equal(profileUrl('did:plc:abc', 'pdsls'), 'https://pdsls.dev/at/did:plc:abc');
});

test('parfait profiles live at the top level, by handle or did', () => {
	assert.equal(profileUrl('dawn.plyr.fm', 'parfait'), 'https://parfait.social/dawn.plyr.fm');
	assert.equal(profileUrl('did:plc:abc', 'parfait'), 'https://parfait.social/did:plc:abc');
});

test('an unknown or missing choice falls back to bluesky', () => {
	assert.equal(DEFAULT_AT_CLIENT, 'bsky');
	assert.equal(profileUrl('dawn.plyr.fm', undefined), 'https://bsky.app/profile/dawn.plyr.fm');
	assert.equal(profileUrl('dawn.plyr.fm', 'myspace'), 'https://bsky.app/profile/dawn.plyr.fm');
	assert.equal(isAtClient('myspace'), false);
	assert.equal(isAtClient('reddwarf'), true);
});

test('the backend accepts exactly the apps in the list', () => {
	const zig = readFileSync(new URL('../../../services/api/src/internal/coordinator/preferences.zig', import.meta.url), 'utf8');
	const line = zig.split('\n').find(each => each.includes('self.atprotoClient'));
	assert.ok(line, 'preferences.zig validates atprotoClient');
	const accepted = [...line.matchAll(/"([a-z]+)"/g)].map(match => match[1]).sort();
	assert.deepEqual(accepted, AT_CLIENTS.map(client => client.value).sort());
});
