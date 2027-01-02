import type { AuthConfig } from './auth-config.ts';
import { hasIconPackGrant } from './icon-packs.ts';
import { reportError as report } from './report-error.ts';
import { didDocument } from './identity.ts';

export type Did = `did:${string}:${string}`;
export type Agent = { handle(path: string, init?: RequestInit): Promise<Response> };
export type Auth<Rpc> = {
	did: Did | null;
	ready: boolean;
	handle: string | null;
	agent: Agent | null;
	rpc: Rpc | null;
	jamSpace: boolean;
	/** may write who's in a jam and who added what to the jam's space */
	jamRecords: boolean;
	/** may delete the space of a jam it hosted */
	jamEnding: boolean;
	accountSync: boolean;
	privatePublishing: boolean;
	privateDeleting: boolean;
	/** may change an only-you track's cover and title */
	privateEditing: boolean;
	uploadStorage: boolean;
	supporterDownloads: boolean;
	policyEditing: boolean;
	commenting: boolean;
	/** may make and keep only-you playlists */
	playlistSpaces: boolean;
	/** may save hidden tags to the account's own preferences record */
	feedPreferences: boolean;
	/** may save doodl drawings and icon packs to the account */
	iconPacks: boolean;
	closing: boolean;
	reporting: boolean;
	moderating: boolean;
	/** may read its own notifications and mark them read */
	notifications: boolean;
	groupProof?: boolean;
	error: string | null;
	scopeRejected: boolean;
};

export function createAuthState<Rpc>(config: AuthConfig, createRpc: (agent: Agent) => Rpc) {
	const { BASE_SCOPE_PARTS, SCOPE_PARTS, hasJamGrant, hasJamWriteGrant, hasJamEndGrant, hasSyncGrant, hasPrivatePublishGrant, hasPrivateDeleteGrant, hasPrivateEditGrant, hasUploadGrant, hasDownloadGrant, hasPolicyGrant, hasCommentGrant, hasPreferencesGrant, hasCloseGrant, hasReportGrant, hasModeratorGrant, hasPlaylistGrant } = config;
	const initial: Auth<Rpc> = {
		did: null, ready: false, handle: null, agent: null, rpc: null,
		jamSpace: false, jamRecords: false, jamEnding: false, accountSync: false, privatePublishing: false, privateDeleting: false, privateEditing: false, uploadStorage: false, supporterDownloads: false, policyEditing: false, commenting: false, playlistSpaces: false, feedPreferences: false, iconPacks: false, closing: false, reporting: false, moderating: false, notifications: false, error: null, scopeRejected: false
	};

	let state = initial;
	const listeners = new Set<() => void>();
	const subscribe = (listener: () => void) => {
		listeners.add(listener);
		return () => listeners.delete(listener);
	};

	function clearAuth(error: string | null = null, scopeRejected = false) {
		update({ ...initial, ready: true, error, scopeRejected });
	}

	function getAuth(): Auth<Rpc> {
		return state;
	}

	function setAuth(did: Did, granted: Agent, scope: string) {
		const agent = readsAnswerInTime(signsUnderHeldNames(granted, scope, config.AUDIENCE_ALIASES));
		update({ ...initial, ready: true, did, agent, rpc: createRpc(agent), jamSpace: hasJamGrant(scope), jamRecords: hasJamWriteGrant(scope), jamEnding: hasJamEndGrant(scope, did), accountSync: hasSyncGrant(scope), privatePublishing: hasPrivatePublishGrant(scope, did), privateDeleting: hasPrivateDeleteGrant(scope, did), privateEditing: hasPrivateEditGrant(scope, did), uploadStorage: hasUploadGrant(scope), supporterDownloads: hasDownloadGrant(scope), policyEditing: hasPolicyGrant(scope), commenting: hasCommentGrant(scope), playlistSpaces: hasPlaylistGrant(scope, did), feedPreferences: hasPreferencesGrant(scope), iconPacks: hasIconPackGrant(scope), closing: hasCloseGrant(scope, did), reporting: hasReportGrant(scope), moderating: hasModeratorGrant(scope), notifications: config.hasNotificationGrant(scope), groupProof: config.hasGroupProofGrant(scope) });
		void didDocument(did).then(doc => {
			if (state.agent !== agent) return;
			update({ ...state, handle: doc.alsoKnownAs?.find(value => value.startsWith('at://'))?.slice(5) ?? null });
		}).catch(() => undefined);
	}

	function update(next: Auth<Rpc>) {
		state = next;
		// every subscriber hears every change: one that throws must not leave the rest on the old
		// account (a half-applied switch), nor fail the sign-in or switch that made the change
		for (const listener of listeners) {
			try { listener(); }
			catch (error) { report(error); }
		}
	}

	// every host has spaces, so sign-in always asks for them
	function scopeFor(deviceOnly: boolean): string {
		return (deviceOnly ? BASE_SCOPE_PARTS : SCOPE_PARTS).join(' ');
	}
	return { subscribe, initial, clearAuth, getAuth, setAuth, scopeFor };
}

