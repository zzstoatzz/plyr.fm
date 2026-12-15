export type KnownAccount = { did: string; handle: string | null };
export type OtherAccount = KnownAccount & { signedIn: boolean };
export type Local = { read(key: string): string | null; write(key: string, value: string): void; remove(key: string): void };

const ACCOUNTS_KEY = 'plyr-next:accounts';
// which client made each account's session; before several accounts, one device-wide key said it for the one session
const CLIENT_KEY = 'plyr-next:client-id';

/** every account signed in on this phone, most recent first, and which OAuth client made each one's session */
export function createKnownAccounts(local: Local, legacyClientId: string) {
	const clientKey = (did: string) => `${CLIENT_KEY}:${did}`;
	function list(): KnownAccount[] {
		try {
			const value: unknown = JSON.parse(local.read(ACCOUNTS_KEY) ?? '[]');
			if (!Array.isArray(value)) return [];
			return value.flatMap(item => item && typeof item.did === 'string'
				? [{ did: item.did as string, handle: typeof item.handle === 'string' ? item.handle : null }] : []);
		} catch { return []; }
	}
	const save = (accounts: KnownAccount[]) => local.write(ACCOUNTS_KEY, JSON.stringify(accounts));
	return {
		list,
		clear: () => save([]),
		remember(did: string, handle: string | null) {
			const known = list();
			const kept = handle ?? known.find(item => item.did === did)?.handle ?? null;
			if (known[0]?.did === did && known[0].handle === kept) return;
			save([{ did, handle: kept }, ...known.filter(item => item.did !== did)]);
		},
		forget(did: string) {
			save(list().filter(item => item.did !== did));
			local.remove(clientKey(did));
		},
		/** the rest of the list; one whose session the phone no longer holds is signed out, never offered as a switch */
		others(current: string | null, held: Set<string>): OtherAccount[] {
			return list().filter(item => item.did !== current).map(item => ({ ...item, signedIn: held.has(item.did) }));
		},
		/** the one session from before these keys existed keeps the client the device-wide key named */
		adoptSignedIn(did: string | null) {
			if (did && !local.read(clientKey(did))) local.write(clientKey(did), local.read(CLIENT_KEY) ?? legacyClientId);
		},
		clientFor: (did: string) => local.read(clientKey(did)) ?? legacyClientId,
		madeBy: (did: string, clientId: string) => local.write(clientKey(did), clientId),
		/** builds that still read the device-wide key restore the signed-in account with its own client */
		pinSignedIn: (did: string) => local.write(CLIENT_KEY, local.read(clientKey(did)) ?? legacyClientId),
	};
}
