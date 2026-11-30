import assert from 'node:assert/strict';
import test from 'node:test';
import { apiSigner, assertingFetch } from '../src/client-assertion.ts';

const CLIENT = 'https://next.plyr.fm/oauth-confidential-client-metadata.json';

function recorder() {
	const seen: Request[] = [];
	const baseFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		seen.push(new Request(input, init));
		return new Response('{}', { status: 200 });
	}) as typeof fetch;
	return { seen, baseFetch };
}

test('authorization-server form posts as the confidential client carry a fresh assertion per attempt', async () => {
	const { seen, baseFetch } = recorder();
	const audiences: string[] = [];
	let counter = 0;
	const wrapped = assertingFetch(CLIENT, async aud => {
		audiences.push(aud);
		return { client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: `jwt-${++counter}` };
	}, baseFetch);
	const init = () => ({
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded', DPoP: 'proof' },
		body: new URLSearchParams({ client_id: CLIENT, grant_type: 'refresh_token', refresh_token: 'r' }).toString()
	});
	await wrapped('https://bsky.social/oauth/token', init());
	await wrapped(new Request('https://bsky.social/oauth/token', init()));

	assert.deepEqual(audiences, ['https://bsky.social', 'https://bsky.social']);
	const forms = await Promise.all(seen.map(async request => new URLSearchParams(await request.text())));
	assert.deepEqual(forms.map(form => form.get('client_assertion')), ['jwt-1', 'jwt-2']);
	for (const [index, form] of forms.entries()) {
		assert.equal(form.get('client_assertion_type'), 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
		assert.equal(form.get('refresh_token'), 'r');
		assert.equal(seen[index].headers.get('dpop'), 'proof', 'the browser-held DPoP proof passes through untouched');
	}
});

test('everything else passes through without asking the signer', async () => {
	const { seen, baseFetch } = recorder();
	const wrapped = assertingFetch(CLIENT, async () => { throw new Error('signer must not be called'); }, baseFetch);
	await wrapped('https://pds.example/xrpc/com.atproto.repo.createRecord', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
	await wrapped('https://bsky.social/.well-known/oauth-authorization-server');
	await wrapped('https://bsky.social/oauth/par', {
		method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({ client_id: 'https://next.plyr.fm/oauth-client-metadata.json' }).toString()
	});
	assert.equal(seen.length, 3);
	assert.equal(new URLSearchParams(await seen[2].text()).has('client_assertion'), false);
});

test('the api signer posts only the audience and explains refusals', async () => {
	const calls: { url: string; init?: RequestInit }[] = [];
	const ok = apiSigner('https://api.next.plyr.fm/oauth/client-assertion', (async (url: string, init?: RequestInit) => {
		calls.push({ url, init });
		return new Response(JSON.stringify({ client_assertion_type: 't', client_assertion: 'a' }));
	}) as typeof fetch);
	assert.deepEqual(await ok('https://bsky.social'), { client_assertion_type: 't', client_assertion: 'a' });
	assert.equal(calls[0].init?.body, '{"aud":"https://bsky.social"}');
	assert.equal(calls[0].init?.credentials, 'omit');

	const limited = apiSigner('https://api.next.plyr.fm/oauth/client-assertion', (async () => new Response('', { status: 429 })) as typeof fetch);
	await assert.rejects(limited('https://bsky.social'), /Too many sign-in attempts/);
});

test('the confidential metadata is the public client plus private_key_jwt, nothing else', async () => {
	const { createAuthConfig } = await import('../src/auth-config.ts');
	const { oauthMetadata, confidentialOAuthMetadata } = await import('../src/oauth-metadata.ts');
	const config = createAuthConfig({ siteUrl: 'https://next.plyr.fm' });
	const publicMetadata = oauthMetadata(config, 'web');
	const confidential = confidentialOAuthMetadata(config, 'https://api.next.plyr.fm');
	assert.equal(confidential.client_id, 'https://next.plyr.fm/oauth-confidential-client-metadata.json');
	assert.equal(confidential.token_endpoint_auth_method, 'private_key_jwt');
	assert.equal(confidential.token_endpoint_auth_signing_alg, 'ES256');
	assert.equal(confidential.jwks_uri, 'https://api.next.plyr.fm/oauth/jwks.json');
	const { client_id: _a, token_endpoint_auth_method: _b, token_endpoint_auth_signing_alg: _c, jwks_uri: _d, ...rest } = confidential;
	const { client_id: _e, token_endpoint_auth_method: _f, ...publicRest } = publicMetadata;
	assert.deepEqual(rest, publicRest);
});

test('a non-form Request with a body reaches fetch unread', async () => {
	let received: Request | undefined;
	const wrapped = assertingFetch('https://next.plyr.fm/oauth-confidential-client-metadata.json', async () => { throw new Error('signer must not be called'); },
		(async (input: RequestInfo | URL) => { received = input as Request; return new Response('{}'); }) as typeof fetch);
	const upload = new Request('https://pds.example/xrpc/com.atproto.repo.uploadBlob', { method: 'POST', headers: { 'content-type': 'audio/mpeg' }, body: 'bytes' });
	await wrapped(upload);
	assert.equal(received, upload);
	assert.equal(await received!.text(), 'bytes');
});
