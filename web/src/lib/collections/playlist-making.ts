import { createSubscriber } from 'svelte/reactivity';
import { createPlaylistMaking } from '@plyr/next-core/collections/playlist-making';
import { api } from '$lib/api';
import { auth } from '$lib/auth';
import { newFromFollows } from '$lib/listening/following';
import { reads } from '$lib/session-reads';
import { toast } from '$lib/toast.svelte';
import { onlyYou, onlyYouDetail, playlistSpace, spacePlaylists } from './only-you';

/** A core store's latest view, tracked by whatever reads it. */
export function live<V>(store: { snapshot: () => V; subscribe: (listener: () => void) => () => void }) {
	const track = createSubscriber(store.subscribe);
	return { get current() { track(); return store.snapshot(); } };
}

export const { newPlaylist, addingTo, playlistFor, doneAdding, playlistPicks } = createPlaylistMaking({
	getAuth: auth.getAuth, subscribeAuth: auth.subscribe, api, onlyYou, onlyYouDetail,
	pds: account => import('$lib/pds').then(({ createPds }) => createPds(account)),
	space: playlistSpace,
	parseId: spacePlaylists.parseId,
	sayError: toast.error,
	followed: did => newFromFollows(did).then(found => found.tracks),
	popular: () => reads.chart.load('month:24').then(entries => entries.map(entry => entry.track))
});
