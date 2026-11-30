/**
 * "remember me for faster sign-ins": a per-device choice to sign in with the
 * confidential web client (docs: remembered-sign-in). Off by default. It applies
 * at the next sign-in; a session keeps the client it was made with, because its
 * tokens are bound to that client id (and, when confidential, to its key).
 */
export type WebClient = 'public' | 'confidential';

const settingKey = 'plyr-next:remember-sign-in';
const sessionClientsKey = 'plyr-next:oauth-clients';
const pendingKey = 'plyr-next:oauth-client-pending';

function read(key: string): string | null {
	try { return localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string | null) {
	try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch {}
}

/** a loopback dev build is a public loopback client and can't be confidential */
export function rememberedSignInAvailable() {
	return typeof location !== 'undefined' && location.hostname !== '127.0.0.1' && location.hostname !== 'localhost';
}

export const rememberedSignIn = $state({ on: typeof localStorage !== 'undefined' && read(settingKey) === 'on' });

export function setRememberedSignIn(on: boolean) {
	rememberedSignIn.on = on;
	write(settingKey, on ? 'on' : 'off');
}

/** the client the next sign-in starts with */
export function preferredClient(): WebClient {
	return rememberedSignInAvailable() && read(settingKey) === 'on' ? 'confidential' : 'public';
}

function sessionClients(): Record<string, WebClient> {
	try {
		const value: unknown = JSON.parse(read(sessionClientsKey) ?? '{}');
		if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([, kind]) => kind === 'confidential')) as Record<string, WebClient>;
	} catch {}
	return {};
}

/** the client a stored session for `did` was made with; sessions from before this existed are public */
export function clientForSession(did: string | null | undefined): WebClient {
	return did && sessionClients()[did] === 'confidential' ? 'confidential' : 'public';
}

/**
 * if this write fails (storage full or blocked) a confidential session reads
 * as public later; its first refresh is then refused and the account signs in
 * again. Nothing leaks, so the failure stays quiet.
 */
export function recordSessionClient(did: string, kind: WebClient) {
	const clients = sessionClients();
	if (kind === 'confidential') clients[did] = kind; else delete clients[did];
	write(sessionClientsKey, JSON.stringify(clients));
}

/**
 * set before a redirect to the account host, read once when the callback comes
 * back. Per tab (sessionStorage), since a redirect returns to the tab that
 * started it and two tabs may be signing in with different clients at once.
 */
export function markPendingClient(kind: WebClient) {
	try { sessionStorage.setItem(pendingKey, kind); } catch {}
}
export function takePendingClient(): WebClient {
	try {
		const kind = sessionStorage.getItem(pendingKey) === 'confidential' ? 'confidential' : 'public';
		sessionStorage.removeItem(pendingKey);
		return kind;
	} catch {
		return 'public';
	}
}
