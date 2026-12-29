import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compactCount, mentionPages, mentionRows, recordPage, recordTime, type MentionAccount } from '../src/track-mentions.ts';

const post = 'app.bsky.feed.post', play = 'fm.teal.feed.play', oldPlay = 'fm.teal.alpha.feed.play', blog = 'site.standard.document';
const plays = (did: string, count = 1): MentionAccount => ({ did, app: 'fm.teal', kinds: [{ collection: play, count }], records: [{ uri: `at://${did}/${play}/3myxqtevm3l22` }] });

type Answers = { profiles?: unknown[]; posts?: unknown[] };
function bluesky({ profiles = [], posts = [] }: Answers, asked: string[] = []) {
	return (async (input: URL) => {
		const values = [...input.searchParams.values()], method = input.pathname.split('.').pop()!;
		asked.push(`${method} ${values.length}`);
		return Response.json(method === 'getPosts' ? { posts: (posts as { uri: string }[]).filter(item => values.includes(item.uri)) } : { profiles });
	}) as unknown as typeof fetch;
}

test('everything a person did in one app is one row that says who and what', async () => {
	const asked: string[] = [];
	const page = await mentionRows({ total: 2, data: [
		{ did: 'did:plc:a', app: 'fm.teal', kinds: [{ collection: play, count: 21 }, { collection: oldPlay, count: 195 }], records: [{ uri: `at://did:plc:a/${play}/3myxqtevm3l22` }] },
		{ did: 'did:plc:a', app: 'pub.leaflet', kinds: [{ collection: 'pub.leaflet.publicationPage', count: 1 }, { collection: blog, count: 2 }], records: [{ uri: `at://did:plc:a/${blog}/3m37b3rvq4c22`, title: 'a post', url: 'https://a.leaflet.pub/3m37b3rvq4c22' }] },
	] }, bluesky({ profiles: [{ did: 'did:plc:a', handle: 'a.test', displayName: ' A ', avatar: 'https://cdn.example/a' }] }, asked));
	assert.deepEqual(page.data.map(row => [row.name, row.handle, row.avatar, row.domain, row.icon, row.summary]), [
		['A', 'a.test', 'https://cdn.example/a', 'teal.fm', 'https://media.plyr.fm/apps/fm.teal', '216 plays'],
		['A', 'a.test', 'https://cdn.example/a', 'leaflet.pub', 'https://media.plyr.fm/apps/pub.leaflet', '2 documents, 1 publication page'],
	]);
	assert.match(page.data[0].date, /^oct 2\d/);
	assert.deepEqual(page.data.map(row => row.links.map(link => [link.href, link.text])), [[], [['https://a.leaflet.pub/3m37b3rvq4c22', 'a post']]]);
	assert.equal(page.total, 2);
	assert.deepEqual(asked, ['getProfiles 1'], 'one person is asked for once, and posts only when there are some');
});

test('posts bring their words, and ones bluesky no longer has drop out of the row, the list and the count', async () => {
	const uri = (did: string, key: string) => `at://${did}/${post}/${key}`;
	const from = (did: string, keys: string[]): MentionAccount => ({ did, app: 'app.bsky', kinds: [{ collection: post, count: keys.length }], records: keys.map(key => ({ uri: uri(did, key) })) });
	const page = await mentionRows({ total: 3, data: [from('did:plc:a', ['3mzwglgeivk2b', '3mdvhgetwxs2u', '3mbjwld44cc2m']), from('did:plc:b', ['3mzwglgeivk2b']), from('did:plc:c', ['3mzwglgeivk2b'])] }, bluesky({ posts: [
		{ uri: uri('did:plc:a', '3mzwglgeivk2b'), author: {}, record: { text: 'this one\n\napparently' }, labels: [] },
		{ uri: uri('did:plc:a', '3mbjwld44cc2m'), author: {}, record: { text: 'again' } },
		{ uri: uri('did:plc:b', '3mzwglgeivk2b'), author: { labels: [{ val: '!no-unauthenticated' }] }, record: { text: 'members only' } },
	] }));
	assert.deepEqual(page.data.map(row => [row.summary, row.links.map(link => link.text)]), [['2 posts', ['this one apparently', 'again']], ['1 post', ['']]]);
	assert.equal(page.data[0].links[0].href, 'https://bsky.app/profile/did:plc:a/post/3mzwglgeivk2b');
	assert.equal(page.total, 2);
});

