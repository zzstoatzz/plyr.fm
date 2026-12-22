import { postCoordinator } from './coordinator-post.ts';
import type { Agent, Did } from './auth-state.ts';
import type { createAuthConfig } from './auth-config.ts';

/**
 * The terms and privacy policy version people agree to: the date of the last change they must accept. A typo fix
 * leaves it alone. services/api/src/internal/account/terms.zig carries the same value (a test holds them together),
 * and the legal pages show it as their date. Bump it with the copy below when the terms change in a way that matters.
 */
export const TERMS_VERSION = '2026-12-17';
export const TERMS_DATE = 'December 17, 2026';

export type TermsAsk = 'first' | 'updated';

/** What the prompt says. `first`: an account that never accepted any version; `updated`: one that accepted an older one. */
export const termsCopy: Record<TermsAsk, { title: string; lead: string; points: { label: string; text: string }[]; accept: string }> = {
	first: {
		title: 'before you start',
		lead: "plyr.fm's terms and privacy policy, in short:",
		points: [
			{ label: 'your rights to it', text: 'upload only audio you have the rights to' },
			{ label: 'tag AI-made audio', text: 'if an AI model made what listeners hear, tag the track ai' },
			{ label: 'how audio is used', text: 'public audio is analyzed for recommendations and copyright checks' }
		],
		accept: 'accept and continue'
	},
	updated: {
		title: "plyr.fm's terms changed",
		lead: "on december 17. what's new:",
		points: [
			{ label: 'tag AI-made audio', text: 'if an AI model made what listeners hear, tag the track ai' },
			{ label: 'no impersonation or spam', text: "don't impersonate real artists or people, or flood plyr.fm with near-identical tracks" },
			{ label: 'a record of what you accepted', text: 'plyr.fm keeps a record of which terms you accepted and when' }
		],
		accept: 'accept'
	}
};

export type TermsSource = 'web' | 'ios';
export type TermsStatus = { current: string; accepted: string | null };
type Config = Pick<ReturnType<typeof createAuthConfig>, 'JAM_COORDINATOR_URL' | 'JAM_JOIN_METHOD' | 'JAM_SERVICE_AUDIENCE'>;

export class StaleTermsError extends Error {}

/** Reads and records an account's acceptance with the coordinator, authorized by a service token from the account's PDS. */
export function termsTransport(agent: Agent, config: Config, source: TermsSource, signal?: AbortSignal) {
	async function call(accept?: string): Promise<TermsStatus> {
		const auth = new URLSearchParams({ aud: config.JAM_SERVICE_AUDIENCE, lxm: config.JAM_JOIN_METHOD });
		const identity = await agent.handle(`/xrpc/com.atproto.server.getServiceAuth?${auth}`, { signal });
		const service: unknown = identity.ok ? await identity.json() : null;
		if (!service || typeof service !== 'object' || !('token' in service) || typeof service.token !== 'string') throw new Error('could not authorize terms');
		const response = await postCoordinator(`${config.JAM_COORDINATOR_URL}/v1/terms`, {
			signal, headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ serviceToken: service.token, source, ...(accept ? { accept } : {}) })
		});
		if (response.status === 409) throw new StaleTermsError('terms changed');
		const body: unknown = response.ok ? await response.json() : null;
		if (!body || typeof body !== 'object' || !('current' in body) || typeof body.current !== 'string') throw new Error(`terms answered ${response.status}`);
		const accepted = 'accepted' in body && typeof body.accepted === 'string' ? body.accepted : null;
		return { current: body.current, accepted };
	}
	return { status: () => call(), accept: (version: string) => call(version) };
}

/** Which prompt an account needs, if any. Only a server on this client's version is answered: older or newer terms text isn't ours to show. */
export function termsAsk(status: TermsStatus): TermsAsk | null {
	if (status.current !== TERMS_VERSION || status.accepted === TERMS_VERSION) return null;
	return status.accepted ? 'updated' : 'first';
}

export interface TermsSnapshot { did: Did | null; ask: TermsAsk | null; busy: boolean; error: string | null }
type Account = { did: Did | null; agent: Agent | null; ready: boolean; accountSync: boolean };
type Transport = ReturnType<typeof termsTransport>;

/**
 * Whether the signed-in account has accepted the current terms, and the accept that records it. One per app.
 * The prompt shows only once the server says the account hasn't: a failed check asks nothing, and uploads into
 * plyr.fm storage are refused server-side until the account accepts.
 */
export function createTermsStore({ getAuth, subscribeAuth, transport }: {
	getAuth: () => Account;
	subscribeAuth: (listener: () => void) => unknown;
	transport: (agent: Agent, signal: AbortSignal) => Transport;
}) {
	let snapshot: TermsSnapshot = { did: null, ask: null, busy: false, error: null };
	let agent: Agent | null = null;
	let controller: AbortController | null = null;
	const listeners = new Set<() => void>();
	const set = (next: Partial<TermsSnapshot>) => { snapshot = { ...snapshot, ...next }; for (const listener of listeners) listener(); };

	async function check() {
		const auth = getAuth();
		if (!auth.ready) return;
		if (auth.did !== snapshot.did || auth.agent !== agent) {
			controller?.abort();
			controller = null;
			agent = auth.agent;
			set({ did: auth.did, ask: null, busy: false, error: null });
		}
		if (!auth.did || !auth.agent || !auth.accountSync || snapshot.busy) return;
		const did = auth.did;
		controller?.abort();
		const current = controller = new AbortController();
		try {
			const ask = termsAsk(await transport(auth.agent, current.signal).status());
			if (controller === current && snapshot.did === did) set({ ask });
		} catch { /* unknown: ask nothing, try again on the next check */ }
	}

	async function accept() {
		const auth = getAuth();
		if (!auth.did || !auth.agent || snapshot.busy) return;
		const did = auth.did;
		set({ busy: true, error: null });
		try {
			const status = await transport(auth.agent, new AbortController().signal).accept(TERMS_VERSION);
			if (snapshot.did === did) set({ busy: false, ask: termsAsk(status) });
		} catch (failure) {
			if (snapshot.did !== did) return;
			set({ busy: false, error: failure instanceof StaleTermsError ? 'the terms changed again. reload to read the new version.' : "couldn't save that. try again." });
		}
	}

	subscribeAuth(() => { void check(); });
	return {
		get snapshot() { return snapshot; },
		subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
		check,
		accept
	};
}
