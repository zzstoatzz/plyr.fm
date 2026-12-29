import type { AuthConfig } from './auth-config.ts';
import { postCoordinator } from './coordinator-post.ts';
import type { createKeptGrants } from './kept-grants.ts';
import { TEAL_SCOPE_PARTS } from './teal-scrobble.ts';

/** the teal.fm switch as this device has it: a change not sent to the account yet, and the last known setting */
export type TealChoice = { unsent?: boolean; saved?: boolean };

interface Options {
	kept: Pick<ReturnType<typeof createKeptGrants>, 'scopeFor' | 'didFor'>;
	config: Pick<AuthConfig, 'JAM_COORDINATOR_URL'>;
	tealChoice: (did: string) => TealChoice;
	resolveHandle: (handle: string, signal: AbortSignal) => Promise<unknown>;
	waitMs?: number;
}

/** the permissions the teal.fm switch needs, when it's on */
export const tealParts = (on: boolean): readonly string[] => on ? TEAL_SCOPE_PARTS : [];

/**
 * What a sign-in asks the account host for. The teal.fm switch belongs to the account, so while it
 * is on, every sign-in to that account asks for teal.fm, on a new device too. Remembering what this
 * device's last session held (as before) forgot it after a reinstall or one sign-in without it.
 *
 * The account's setting is read before anyone is signed in; if it can't be, this device's copy
 * decides, and sign-in goes ahead either way.
 */
export function createSignInGrants({ kept, config, tealChoice, resolveHandle, waitMs = 5000 }: Options) {
	async function accountChoice(did: string, signal: AbortSignal): Promise<boolean | undefined> {
		const response = await postCoordinator(`${config.JAM_COORDINATOR_URL}/v1/sign-in-grants`, {
			signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ did })
		});
		const body: unknown = response.ok ? await response.json() : null;
		return body && typeof body === 'object' && 'teal' in body && typeof body.teal === 'boolean' ? body.teal : undefined;
	}

	return async function scopeFor(identifier: string, base: readonly string[]): Promise<string> {
		const account = identifier.trim().replace(/^@/, '');
		const controller = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<undefined>(resolve => { timer = setTimeout(() => { resolve(undefined); controller.abort(); }, waitMs); });
		const inTime = <T>(work: Promise<T>) => Promise.race([work.catch(() => undefined), late]);
		try {
			const found = account.startsWith('did:') ? account : await inTime(resolveHandle(account, controller.signal));
			const did = typeof found === 'string' ? found : kept.didFor(account);
			if (!did) return kept.scopeFor(account, base);
			const here = tealChoice(did);
			const on = here.unsent ?? await inTime(accountChoice(did, controller.signal)) ?? here.saved ?? false;
			return kept.scopeFor(did, [...base, ...tealParts(on)]);
		} finally {
			clearTimeout(timer);
		}
	};
}
