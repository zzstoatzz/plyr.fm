import assert from 'node:assert/strict';
import test from 'node:test';
import { createAuthConfig } from '../src/auth-config.ts';
import { oauthMetadata } from '../src/oauth-metadata.ts';
import { createModerationClient, ModerationError, queueWhy, queueWhySource, ruleName, ruleSays } from '../src/moderation.ts';

const config = createAuthConfig();
const moderation = { apiOrigin: 'https://api.example', audience: config.MODERATION_AUDIENCE, methods: config.MODERATION_METHODS };

function harness(answer: (url: string, init: RequestInit) => Response, grant = true, group?: { audience: string; method: string }) {
	const asked: string[] = [];
	const sent: { url: string; init: RequestInit }[] = [];
	const agent = { handle: async (path: string) => { asked.push(path); return grant ? Response.json({ token: 'jwt' }) : new Response('', { status: 400 }); } };
	const original = globalThis.fetch;
	globalThis.fetch = (async (url: string, init: RequestInit) => { sent.push({ url, init }); return answer(url, init); }) as typeof fetch;
	return { client: createModerationClient(agent, { ...moderation, group }), asked, sent, restore: () => { globalThis.fetch = original; } };
}

test('listeners are asked only to report; moderator grants are allowed but added later', () => {
	const asked = config.SCOPE_PARTS.join(' ');
	assert.equal(config.hasReportGrant(asked), true);
	assert.equal(config.hasModeratorGrant(asked), false);
	assert.equal(config.hasReportGrant(config.BASE_SCOPE_PARTS.join(' ')), false);
	const allowed = oauthMetadata(config, 'native').scope;
	for (const method of Object.values(config.MODERATION_METHODS)) assert.ok(allowed.includes(`rpc:${method}?aud=did:web:api.next.plyr.fm#plyr_appview`), method);
	// a host hands the queue's set back as its parts
	assert.equal(config.hasModeratorGrant([asked, ...config.GRANULAR_MODERATOR_PARTS].join(' ')), true);
});

test('a report is signed for createReport and sends only what the listener wrote', async () => {
	const { client, asked, sent, restore } = harness(() => Response.json({}));
	try {
		await client.report('at://did:plc:a/fm.plyr.track/1', 'copyright', '  this is my song  ');
		await client.report('at://did:plc:a/fm.plyr.track/1', 'spam', '   ');
	} finally { restore(); }
	assert.match(asked[0], /lxm=fm\.plyr\.moderation\.createReport/);
	assert.match(asked[0], /aud=did%3Aweb%3Aapi\.plyr\.fm%23plyr_appview/);
	assert.equal(sent[0].url, 'https://api.example/xrpc/fm.plyr.moderation.createReport');
	assert.equal((sent[0].init.headers as Record<string, string>).authorization, 'Bearer jwt');
	assert.deepEqual(JSON.parse(String(sent[0].init.body)), { subject: 'at://did:plc:a/fm.plyr.track/1', reasonType: 'copyright', reason: 'this is my song' });
	assert.deepEqual(JSON.parse(String(sent[1].init.body)), { subject: 'at://did:plc:a/fm.plyr.track/1', reasonType: 'spam' });
});

test('server errors come back in plain words with their code', async () => {
	const { client, restore } = harness(() => Response.json({ error: 'RateLimitExceeded', message: 'x' }, { status: 429 }));
	try {
		await assert.rejects(client.report('did:plc:a', 'spam', ''), (error: unknown) => error instanceof ModerationError && error.code === 'RateLimitExceeded' && /try again in a while/.test(error.message));
	} finally { restore(); }
	const missing = harness(() => Response.json({}), false);
	try {
		await assert.rejects(missing.client.report('did:plc:a', 'spam', ''), (error: unknown) => error instanceof ModerationError && error.code === 'GrantRequired');
		assert.equal(missing.sent.length, 0);
	} finally { missing.restore(); }
});

test('each queue item says why it is there', () => {
	const at = 0;
	assert.equal(queueWhy({ action: 'reported', actor: 'did:plc:a', reasonType: 'other', reason: null, reporter: null, createdAt: at }), 'something else');
	assert.equal(queueWhy({ action: 'reported', actor: 'did:plc:a', reasonType: 'copyright', reason: 'my song\nreally', reporter: null, createdAt: at }), 'someone else\'s music · "my song"');
	assert.equal(queueWhy({ action: 'flagged_by_scan', actor: 'scan:audd', reasonType: null, reason: 'Marlow - Paper Tides (0:12-1:44)', reporter: null, createdAt: at }), 'sounds like Marlow – Paper Tides (0:12-1:44)');
	assert.equal(queueWhy({ action: 'flagged_by_scan', actor: 'scan:cover', reasonType: null, reason: 'high: sexual: nudity', reporter: null, createdAt: at }), 'cover: high: sexual: nudity');
	assert.equal(queueWhy({ action: 'flagged_by_rule', actor: 'rule:volume', reasonType: null, reason: '24 tracks in a day', reporter: null, createdAt: at }), '24 tracks in a day');
	assert.equal(queueWhySource({ action: 'reported', actor: 'did:plc:a', reasonType: 'spam', reason: null, reporter: { did: 'did:plc:a', handle: 'nate.test', displayName: 'nate' }, createdAt: at }), 'reported by nate');
});

