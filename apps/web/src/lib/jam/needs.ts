import type { ActiveJam } from '@plyr/next-core/jam-playback';
import { JAM_NEEDS, type JamNeed } from '@plyr/next-core/jam-records';
import { auth, login } from '$lib/auth';
import { jamRoomPath } from '$lib/jam-room';
import { toast } from '$lib/toast.svelte';

/** Gets this account what it needs to add songs to a jam, and comes back into it. */
export function meetNeed(jam: Pick<ActiveJam, 'host' | 'key'>, need: JamNeed) {
	const back = jamRoomPath(jam.host, jam.key) + '?join=1';
	if (need === 'update') { location.assign(back); return; }
	const { did } = auth.getAuth();
	if (did) void login(did, false, back).catch(() => toast.error('couldn’t open sign-in. try again.'));
}

export function sayNeed(jam: Pick<ActiveJam, 'host' | 'key'>, need: JamNeed) {
	toast.add(JAM_NEEDS[need].words, 'info', 6000, { label: JAM_NEEDS[need].action, run: () => meetNeed(jam, need) });
}
