import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../api-client';
import { readLocal, writeLocal } from '../storage';

export type Face = { avatar?: string; name?: string };

// each account's name and picture as last seen, kept so the account sheet draws everyone at once,
// then looked up again once per launch
const FACES_KEY = 'plyr-next:account-faces';
const listeners = new Set<() => void>();
const asked = new Set<string>();
let faces: Record<string, Face> = saved();

function saved(): Record<string, Face> {
	try {
		const value: unknown = JSON.parse(readLocal(FACES_KEY) ?? '{}');
		if (!value || typeof value !== 'object') return {};
		const kept: Record<string, Face> = {};
		for (const [did, face] of Object.entries(value)) {
			if (!face || typeof face !== 'object') continue;
			const { avatar, name } = face as Record<string, unknown>;
			kept[did] = { avatar: typeof avatar === 'string' ? avatar : undefined, name: typeof name === 'string' ? name : undefined };
		}
		return kept;
	} catch { return {}; }
}

function set(next: Record<string, Face>) {
	faces = next;
	writeLocal(FACES_KEY, JSON.stringify(faces));
	listeners.forEach(listener => listener());
}

async function identity(did: string): Promise<Face> {
	const artist = await api.artist(did).catch(() => undefined);
	const name = artist?.display_name?.trim() || undefined;
	if (artist?.avatar_url) return { avatar: artist.avatar_url, name };
	const response = await fetch('https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=' + encodeURIComponent(did));
	const profile: { avatar?: unknown; displayName?: unknown } | undefined = response.ok ? await response.json() : undefined;
	return {
		avatar: typeof profile?.avatar === 'string' ? profile.avatar : undefined,
		name: name ?? (typeof profile?.displayName === 'string' && profile.displayName.trim() ? profile.displayName.trim() : undefined)
	};
}

function lookUp(did: string) {
	if (asked.has(did)) return;
	asked.add(did);
	void identity(did).then(found => set({ ...faces, [did]: found })).catch(() => { asked.delete(did); });
}

export function forgetFace(did: string) {
	const { [did]: _gone, ...rest } = faces;
	set(rest);
}

export function forgetFaces() {
	set({});
}

/** the cached face of each account, looked up in the background */
export function useFaces(dids: string[]): Record<string, Face> {
	const current = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => faces);
	const key = dids.join(' ');
	useEffect(() => { dids.forEach(lookUp); }, [key]);
	return current;
}
