import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { Auth, Did } from './auth-state';
import { accountPreferences, type PersonalPreferences } from './preference-sync';
import { accountPreferencesHere, devicePreferences, saveAccountPreferences, saveDevicePreferences, type Preferences } from './saved-preferences';
import { returningDid, writeLocal } from './storage';
import { KEEP_PLAYING_CHOSEN } from '@plyr/next-core/keep-playing';
import { retries } from '@plyr/next-core/retries';
import { NSID } from './auth-config';

export type { Preferences } from './saved-preferences';
export type PreferenceStatus = 'local' | 'syncing' | 'synced' | 'error';

type Account = {
	did: string;
	controller: AbortController;
	remote: ReturnType<typeof accountPreferences> | null;
	pending: Partial<PersonalPreferences>;
	busy: boolean;
	timer?: ReturnType<typeof setTimeout>;
	retry: ReturnType<typeof retries>;
};

/** what to start with: an account whose sign-in is still coming back already wears its own settings */
function startingPreferences(): Preferences {
	const did = returningDid();
	return did ? accountPreferencesHere(did).preferences : devicePreferences();
}

export function usePreferences(auth: Auth) {
	const [preferences, setState] = useState(startingPreferences);
	const [status, setStatus] = useState<PreferenceStatus>('local');
	const current = useRef(preferences);
	const active = useRef<Account | null>(null);
	const { did, ready, agent, rpc, accountSync, feedPreferences } = auth;

	const apply = useCallback((value: Preferences) => {
		current.current = value;
		setState(value);
	}, []);

	function cache(account: Account) {
		saveAccountPreferences(account.did, current.current, account.pending);
	}

	const sync = useCallback(async function syncNow(): Promise<void> {
		const account = active.current;
		if (!account?.remote || account.busy) return;
		account.busy = true;
		setStatus('syncing');
		const patch = account.pending;
		try {
			const remote = Object.keys(patch).length ? await account.remote.write(patch) : await account.remote.read();
			if (active.current !== account) return;
			const remaining = { ...account.pending };
			for (const key of Object.keys(patch) as (keyof PersonalPreferences)[]) {
				if (remaining[key] === patch[key]) delete remaining[key];
			}
			account.pending = remaining;
			apply({ ...current.current, ...remote, ...patch, ...remaining });
			cache(account);
			account.retry.stop();
			if (Object.keys(remaining).length) {
				clearTimeout(account.timer);
				account.timer = setTimeout(() => {
					if (active.current === account) void syncNow();
				}, 300);
			} else {
				setStatus('synced');
			}
		} catch {
			if (active.current === account) {
				setStatus('error');
				account.retry.again();
			}
		} finally {
			account.busy = false;
		}
	}, [apply]);

	useEffect(() => {
		if (!ready) return;
		setStatus('local');
		if (!did) {
			active.current = null;
			apply(devicePreferences());
			return;
		}
		const controller = new AbortController();
		const record = rpc && feedPreferences ? { rpc, did, collection: NSID.preferences } : null;
		const remote = agent && accountSync ? accountPreferences(agent, controller.signal, record, () => current.current.hiddenTags) : null;
		const saved = accountPreferencesHere(did);
		const account: Account = { did, controller, remote, pending: saved.pending, busy: false, retry: retries(() => { void sync(); }) };
		active.current = account;
		apply(saved.preferences);
		void sync();

		const resume = () => {
			account.retry.stop();
			void sync();
		};
		const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') resume(); });
		return () => {
			clearTimeout(account.timer);
			account.retry.stop();
			account.controller.abort();
			if (active.current === account) active.current = null;
			subscription.remove();
		};
	}, [agent, apply, did, ready, rpc, accountSync, feedPreferences, sync]);

	function setPreferences(patch: Partial<Preferences>) {
		if (patch.keepPlaying !== undefined) writeLocal(KEEP_PLAYING_CHOSEN, 'true');
		apply({ ...current.current, ...patch });
		const { volume, ...fields } = patch;
		const account = active.current;
		if (!account) {
			saveDevicePreferences(patch);
			return;
		}
		if (volume !== undefined) saveDevicePreferences({ volume });
		if (!Object.keys(fields).length) return;
		account.pending = { ...account.pending, ...fields };
		cache(account);
		if (account.remote) {
			setStatus('syncing');
			clearTimeout(account.timer);
			account.timer = setTimeout(() => {
				if (active.current === account) void sync();
			}, 300);
		}
	}

	const confirmScrobblingConsent = useCallback(async (did: Did) => {
		const account = active.current;
		if (account?.did !== did || current.current.tealScrobbling !== true) return false;
		const confirmed = !account.remote || (await account.remote.read()).tealScrobbling === true;
		return confirmed && active.current === account && current.current.tealScrobbling === true;
	}, []);

	return { preferences, setPreferences, status, sync, confirmScrobblingConsent };
}
