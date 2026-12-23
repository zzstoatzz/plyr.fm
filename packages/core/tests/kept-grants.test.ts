import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAuthConfig } from '../src/auth-config.ts';
import { createKeptGrants } from '../src/kept-grants.ts';
import { ICON_PACK_SCOPE_PARTS } from '../src/icon-packs.ts';
import { IDENTITY_SCOPE } from '../src/labeler-identity.ts';
import { registeredScopeParts } from '../src/oauth-metadata.ts';
import { hasTealGrant, TEAL_SCOPE_PARTS } from '../src/teal-scrobble.ts';

const config = createAuthConfig();
const registered = registeredScopeParts(config);
const did = 'did:plc:xbtmt2zjwlrfegqvch7fboei';

function memory() {
	const values = new Map<string, string>();
	return { read: (key: string) => values.get(key) ?? null, write: (key: string, value: string) => { values.set(key, value); } };
}

const parts = (scope: string) => scope.split(' ');

test('a sign-in to an account that had connected teal.fm asks for teal.fm again', () => {
	const kept = createKeptGrants(memory(), registered, config.MODERATOR_SCOPE_PARTS);
	// before: the plain sign-in scope, which is what dropped the grant and brought back "reconnect teal.fm"
	assert.equal(hasTealGrant(kept.scopeFor(did, config.SCOPE_PARTS)), false);
	kept.remember(did, 'nate.example', [...config.SCOPE_PARTS, ...TEAL_SCOPE_PARTS].join(' '));
	for (const identifier of [did, 'nate.example', '@Nate.Example ']) {
		const scope = kept.scopeFor(identifier, config.SCOPE_PARTS);
		assert.ok(hasTealGrant(scope), identifier);
		for (const part of config.SCOPE_PARTS) assert.ok(parts(scope).includes(part), part);
		assert.ok(parts(scope).every(part => registered.includes(part)));
	}
});

test("the host's own wording of the teal grant still counts as holding it", () => {
	const kept = createKeptGrants(memory(), registered, config.MODERATOR_SCOPE_PARTS);
	const reworded = TEAL_SCOPE_PARTS.map(part => part.replace('action=create&action=update', 'action=update&action=create'));
	kept.remember(did, null, [...config.SCOPE_PARTS, ...reworded].join(' '));
	assert.ok(hasTealGrant(kept.scopeFor(did, config.SCOPE_PARTS)));
});

test('other accounts and accounts that never connected teal.fm get the plain scope', () => {
	const kept = createKeptGrants(memory(), registered, config.MODERATOR_SCOPE_PARTS);
	kept.remember(did, 'nate.example', [...config.SCOPE_PARTS, ...TEAL_SCOPE_PARTS].join(' '));
	kept.remember('did:plc:other', 'other.example', config.SCOPE_PARTS.join(' '));
	assert.equal(kept.scopeFor('other.example', config.SCOPE_PARTS), config.SCOPE_PARTS.join(' '));
	assert.equal(kept.scopeFor('stranger.example', config.SCOPE_PARTS), config.SCOPE_PARTS.join(' '));
});

test('a device-only sign-in keeps teal.fm but not the sync grants it left out', () => {
	const kept = createKeptGrants(memory(), registered, config.MODERATOR_SCOPE_PARTS);
	kept.remember(did, null, [...config.SCOPE_PARTS, ...TEAL_SCOPE_PARTS].join(' '));
	const scope = kept.scopeFor(did, config.BASE_SCOPE_PARTS);
	assert.ok(hasTealGrant(scope));
	assert.ok(!parts(scope).includes(config.SYNC_SCOPE));
});

test('the review queue grant is kept the same way', () => {
	const kept = createKeptGrants(memory(), registered, config.MODERATOR_SCOPE_PARTS, config.ACTIVE_SETS);
	// a host hands the sets back as the parts they expand to
	kept.remember(did, null, [...config.GRANULAR_SCOPE_PARTS, ...config.GRANULAR_MODERATOR_PARTS].join(' '));
	const scope = parts(kept.scopeFor(did, config.SCOPE_PARTS));
	for (const part of [...config.SCOPE_PARTS, ...config.MODERATOR_SCOPE_PARTS]) assert.ok(scope.includes(part), part);
});

test('turning teal.fm off stops a later sign-in asking for it', () => {
	const kept = createKeptGrants(memory(), registered, config.MODERATOR_SCOPE_PARTS);
	kept.remember(did, null, [...config.SCOPE_PARTS, ...TEAL_SCOPE_PARTS].join(' '));
	kept.forget(did, TEAL_SCOPE_PARTS);
	assert.equal(hasTealGrant(kept.scopeFor(did, config.SCOPE_PARTS)), false);
});

test('an identity-only session leaves what the account had alone', () => {
	const kept = createKeptGrants(memory(), registered, config.MODERATOR_SCOPE_PARTS);
	kept.remember(did, null, [...config.SCOPE_PARTS, ...TEAL_SCOPE_PARTS].join(' '));
	kept.remember(did, null, `atproto ${IDENTITY_SCOPE}`);
	assert.ok(hasTealGrant(kept.scopeFor(did, config.SCOPE_PARTS)));
	// the identity grant itself is never carried into a sign-in
	assert.ok(!parts(kept.scopeFor(did, config.SCOPE_PARTS)).includes(IDENTITY_SCOPE));
});

test('a session that no longer holds teal.fm (declined at the host) stops asking', () => {
	const kept = createKeptGrants(memory(), registered, config.MODERATOR_SCOPE_PARTS);
	kept.remember(did, null, [...config.SCOPE_PARTS, ...TEAL_SCOPE_PARTS].join(' '));
	kept.remember(did, null, config.SCOPE_PARTS.join(' '));
	assert.equal(hasTealGrant(kept.scopeFor(did, config.SCOPE_PARTS)), false);
});

test('a broken store reads as nothing kept', () => {
	const store = memory();
	store.write('plyr-next:kept-grants', '{not json');
	const kept = createKeptGrants(store, registered, config.MODERATOR_SCOPE_PARTS);
	assert.equal(kept.scopeFor(did, config.SCOPE_PARTS), config.SCOPE_PARTS.join(' '));
});

test('an account that published an icon pack keeps that grant across sign-ins', () => {
	const kept = createKeptGrants(memory(), registered, config.MODERATOR_SCOPE_PARTS);
	for (const part of ICON_PACK_SCOPE_PARTS) {
		assert.ok(registered.includes(part), part);
		assert.ok(!parts(kept.scopeFor(did, config.SCOPE_PARTS)).includes(part), part);
	}
	kept.remember(did, null, [...config.SCOPE_PARTS, ...ICON_PACK_SCOPE_PARTS].join(' '));
	for (const part of ICON_PACK_SCOPE_PARTS) assert.ok(parts(kept.scopeFor(did, config.SCOPE_PARTS)).includes(part), part);
});
