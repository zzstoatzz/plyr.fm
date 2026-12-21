import type { Track } from '@plyr/next-core/api';
import type { TrackAlbum } from '@plyr/next-core/catalog/track-album';
import { trackAlbums } from '$lib/track-extras';

/** The album the current track names, looked up once per artist; null until found or when it has none. */
export function trackAlbum(track: () => Track | null | undefined) {
	let found = $state.raw<{ id: string; album: TrackAlbum | null }>();
	$effect(() => {
		const current = track();
		if (!current?.metadata.album) return;
		let live = true;
		void trackAlbums.load(current).then(album => { if (live) found = { id: current.id, album }; }, () => {});
		return () => { live = false; };
	});
	return {
		get current(): TrackAlbum | null {
			const current = track();
			if (!current) return null;
			return found?.id === current.id ? found.album : trackAlbums.peek(current) ?? null;
		},
	};
}
