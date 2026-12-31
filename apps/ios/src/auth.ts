import { PlainError } from '@plyr/next-core/plain-error';
import { lookupFetch, lookupStalled } from '@plyr/next-core/host-lookup';
import { ExpoOAuthClient, TokenInvalidError, TokenRefreshError, TokenRevokedError, type OAuthClient, type OAuthSession } from '@atproto/oauth-client-expo';
import { hasTealGrant, hasTealPlayGrant, TEAL_SCOPE_PARTS } from '@plyr/next-core/teal-scrobble';
import { hasIconPackGrant, ICON_PACK_SCOPE_PARTS } from '@plyr/next-core/icon-packs';
import { upgradeScope } from '@plyr/next-core/scope-upgrade';
import { createKeptGrants } from '@plyr/next-core/kept-grants';
import { createSignInGrants, tealParts } from '@plyr/next-core/sign-in-grants';
import { resolveHandle } from '@plyr/next-core/auth-state';
import { ACTIVE_SETS, ALIAS_SCOPE_PARTS, AUDIENCE_ALIASES, BASE_SCOPE_PARTS, GRANULAR_MODERATOR_PARTS, GRANULAR_SCOPE_PARTS, JAM_COORDINATOR_URL, NATIVE_REDIRECT_URI, MODERATION_GROUP, MODERATOR_SCOPE_PARTS, PERMISSION_SETS, NSID, REPORT_SCOPE, SCOPE_PARTS, SITE_URL, hasReportGrant } from './auth-config';
import { registeredScopeParts } from '@plyr/next-core/oauth-metadata';
import { restoreWithin, type RestoreOutcome } from './auth-restore';
import { clearAuth, getAuth, scopeFor, setAuth, subscribeAuth } from './auth-state';
import { sheetsAside } from './behaviors/sheets-aside';
import { prepareQueueLogin } from './queue-login';
import { ACTIVE_KEY, readLocal, removeLocal, storedSessionDids, writeLocal } from './storage';
import { accountPreferencesHere } from './saved-preferences';
import { createKnownAccounts, type OtherAccount } from './account/known-accounts';

export type { OtherAccount } from './account/known-accounts';

export { useAuth } from './auth-state';
const RESTORE_DEADLINE_MS = 8000;

// the same list the served native client metadata registers
const REGISTERED_SCOPE = registeredScopeParts({ SCOPE_PARTS, MODERATION_GROUP, MODERATOR_SCOPE_PARTS, GRANULAR_SCOPE_PARTS, GRANULAR_MODERATOR_PARTS, PERMISSION_SETS, ALIAS_SCOPE_PARTS });
let grantedScope = '';
// a sign-in asks again for the grants this account had added here (icon packs, the review queue)
const keptGrants = createKeptGrants({ read: readLocal, write: writeLocal }, REGISTERED_SCOPE, MODERATOR_SCOPE_PARTS, ACTIVE_SETS, AUDIENCE_ALIASES);
const signInScope = createSignInGrants({
	kept: keptGrants, config: { JAM_COORDINATOR_URL }, resolveHandle,
	tealChoice: did => {
		const { preferences, pending } = accountPreferencesHere(did);
		return { unsent: pending.tealScrobbling, saved: preferences.tealScrobbling };
	}
});
/** a new permission for the signed-in account; it asks for teal.fm too if that switch is on and this session missed it */
const scopeAdding = (parts: readonly string[], did: string) =>
	upgradeScope(REGISTERED_SCOPE, grantedScope, [...parts, ...tealParts(accountPreferencesHere(did).preferences.tealScrobbling)], did, ACTIVE_SETS, AUDIENCE_ALIASES);
