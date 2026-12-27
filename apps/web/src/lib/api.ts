import { createApi } from '@plyr/next-core/api';
import { withoutBlocked } from '@plyr/next-core/blocked-accounts';

export const apiOrigin = (import.meta.env.PUBLIC_API_URL || 'https://api.plyr.fm').replace(/\/$/, '');
const listenerKey = 'plyr-next:anonymous-play-listener';
let listener: string | undefined;

function listenerId(): string {
	if (listener) return listener;
	try {
		const stored = localStorage.getItem(listenerKey);
		if (stored && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(stored)) {
			return listener = stored;
		}
	} catch {}
	listener = crypto.randomUUID();
	try { localStorage.setItem(listenerKey, listener); } catch {}
	return listener;
}

/** answers about one thing asked for by name; the screen showing it decides what a block means there */
const UNFILTERED = new Set(['track', 'playback', 'trackWaveform', 'artist', 'artistMetrics', 'recordPlay', 'reportPlaybackProblem', 'sendPlaybackProblem', 'awaitRecord', 'stats', 'statsOverview', 'statsPeople', 'atlas']);
let blocked: () => ReadonlySet<string> = () => new Set();
/** blocked-accounts registers its list here; importing it from this module would loop through auth */
export function filterBlocked(source: () => ReadonlySet<string>) { blocked = source; }

/** the appview client, with whatever accounts the listener blocked taken out of every list it returns, as in the iOS app */
function filtered<T extends Record<string, unknown>>(client: T): T {
	return Object.fromEntries(Object.entries(client).map(([name, call]) => [name,
		typeof call !== 'function' || UNFILTERED.has(name) ? call
			: (...args: unknown[]) => {
				const result = call(...args);
				return result instanceof Promise ? result.then(value => withoutBlocked(value, blocked())) : result;
			}])) as T;
}

export const api = filtered(createApi(apiOrigin, listenerId));

export async function accountIdentity(did: string, signal: AbortSignal): Promise<{ avatar?: string; name?: string }> {
	const artist = await api.artist(did, signal).catch(() => undefined);
	const name = artist?.display_name?.trim() || undefined;
	if (artist?.avatar_url || signal.aborted) return { avatar: artist?.avatar_url ?? undefined, name };
	const request = new URL('https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile');
	request.searchParams.set('actor', did);
	const response = await fetch(request, { signal });
	const profile: { avatar?: unknown; displayName?: unknown } | undefined = response.ok ? await response.json() : undefined;
	return {
		avatar: typeof profile?.avatar === 'string' ? profile.avatar : undefined,
		name: name ?? (typeof profile?.displayName === 'string' && profile.displayName.trim() ? profile.displayName.trim() : undefined)
	};
}
