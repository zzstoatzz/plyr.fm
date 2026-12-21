import assert from 'node:assert/strict';
import test from 'node:test';
import type { ListSummary } from '../src/api.ts';
import { everyonesPreview, findPlaylists, ownerName, playlistCover, withTracks } from '../src/collections/everyones-playlists.ts';

const list = (name: string, count: number, art?: string, blob?: string): ListSummary => ({
	object: 'playlist', id: name, record: { uri: `at://did:plc:a/fm.plyr.list/${name}`, cid: 'c', collection: 'fm.plyr.list', rkey: name },
	metadata: { name, created_at: '', updated_at: null, cover_blob_cid: blob ?? null },
	owner: { did: 'did:plc:a', profile: { handle: 'a.test', display_name: '', avatar_url: 'https://avatar' } },
	media: art ? { artwork: { url: art } } : null,
	metrics: { member_count: count, available_count: count, total_plays: 0 },
});

test('empty playlists are left out', () => {
	assert.deepEqual(withTracks([list('a', 0), list('b', 2)]).map(l => l.id), ['b']);
});

test('covers never fall back to the owner avatar', () => {
	assert.equal(playlistCover(list('a', 1)), undefined);
	assert.equal(playlistCover(list('a', 1, 'https://track')), 'https://track');
	assert.match(playlistCover(list('a', 1, 'https://track', 'bafy')) ?? '', /\/images\/bafy\?did=did:plc:a$/);
});

test('preview takes distinct covers and the newest names of filled playlists', () => {
	const preview = everyonesPreview([list('empty', 0, 'x'), list('one', 1, 'x'), list('two', 1, 'x'), list('three', 1, 'y'), list('four', 1)]);
	assert.deepEqual(preview.covers, ['x', 'y']);
	assert.deepEqual(preview.newest, ['one', 'two']);
});

test('owner name falls back to the handle', () => {
	assert.equal(ownerName(list('a', 1)), 'a.test');
});

test('find reads each hit whole and drops misses and empties', async () => {
	const lists = { one: list('one', 2, 'x'), empty: list('empty', 0) };
	const found = await findPlaylists({
		search: async () => ({ object: 'list', data: ['one', 'gone', 'empty'].map(id => ({ id }) as never), cursor: null } as never),
		playlist: async id => { const hit = lists[id as keyof typeof lists]; if (!hit) throw new Error('gone'); return { ...hit, members: [] }; },
	}, 'o');
	assert.deepEqual(found.map(l => l.id), ['one']);
});
