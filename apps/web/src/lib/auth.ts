import { PlainError } from '@plyr/next-core/plain-error';
import { Client } from '@atcute/client';
import type { BrowserOAuthClient, OAuthSession } from '@atproto/oauth-client-browser';
import { createAuthState, resolveHandle, type Did } from '@plyr/next-core/auth-state';
import { hasTealGrant, hasTealPlayGrant, TEAL_SCOPE_PARTS } from '@plyr/next-core/teal-scrobble';
import { CONFIDENTIAL_METADATA_FILE, oauthMetadata, registeredScopeParts } from '@plyr/next-core/oauth-metadata';
import { apiSigner, assertingFetch } from '@plyr/next-core/client-assertion';
import { upgradeScope } from '@plyr/next-core/scope-upgrade';
import { createKeptGrants } from '@plyr/next-core/kept-grants';
import { createSignInGrants, tealParts } from '@plyr/next-core/sign-in-grants';
import { IDENTITY_SCOPE } from '@plyr/next-core/labeler-identity';
import { scrobblingChoice, setPrefs } from './prefs.svelte';
import { returnPath } from '@plyr/next-core/return-path';
import { authConfig } from './auth-config';
import { completeQueueLogin, prepareQueueLogin } from './storage/queue-login';
import { forgetShelf, savedShelf } from './listening/saved-shelf';
import { apiOrigin } from './api';
import { lookupFetch, lookupStalled } from '@plyr/next-core/host-lookup';
import { clientForSession, markPendingClient, preferredClient, recordSessionClient, takePendingClient, type WebClient } from './remembered-sign-in.svelte';

const { SITE_URL } = authConfig;
const REGISTERED_SCOPE = registeredScopeParts(authConfig);
const tealUpgradeKey = 'plyr-next:teal-upgrade';
let grantedScope = '';
export function canScrobble() { return hasTealGrant(grantedScope); }
export function canLogPlays() { return hasTealPlayGrant(grantedScope); }
export function canChangeIdentity() { return grantedScope.split(' ').includes(IDENTITY_SCOPE); }
export const auth = createAuthState(authConfig, handler => new Client({ handler }));
// a sign-in asks again for the grants this account had added in this browser (icon packs, the review queue)
const keptGrants = createKeptGrants({
	read: key => { try { return localStorage.getItem(key); } catch { return null; } },
	write: (key, value) => localStorage.setItem(key, value)
}, REGISTERED_SCOPE, [...authConfig.MODERATOR_SCOPE_PARTS, ...(authConfig.MODERATION_GROUP ? [authConfig.MODERATION_GROUP.scope] : [])], authConfig.ACTIVE_SETS, authConfig.AUDIENCE_ALIASES);
const signInScope = createSignInGrants({ kept: keptGrants, config: authConfig, tealChoice: scrobblingChoice, resolveHandle });
/** a new permission for the signed-in account; it asks for teal.fm too if that switch is on and this session missed it */
const scopeAdding = (parts: readonly string[], did: Did) =>
	upgradeScope(REGISTERED_SCOPE, grantedScope, [...parts, ...tealParts(scrobblingChoice(did).saved ?? false)], did, authConfig.ACTIVE_SETS, authConfig.AUDIENCE_ALIASES);

const addAccountKey = 'plyr-next:add-account';
const grantUpgradeKey = 'plyr-next:grant-upgrade';
const accountDirectoryKey = 'plyr-next:recent-accounts';
type AccountIdentity = { did: Did; handle: string | null };

// kept for the whole browser, so every tab lists the same accounts; read once from the old per-tab copy
function knownAccounts(): AccountIdentity[] {
	try {
		const accounts: unknown = JSON.parse(localStorage.getItem(accountDirectoryKey) ?? sessionStorage.getItem(accountDirectoryKey) ?? '[]');
		if (Array.isArray(accounts)) return accounts.filter(item => typeof item?.did === 'string'
			&& /^did:[a-z]+:[a-zA-Z0-9._:%-]+$/.test(item.did) && (typeof item.handle === 'string' || item.handle === null));
	} catch {}
	return [];
}

function saveKnownAccounts(accounts: AccountIdentity[]) {
	try { localStorage.setItem(accountDirectoryKey, JSON.stringify(accounts.slice(0, 8))); } catch {}
}