test('queue pages and decisions use their own methods', async () => {
	const { client, asked, sent, restore } = harness(url => url.includes('getQueue')
		? Response.json({ items: [{ cursor: 4, subject: 'at://x', openedAt: 1, openCount: 2, reasonTypes: ['spam'], trackTitle: 't', trackOwner: 'did:plc:a', decision: null }], cursor: '4' })
		: Response.json({ id: 9 }));
	try {
		const page = await client.queue({ cursor: '3', state: 'done', order: 'newest' });
		assert.equal(page.cursor, '4');
		assert.equal(page.items[0].openCount, 2);
		await client.decide('at://x', 'label_applied', { value: 'sexual', reason: ' explicit cover ' });
	} finally { restore(); }
	assert.equal(sent[0].url, 'https://api.example/xrpc/fm.plyr.moderation.getQueue?cursor=3&state=done&order=newest');
	assert.match(asked[1], /lxm=fm\.plyr\.moderation\.emitEvent/);
	assert.deepEqual(JSON.parse(String(sent[1].init.body)), { subject: 'at://x', action: 'label_applied', reason: 'explicit cover', value: 'sexual' });
});

test('agent keys are made, listed and revoked with their own grants', async () => {
	const { client, asked, sent, restore } = harness(url => url.includes('createAgentKey')
		? Response.json({ id: 7, name: 'claude', key: 'plyrmod_x' })
		: url.includes('listAgentKeys') ? Response.json({ keys: [{ id: 7, name: 'claude', createdAt: 1, lastUsedAt: null }] }) : Response.json({}));
	try {
		assert.equal((await client.makeAgentKey('  claude ')).key, 'plyrmod_x');
		assert.equal((await client.agentKeys())[0].name, 'claude');
		await client.revokeAgentKey(7);
	} finally { restore(); }
	assert.match(asked[0], /lxm=fm\.plyr\.moderation\.createAgentKey/);
	assert.deepEqual(JSON.parse(String(sent[0].init.body)), { name: 'claude' });
	assert.equal(sent[1].init.method, 'GET');
	assert.deepEqual(JSON.parse(String(sent[2].init.body)), { id: 7 });
	// the queue opens with its own three grants; agent keys are asked for alongside
	const queueOnly = [config.MODERATION_METHODS.getQueue, config.MODERATION_METHODS.getSubject, config.MODERATION_METHODS.emitEvent]
		.map(method => `rpc:${method}?aud=${config.MODERATION_AUDIENCE}`).join(' ');
	assert.equal(config.hasModeratorGrant(queueOnly), true);
	assert.ok(config.GRANULAR_MODERATOR_PARTS.some(part => part.includes('createAgentKey')));
});

test('a rule says what it did or would do, and nothing when it handed the item over', () => {
	assert.equal(ruleSays({ rule: 'full_copy', verdict: 'override_exclude', mode: 'dry_run', note: 'x', createdAt: 0 }), 'rule would say: keep it off feeds');
	assert.equal(ruleSays({ rule: 'own_work', verdict: 'acknowledged', mode: 'on', note: 'x', createdAt: 0 }), 'rule said: nothing wrong');
	assert.equal(ruleSays({ rule: 'none', verdict: 'hand_off', mode: 'on', note: 'x', createdAt: 0 }), null);
	assert.equal(ruleName('already_decided'), 'already decided');
});

test('the optional group grant belongs to queue actions, never ordinary reports', async () => {
	const configured = createAuthConfig({ moderationGroupHostDid: 'did:web:groups.example' });
	const group = configured.MODERATION_GROUP!;
	assert.ok(oauthMetadata(configured, 'web').scope.split(' ').includes(group.scope));
	assert.ok(!configured.SCOPE_PARTS.includes(group.scope));
	assert.ok(!oauthMetadata(config, 'web').scope.includes(group.scope));
	assert.ok(configured.hasGroupProofGrant(group.scope.replaceAll(':groups', '%3Agroups')));
	assert.ok(!configured.hasGroupProofGrant(group.scope + '.other'));
	const { client, asked, sent, restore } = harness(() => Response.json({}), true, group);
	try {
		await client.report('did:plc:a', 'spam', '');
		await client.queue();
		await client.subject('did:plc:a');
		await client.decide('did:plc:a', 'acknowledged');
	} finally { restore(); }
	assert.equal(asked.length, 7);
	assert.equal(new Headers(sent[0].init.headers).has('x-group-proof'), false);
	for (const { init } of sent.slice(1)) {
		assert.equal(new Headers(init.headers).get('x-group-proof'), 'jwt');
		assert.equal(init.redirect, 'error');
	}
	assert.equal(asked.filter(path => path.endsWith('aud=did%3Aweb%3Agroups.example&lxm=org.atgrp.listJoinRequests')).length, 3);
});
