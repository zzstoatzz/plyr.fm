import { upgradeScope, type ScopeSet } from './scope-upgrade.ts';
import { ICON_PACK_SCOPE_PARTS } from './icon-packs.ts';
import { IDENTITY_SCOPE } from './labeler-identity.ts';

export interface KeptGrantStore {
	read(key: string): string | null;
	write(key: string, value: string): void;
}

type Entry = { did: string; handle: string | null; parts: string[] };
const KEY = 'plyr-next:kept-grants';
const LIMIT = 8;

/**
 * Grants someone adds on top of sign-in (icon packs, the review queue) last only as long as the
 * session that holds them, and a plain sign-in asks for the standard parts only.
 *
 * This remembers, per account on this device, which of those grants its last session held, and
 * every sign-in to that account asks for them again with the standard parts. teal.fm isn't one of
 * them: it has a switch the account keeps, which decides instead (sign-in-grants.ts).
 */
export function createKeptGrants(store: KeptGrantStore, registered: readonly string[], moderatorParts: readonly string[], sets: readonly ScopeSet[] = [], aliases: ReadonlyMap<string, string> = new Map()) {
	const addOns = new Set<string>([...ICON_PACK_SCOPE_PARTS, ...moderatorParts].filter(part => registered.includes(part)));

	function entries(): Entry[] {
		try {
			const parsed: unknown = JSON.parse(store.read(KEY) ?? '[]');
			if (!Array.isArray(parsed)) return [];
			return parsed.filter((item): item is Entry => !!item && typeof item.did === 'string'
				&& (typeof item.handle === 'string' || item.handle === null)
				&& Array.isArray(item.parts) && item.parts.every((part: unknown) => typeof part === 'string'));
		} catch { return []; }
	}

	function save(list: Entry[]) {
		try { store.write(KEY, JSON.stringify(list.slice(0, LIMIT))); } catch {}
	}

	function find(identifier: string): Entry | undefined {
		const wanted = identifier.trim().replace(/^@/, '').toLowerCase();
		if (!wanted) return undefined;
		return entries().find(item => item.did === wanted || item.handle?.toLowerCase() === wanted);
	}

	/** the add-on grants `scope` holds, in their registered wording */
	function held(scope: string, did: string): string[] {
		return upgradeScope(registered, scope, [], did, sets, aliases).split(' ').filter(part => addOns.has(part));
	}

	return {
		/** what a session for `did` holds now; an identity-only session says nothing about the account's grants */
		remember(did: string, handle: string | null | undefined, scope: string) {
			const parts = scope.split(' ').filter(Boolean);
			if (parts.every(part => part === 'atproto' || part === IDENTITY_SCOPE)) return;
			const previous = entries().find(item => item.did === did);
			save([{ did, handle: handle || previous?.handle || null, parts: held(scope, did) }, ...entries().filter(item => item.did !== did)]);
		},
		/** the handle arrives after the session does */
		rememberHandle(did: string, handle: string | null | undefined) {
			if (!handle) return;
			const list = entries();
			const entry = list.find(item => item.did === did);
			if (!entry || entry.handle === handle) return;
			entry.handle = handle;
			save(list);
		},
		/** the account a handle belonged to when it last signed in here */
		didFor: (identifier: string): string | undefined => find(identifier)?.did,
		/** the scope a sign-in as `identifier` (a handle or DID) asks for: `base` plus what that account had added here */
		scopeFor(identifier: string, base: readonly string[]): string {
			const entry = find(identifier);
			return upgradeScope(registered, (entry?.parts ?? []).filter(part => addOns.has(part)).join(' '), base, entry?.did, sets, aliases);
		},
	};
}
