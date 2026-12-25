import { PlainError } from '@plyr/next-core/plain-error';
import type { Track } from '@plyr/next-core/api';
import { ListenBlocked } from '@plyr/next-core/listen-blocked';
import { isPrivateTrack } from '@plyr/next-core/track-access';
import { blobUrl } from '@plyr/next-core/identity';
import { readyPlayback } from '@plyr/next-core/playback-ready';
import { streamUrl } from '@plyr/next-core/stream-url';
import { api } from '$lib/api';
import type { AudioSource } from './gated-audio';

async function protectedSource(uri: string, signal: AbortSignal) {
	const { protectedAudio } = await import('./gated-audio');
	signal.throwIfAborted();
	return protectedAudio(uri, signal);
}

export async function playbackSource(track: Track, signal: AbortSignal, onPreparing?: () => void): Promise<AudioSource> {
	if (isPrivateTrack(track)) return protectedSource(track.record.uri, signal);
	// a track published moments ago may still be copying to the streaming origin
	const { availability } = await readyPlayback(() => api.playback(track.id), { signal, onPreparing });
	signal.throwIfAborted();
	if (availability.status === 'gated' && availability.space) {
		return protectedSource(availability.space.record, signal);
	}
	if (availability.status === 'available') {
		if (availability.delivery?.url) return { url: streamUrl(availability.delivery.url) };
		if (availability.artifact?.cid) return { url: await blobUrl(track.artist.did, availability.artifact.cid) };
	}
	if (availability.status === 'damaged') throw new ListenBlocked('damaged');
	throw new PlainError(availability.status === 'preparing' ? 'this track is still being prepared. try again in a moment.' : 'audio unavailable');
}
