import { pathPart } from '@plyr/next-core/site-paths';
import { redirect } from '@sveltejs/kit';
import { canonicalId, type Track } from '@plyr/next-core/api';
import { ownerTrackAddress } from '@plyr/next-core/track-access';
import { api } from '$lib/api';
import { loadOrError } from '$lib/load-error';
import { hiddenTrackId, notThere } from '@plyr/next-core/moved-track';
import { auth, returningAccount } from '$lib/auth';
import { authConfig } from '$lib/auth-config';
import { painting } from '$lib/first-screen';
import type { PageLoad } from './$types';

// a track read under its other address, handed to the address it moves to so it isn't read twice
let moved: Track | undefined;

export const load: PageLoad = async ({ params, url }) => {
	if (canonicalId(params.id) !== params.id) redirect(308, `/track/${canonicalId(params.id)}` + url.search);
	const address = ownerTrackAddress(params.id);
	if (address) return { track: null, address };
	const arrived = String(moved?.legacy_id) === params.id ? moved : undefined;
	moved = undefined;
	const track = arrived ?? await loadOrError(() => api.track(params.id).catch(failure => {
		// your own track that isn't listed can be only yours now: its page there looks, once your sign-in is back
		const hidden = notThere(failure) && !painting && hiddenTrackId(params.id, auth.getAuth().did ?? returningAccount()?.did, authConfig.NSID.track);
		if (!hidden) throw failure;
		return hidden;
	}), "we couldn't find that track");
	if (typeof track === 'string') redirect(307, `/track/${pathPart(track)}` + url.search);
	const legacyId = track.legacy_id;
	if (legacyId && params.id !== String(legacyId)) {
		moved = track;
		redirect(308, `/track/${legacyId}` + url.search);
	}
	return { track, address: null };
};
