import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Track } from '@plyr/next-core/api';
import { createFreshTracks } from '@plyr/next-core/fresh-track';
import { api } from './api-client';

export const freshTracks = createFreshTracks({ fetchTrack: track => api.track(track.id, { fresh: true }) });

let version = 0;
freshTracks.subscribe(() => { version++; });
const current = () => version;

/** The track as the appview has it now, read when it is shown, so a queued copy never shows old counts or details. */
export function useFreshTrack(track: Track, read = true) {
  const seen = useSyncExternalStore(freshTracks.subscribe, current, current);
  useEffect(() => { if (read) freshTracks.load(track).catch(() => {}); }, [track, read]);
  return useMemo(() => read ? freshTracks.fresh(track) : track, [seen, track, read]);
}
