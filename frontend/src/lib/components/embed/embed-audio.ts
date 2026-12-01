import { API_URL } from '$lib/config';
import { isAwaitingPlayableRendition } from '$lib/audio-source';
import type { Track } from '$lib/types';

const isAdult = (track: Track) =>
	track.labels?.some((label) => label === 'sexual' || label === 'porn') ?? false;

/**
 * Where an embed plays a track from, or null when it can't play here.
 * Embeds go through the api like the main player: `r2_url` is empty for
 * public tracks whose audio lives in the private bucket or only on a PDS.
 */
export function embedAudioSrc(track: Track | undefined): string | null {
	if (!track || track.gated || isAdult(track) || isAwaitingPlayableRendition(track)) return null;
	return `${API_URL}/audio/${track.file_id}`;
}
