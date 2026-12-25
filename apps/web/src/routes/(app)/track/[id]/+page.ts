import { redirect } from '@sveltejs/kit';
import { canonicalId, type Track } from '@plyr/next-core/api';
import { ownerTrackAddress } from '@plyr/next-core/track-access';
import { api } from '$lib/api';
import { loadOrError } from '$lib/load-error';
import type { PageLoad } from './$types';

// a track read under its other address, handed to the address it moves to so it isn't read twice
let moved: Track | undefined;

export const load: PageLoad = async ({ params, url }) => {
	if (canonicalId(params.id) !== params.id) redirect(308, `/track/${canonicalId(params.id)}` + url.search);
	const address = ownerTrackAddress(params.id);
	if (address) return { track: null, address };
	const arrived = String(moved?.legacy_id) === params.id ? moved : undefined;
	moved = undefined;
	const track = arrived ?? await loadOrError(() => api.track(params.id), "we couldn't find that track");
	const legacyId = track.legacy_id;
	if (legacyId && params.id !== String(legacyId)) {
		moved = track;
		redirect(308, `/track/${legacyId}` + url.search);
	}
	return { track, address: null };
};
