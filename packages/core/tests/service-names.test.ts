import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAuthConfig } from '../src/auth-config.ts';
import { signsUnderHeldNames } from '../src/auth-state.ts';
import { registeredScopeParts } from '../src/oauth-metadata.ts';
import { upgradeScope } from '../src/scope-upgrade.ts';
import { TEAL_SCOPE_PARTS } from '../src/teal-scrobble.ts';

const did = 'did:plc:xbtmt2zjwlrfegqvch7fboei';
const before = createAuthConfig({ movedAudiences: false });
const after = createAuthConfig({ movedAudiences: true });
// what a host hands back for a set sign-in: the set's parts, plus the parts asked for beside it
const expanded = (config: typeof after) => [
	'atproto', ...config.PERMISSION_SETS[0].parts.map(part => part.replace('authority=self', `authority=${did}`)), 'blob:*/*', config.REPORT_SCOPE
].join(' ');

test('the services go by their api.plyr.fm names once moved', () => {
	assert.equal(after.JAM_SERVICE_AUDIENCE, 'did:web:api.plyr.fm#plyr_jams');
	assert.equal(after.MODERATION_AUDIENCE, 'did:web:api.plyr.fm#plyr_appview');
	assert.equal(before.JAM_SERVICE_AUDIENCE, 'did:web:jams.next.plyr.fm#jams');
	for (const config of [before, after]) {
		for (const part of [...config.SCOPE_PARTS, ...config.MODERATOR_SCOPE_PARTS]) assert.doesNotMatch(part, config === after ? /next\.plyr\.fm/ : /api\.plyr\.fm%23|api\.plyr\.fm#/, part);
	}
});

test('both names are registered whichever one sign-in asks for', () => {
	const fromBefore = registeredScopeParts(before), fromAfter = registeredScopeParts(after);
	for (const part of [...after.SCOPE_PARTS, ...after.MODERATOR_SCOPE_PARTS, ...before.SCOPE_PARTS, ...before.MODERATOR_SCOPE_PARTS]) {
		assert.ok(fromBefore.includes(part), `before: ${part}`);
		assert.ok(fromAfter.includes(part), `after: ${part}`);
	}
});

test('a session granted under the old names keeps every grant', () => {
	const old = expanded(before);
	for (const check of [after.hasJamGrant, after.hasSyncGrant, after.hasUploadGrant, after.hasDownloadGrant, after.hasReportGrant]) assert.ok(check(old), check.name);
	assert.ok(after.hasModeratorGrant(before.PERMISSION_SETS[1].parts.join(' ')));
	assert.ok(!after.hasJamGrant(old.replaceAll('jams.next.plyr.fm%23jams', 'jams.example%23jams')));
});

test('adding a grant moves an old session onto the new names', () => {
	const registered = registeredScopeParts(after);
	const scope = upgradeScope(registered, expanded(before), TEAL_SCOPE_PARTS, did, after.ACTIVE_SETS, after.AUDIENCE_ALIASES).split(' ');
	assert.ok(scope.includes(after.PERMISSION_SETS[0].include), 'asks for the set under the new name');
	assert.ok(scope.includes(after.REPORT_SCOPE));
	assert.ok(!scope.some(part => part.includes('next.plyr.fm')), scope.join(' '));
	for (const part of TEAL_SCOPE_PARTS) assert.ok(scope.includes(part), part);
});

test('a session signs service tokens under the name it holds', async () => {
	const asked: string[] = [];
	const agent = { handle: async (path: string) => { asked.push(path); return new Response('{}'); } };
	const token = (aud: string) => `/xrpc/com.atproto.server.getServiceAuth?${new URLSearchParams({ aud, lxm: after.JAM_JOIN_METHOD })}`;
	await signsUnderHeldNames(agent, expanded(before), after.AUDIENCE_ALIASES).handle(token(after.JAM_SERVICE_AUDIENCE));
	await signsUnderHeldNames(agent, expanded(after), after.AUDIENCE_ALIASES).handle(token(after.JAM_SERVICE_AUDIENCE));
	await signsUnderHeldNames(agent, expanded(before), after.AUDIENCE_ALIASES).handle('/xrpc/fm.plyr.actor.getProfile?actor=x');
	assert.equal(new URLSearchParams(asked[0].split('?')[1]).get('aud'), before.JAM_SERVICE_AUDIENCE);
	assert.equal(new URLSearchParams(asked[1].split('?')[1]).get('aud'), after.JAM_SERVICE_AUDIENCE);
	assert.equal(asked[2], '/xrpc/fm.plyr.actor.getProfile?actor=x');
});
