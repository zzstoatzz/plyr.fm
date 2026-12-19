import { useEffect, useState } from 'react';
import type { Track } from '@plyr/next-core/api';
import { createGatedWarmer, isGatedTrack } from '@plyr/next-core/gated-warm';
import { api } from './api-client';
import { getAuth, subscribeAuth } from './auth-state';
import { preloadGatedTrack, warmGatedTrack } from './gated-audio';

const warmer = createGatedWarmer({
	signedIn: () => !!getAuth().agent,
	playback: id => api.playback(id),
	warm: record => warmGatedTrack(record, getAuth())
});

let agent = getAuth().agent;
subscribeAuth(() => {
	const next = getAuth().agent;
	if (next !== agent) { agent = next; warmer.forget(); }
});

/** resolves a gated track before it is pressed; true when this account can play it, null when not gated or signed out */
export const warmTrack = (track: Track) => warmer.warm(track);

/** warms a gated track and starts its audio download, for a press that's likely (track page, next in the queue) */
export async function readyTrack(track: Track): Promise<void> {
	if (!await warmer.warm(track)) return;
	const record = await warmer.record(track);
	if (record) await preloadGatedTrack(record, getAuth()).catch(() => undefined);
}

/** readies a gated track's press while its page is open */
export function useReadyTrack(track: Track, signedIn: boolean) {
	const gated = isGatedTrack(track);
	useEffect(() => { if (gated && signedIn) void readyTrack(track); }, [track.id, gated, signedIn]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** warms a gated track while it's on screen; answers whether this account can play it (undefined while asking) */
export function useGatedWarm(track: Track, signedIn: boolean): boolean | null | undefined {
	const gated = isGatedTrack(track);
	const [answer, setAnswer] = useState<{ id: string; granted: boolean | null }>();
	useEffect(() => {
		if (!gated || !signedIn) return;
		let current = true;
		void warmer.warm(track).then(granted => { if (current) setAnswer({ id: track.id, granted }); });
		return () => { current = false; };
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [track.id, gated, signedIn]);
	if (!gated || !signedIn) return null;
	return answer?.id === track.id ? answer.granted : undefined;
}