// plyr.fm's own client; the reversed host is the app's URL scheme (fm.plyr)
const CLIENT_ID = `${SITE_URL}/oauth-native-client-metadata.json`;
// builds before the plyr.fm move signed in as next.plyr.fm (scheme fm.plyr.next). Those
// sessions only refresh under the client that made them, so they keep it until they end;
// every new sign-in, grant or account uses plyr.fm. next.plyr.fm keeps serving its metadata.
const LEGACY_SITE_URL = 'https://next.plyr.fm';
const LEGACY_CLIENT_ID = `${LEGACY_SITE_URL}/oauth-native-client-metadata.json`;
const accounts = createKnownAccounts({ read: readLocal, write: writeLocal, remove: removeLocal }, LEGACY_CLIENT_ID);
accounts.adoptSignedIn(readLocal(ACTIVE_KEY));
let client: ExpoOAuthClient | undefined;
let legacyClient: ExpoOAuthClient | undefined;
function nativeClient(clientId: string, siteUrl: string, redirectUri: string) {
	const made = new ExpoOAuthClient({
		handleResolver: 'https://bsky.social',
		fetch: lookupFetch(),
		clientMetadata: {
			client_id: clientId,
			client_name: 'plyr.fm',
			client_uri: siteUrl,
			redirect_uris: [redirectUri],
			scope: REGISTERED_SCOPE.join(' '),
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code'],
			token_endpoint_auth_method: 'none',
			application_type: 'native',
			dpop_bound_access_tokens: true
		}
	});
	// signing in opens the account host's page as soon as this answers; open sheets have to be gone by then
	const authorize = made.authorize.bind(made);
	made.authorize = async (...args: Parameters<OAuthClient['authorize']>) => {
		const url = await authorize(...args).catch((failure: unknown) => { throw lookupStalled(failure) ?? failure; });
		putSheetsBack = await sheetsAside.hide();
		return url;
	};
	return made;
}
function oauthClient() {
	return client ??= nativeClient(CLIENT_ID, SITE_URL, NATIVE_REDIRECT_URI);
}
/** the client an account's stored session was made under: one signed in before these keys existed came from next.plyr.fm */
function sessionClient(did: string) {
	const made = accounts.clientFor(did);
	if (made === CLIENT_ID) return oauthClient();
	return legacyClient ??= nativeClient(LEGACY_CLIENT_ID, LEGACY_SITE_URL, 'fm.plyr.next:/oauth/callback');
}
let putSheetsBack: (() => void) | undefined;
/** The sheets a sign-in put aside come back if it's cancelled or fails; if it worked, only where `back` says there is more to do in them. */
async function asideSheets<T>(work: () => Promise<T>, back = false): Promise<T> {
	let worked = false;
	try {
		const result = await work();
		worked = true;
		return result;
	} finally {
		if (!worked || back) putSheetsBack?.();
		putSheetsBack = undefined;
	}
}
async function signIn(input: string, options: Parameters<ExpoOAuthClient['signIn']>[1]) {
	const session = await oauthClient().signIn(input, options);
	accounts.madeBy(session.did, CLIENT_ID);
	return session;
}

function activate(session: OAuthSession, scope: string) {
	grantedScope = scope;
	keptGrants.remember(session.did, null, scope);
	accounts.pinSignedIn(session.did);
	setAuth(session.did, { handle: session.fetchHandler.bind(session) }, scope);
}

// The library also treats network TypeErrors as fatal; a dropped connection is not a revoked session.
const sessionGone = (reason: unknown) => reason instanceof TokenRefreshError || reason instanceof TokenRevokedError
	|| reason instanceof TokenInvalidError;

let restoring: Promise<void> | undefined;
export function restoreAuth(): Promise<void> {
	return restoring ??= restoreActive().finally(() => { restoring = undefined; });
}