test('rows survive bluesky being down', async () => {
	const down = (async () => new Response('', { status: 502 })) as unknown as typeof fetch;
	const page = await mentionRows({ total: 2, data: [plays('did:plc:b', 1234), { did: 'did:plc:a', app: 'app.bsky', kinds: [{ collection: post, count: 1 }], records: [{ uri: `at://did:plc:a/${post}/3mdvhgetwxs2u` }] }] }, down);
	assert.deepEqual(page.data.map(row => [row.name, row.summary, row.links.length]), [['someone', '1.2k plays', 0], ['someone', '1 post', 1]]);
});

test('bluesky is asked for at most 25 at a time', async () => {
	const asked: string[] = [];
	const data = Array.from({ length: 6 }, (_, person) => ({ did: `did:plc:${person}`, app: 'app.bsky', kinds: [{ collection: post, count: 10 }], records: Array.from({ length: 10 }, (_, at) => ({ uri: `at://did:plc:${person}/${post}/${at}` })) }));
	await mentionRows({ total: 6, data }, bluesky({}, asked));
	assert.deepEqual(asked.toSorted(), ['getPosts 10', 'getPosts 25', 'getPosts 25', 'getProfiles 6']);
});

test('a page of an address that is not a web page is not linked', async () => {
	const page = await mentionRows({ total: 1, data: [{ did: 'did:plc:a', app: 'pub.leaflet', kinds: [{ collection: blog, count: 1 }], records: [{ uri: `at://did:plc:a/${blog}/3k`, title: 'x', url: 'javascript:alert(1)' }] }] }, bluesky({}));
	assert.deepEqual(page.data[0].links, []);
});

test('the list starts with the rows in hand, and nobody shows twice', async () => {
	const rows = (...dids: string[]) => ({ total: 4, data: dids.map(did => plays(did)) });
	const first = await mentionRows({ ...rows('did:plc:a', 'did:plc:b'), cursor: '2' }, bluesky({}));
	assert.equal(first.total, 4);
	const asked: string[] = [];
	const pages = mentionPages(first, async cursor => { asked.push(cursor); return mentionRows(rows('did:plc:b', 'did:plc:c'), bluesky({})); });
	pages.connect();
	assert.equal(pages.snapshot().loading, false);
	assert.equal(pages.snapshot().data.length, 2);
	await pages.more();
	assert.deepEqual(pages.snapshot().data.map(row => row.did), ['did:plc:a', 'did:plc:b', 'did:plc:c']);
	assert.equal(pages.snapshot().cursor, undefined);
	assert.deepEqual(asked, ['2']);
});

test('big counts are short', () => {
	assert.deepEqual([0, 999, 1234, 2_500_000].map(compactCount), ['0', '999', '1.2k', '2.5m']);
});

test('record pages are only built from well-formed uris', () => {
	assert.equal(recordPage('at://did:web:example.com/pub.leaflet.document/3k'), 'https://leaflet.pub/p/did:web:example.com/3k');
	for (const uri of ['', 'at://handle.example/app.bsky.feed.post/3k', 'at://did:plc:a/app.bsky.feed.post/3k/../x', 'at://did:plc:a/constructor/3k', 'https://evil.example'])
		assert.equal(recordPage(uri), null);
});

test('a timestamp key says when; other keys do not', () => {
	assert.equal(new Date(recordTime('at://did:plc:a/fm.teal.feed.play/3myxqtevm3l22')!).toISOString().slice(0, 10), '2026-10-28');
	for (const key of ['self', '2222222222222', 'zzzzzzzzzzzzz']) assert.equal(recordTime(`at://did:plc:a/x.y.z/${key}`), null);
});
