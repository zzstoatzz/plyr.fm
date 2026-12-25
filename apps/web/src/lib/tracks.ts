import { resolve } from '$app/paths';
import type { Track } from '@plyr/next-core/api';

export { artistName } from '@plyr/next-core/artist-name';
export { clock } from '@plyr/next-core/chapters';

export function trackHref(track: Pick<Track, 'id' | 'legacy_id'>) {
	return resolve('/(app)/track/[id]', { id: String(track.legacy_id ?? track.id) });
}
