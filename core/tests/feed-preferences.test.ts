import assert from 'node:assert/strict';
import test from 'node:test';
import { createAuthConfig } from '../src/auth-config.ts';
import { DEFAULT_HIDDEN_TAGS } from '../src/hidden-tags.ts';
import { showsAi, withAi, withHiddenTagsRecord, type PreferenceRecord } from '../src/feed-preferences.ts';
import type { RepoRpc } from '../src/publishing/repo-rpc.ts';

const did = 'did:plc:listener';
const collection = 'fm.plyr.preferences';

/** a one-account PDS holding at most the preferences record */
function pds(initial?: Record<string, unknown>, options: { failReads?: boolean; raceOnce?: boolean } = {}) {
	let stored = initial ? { value: initial, cid: 'cid-0' } : undefined;
	let version = 0;
	let raced = false;
	const writes: Record<string, unknown>[] = [];
	const rpc = {
		async get(_method: string, { params }: { params: { rkey: string } }) {
			if (options.failReads) throw new TypeError('offline');
			assert.equal(params.rkey, 'self');
			if (!stored) return { ok: false, status: 400, data: { error: 'RecordNotFound' } };
			return { ok: true, data: { uri: `at://${did}/${collection}/self`, cid: stored.cid, value: stored.value } };
		},
		async post(_method: string, { input }: { input: { record: Record<string, unknown>; swapRecord?: string } }) {
			if (options.raceOnce && !raced) {
				raced = true;
				stored = { value: { ...stored?.value, fromElsewhere: true }, cid: 'cid-elsewhere' };
				return { ok: false, status: 400, data: { error: 'InvalidSwap' } };
			}
			if (stored && input.swapRecord !== stored.cid) return { ok: false, status: 400, data: { error: 'InvalidSwap' } };
			stored = { value: input.record, cid: `cid-${++version}` };
			writes.push(input.record);
			return { ok: true, data: { uri: `at://${did}/${collection}/self`, cid: stored.cid } };
		}
	} as unknown as RepoRpc;
	return { rpc, writes, record: (): PreferenceRecord => ({ rpc, did, collection }), stored: () => stored?.value };
}

function settings(seen: (Record<string, unknown> | undefined)[]) {
	return async (patch?: Record<string, unknown>) => {
		seen.push(patch);
		return { theme: 'dark', hiddenTags: ['from-the-settings-service'] };
	};
}

test('the preferences record is part of what both clients ask for at sign-in', () => {
	const config = createAuthConfig();
	assert.ok(config.BASE_SCOPE_PARTS.includes('repo:fm.plyr.preferences'));
	assert.equal(config.hasPreferencesGrant(config.BASE_SCOPE_PARTS.join(' ')), true);
	assert.equal(config.hasPreferencesGrant('atproto repo:fm.plyr.track'), false);
});

test('the AI switch adds and removes only the AI tags', () => {
	assert.equal(showsAi(DEFAULT_HIDDEN_TAGS), false);
	assert.deepEqual(withAi(['ai', 'ai-slop', 'suno', 'noise'], true), ['noise']);
	assert.equal(showsAi(['noise']), true);
	assert.deepEqual(withAi(['noise'], false), ['ai', 'ai-slop', 'noise', 'suno']);
	assert.equal(withAi(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], false), undefined, 'past the limit is refused, not truncated');
});

test('no record yet is given the defaults, and settings never carry hidden tags', async () => {
	const seen: (Record<string, unknown> | undefined)[] = [];
	const account = pds();
	const result = await withHiddenTagsRecord(settings(seen), account.record(), () => [...DEFAULT_HIDDEN_TAGS])();
	assert.deepEqual(result, { theme: 'dark', hiddenTags: DEFAULT_HIDDEN_TAGS });
	assert.deepEqual(seen, [undefined]);
});

test('hidden tags are written to the account, other settings to the settings service', async () => {
	const seen: (Record<string, unknown> | undefined)[] = [];
	const account = pds({ $type: collection, hiddenTags: ['ai'], somethingNewer: 1, updatedAt: '2026-01-01T00:00:00Z' });
	const result = await withHiddenTagsRecord(settings(seen), account.record(), () => ['ai'])({ theme: 'light', hiddenTags: ['noise'] });
	assert.deepEqual(seen, [{ theme: 'light' }]);
	assert.deepEqual(result, { theme: 'dark', hiddenTags: ['noise'] });
	const saved = account.stored()!;
	assert.deepEqual(saved.hiddenTags, ['noise']);
	assert.equal(saved.somethingNewer, 1, 'fields this build does not know are kept');
	assert.equal(saved.$type, collection);
	assert.notEqual(saved.updatedAt, '2026-01-01T00:00:00Z');
});

test('a save that lost a race reads the other write and saves over it', async () => {
	const account = pds({ $type: collection, hiddenTags: ['ai'] }, { raceOnce: true });
	await withHiddenTagsRecord(settings([]), account.record(), () => ['ai'])({ hiddenTags: [] });
	assert.deepEqual(account.stored()!.hiddenTags, []);
	assert.equal(account.stored()!.fromElsewhere, true);
});

test('an unreachable account keeps what the device has; a failed save throws so it is retried', async () => {
	const offline = pds(undefined, { failReads: true });
	const read = await withHiddenTagsRecord(settings([]), offline.record(), () => ['ai'])();
	assert.equal('hiddenTags' in (read as object), false);
	await assert.rejects(withHiddenTagsRecord(settings([]), offline.record(), () => ['ai'])({ hiddenTags: ['noise'] }));
});

test('without a grant, hidden tags stay on the device', async () => {
	const seen: (Record<string, unknown> | undefined)[] = [];
	const result = await withHiddenTagsRecord(settings(seen), null, () => ['noise'])({ hiddenTags: ['noise'] });
	assert.deepEqual(seen, [undefined]);
	assert.equal('hiddenTags' in (result as object), false);
});

test('a choice made before the grant is what the account starts with', async () => {
	let device = [...DEFAULT_HIDDEN_TAGS];
	const seen: (Record<string, unknown> | undefined)[] = [];
	// no grant: the switch turns on, the change stays on this device
	device = [];
	const before = await withHiddenTagsRecord(settings(seen), null, () => device)({ hiddenTags: device });
	assert.equal('hiddenTags' in (before as object), false);
	// granted: the first read finds no record and saves this device's choice
	const account = pds();
	const after = await withHiddenTagsRecord(settings(seen), account.record(), () => device)();
	assert.deepEqual((after as { hiddenTags: string[] }).hiddenTags, []);
	assert.deepEqual(account.stored()!.hiddenTags, []);
});

test('an existing record wins over this device on read', async () => {
	const account = pds({ $type: collection, hiddenTags: ['noise'] });
	const result = await withHiddenTagsRecord(settings([]), account.record(), () => [])();
	assert.deepEqual((result as { hiddenTags: string[] }).hiddenTags, ['noise']);
	assert.equal(account.writes.length, 0);
});
