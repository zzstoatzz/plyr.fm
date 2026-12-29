import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAuthConfig } from '../src/auth-config.ts';
import { createKeptGrants } from '../src/kept-grants.ts';
import { hasIconPackGrant, ICON_PACK_SCOPE_PARTS } from '../src/icon-packs.ts';
import { IDENTITY_SCOPE } from '../src/labeler-identity.ts';
import { registeredScopeParts } from '../src/oauth-metadata.ts';
import { TEAL_SCOPE_PARTS } from '../src/teal-scrobble.ts';

const config = createAuthConfig();
const registered = registeredScopeParts(config);
const did = 'did:plc:xbtmt2zjwlrfegqvch7fboei';

function memory() {
	const values = new Map<string, string>();
	return { read: (key: string) => values.get(key) ?? null, write: (key: string, value: string) => { values.set(key, value); } };
}

const parts = (scope: string) => scope.split(' ');

test('a sign-in to an account that had shared an icon pack asks for that again', () => {
	const kept = createKeptGrants(memory(), registered, config.MODERATOR_SCOPE_PARTS);
	// before: the plain sign-in scope, which is what dropped the grant and brought back a second permission prompt
	assert.equal(hasIconPackGrant(kept.scopeFor(did, config.SCOPE_PARTS)), false);
	kept.remember(did, 'nate.example', [...config.SCOPE_PARTS, ...ICON_PACK_SCOPE_PARTS].join(' '));
	for (const identifier of [did, 'nate.example', '@Nate.Example ']) {
		const scope = kept.scopeFor(identifier, config.SCOPE_PARTS);
		assert.ok(hasIconPackGrant(scope), identifier);
		for (const part of config.SCOPE_PARTS) assert.ok(parts(scope).includes(part), part);
		assert.ok(parts(scope).every(part => registered.includes(part)));
	}
});

test("the host's own wording of a grant still counts as holding it", () => {
	const kept = createKeptGrants(memory(), registered, config.MODERATOR_SCOPE_PARTS);
	const reworded = ICON_PACK_SCOPE_PARTS.map(part => part.replace('action=create&action=update', 'action=update&action=create'));
	kept.remember(did, null, [...config.SCOPE_PARTS, ...reworded].join(' '));
	assert.ok(hasIconPackGrant(kept.scopeFor(did, config.SCOPE_PARTS)));
});

test('other accounts and accounts that never shared one get the plain scope', () => {
	const kept = createKeptGrants(memory(), registered, config.MODERATOR_SCOPE_PARTS);
	kept.remember(did, 'nate.example', [...config.SCOPE_PARTS, ...ICON_PACK_SCOPE_PARTS].join(' '));
	kept.remember('did:plc:other', 'other.example', config.SCOPE_PARTS.join(' '));
	assert.equal(kept.scopeFor('other.example', config.SCOPE_PARTS), config.SCOPE_PARTS.join(' '));
	assert.equal(kept.scopeFor('stranger.example', config.SCOPE_PARTS), config.SCOPE_PARTS.join(' '));
});

test('a device-only sign-in keeps the add-on but not the sync grants it left out', () => {
	const kept = createKeptGrants(memory(), registered, config.MODERATOR_SCOPE_PARTS);
	kept.remember(did, null, [...config.SCOPE_PARTS, ...ICON_PACK_SCOPE_PARTS].join(' '));
	const scope = kept.scopeFor(did, config.BASE_SCOPE_PARTS);
	assert.ok(hasIconPackGrant(scope));
	assert.ok(!parts(scope).includes(config.SYNC_SCOPE));
});

test('the review queue grant is kept the same way', () => {
	const kept = createKeptGrants(memory(), registered, config.MODERATOR_SCOPE_PARTS, config.ACTIVE_SETS);
	// a host hands the sets back as the parts they expand to
	kept.remember(did, null, [...config.GRANULAR_SCOPE_PARTS, ...config.GRANULAR_MODERATOR_PARTS].join(' '));
	const scope = parts(kept.scopeFor(did, config.SCOPE_PARTS));
	for (const part of [...config.SCOPE_PARTS, ...config.MODERATOR_SCOPE_PARTS]) assert.ok(scope.includes(part), part);
});

test('an identity-only session leaves what the account had alone', () => {
	const kept = createKeptGrants(memory(), registered, config.MODERATOR_SCOPE_PARTS);
	kept.remember(did, null, [...config.SCOPE_PARTS, ...ICON_PACK_SCOPE_PARTS].join(' '));
	kept.remember(did, null, `atproto ${IDENTITY_SCOPE}`);
	assert.ok(hasIconPackGrant(kept.scopeFor(did, config.SCOPE_PARTS)));
	// the identity grant itself is never carried into a sign-in
	assert.ok(!parts(kept.scopeFor(did, config.SCOPE_PARTS)).includes(IDENTITY_SCOPE));
});

test('a session that no longer holds an add-on (declined at the host) stops asking', () => {
	const kept = createKeptGrants(memory(), registered, config.MODERATOR_SCOPE_PARTS);
	kept.remember(did, null, [...config.SCOPE_PARTS, ...ICON_PACK_SCOPE_PARTS].join(' '));
	kept.remember(did, null, config.SCOPE_PARTS.join(' '));
	assert.equal(hasIconPackGrant(kept.scopeFor(did, config.SCOPE_PARTS)), false);
});

test('a broken store reads as nothing kept', () => {
	const store = memory();
	store.write('plyr-next:kept-grants', '{not json');
	const kept = createKeptGrants(store, registered, config.MODERATOR_SCOPE_PARTS);
	assert.equal(kept.scopeFor(did, config.SCOPE_PARTS), config.SCOPE_PARTS.join(' '));
});

test("teal.fm isn't kept here, not even from an older build's list: its switch decides", () => {
	const store = memory();
	store.write('plyr-next:kept-grants', JSON.stringify([{ did, handle: 'nate.example', parts: [...TEAL_SCOPE_PARTS] }]));
	const kept = createKeptGrants(store, registered, config.MODERATOR_SCOPE_PARTS);
	assert.equal(kept.didFor('@Nate.example'), did);
	assert.equal(kept.scopeFor(did, config.SCOPE_PARTS), config.SCOPE_PARTS.join(' '));
	kept.remember(did, null, [...config.SCOPE_PARTS, ...TEAL_SCOPE_PARTS].join(' '));
	assert.equal(kept.scopeFor(did, config.SCOPE_PARTS), config.SCOPE_PARTS.join(' '));
});