auth.subscribe(() => {
	const { did, handle, ready } = auth.getAuth();
	// signed out, or switched to another account: the saved shelf must not draw for anyone else
	if (ready && (!did || savedShelf()?.did !== did)) forgetShelf();
	if (!did) return;
	keptGrants.rememberHandle(did, handle);
	const known = knownAccounts();
	saveKnownAccounts([{ did, handle: handle || known.find(item => item.did === did)?.handle || null }, ...known.filter(item => item.did !== did)]);
});

export type OtherAccount = AccountIdentity & { signedIn: boolean };

/** dids this browser still holds a session for: the SDK's own store, read without refreshing anything */
async function storedSessions(): Promise<Set<string>> {
	// opening a database that doesn't exist yet would create it empty, under the SDK's own name and version
	if (!await mayHaveSession()) return new Set();
	try {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open('@atproto-oauth-client');
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		try {
			if (!db.objectStoreNames.contains('session')) return new Set();
			const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
				const request = db.transaction('session').objectStore('session').getAllKeys();
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			return new Set(keys.filter(key => typeof key === 'string'));
		} finally { db.close(); }
	} catch { return new Set(); }
}

/**
 * The other accounts this browser has used. An account whose session this browser no longer holds
 * stays listed as signed out, so it can be signed back into or removed, never offered as a switch that can't work.
 */
export async function otherAccounts(): Promise<OtherAccount[]> {
	const others = knownAccounts().filter(item => item.did !== auth.getAuth().did);
	if (!others.length) return [];
	const held = await storedSessions();
	return others.map(item => ({ ...item, signedIn: held.has(item.did) }));
}

/** Why a switch didn't happen: the session is gone (sign in again), or the account host couldn't be reached (try again). */
export class SwitchError extends Error {
	constructor(readonly reason: 'signed-out' | 'unreachable', options?: ErrorOptions) {
		super(reason === 'signed-out' ? 'signed out' : 'unreachable', options);
	}
}

let switchingAccount: Promise<void> | undefined;
export function switchAccount(did: Did): Promise<void> {
	if (switchingAccount) return switchingAccount;
	const previous = auth.getAuth().rpc;
	switchingAccount = (async () => {
		const client = await oauthClient(clientForSession(did)).catch(cause => { throw new SwitchError('unreachable', { cause }); });
		let session: OAuthSession;
		try { session = await client.restore(did); }
		catch (cause) {
			console.warn('account switch failed', cause);
			// the SDK drops a session it can't refresh (even over a dropped connection), so ask the store what is left
			const gone = !(await storedSessions()).has(did);
			throw new SwitchError(gone ? 'signed-out' : 'unreachable', { cause });
		}
		await activate(session, () => auth.getAuth().rpc === previous);
	})().finally(() => { switchingAccount = undefined; });
	return switchingAccount;
}

/** Signs back into an account whose session ended. Cancelling at the account host comes back to the current account. */
export function signBackIn(account: AccountIdentity, intent: string) {
	return login(account.handle ?? account.did, false, intent, 'reconnect');
}

/** Takes an account off this browser's list and ends whatever session this browser still holds for it. */
export async function forgetAccount(did: Did) {
	saveKnownAccounts(knownAccounts().filter(item => item.did !== did));
	if (did === auth.getAuth().did) return;
	const current = localStorage.getItem(currentSubKey);
	// the SDK's revoke forgets which account restores on reload as it starts; that is still the current one
	const client = await oauthClient(clientForSession(did)).catch(() => undefined);
	const revoked = client?.revoke(did).catch(() => undefined);
	if (current) localStorage.setItem(currentSubKey, current);
	await revoked;
}
const currentSubKey = '@@atproto/oauth-client-browser(sub)';

/** Whose sign-in this browser is about to restore, known before the session itself is. */
export function returningAccount(): AccountIdentity | null {
	try {
		const did = localStorage.getItem(currentSubKey) as Did | null;
		return did && { did, handle: knownAccounts().find(item => item.did === did)?.handle ?? null };
	} catch { return null; }
}

/**
 * Two client ids share one SDK store: the public client (the default) and the
 * opt-in confidential one (remembered-sign-in.svelte.ts). A session must be
 * refreshed and revoked by the client that made it, so every call below picks
 * the client by the session it acts on, and a new sign-in by the setting.
 */