async function restoreActive() {
	const did = readLocal(ACTIVE_KEY);
	if (!did) return clearAuth();
	// Restoring may refresh the token; getTokenInfo then reads the fresh set.
	const attempt = sessionClient(did).restore(did).then(async (session: OAuthSession): Promise<Restored> => ({ session, scope: (await session.getTokenInfo()).scope }));
	const result = await restoreWithin<Restored>(attempt, RESTORE_DEADLINE_MS, sessionGone);
	if (result.kind !== 'slow') return settleRestore(result);
	clearAuth('your account server is slow to answer. playing signed out until it does.');
	void result.late.then(outcome => {
		// Only apply a late result if nobody signed in or out in the meantime.
		if (readLocal(ACTIVE_KEY) === did && !getAuth().did) settleRestore(outcome);
	});
}

type Restored = { session: OAuthSession; scope: string };
function settleRestore(outcome: RestoreOutcome<Restored>) {
	if (outcome.kind === 'restored') {
		const { session, scope } = outcome.value;
		return activate(session, scope);
	}
	if (outcome.kind === 'expired') {
		removeLocal(ACTIVE_KEY);
		return clearAuth('your session expired. sign in again.');
	}
	// Keep the account on this device; the next launch tries again.
	clearAuth("couldn't reach your account server. playing signed out.");
}

export function takeLoginIntent(): undefined { return undefined; }

export function login(identifier: string, deviceOnly = false, intent?: string, prompt?: 'login') {
	return asideSheets(() => signInTo(identifier, deviceOnly, prompt));
}
async function signInTo(identifier: string, deviceOnly: boolean, prompt?: 'login') {
	const handle = identifier.trim().replace(/^@/, '');
	await prepareQueueLogin();
	const session = await signIn(handle, {
		scope: await signInScope(handle, deviceOnly ? BASE_SCOPE_PARTS : SCOPE_PARTS),
		redirect_uri: NATIVE_REDIRECT_URI, prompt
	});
	activate(session, (await session.getTokenInfo()).scope);
	if (!handle.startsWith('did:')) keptGrants.rememberHandle(session.did, handle);
	writeLocal(ACTIVE_KEY, session.did);
}

export async function createAccount(provider: string, _intent?: string) {
	await prepareQueueLogin();
	const session = await signIn(provider, {
		scope: scopeFor(false), prompt: 'create', redirect_uri: NATIVE_REDIRECT_URI
	});
	activate(session, (await session.getTokenInfo()).scope);
	writeLocal(ACTIVE_KEY, session.did);
}

export function canScrobble() {
	return !!getAuth().did && hasTealGrant(grantedScope);
}

export function canLogPlays() {
	return !!getAuth().did && hasTealPlayGrant(grantedScope);
}

export async function authorizeScrobbling() {
	const { did, agent } = getAuth();
	if (!did) throw new PlainError('sign in to connect teal.fm');
	if (canScrobble()) return;
	const scope = scopeAdding(TEAL_SCOPE_PARTS, did);
	await prepareQueueLogin();
	if (getAuth().agent !== agent) throw new PlainError('account changed');
	const session = await signIn(did, { scope, redirect_uri: NATIVE_REDIRECT_URI });
	const token = await session.getTokenInfo();
	if (session.did !== did || getAuth().agent !== agent) throw new PlainError('account changed');
	activate(session, token.scope);
	if (!hasTealGrant(token.scope)) throw new PlainError('teal.fm permission was not granted');
}

/** asks the account host to let plyr.fm save hidden tags and blocks to the account's own preferences record */
export function authorizeFeedPreferences() {
	const part = `repo:${NSID.preferences}`;
	return authorizeGrant([part], scope => scope.split(' ').includes(part), 'sign in to save hidden tags');
}

/** asks the account host to let plyr.fm send reports for this account */
export function authorizeReports() {
	return authorizeGrant([REPORT_SCOPE], hasReportGrant, 'sign in to send reports', true);
}

/** asks the account host to let plyr.fm save drawings and icon packs to the account */
export function authorizeIconPacks() {
	return authorizeGrant(ICON_PACK_SCOPE_PARTS, hasIconPackGrant, 'sign in to share an icon pack');
}

