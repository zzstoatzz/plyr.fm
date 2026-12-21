import { redirect } from '@sveltejs/kit';
import { canonicalId } from '@plyr/next-core/api';
import { ownerTrackAddress } from '@plyr/next-core/track-access';
import { api } from '$lib/api';
import { loadOrError } from '$lib/load-error';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ params, url }) => {
	// an only-you playlist (`did|rkey`) is read by its owner's own client, never the appview
	const address = ownerTrackAddress(params.id);
	if (address) return { list: null, address };
	if (canonicalId(params.id) !== params.id) redirect(308, `/playlist/${canonicalId(params.id)}` + url.search);
	return { list: await loadOrError(() => api.playlist(params.id), "we couldn't find that playlist"), address: null };
};
