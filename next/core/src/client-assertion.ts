import { PlainError } from './plain-error.ts';
/**
 * Confidential-client authentication for the browser OAuth client.
 *
 * The atproto browser client can only run as a public client: it has nowhere
 * to keep a client authentication key. It does accept a custom `fetch`, which
 * it uses for every request to the authorization server (PAR, code exchange,
 * refresh, revoke). This wrapper adds a `private_key_jwt` client assertion,
 * signed by the plyr.fm api, to the form body of exactly those requests. The
 * DPoP key, the tokens and all repo writes stay in this browser; the api never
 * sees any of them.
 */

export type AssertionSigner = (aud: string) => Promise<{ client_assertion_type: string; client_assertion: string }>;

const FORM = 'application/x-www-form-urlencoded';

/** Ask the plyr.fm api for one short-lived assertion for this AS. */
export function apiSigner(url: string, baseFetch: typeof fetch = fetch): AssertionSigner {
	return async aud => {
		const response = await baseFetch(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ aud }),
			credentials: 'omit',
			cache: 'no-store'
		});
		if (!response.ok) throw new PlainError(response.status === 429
			? 'too many sign-in tries. try again in a minute.'
			: 'plyr.fm couldn’t vouch for this sign-in. try again, or turn off “remember me for faster sign-ins” in settings.');
		const body = await response.json();
		if (typeof body?.client_assertion !== 'string' || typeof body?.client_assertion_type !== 'string') throw new Error('Unexpected client assertion response');
		return body;
	};
}

/**
 * A fetch that adds a client assertion to authorization-server requests made
 * as `clientId`. The audience is the request's origin: atproto authorization
 * servers are origins and serve their endpoints from them. Every attempt gets
 * a fresh assertion, so the client library's DPoP-nonce retry never replays a
 * `jti`.
 */
export function assertingFetch(clientId: string, sign: AssertionSigner, baseFetch: typeof fetch = fetch): typeof fetch {
	return async (input, init) => {
		// anything that isn't a form post goes out exactly as given; read the
		// method and headers without building a Request, which would take the body
		const source = input instanceof Request ? input : undefined;
		const method = (init?.method ?? source?.method ?? 'GET').toUpperCase();
		const type = new Headers(init?.headers ?? source?.headers).get('content-type');
		if (method !== 'POST' || !type?.startsWith(FORM)) return baseFetch(input, init);
		const request = new Request(input, init);
		const form = new URLSearchParams(await request.clone().text());
		if (form.get('client_id') !== clientId || form.has('client_assertion')) return baseFetch(request);
		const assertion = await sign(new URL(request.url).origin);
		form.set('client_assertion_type', assertion.client_assertion_type);
		form.set('client_assertion', assertion.client_assertion);
		const headers = new Headers(request.headers);
		headers.set('content-type', FORM);
		return baseFetch(new Request(request.url, {
			method: 'POST', headers, body: form.toString(), signal: request.signal, redirect: request.redirect,
			credentials: request.credentials, mode: request.mode, cache: request.cache, referrerPolicy: request.referrerPolicy
		}));
	};
}
