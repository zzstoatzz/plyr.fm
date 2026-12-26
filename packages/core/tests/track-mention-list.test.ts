import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mentionRows, recordTime, type MentionRecords } from '../src/track-mention-list.ts';
import { mentionParts } from '../src/track-mentions.ts';

const post = 'app.bsky.feed.post', play = 'fm.teal.feed.play';
const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
const reads = (page: MentionRecords, seen: unknown[] = []) => async (...args: unknown[]) => { seen.push(args); return page; };

test('posts are a row each with their words, and ones bluesky no longer has drop out', async () => {
	const [part] = mentionParts([{ collection: post, count: 3 }]);
	const uri = (key: string) => `at://did:plc:a/${post}/${key}`, seen: unknown[] = [];
	const page = await mentionRows(part, reads({ total: 3, data: ['3mzwglgeivk2b', '3mdvhgetwxs2u', '3mbjwld44cc2m'].map(key => ({ uri: uri(key), count: 1 })), cursor: '25' }, seen), undefined, answer({ posts: [
		{ uri: uri('3mzwglgeivk2b'), author: { did: 'did:plc:a', handle: 'a.test', displayName: 'A' }, record: { text: 'this one\n\napparently' }, labels: [] },
		{ uri: uri('3mbjwld44cc2m'), author: { did: 'did:plc:a', handle: 'a.test', labels: [{ val: '!no-unauthenticated' }] }, record: { text: 'members only' } },
	] }));
	assert.deepEqual(seen, [[[post], 'record', undefined, undefined]]);
	assert.deepEqual(page.data.map(row => [row.name, row.detail, row.href]), [
		['A', 'this one apparently', 'https://bsky.app/profile/did:plc:a/post/3mzwglgeivk2b'],
		['a.test', '@a.test', 'https://bsky.app/profile/did:plc:a/post/3mbjwld44cc2m'],
	]);
	assert.equal(page.next_cursor, '25');
	assert.equal(page.has_more, true);
});

test('plays are a row per person and survive bluesky being down', async () => {
	const [part] = mentionParts([{ collection: play, count: 234 }]);
	const seen: unknown[] = [], records = { total: 234, data: [{ uri: `at://did:plc:a/${play}/3myxqtevm3l22`, count: 214 }, { uri: `at://did:plc:b/${play}/3mvqobqcf3c22`, count: 1 }] };
	const page = await mentionRows(part, reads(records, seen), undefined, answer({ profiles: [{ did: 'did:plc:a', handle: 'a.test', displayName: ' A ' }] }));
	assert.deepEqual(seen, [[[play], 'account', undefined, undefined]]);
	assert.deepEqual(page.data.map(row => [row.name, row.detail, row.href]), [['A', '214 plays', undefined], ['someone', '1 play', undefined]]);
	assert.equal(page.has_more, false);
	assert.deepEqual((await mentionRows(part, reads(records), undefined, answer({}, 502))).data.map(row => row.name), ['someone', 'someone']);
});

test('blog posts are a row each with their title and page, for the app that wrote them', async () => {
	const collection = 'site.standard.document', uri = (key: string) => `at://did:plc:a/${collection}/${key}`, seen: unknown[] = [];
	const [part] = mentionParts([{ collection, app: 'pub.leaflet', count: 3 }]);
	const page = await mentionRows(part, reads({ total: 3, data: [
		{ uri: uri('3m37b3rvq4c22'), count: 1, title: 'a post', url: 'https://a.leaflet.pub/3m37b3rvq4c22' },
		{ uri: uri('3mzckjfrejk2r'), count: 1, title: 'elsewhere', url: 'javascript:alert(1)' },
		{ uri: uri('3mzckjfrejk2s'), count: 1 },
	] }, seen), undefined, answer({ profiles: [{ did: 'did:plc:a', handle: 'a.test', displayName: 'A' }] }));
	assert.deepEqual(seen, [[[collection], 'record', undefined, 'pub.leaflet']]);
	assert.deepEqual(page.data.map(row => [row.name, row.detail, row.href]), [['A', 'a post', 'https://a.leaflet.pub/3m37b3rvq4c22'], ['A', 'elsewhere', undefined], ['A', '@a.test', undefined]]);
});

test('a timestamp key says when; other keys do not', () => {
	assert.equal(new Date(recordTime('at://did:plc:a/fm.teal.feed.play/3myxqtevm3l22')!).toISOString().slice(0, 10), '2026-10-28');
	for (const key of ['self', '2222222222222', 'zzzzzzzzzzzzz']) assert.equal(recordTime(`at://did:plc:a/x.y.z/${key}`), null);
});
