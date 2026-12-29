import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createAuthConfig } from '../src/auth-config.ts';
import { createKeptGrants } from '../src/kept-grants.ts';
import { registeredScopeParts } from '../src/oauth-metadata.ts';
import { createSignInGrants, type TealChoice } from '../src/sign-in-grants.ts';
import { hasTealGrant, TEAL_SCOPE_PARTS } from '../src/teal-scrobble.ts';

const config = createAuthConfig();
const registered = registeredScopeParts(config);
const did = 'did:plc:xbtmt2zjwlrfegqvch7fboei';
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** `account` is the setting the account keeps; 'down' is a server that can't say, 'silent' one that never answers */
function device({ account = null, here = {}, resolves = true }: { account?: boolean | null | 'down' | 'silent'; here?: TealChoice; resolves?: boolean } = {}) {
	const values = new Map<string, string>();
	const asked: string[] = [];
	const kept = createKeptGrants({ read: key => values.get(key) ?? null, write: (key, value) => { values.set(key, value); } }, registered, config.MODERATOR_SCOPE_PARTS);
	globalThis.fetch = async (input, init) => {
		asked.push(`${String(input)} ${String(init?.body)}`);
		if (account === 'silent') return new Promise(() => {});
		return account === 'down' ? new Response('{}', { status: 500 }) : Response.json({ teal: account });
	};
	const scopeFor = createSignInGrants({
		kept, config, waitMs: 40, tealChoice: owner => owner === did ? here : {},
		resolveHandle: async handle => { if (!resolves) throw new Error('offline'); return handle === 'nate.example' ? did : null; }
	});
	return { kept, asked, scopeFor, asksForTeal: async (identifier = 'nate.example') => hasTealGrant(await scopeFor(identifier, config.SCOPE_PARTS)) };
}

test('a device that never saw the account asks for teal.fm when its switch is on', async () => {
	const { asksForTeal, asked } = device({ account: true });
	for (const identifier of ['nate.example', ' @nate.example', did]) assert.ok(await asksForTeal(identifier), identifier);
	assert.equal(asked[0], `${config.JAM_COORDINATOR_URL}/v1/sign-in-grants ${JSON.stringify({ did })}`);
});

test("one sign-in without teal.fm doesn't stop the next one asking", async () => {
	const { kept, asksForTeal } = device({ account: true });
	kept.remember(did, null, [...config.SCOPE_PARTS, ...TEAL_SCOPE_PARTS].join(' '));
	kept.remember(did, null, config.SCOPE_PARTS.join(' '));
	assert.ok(await asksForTeal());
});

test('switched off, or never on, sign-in asks for the standard permissions only', async () => {
	for (const account of [false, null]) {
		const { scopeFor } = device({ account });
		assert.equal(await scopeFor('nate.example', config.SCOPE_PARTS), config.SCOPE_PARTS.join(' '));
	}
	assert.equal(await device({ account: false, here: { saved: true } }).asksForTeal(), false, 'turned off on another device');
});

test("a change this device hasn't sent yet beats the account's older setting", async () => {
	assert.equal(await device({ account: true, here: { unsent: false, saved: false } }).asksForTeal(), false);
	assert.equal(await device({ account: false, here: { unsent: true, saved: true } }).asksForTeal(), true);
});

test("when the account's setting can't be read, this device's copy decides and sign-in goes on", async () => {
	for (const account of ['down', 'silent'] as const) {
		assert.equal(await device({ account, here: { saved: true } }).asksForTeal(), true, account);
		assert.equal(await device({ account }).asksForTeal(), false, account);
	}
});

test("a handle that can't be looked up falls back to who it was here, then to a plain sign-in", async () => {
	const known = device({ account: 'down', here: { saved: true }, resolves: false });
	known.kept.remember(did, 'nate.example', config.SCOPE_PARTS.join(' '));
	assert.equal(await known.asksForTeal(), true);
	assert.equal(await device({ account: true, resolves: false }).scopeFor('nate.example', config.SCOPE_PARTS), config.SCOPE_PARTS.join(' '));
});

test('a device-only sign-in asks for teal.fm but not the sync grants it left out', async () => {
	const scope = await device({ account: null, here: { saved: true } }).scopeFor('nate.example', config.BASE_SCOPE_PARTS);
	assert.ok(hasTealGrant(scope));
	assert.ok(!scope.split(' ').includes(config.SYNC_SCOPE));
});
