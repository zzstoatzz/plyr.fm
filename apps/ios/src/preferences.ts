import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { Auth, Did } from './auth-state';
import { accountPreferences, type PersonalPreferences } from './preference-sync';
import { readLocal, writeLocal } from './storage';
import { DEFAULT_HIDDEN_TAGS, hiddenTags } from '@plyr/next-core/hidden-tags';
import { KEEP_PLAYING_CHOSEN, savedKeepPlaying } from '@plyr/next-core/keep-playing';
import { DEFAULT_AT_CLIENT } from '@plyr/next-core/at-clients';
import { NSID } from './auth-config';

export type Preferences = PersonalPreferences & { volume: number };
export type PreferenceStatus = 'local' | 'syncing' | 'synced' | 'error';

const KEY = 'plyr-next:prefs';
const DEFAULTS: Preferences = {
	theme: 'system', accent: '#6a9fff', font: 'comic-sans', keepPlaying: true, playThrough: true, tealScrobbling: false, allowComments: false, volume: 1, scale: 1, hiddenTags: DEFAULT_HIDDEN_TAGS, atprotoClient: DEFAULT_AT_CLIENT, iconPack: '', iconColors: 'drawn'
};
type Account = {
	did: string;
	controller: AbortController;
	remote: ReturnType<typeof accountPreferences> | null;
	pending: Partial<PersonalPreferences>;
	busy: boolean;
	timer?: ReturnType<typeof setTimeout>;
};

function keepPlayingChosen() {
	return readLocal(KEEP_PLAYING_CHOSEN) === 'true';
}

function loadLocal(): Preferences {
	try {
		const local = JSON.parse(readLocal(KEY) ?? '{}');
		return { ...DEFAULTS, ...local, tealScrobbling: false, allowComments: false, hiddenTags: hiddenTags(local?.hiddenTags) ?? DEFAULT_HIDDEN_TAGS, keepPlaying: savedKeepPlaying(local?.keepPlaying, keepPlayingChosen()) ?? DEFAULTS.keepPlaying };
	} catch {
		return DEFAULTS;
	}
}

export function usePreferences(auth: Auth) {
	const [preferences, setState] = useState(loadLocal);
	const [status, setStatus] = useState<PreferenceStatus>('local');
	const current = useRef(preferences);
	const active = useRef<Account | null>(null);
	const { did, agent, rpc, accountSync, feedPreferences } = auth;

	const apply = useCallback((value: Preferences) => {
		current.current = value;
		setState(value);
	}, []);

	function cache(account: Account) {
		const { volume: _, ...preferences } = current.current;
		writeLocal(`${KEY}:${account.did}`, JSON.stringify({ preferences, pending: account.pending }));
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
			if (Object.keys(remaining).length) {
				clearTimeout(account.timer);
				account.timer = setTimeout(() => {
					if (active.current === account) void syncNow();
				}, 300);
			} else {
				setStatus('synced');
			}
		} catch {
			if (active.current === account) setStatus('error');
		} finally {
			account.busy = false;
		}
	}, [apply]);

	useEffect(() => {
		const local = loadLocal();
		setStatus('local');
		if (!did) {
			active.current = null;
			apply(local);
			return;
		}
		const controller = new AbortController();
		const record = rpc && feedPreferences ? { rpc, did, collection: NSID.preferences } : null;
		const remote = agent && accountSync ? accountPreferences(agent, controller.signal, record, () => current.current.hiddenTags) : null;
		const account: Account = { did, controller, remote, pending: {}, busy: false };
		let value = local;
		try {
			const cached = JSON.parse(readLocal(`${KEY}:${did}`) ?? 'null');
			if (cached) {
				value = { ...local, ...cached.preferences, volume: local.volume, hiddenTags: hiddenTags(cached.preferences?.hiddenTags) ?? DEFAULT_HIDDEN_TAGS, keepPlaying: savedKeepPlaying(cached.preferences?.keepPlaying, keepPlayingChosen()) ?? local.keepPlaying };
				account.pending = cached.pending ?? {};
			}
		} catch {
			/* Discard unreadable preference cache. */
		}
		active.current = account;
		apply(value);
		void sync();

		const resume = () => { void sync(); };
		const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') resume(); });
		return () => {
			clearTimeout(account.timer);
			account.controller.abort();
			if (active.current === account) active.current = null;
			subscription.remove();
		};
	}, [agent, apply, did, rpc, accountSync, feedPreferences, sync]);

	function setPreferences(patch: Partial<Preferences>) {
		if (patch.keepPlaying !== undefined) writeLocal(KEEP_PLAYING_CHOSEN, 'true');
		apply({ ...current.current, ...patch });
		const { volume, ...fields } = patch;
		const account = active.current;
		if (!account) {
			writeLocal(KEY, JSON.stringify(current.current));
			return;
		}
		if (volume !== undefined) writeLocal(KEY, JSON.stringify({ ...loadLocal(), volume }));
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
