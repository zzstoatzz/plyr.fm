import assert from 'node:assert/strict';
import test from 'node:test';
import { blockedAccounts, blockedInQueue, madeByBlocked, withoutBlocked } from '../src/blocked-accounts.ts';

const blocked = new Set(['did:plc:troll']);
const track = (did: string) => ({ object: 'track', id: did, artist: { did, profile: { handle: 'h', display_name: 'n', avatar_url: null } } });

test('the record field is a list of DIDs, deduplicated', () => {
	assert.deepEqual(blockedAccounts(['did:plc:a', 'did:plc:a', 'did:web:b.example']), ['did:plc:a', 'did:web:b.example']);
	assert.equal(blockedAccounts(['@handle.test']), undefined);
	assert.equal(blockedAccounts('did:plc:a'), undefined);
	assert.equal(blockedAccounts(Array.from({ length: 1001 }, (_, i) => `did:plc:${i}`)), undefined);
});

test('pages, albums, comments, likes and search hits lose what blocked accounts made', () => {
	const page = { object: 'list', data: [track('did:plc:troll'), track('did:plc:fine')], has_more: false };
	assert.deepEqual(withoutBlocked(page, blocked).data.map(item => item.id), ['did:plc:fine']);
	assert.equal(page.data.length, 2, 'the answer itself is not changed');
	const album = { members: [{ track: track('did:plc:troll') }, { track: null }], owner: { did: 'did:plc:fine' } };
	assert.equal(withoutBlocked(album, blocked).members.length, 1);
	assert.equal(madeByBlocked({ author: { did: 'did:plc:troll' } }, blocked), true);
	assert.equal(madeByBlocked({ actor: { did: 'did:plc:troll' } }, blocked), true);
	assert.equal(madeByBlocked({ type: 'artist', owner: { did: 'did:plc:troll' } }, blocked), true);
	assert.deepEqual(withoutBlocked([{ did: 'did:plc:troll', track_count: 1 }, { did: 'did:plc:fine' }], blocked).length, 1);
});

test('one record asked for by name, and lists of plain values, are left alone', () => {
	const single = track('did:plc:troll');
	assert.equal(withoutBlocked(single, blocked), single);
	const tagged = { tags: ['ai', 'noise'] };
	assert.equal(withoutBlocked(tagged, blocked), tagged);
	assert.equal(withoutBlocked({ data: [track('did:plc:troll')] }, new Set()).data.length, 1);
});

test('a shuffled queue loses every upcoming track by a blocked artist, and the one playing is flagged', () => {
	const queue = ['did:plc:fine', 'did:plc:troll', 'did:plc:fine', 'did:plc:troll', 'did:plc:troll'].map(track);
	assert.deepEqual(blockedInQueue(queue, 0, blocked), { remove: [4, 3, 1], current: false });
	assert.deepEqual(blockedInQueue(queue, 1, blocked), { remove: [4, 3], current: true });
	const kept = queue.filter((_, at) => !blockedInQueue(queue, 0, blocked).remove.includes(at));
	assert.ok(kept.every(item => !blocked.has(item.artist.did)), 'nothing blocked is left to play');
	assert.deepEqual(blockedInQueue(queue, 0, new Set()), { remove: [], current: false });
});
