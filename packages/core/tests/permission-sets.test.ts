import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createAuthConfig } from '../src/auth-config.ts';
import { registeredScopeParts } from '../src/oauth-metadata.ts';
import { upgradeScope } from '../src/scope-upgrade.ts';
import { TEAL_SCOPE_PARTS } from '../src/teal-scrobble.ts';

const did = 'did:plc:xbtmt2zjwlrfegqvch7fboei';
const config = createAuthConfig({ requestSets: true });
const [full, moderate] = config.PERMISSION_SETS;
const registered = registeredScopeParts(config);
// what a host hands back for a set sign-in: the set's parts, with `self` written as the account
const expanded = (parts: readonly string[]) => parts.map(part => part.replace('authority=self', `authority=${did}`)).join(' ');
const signedIn = `atproto ${expanded(full.parts)} blob:*/* ${config.REPORT_SCOPE}`;

test('the checked-in lexicons are the sets core builds', () => {
	for (const set of createAuthConfig().PERMISSION_SETS) {
		const published = JSON.parse(readFileSync(new URL(`../../../lexicons/permission-sets/${set.id}.json`, import.meta.url), 'utf8'));
		assert.deepEqual(published, set.doc, `${set.id}: run bun run lexicons`);
	}
});

test('sign-in asks for the sets and the client registers them', () => {
	assert.ok(config.SCOPE_PARTS.includes(full.include));
	assert.deepEqual(config.MODERATOR_SCOPE_PARTS, [moderate.include]);
	assert.equal(full.include, 'include:fm.plyr.authFull?aud=did%3Aweb%3Aapi.plyr.fm%23plyr_jams');
	for (const part of [...config.SCOPE_PARTS, ...config.MODERATOR_SCOPE_PARTS, ...config.GRANULAR_SCOPE_PARTS]) assert.ok(registered.includes(part), part);
	assert.ok(!createAuthConfig({ requestSets: false }).SCOPE_PARTS.includes(full.include), 'requestSets: false lists parts');
});

test('an expanded full set grants everything the part-by-part sign-in did', () => {
	for (const scope of [signedIn, config.GRANULAR_SCOPE_PARTS.join(' ')]) {
		for (const check of [config.hasJamGrant, config.hasSyncGrant, config.hasUploadGrant, config.hasDownloadGrant, config.hasPolicyGrant,
			config.hasCommentGrant, config.hasPreferencesGrant, config.hasReportGrant]) assert.ok(check(scope), check.name);
		for (const check of [config.hasPrivatePublishGrant, config.hasPrivateDeleteGrant, config.hasPrivateEditGrant, config.hasCloseGrant, config.hasPlaylistGrant]) assert.ok(check(scope, did), check.name);
	}
	assert.ok(config.hasModeratorGrant(expanded(moderate.parts)));
});

test('a repo grant counts however the host spells it', () => {
	assert.ok(config.hasPolicyGrant('repo?collection=fm.plyr.track&collection=fm.plyr.policy'));
	assert.ok(config.hasPolicyGrant('repo:fm.plyr.policy?action=create&action=update&action=delete'));
	assert.ok(!config.hasPolicyGrant('repo:fm.plyr.policy?action=create'));
});

test('upgrading a set session asks for the set again, not its parts', () => {
	const scope = upgradeScope(registered, signedIn, TEAL_SCOPE_PARTS, did, config.ACTIVE_SETS);
	assert.deepEqual(scope.split(' ').sort(), ['atproto', full.include, 'blob:*/*', config.REPORT_SCOPE, ...TEAL_SCOPE_PARTS].sort());
	const queue = upgradeScope(registered, signedIn, config.MODERATOR_SCOPE_PARTS, did, config.ACTIVE_SETS);
	assert.ok(queue.split(' ').includes(moderate.include) && queue.split(' ').includes(full.include));
});

test('a session granted the set before it grew still asks for the set, and so picks up what it gained', () => {
	assert.ok(full.added.length > 0);
	const older = `atproto ${expanded(full.parts.filter(part => !full.added.includes(part)))} blob:*/* ${config.REPORT_SCOPE}`;
	const scope = upgradeScope(registered, older, TEAL_SCOPE_PARTS, did, config.ACTIVE_SETS);
	assert.deepEqual(scope.split(' ').sort(), ['atproto', full.include, 'blob:*/*', config.REPORT_SCOPE, ...TEAL_SCOPE_PARTS].sort());
	assert.ok(!config.hasPrivateEditGrant(older, did));
	assert.ok(config.hasPrivateEditGrant(signedIn, did));
});

test('a session from before the sets moves onto them at its next upgrade', () => {
	const scope = upgradeScope(registered, config.GRANULAR_SCOPE_PARTS.join(' '), TEAL_SCOPE_PARTS, did, config.ACTIVE_SETS);
	assert.ok(scope.split(' ').includes(full.include));
	assert.ok(!scope.includes('space:'), scope);
});

test('a session missing part of a set keeps its parts rather than asking for more than it held', () => {
	const partial = config.GRANULAR_SCOPE_PARTS.filter(part => part !== config.CLOSE_SCOPE).join(' ');
	const scope = upgradeScope(registered, partial, [], did, config.ACTIVE_SETS);
	assert.ok(!scope.includes('include:'));
	assert.ok(scope.split(' ').includes(config.PLAYLIST_SCOPE));
});
