import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mentionParts, recordPage } from '../src/track-mentions.ts';

test('names apps by their NSID and merges collections that read the same', () => {
	assert.deepEqual(mentionParts([
		{ collection: 'fm.teal.alpha.feed.play', count: 112 },
		{ collection: 'app.bsky.feed.post', count: 2 },
		{ collection: 'fm.teal.feed.play', count: 17 },
		{ collection: 'computer.localnetwork.dj.set', count: 1 },
		{ collection: 'place.hud.app.entry', count: 3 },
	]), [
		{ domain: 'teal.fm', label: '129 plays', href: 'https://teal.fm', direct: false },
		{ domain: 'hud.place', label: '3 entries', href: 'https://hud.place', direct: false },
		{ domain: 'bsky.app', label: '2 posts', href: 'https://bsky.app', direct: false },
	]);
});

test('one is singular, big counts are short, and junk is skipped', () => {
	assert.deepEqual(mentionParts([
		{ collection: 'computer.localnetwork.dj.set', count: 1 },
		{ collection: 'so.sprk.feed.post', count: 1234 },
		{ collection: 'bad', count: 5 },
		{ collection: 'at.atjam.submission', count: 0 },
	]), [
		{ domain: 'sprk.so', label: '1.2k posts', href: 'https://sprk.so', direct: false },
		{ domain: 'localnetwork.computer', label: '1 set', href: 'https://localnetwork.computer', direct: false },
	]);
});

test('one record with a page of its own is linked directly', () => {
	const post = 'at://did:plc:a/app.bsky.feed.post/3mdvhgetwxs2u';
	assert.deepEqual(mentionParts([{ collection: 'app.bsky.feed.post', count: 1, uri: post }]),
		[{ domain: 'bsky.app', label: '1 post', href: 'https://bsky.app/profile/did:plc:a/post/3mdvhgetwxs2u', direct: true }]);
	// an app without pages we know of, and one record in each of an app's two collections, go to the app
	assert.equal(mentionParts([{ collection: 'place.hud.app.entry', count: 1, uri: 'at://did:plc:a/place.hud.app.entry/3k' }])[0].href, 'https://hud.place');
	assert.deepEqual(mentionParts([
		{ collection: 'fm.teal.feed.play', count: 1, uri: 'at://did:plc:a/fm.teal.feed.play/3k' },
		{ collection: 'fm.teal.alpha.feed.play', count: 1, uri: 'at://did:plc:a/fm.teal.alpha.feed.play/3k' }
	]), [{ domain: 'teal.fm', label: '2 plays', href: 'https://teal.fm', direct: false }]);
});

test('record pages are only built from well-formed uris', () => {
	assert.equal(recordPage('at://did:web:example.com/pub.leaflet.document/3k'), 'https://leaflet.pub/p/did:web:example.com/3k');
	for (const uri of ['', 'at://handle.example/app.bsky.feed.post/3k', 'at://did:plc:a/app.bsky.feed.post/3k/../x', 'at://did:plc:a/constructor/3k', 'https://evil.example'])
		assert.equal(recordPage(uri), null);
});
