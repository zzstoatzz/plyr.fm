import type { Track } from '@plyr/next-core/api';
import { trackSpace } from '@plyr/next-core/access/policy';
import { listPolicies } from '@plyr/next-core/access/policy-read';
import { refusalWays } from '@plyr/next-core/access/play-refusal';
import type { WayIn } from '@plyr/next-core/access/ways-in';
import { auth } from '$lib/auth';
import { authConfig } from '$lib/auth-config';
import { sellers, trackAlbums } from '$lib/track-extras';
import { artistName } from '$lib/tracks';

/** a closed track's ways in, for the places with room for just one of them (a toast, an embed) */
export function trackRefusalWays(track: Track): Promise<WayIn[]> {
	return refusalWays(track, {
		space: trackSpace(track, authConfig.AUDIO_SPACE_TYPE),
		artist: did => sellers.load(did),
		album: track => trackAlbums.load(track),
		policies: (author, space) => listPolicies({ policyCollection: authConfig.NSID.policy, audioSpaceType: authConfig.AUDIO_SPACE_TYPE }, author, space),
		viewer: auth.getAuth().did ?? undefined,
		artistName: artistName(track)
	});
}
