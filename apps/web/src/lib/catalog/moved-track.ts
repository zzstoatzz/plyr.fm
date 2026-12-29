import { movedTrackId } from '@plyr/next-core/moved-track';
import { api } from '$lib/api';
import { auth } from '$lib/auth';
import { authConfig } from '$lib/auth-config';
import { privateMusic } from '$lib/private-library';

/** Where the signed-in artist's track went when nothing is at `id`: a change in who can listen moves it. Undefined when it's gone, or not theirs. */
export async function movedTrack(id: string): Promise<string | undefined> {
	const account = auth.getAuth();
	return movedTrackId(id, account.did, authConfig.NSID.track, {
		hidden: rkey => privateMusic(account).track(rkey),
		listed: listed => api.track(listed, { fresh: true })
	});
}
