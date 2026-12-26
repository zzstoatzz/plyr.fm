import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mentionParts, mentionTotal, recordPage } from '../src/track-mentions.ts';

const post = 'app.bsky.feed.post', play = 'fm.teal.feed.play', oldPlay = 'fm.teal.alpha.feed.play';

test('names apps by their NSID and merges collections that read the same', () => {
	assert.deepEqual(mentionParts([
		{ collection: oldPlay, count: 112 },
		{ collection: post, count: 2 },
		{ collection: play, count: 17 },
		{ collection: 'computer.localnetwork.dj.set', count: 1 },
		{ collection: 'place.hud.app.entry', count: 3 },
	]), [
		{ domain: 'teal.fm', icon: 'https://media.plyr.fm/apps/fm.teal', noun: 'play', label: '129 plays', collections: [oldPlay, play] },
		{ domain: 'hud.place', icon: 'https://media.plyr.fm/apps/place.hud', noun: 'entry', label: '3 entries', collections: ['place.hud.app.entry'] },
		{ domain: 'bsky.app', icon: 'https://media.plyr.fm/apps/app.bsky', noun: 'post', label: '2 posts', collections: [post] },
		{ domain: 'localnetwork.computer', icon: 'https://media.plyr.fm/apps/computer.localnetwork', noun: 'set', label: '1 set', collections: ['computer.localnetwork.dj.set'] },
	]);
});

test('blog posts in a shared collection are named by the app that wrote them', () => {
	const collection = 'site.standard.document';
	assert.deepEqual(mentionParts([
		{ collection, app: 'pub.leaflet', count: 2 },
		{ collection, app: 'blog.pckt', count: 1, uri: `at://did:plc:a/${collection}/3k` },
		{ collection: 'pub.leaflet.publicationPage', app: 'pub.leaflet', count: 1 },
	]).map(part => [part.domain, part.icon, part.label, part.app, part.href]), [
		['leaflet.pub', 'https://media.plyr.fm/apps/pub.leaflet', '2 documents', 'pub.leaflet', undefined],
		['leaflet.pub', 'https://media.plyr.fm/apps/pub.leaflet', '1 publication page', 'pub.leaflet', undefined],
		['pckt.blog', 'https://media.plyr.fm/apps/blog.pckt', '1 document', 'blog.pckt', undefined],
	]);
	// a server from before `app` still names the collection's own
	assert.equal(mentionParts([{ collection, count: 1 }])[0].domain, 'standard.site');
});

test('the button counts everything, junk aside', () => {
	assert.equal(mentionTotal([{ collection: oldPlay, count: 34 }, { collection: play, count: 4 }, { collection: post, count: 1 }, { collection: post, count: -3 }]), '39');
	assert.equal(mentionTotal([{ collection: play, count: 1234 }]), '1.2k');
	assert.equal(mentionTotal([]), '0');
});

test('one is singular, big counts are short, and junk is skipped', () => {
	assert.deepEqual(mentionParts([
		{ collection: 'computer.localnetwork.dj.set', count: 1 },
		{ collection: 'so.sprk.feed.post', count: 1234 },
		{ collection: 'bad', count: 5 },
		{ collection: 'at.atjam.submission', count: 0 },
	]).map(part => `${part.label} on ${part.domain}`), ['1.2k posts on sprk.so', '1 set on localnetwork.computer']);
});

test('one record with a page of its own is linked directly', () => {
	assert.equal(mentionParts([{ collection: post, count: 1, uri: `at://did:plc:a/${post}/3mdvhgetwxs2u` }])[0].href, 'https://bsky.app/profile/did:plc:a/post/3mdvhgetwxs2u');
	// an app without pages we know of, and one record in each of an app's two collections, open the list
	assert.equal(mentionParts([{ collection: 'place.hud.app.entry', count: 1, uri: 'at://did:plc:a/place.hud.app.entry/3k' }])[0].href, undefined);
	const [plays] = mentionParts([{ collection: play, count: 1, uri: `at://did:plc:a/${play}/3k` }, { collection: oldPlay, count: 1, uri: `at://did:plc:a/${oldPlay}/3k` }]);
	assert.equal(plays.label, '2 plays');
	assert.equal(plays.href, undefined);
});

test('record pages are only built from well-formed uris', () => {
	assert.equal(recordPage('at://did:web:example.com/pub.leaflet.document/3k'), 'https://leaflet.pub/p/did:web:example.com/3k');
	for (const uri of ['', 'at://handle.example/app.bsky.feed.post/3k', 'at://did:plc:a/app.bsky.feed.post/3k/../x', 'at://did:plc:a/constructor/3k', 'https://evil.example'])
		assert.equal(recordPage(uri), null);
});
