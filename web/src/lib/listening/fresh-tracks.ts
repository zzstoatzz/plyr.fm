import { createFreshTracks } from '@plyr/next-core/fresh-track';
import { api } from '$lib/api';

export const freshTracks = createFreshTracks({ fetchTrack: track => api.track(track.id, { fresh: true }) });
