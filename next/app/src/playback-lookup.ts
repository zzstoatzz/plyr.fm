import { useEffect } from 'react';
import { api } from './api-client';
import { type Playback, type Track } from '@plyr/next-core/api';
import { isPrivateTrack } from '@plyr/next-core/track-access';
import { readyTrack } from './gated-warm';

const fresh = 60_000;
const warmed = new Map<string, { at: number; lookup: Promise<Playback> }>();

/** The playback lookup for a track, reusing one `warm` started within the last minute. */
export function playbackFor(id: string): Promise<Playback> {
  const hit = warmed.get(id);
  warmed.delete(id);
  return hit && Date.now() - hit.at < fresh ? hit.lookup.catch(() => api.playback(id)) : api.playback(id);
}

/** Starts the lookup for the track likely to play next, so skipping to it waits only on audio. */
export function warm(track: Track | undefined) {
  // a gated track next in line gets its credential, record and first bytes now, so advancing to it plays at once
  if (track) void readyTrack(track);
  const hit = track && warmed.get(track.id);
  if (!track || isPrivateTrack(track) || hit && Date.now() - hit.at < fresh) return;
  const lookup = api.playback(track.id);
  lookup.catch(() => {});
  warmed.set(track.id, { at: Date.now(), lookup });
  for (const id of warmed.keys()) if (warmed.size > 4) warmed.delete(id);
}

/** Warms the queue's next track when it changes and again as the current one ends, so a locked phone's advance waits only on audio. */
export function useWarmUpcoming(track: Track | undefined, remaining: number) {
  const ending = remaining > 0 && remaining < 20;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { warm(track); }, [track?.id, ending]);
}