const clients: Partial<Record<WebClient, Promise<BrowserOAuthClient>>> = {};
function oauthClient(kind: WebClient) {
	const loopback = location.hostname === '127.0.0.1';
	// the desktop app opens this same site and signs in as its own client
	const desktop = 'plyrDesktop' in window;
	if (loopback || desktop) kind = 'public';
	const existing = clients[kind];
	if (existing) return existing;
	const options = {
		handleResolver: 'https://public.api.bsky.app',
		fetch: lookupFetch(),
		onSessionDeleted: (did: string) => { if (auth.getAuth().did === did) auth.clearAuth(); }
	};
	const client = (desktop ? import('./desktop-app') : import('@atproto/oauth-client-browser')).then(({ BrowserOAuthClient }) => {
		if (loopback) {
			const redirect = `${location.origin}/oauth/callback`;
			return BrowserOAuthClient.load({ ...options, allowHttp: true,
				clientId: `http://localhost?redirect_uri=${encodeURIComponent(redirect)}&scope=${encodeURIComponent(REGISTERED_SCOPE.join(' '))}` });
		}
		if (kind === 'public') return BrowserOAuthClient.load({ ...options, clientId: `${SITE_URL}/oauth-client-metadata.json` });
		// Authorization servers read the published metadata, which says private_key_jwt.
		// The SDK can't hold that key, so it is told "none" with the confidential client id,
		// and assertingFetch adds the assertion the api signs to every request it makes to them.
		const clientId = `${SITE_URL}/${CONFIDENTIAL_METADATA_FILE}`;
		return new BrowserOAuthClient({
			...options,
			clientMetadata: {
				...oauthMetadata(authConfig, 'web'),
				client_id: clientId,
				redirect_uris: [`${SITE_URL}/oauth/callback`],
				grant_types: ['authorization_code', 'refresh_token'],
				response_types: ['code'],
				token_endpoint_auth_method: 'none'
			},
			fetch: assertingFetch(clientId, apiSigner(`${apiOrigin}/oauth/client-assertion`), options.fetch)
		});
	});
	clients[kind] = client;
	void client.catch(() => { delete clients[kind]; });
	return client;
}

/**
 * every sign-in goes through here, so the callback knows which client to
 * finish with. A grant upgrade for a signed-in account (`upgrading`) keeps the
 * client its session already has: switching clients there would replace the
 * stored session under every other open tab, whose next refresh would then
 * send the new refresh token as the old client, fail, and delete it.
 */
async function signInRedirect(input: string, options: Parameters<BrowserOAuthClient['signInRedirect']>[1], upgrading?: Did) {
	const kind = upgrading ? clientForSession(upgrading) : preferredClient();
	markPendingClient(kind);
	try { await (await oauthClient(kind)).signInRedirect(input, options); }
	catch (failure) { throw lookupStalled(failure) ?? failure; }
}

async function activate(session: OAuthSession, current = () => true) {
	const token = await session.getTokenInfo();
	if (!current()) return;
	grantedScope = token.scope;
	keptGrants.remember(session.did, null, token.scope);
	auth.setAuth(session.did, { handle: session.fetchHandler.bind(session) }, token.scope);
}

let callbackIntent: string | undefined;
export function takeLoginIntent() {
	const path = callbackIntent;
	callbackIntent = undefined;
	return path;
}

let initialization: Promise<void> | undefined;
export function restoreAuth(): Promise<void> {
	return initialization ??= initialize();
}

async function mayHaveSession() {
	try {
		// Both Next web builds use this SDK database. A browser unable to list it still runs the SDK restore.
		return (await indexedDB.databases()).some(database => database.name === '@atproto-oauth-client');
	} catch { return true; }
}

