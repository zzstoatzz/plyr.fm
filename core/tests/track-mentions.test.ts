import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mentionParts } from '../src/track-mentions.ts';

test('names apps by their NSID and merges collections that read the same', () => {
	assert.deepEqual(mentionParts([
		{ collection: 'fm.teal.alpha.feed.play', count: 112 },
		{ collection: 'app.bsky.feed.post', count: 2 },
		{ collection: 'fm.teal.feed.play', count: 17 },
		{ collection: 'computer.localnetwork.dj.set', count: 1 },
		{ collection: 'place.hud.app.entry', count: 3 },
	]), [
		{ domain: 'teal.fm', label: '129 plays' },
		{ domain: 'hud.place', label: '3 entries' },
		{ domain: 'bsky.app', label: '2 posts' },
	]);
});

test('one is singular, big counts are short, and junk is skipped', () => {
	assert.deepEqual(mentionParts([
		{ collection: 'computer.localnetwork.dj.set', count: 1 },
		{ collection: 'so.sprk.feed.post', count: 1234 },
		{ collection: 'bad', count: 5 },
		{ collection: 'at.atjam.submission', count: 0 },
	]), [
		{ domain: 'sprk.so', label: '1.2k posts' },
		{ domain: 'localnetwork.computer', label: '1 set' },
	]);
});
