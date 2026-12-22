import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { TERMS_VERSION, createTermsStore, termsAsk, termsTransport, type TermsStatus } from '../src/terms.ts';
import type { Agent, Did } from '../src/auth-state.ts';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

test('the backend and the clients agree on the terms version', () => {
	const zig = readFileSync(new URL('../../../services/api/src/internal/account/terms.zig', import.meta.url), 'utf8');
	assert.match(zig, new RegExp(`pub const current_version = "${TERMS_VERSION}";`));
});

test('the legal pages show the version date', () => {
	for (const page of ['terms', 'privacy']) {
		const source = readFileSync(new URL(`../../../apps/web/src/routes/(app)/${page}/+page.svelte`, import.meta.url), 'utf8');
		assert.match(source, /updated=\{TERMS_DATE\}/, `${page} reads its date from core`);
	}
});

test('an account is asked once per version, and only on a server that speaks this version', () => {
	assert.equal(termsAsk({ current: TERMS_VERSION, accepted: null }), 'first');
	assert.equal(termsAsk({ current: TERMS_VERSION, accepted: '2026-08-04' }), 'updated');
	assert.equal(termsAsk({ current: TERMS_VERSION, accepted: TERMS_VERSION }), null);
	assert.equal(termsAsk({ current: '2099-01-01', accepted: null }), null);
});

const agent: Agent = { handle: async () => Response.json({ token: 'service.token' }) };
const config = { JAM_COORDINATOR_URL: 'https://jams.example', JAM_JOIN_METHOD: 'fm.plyr.jam.join', JAM_SERVICE_AUDIENCE: 'did:web:jams.example#jams' };

test('the transport sends the token, the source and the version accepted', async () => {
	const bodies: unknown[] = [];
	globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
		assert.equal(String(url), 'https://jams.example/v1/terms');
		bodies.push(JSON.parse(String(init?.body)));
		return Response.json({ current: TERMS_VERSION, accepted: bodies.length > 1 ? TERMS_VERSION : null });
	}) as typeof fetch;
	const terms = termsTransport(agent, config, 'ios');
	assert.deepEqual(await terms.status(), { current: TERMS_VERSION, accepted: null });
	assert.deepEqual(await terms.accept(TERMS_VERSION), { current: TERMS_VERSION, accepted: TERMS_VERSION });
	assert.deepEqual(bodies, [{ serviceToken: 'service.token', source: 'ios' }, { serviceToken: 'service.token', source: 'ios', accept: TERMS_VERSION }]);
});

function harness(answers: { status: () => Promise<TermsStatus>; accept?: () => Promise<TermsStatus> }) {
	let auth = { did: null as Did | null, agent: null as Agent | null, ready: true, accountSync: true };
	let notify = () => {};
	const store = createTermsStore({
		getAuth: () => auth,
		subscribeAuth: listener => { notify = listener; },
		transport: () => ({ status: answers.status, accept: answers.accept ?? answers.status })
	});
	return { store, signIn(did: Did) { auth = { ...auth, did, agent: { handle: async () => new Response() } }; notify(); }, signOut() { auth = { ...auth, did: null, agent: null }; notify(); } };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('a signed-in account that has not accepted is asked; accepting clears it', async () => {
	let accepted: string | null = '2026-08-04';
	const { store, signIn } = harness({ status: async () => ({ current: TERMS_VERSION, accepted }), accept: async () => ({ current: TERMS_VERSION, accepted: accepted = TERMS_VERSION }) });
	signIn('did:plc:a');
	await tick();
	assert.equal(store.snapshot.ask, 'updated');
	await store.accept();
	assert.equal(store.snapshot.ask, null);
	assert.equal(store.snapshot.error, null);
});

test('a failed check asks nothing, a failed accept keeps the prompt with a reason', async () => {
	const failing = harness({ status: async () => { throw new Error('down'); } });
	failing.signIn('did:plc:a');
	await tick();
	assert.equal(failing.store.snapshot.ask, null);

	const { store, signIn } = harness({ status: async () => ({ current: TERMS_VERSION, accepted: null }), accept: async () => { throw new Error('down'); } });
	signIn('did:plc:b');
	await tick();
	await store.accept();
	assert.equal(store.snapshot.ask, 'first');
	assert.equal(store.snapshot.error, "couldn't save that. try again.");
});

test('signing out or switching accounts drops the previous account’s prompt', async () => {
	const { store, signIn, signOut } = harness({ status: async () => ({ current: TERMS_VERSION, accepted: null }) });
	signIn('did:plc:a');
	await tick();
	assert.equal(store.snapshot.ask, 'first');
	signOut();
	await tick();
	assert.deepEqual([store.snapshot.did, store.snapshot.ask], [null, null]);
});

test('an upload refused for unaccepted terms says what to do', async () => {
	const { admitUpload } = await import('../src/publishing/upload-transport.ts');
	const fetcher = (async () => Response.json({ error: 'TermsRequired', message: 'accept' }, { status: 403 })) as typeof fetch;
	const config = { UPLOAD_AUTHORIZE_METHOD: 'fm.plyr.upload.authorize', UPLOAD_COORDINATOR_URL: 'https://jams.example', UPLOAD_SERVICE_AUDIENCE: 'did:web:jams.example#jams' };
	const fields = { uploadId: 'id', recordUri: 'at://did:plc:a/fm.plyr.track/3x', sizeBytes: 1, contentType: 'audio/mpeg', fileType: 'mp3' };
	await assert.rejects(admitUpload(config, agent, fields, undefined, fetcher), { status: 403, code: 'TermsRequired', message: "accept plyr.fm's updated terms to upload. reopen plyr.fm to read them." });
});