function authorizeGrant(parts: readonly string[], granted: (scope: string) => boolean, signedOut: string, back = false) {
	return asideSheets(() => askGrant(parts, granted, signedOut), back);
}
async function askGrant(parts: readonly string[], granted: (scope: string) => boolean, signedOut: string) {
	const { did, agent } = getAuth();
	if (!did) throw new Error(signedOut);
	if (granted(grantedScope)) return;
	const scope = scopeAdding(parts, did);
	await prepareQueueLogin();
	if (getAuth().agent !== agent) throw new PlainError('account changed');
	const session = await signIn(did, { scope, redirect_uri: NATIVE_REDIRECT_URI });
	const token = await session.getTokenInfo();
	if (session.did !== did || getAuth().agent !== agent) throw new PlainError('account changed');
	activate(session, token.scope);
	if (!granted(token.scope)) throw new PlainError('permission was not granted');
}

export async function logout() {
	await switching?.catch(() => undefined);
	const { did } = getAuth();
	clearAuth();
	removeLocal(ACTIVE_KEY);
	if (did) await endSession(did);
}

async function endSession(did: string) {
	const client = sessionClient(did);
	accounts.forget(did);
	await client.revoke(did);
}

subscribeAuth(() => {
	const { did, handle } = getAuth();
	if (did) accounts.remember(did, handle);
});

/**
 * The other accounts this phone has signed in. One whose session the phone no longer holds stays listed
 * as signed out, so it can be signed back into or removed, never offered as a switch that can't work.
 */
export function otherAccounts(): OtherAccount[] {
	return accounts.others(getAuth().did, storedSessionDids());
}

/** Why a switch didn't happen: the session is gone (sign in again), or the account host couldn't be reached (try again). */
export class SwitchError extends Error {
	constructor(readonly reason: 'signed-out' | 'unreachable', options?: ErrorOptions) {
		super(reason === 'signed-out' ? 'signed out' : 'unreachable', options);
	}
}

let switching: Promise<void> | undefined;
export function switchAccount(did: string): Promise<void> {
	const previous = getAuth().agent;
	return switching ??= (async () => {
		let restored: Restored;
		try {
			const session = await sessionClient(did).restore(did);
			restored = { session, scope: (await session.getTokenInfo()).scope };
		} catch (cause) {
			// the library drops a session it can't refresh, even over a dropped connection, so ask the store what is left
			throw new SwitchError(sessionGone(cause) || !storedSessionDids().has(did) ? 'signed-out' : 'unreachable', { cause });
		}
		// a sign-in or sign-out while this ran wins
		if (getAuth().agent !== previous) return;
		activate(restored.session, restored.scope);
		writeLocal(ACTIVE_KEY, did);
	})().finally(() => { switching = undefined; });
}

/** the account host's page was closed without signing in: nothing to say */
export const signInCancelled = (error: unknown) => error instanceof Error && String(error).includes('Authentication cancelled');

/** Adds another account; cancelling at the account host leaves the current one signed in. */
export function addAccount(identifier: string) {
	return login(identifier, false, undefined, 'login');
}

/** Takes an account off this phone and ends its session. */
export async function forgetAccount(did: string) {
	if (did === getAuth().did) return logout();
	await endSession(did).catch(() => undefined);
}

/** Signs out of the current account and carries on as another one still signed in here. Returns whether one was. */
export async function signOutHere(): Promise<boolean> {
	const { did } = getAuth();
	if (!did) return false;
	for (const other of otherAccounts().filter(item => item.signedIn)) {
		try { await switchAccount(other.did); } catch { continue; }
		await forgetAccount(did);
		return true;
	}
	await logout();
	return false;
}

export async function signOutEverywhere() {
	const everyone = new Set([...accounts.list().map(item => item.did), ...storedSessionDids()]);
	everyone.delete(getAuth().did ?? '');
	await logout().catch(() => undefined);
	await Promise.all([...everyone].map(did => endSession(did).catch(() => undefined)));
	accounts.clear();
}