async function initialize() {
	if (location.pathname.replace(/\/$/, '') === '/oauth/callback') {
		const params = new URLSearchParams(location.hash.slice(1) || location.search.slice(1));
		history.replaceState(history.state, '', location.pathname);
		let tealUpgrade: string | null = null;
		let previousAccount: string | null = null;
		let grantUpgrade: { did: string; returnTo: string } | null = null;
		try {
			tealUpgrade = sessionStorage.getItem(tealUpgradeKey);
			previousAccount = sessionStorage.getItem(addAccountKey);
			const upgrade: unknown = JSON.parse(sessionStorage.getItem(grantUpgradeKey) ?? 'null');
			if (upgrade && typeof upgrade === 'object' && 'did' in upgrade && typeof upgrade.did === 'string' && 'returnTo' in upgrade && typeof upgrade.returnTo === 'string') grantUpgrade = { did: upgrade.did, returnTo: upgrade.returnTo };
			sessionStorage.removeItem(tealUpgradeKey);
			sessionStorage.removeItem(addAccountKey);
			sessionStorage.removeItem(grantUpgradeKey);
		} catch {}
		const pendingClient = takePendingClient();
		try {
			const { session, state } = await (await oauthClient(pendingClient)).initCallback(params);
			recordSessionClient(session.did, pendingClient);
			callbackIntent = returnPath(state);
			const approvingTeal = tealUpgrade && state === 'teal:' + tealUpgrade;
			if (approvingTeal && session.did !== tealUpgrade) throw new Error('Teal permission belongs to another account');
			completeQueueLogin(true);
			await activate(session);
			if (approvingTeal) {
				const approved = canScrobble();
				if (approved) setPrefs({ tealScrobbling: true });
				callbackIntent = approved ? '/settings' : '/settings?teal=permission';
			}
		} catch (failure) {
			completeQueueLogin(false);
			// the page the sign-in started from, which the account host sends back with a refusal too
			callbackIntent = typeof failure === 'object' && failure && 'state' in failure ? returnPath(failure.state) : undefined;
			// a declined upgrade keeps the session it started from
			const restoreDid = tealUpgrade ?? grantUpgrade?.did ?? previousAccount;
			if (restoreDid) {
				try {
					await activate(await (await oauthClient(clientForSession(restoreDid))).restore(restoreDid));
					callbackIntent = tealUpgrade ? '/settings?teal=permission' : grantUpgrade ? returnPath(grantUpgrade.returnTo) ?? '/' : callbackIntent ?? '/settings';
					return;
				} catch {}
			}
			const reason = params.get('error');
			auth.clearAuth(reason === 'access_denied' ? 'sign-in was cancelled.'
				: reason === 'invalid_scope' ? 'your account host did not accept these permissions.'
				: 'could not finish sign-in. try again.', reason === 'invalid_scope');
		}
		return;
	}
	if (!await mayHaveSession()) { auth.clearAuth(); return; }
	try {
		const restored = await (await oauthClient(clientForSession(localStorage.getItem(currentSubKey)))).initRestore();
		if (restored) {
			await activate(restored.session);
			return;
		}
	} catch {}
	auth.clearAuth();
}

export async function login(identifier: string, deviceOnly: boolean, intent?: string, addAccount: boolean | 'reconnect' = false) {
	await prepareQueueLogin();
	const scope = await signInScope(identifier, deviceOnly ? authConfig.BASE_SCOPE_PARTS : authConfig.SCOPE_PARTS);
	const previous = addAccount ? auth.getAuth().did : null;
	if (previous) sessionStorage.setItem(addAccountKey, previous);
	try {
		await signInRedirect(identifier, { scope, state: returnPath(intent), ...(addAccount === true ? { prompt: 'login' as const } : {}) });
	} catch (error) {
		if (previous) sessionStorage.removeItem(addAccountKey);
		throw error;
	}
}

/** Makes a new account at `host` and signs in as it; an account already signed in here stays in the switcher. */
export async function createAccount(host: string, intent?: string) {
	await prepareQueueLogin();
	const scope = auth.scopeFor(false);
	const previous = auth.getAuth().did;
	if (previous) sessionStorage.setItem(addAccountKey, previous);
	try {
		await signInRedirect(host, { scope, state: returnPath(intent), prompt: 'create' });
	} catch (error) {
		if (previous) sessionStorage.removeItem(addAccountKey);
		throw error;
	}
}

const identityReturnKey = 'plyr-next:identity-return';

/** Signs in as `handle` asking only to change its identity, then comes back to `returnTo`; the session it leaves stays signed in. */
export async function signInForIdentity(handle: string, returnTo: string) {
	const previous = auth.getAuth().did;
	// a sign-in that doesn't finish comes back to `returnTo` on the account it left
	if (previous) {
		sessionStorage.setItem(grantUpgradeKey, JSON.stringify({ did: previous, returnTo }));
		sessionStorage.setItem(identityReturnKey, previous);
	}
	try {
		await signInRedirect(handle, { scope: `atproto ${IDENTITY_SCOPE}`, state: returnPath(returnTo), prompt: 'login' });
	} catch (error) {
		if (previous) { sessionStorage.removeItem(grantUpgradeKey); sessionStorage.removeItem(identityReturnKey); }
		throw error;
	}
}

