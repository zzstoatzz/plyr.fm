import type { Track } from './api.ts';

/** The same track, by uri: an artist's edit changes the cid, not the track. */
export function canToggleTrack(current: { record: Pick<Track['record'], 'uri'> } | null | undefined, target: { record: Pick<Track['record'], 'uri'> }): boolean {
  return !!current && current.record.uri === target.record.uri;
}
