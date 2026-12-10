import assert from 'node:assert/strict';
import test from 'node:test';
import { createAuthConfig } from '../src/auth-config.ts';
import { eraseRecords, erasureOrder } from '../src/erase-account.ts';
import type { RepoRpc } from '../src/publishing/repo-rpc.ts';

const did = 'did:plc:leaving';

function repo(records: Record<string, number>) {
	const store = new Map(Object.entries(records).map(([collection, count]) => [collection, Array.from({ length: count }, (_, i) => `r${i}`)]));
	const deletes: string[] = [];
	const rpc = {
		async get(_method: string, { params }: { params: { collection: string; limit: number } }) {
			const keys = (store.get(params.collection) ?? []).slice(0, params.limit);
			return { ok: true, data: { records: keys.map(rkey => ({ uri: `at://${did}/${params.collection}/${rkey}`, cid: 'c', value: {} })) } };
		},
		async post(_method: string, { input }: { input: { collection: string; rkey: string } }) {
			store.set(input.collection, (store.get(input.collection) ?? []).filter(key => key !== input.rkey));
			deletes.push(`${input.collection}/${input.rkey}`);
			return { ok: true, data: {} };
		}
	} as unknown as RepoRpc;
	return { rpc, deletes, left: () => [...store.values()].flat().length };
}

test('every plyr.fm collection is erased, comments and likes before tracks, preferences last', () => {
	const order = erasureOrder(createAuthConfig().NSID);
	assert.deepEqual(order.slice(0, 2), ['fm.plyr.comment', 'fm.plyr.like']);
	assert.ok(order.indexOf('fm.plyr.track') > order.indexOf('fm.plyr.list'));
	assert.equal(order.at(-1), 'fm.plyr.preferences');
	assert.equal(new Set(order).size, Object.keys(createAuthConfig().NSID).length);
});

test('erasing pages through more than one listing and counts each delete', async () => {
	const { rpc, deletes, left } = repo({ 'fm.plyr.like': 230, 'fm.plyr.track': 3 });
	const seen: number[] = [];
	const total = await eraseRecords(rpc, did, ['fm.plyr.like', 'fm.plyr.track'], count => seen.push(count));
	assert.equal(total, 233);
	assert.equal(left(), 0);
	assert.equal(deletes.at(-1), 'fm.plyr.track/r2');
	assert.equal(seen.at(-1), 233);
});