/**
 * Once the identity change is made, the session that made it (identity permission only, nothing
 * plyr.fm can use) is ended, and the tab goes back to the account that started it.
 */
export async function finishIdentityChange(did: Did) {
	let previous: string | null = null;
	try { previous = sessionStorage.getItem(identityReturnKey); } catch {}
	if (auth.getAuth().did !== did || !previous || previous === did || !(await storedSessions()).has(previous)) return;
	try { sessionStorage.removeItem(identityReturnKey); } catch {}
	// a session that can do more than this (a full sign-in to that account) is theirs to keep
	const identityOnly = grantedScope.split(' ').every(part => part === 'atproto' || part === IDENTITY_SCOPE);
	try { await switchAccount(previous as Did); } catch { return; }
	if (identityOnly) await forgetAccount(did);
}

export async function authorizeScrobbling() {
	const { did } = auth.getAuth();
	if (!did) throw new PlainError('sign in to connect teal.fm');
	if (canScrobble()) {
		setPrefs({ tealScrobbling: true });
		return;
	}
	sessionStorage.setItem(tealUpgradeKey, did);
	try {
		const scope = scopeAdding(TEAL_SCOPE_PARTS, did);
		await signInRedirect(did, { scope, state: 'teal:' + did }, did);
	} catch (error) {
		sessionStorage.removeItem(tealUpgradeKey);
		throw error;
	}
}

/**
 * What to tell someone whose grant upgrade didn't start. null when there is nothing to say:
 * they went to their account host and came back without answering.
 */
export function grantFailure(error: unknown): string | null {
	if (error instanceof Error && error.message === 'User navigated back') return null;
	if (error instanceof PlainError) return error.message;
	const code = typeof error === 'object' && error && 'error' in error && typeof error.error === 'string' ? error.error : null;
	if (code === 'invalid_scope') return "your account host didn't accept this permission. try again, or sign out and back in.";
	if (code) return `your account host said no (${code}). try again.`;
	if (error instanceof TypeError) return "couldn't reach your account host. check your connection and try again.";
	return "couldn't start that with your account host. try again.";
}

/** Adds grants to the signed-in session (reporting, the review queue) and comes back to `returnTo`. */
export async function addGrants(parts: readonly string[], returnTo: string) {
	const { did } = auth.getAuth();
	if (!did) throw new PlainError('sign in first');
	const scope = scopeAdding(parts, did);
	try { sessionStorage.setItem(grantUpgradeKey, JSON.stringify({ did, returnTo })); } catch {}
	try {
		await signInRedirect(did, { scope, state: returnPath(returnTo) }, did);
	} catch (error) {
		try { sessionStorage.removeItem(grantUpgradeKey); } catch {}
		throw error;
	}
}

export async function logout() {
	const { did } = auth.getAuth();
	grantedScope = '';
	auth.clearAuth();
	if (did) saveKnownAccounts(knownAccounts().filter(item => item.did !== did));
	await switchingAccount?.catch(() => undefined);
	if (did) await oauthClient(clientForSession(did)).then(client => client.revoke(did)).catch(() => undefined);
}

/**
 * Signs out of the account in use and carries on as the next account still signed in here.
 * Resolves to whether one was, so the caller can say who you are now.
 */
export async function signOutHere(): Promise<boolean> {
	const { did } = auth.getAuth();
	if (!did) return false;
	for (const other of (await otherAccounts()).filter(item => item.signedIn)) {
		try { await switchAccount(other.did); }
		catch { continue; }
		// another tab can change who is signed in while the switch runs
		const now = auth.getAuth().did;
		if (now === did) continue;
		await forgetAccount(did);
		return !!now;
	}
	await logout();
	return false;
}

/** Signs out of every account this browser knows, ending each one's session. */
export async function signOutEverywhere() {
	const everyone = new Set([...knownAccounts().map(item => item.did), ...await storedSessions()]);
	await logout();
	saveKnownAccounts([]);
	await Promise.all([...everyone].map(did => oauthClient(clientForSession(did as Did)).then(client => client.revoke(did as Did)).catch(() => undefined)));
}