/** the `aud` values a scope's rpc grants (and permission sets) name */
function grantedAudiences(scope: string): Set<string> {
	return new Set(scope.split(' ').flatMap(part => {
		const at = part.indexOf('?');
		return at < 0 ? [] : new URLSearchParams(part.slice(at + 1)).getAll('aud');
	}));
}

/**
 * Requests safe to send twice: reads, and a record update pinned to the revision it replaces (`swapRecord`),
 * which the host refuses the second time instead of applying it again.
 */
function resendable(target: string, init?: RequestInit) {
	const method = (init?.method ?? 'GET').toUpperCase();
	if (method === 'GET') return !init?.body;
	return method === 'POST' && target.startsWith('/xrpc/com.atproto.repo.putRecord') && typeof init?.body === 'string' && /"swapRecord"\s*:\s*"/.test(init.body);
}

/** How long a read from the account's host may go unanswered before it's asked again. */
export const READ_WAIT_MS = 15_000;
const READ_TRIES = 3;

/**
 * A host can leave a request hanging with no answer for minutes. A read, or a pinned update (see resendable), that goes
 * unanswered for READ_WAIT_MS (headers on the web, the whole reply on iOS) is dropped and asked again, up to three times, then fails like a dropped
 * connection, so every caller's own retry sees it. Other writes are left alone: sending one twice isn't safe.
 */
export function readsAnswerInTime(agent: Agent, waitMs = READ_WAIT_MS): Agent {
	return {
		async handle(target, init) {
			if (!resendable(target, init)) return agent.handle(target, init);
			for (let attempt = 1; ; attempt++) {
				const outer = init?.signal, controller = new AbortController();
				let late = false;
				const timer = setTimeout(() => { late = true; controller.abort(); }, waitMs);
				// the caller's abort still reaches the body after headers arrive, so its listener stays on success
				const forward = () => controller.abort(outer?.reason);
				outer?.addEventListener('abort', forward, { once: true });
				if (outer?.aborted) controller.abort(outer.reason);
				try {
					return await agent.handle(target, { ...init, signal: controller.signal });
				} catch (failure) {
					outer?.removeEventListener('abort', forward);
					if (!late || outer?.aborted) throw failure;
					if (attempt >= READ_TRIES) throw new TypeError('network request timed out');
				} finally {
					clearTimeout(timer);
				}
			}
		}
	};
}

/**
 * A session granted before plyr's services were renamed holds their old names, and its host signs
 * service tokens only for those. This agent asks for a token under whichever of a service's two
 * names the session holds, so every caller can name the service the current way.
 */
export function signsUnderHeldNames(agent: Agent, scope: string, aliases: ReadonlyMap<string, string>): Agent {
	const held = grantedAudiences(scope);
	const path = '/xrpc/com.atproto.server.getServiceAuth?';
	return {
		handle(target, init) {
			if (!target.startsWith(path)) return agent.handle(target, init);
			const params = new URLSearchParams(target.slice(path.length)), aud = params.get('aud'), other = aud && aliases.get(aud);
			if (!aud || !other || held.has(aud) || !held.has(other)) return agent.handle(target, init);
			params.set('aud', other);
			return agent.handle(path + params, init);
		}
	};
}

export async function resolveHandle(handle: string, signal?: AbortSignal): Promise<unknown> {
	const url = 'https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle';
	const response = await fetch(`${url}?handle=${encodeURIComponent(handle)}`, { signal });
	return response.ok ? (await response.json()).did : null;
}
