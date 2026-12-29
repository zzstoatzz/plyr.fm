import { useEffect } from 'react';
import { api } from './api-client';
import { type Playback, type Track } from '@plyr/next-core/api';
import { catalogRevision } from '@plyr/next-core/catalog/changes';
import { isPrivateTrack } from '@plyr/next-core/track-access';
import { readyTrack } from './gated-warm';

const fresh = 60_000;
const warmed = new Map<string, { at: number; revision: number; lookup: Promise<Playback> }>();
/** a change to its artist's tracks may have moved this one since it was asked about */
const usable = (track: Track, hit = warmed.get(track.id)) => !!hit && Date.now() - hit.at < fresh && hit.revision === catalogRevision(track.artist.did, 'tracks');

/** The playback lookup for a track, reusing one `warm` started within the last minute. `early` says it was one of those: the
 *  audio it names may be gone by now, so a player that can't open it asks again. */
export function playbackFor(track: Track): { early: boolean; lookup: Promise<Playback> } {
  const { id } = track, hit = warmed.get(id), early = usable(track, hit);
  warmed.delete(id);
  return { early, lookup: early && hit ? hit.lookup.catch(() => api.playback(id)) : api.playback(id) };
}

/** Starts the lookup for the track likely to play next, so skipping to it waits only on audio. */
export function warm(track: Track | undefined) {
  // a gated track next in line gets its credential, record and first bytes now, so advancing to it plays at once
  if (track) void readyTrack(track);
  if (!track || isPrivateTrack(track) || usable(track)) return;
  const lookup = api.playback(track.id);
  lookup.catch(() => {});
  warmed.set(track.id, { at: Date.now(), revision: catalogRevision(track.artist.did, 'tracks'), lookup });
  for (const id of warmed.keys()) if (warmed.size > 4) warmed.delete(id);
}

/** Warms the queue's next track when it changes and again as the current one ends, so a locked phone's advance waits only on audio. */
export function useWarmUpcoming(track: Track | undefined, remaining: number) {
  const ending = remaining > 0 && remaining < 20;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { warm(track); }, [track?.id, ending]);
}
