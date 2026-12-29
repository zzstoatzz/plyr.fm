import { ApiError, type Track } from './api.ts';
import { trackIdFromUri, uriFromId } from './record-ids.ts';
import { ownerTrackAddress } from './track-access.ts';

// changing who can listen between only you and anything else moves a track's record, so its address changes too. the
// record keeps its key, so either address names the other. now playing, the queue, lists, links and other devices can all
// still hold the old one, so the pages that open a track look in the other place before saying it's gone.

export interface TrackPlaces {
  /** the track in the signed-in account's private space, or undefined when it isn't there */
  hidden(rkey: string): Promise<Track | undefined>;
  /** the track as plyr.fm lists it now; an ApiError 404 when it doesn't */
  listed(id: string): Promise<Track>;
}

/** Whether a read failed because nothing is at that address, not because it couldn't be asked. */
export const notThere = (failure: unknown) => failure instanceof ApiError && failure.status === 404;

/** The address `did`'s own track would have in their private space, from its public one; undefined for anyone else's. */
export function hiddenTrackId(id: string, did: string | null | undefined, trackCollection: string): string | undefined {
  const prefix = `at://${did}/${trackCollection}/`;
  const uri = uriFromId(id);
  return did && uri.startsWith(prefix) ? `${did}|${uri.slice(prefix.length)}` : undefined;
}

/** Where `did`'s own track is now, when nothing is at `id`; undefined when it isn't theirs or is gone from both places. */
export async function movedTrackId(id: string, did: string | null, trackCollection: string, places: TrackPlaces): Promise<string | undefined> {
  if (!did) return undefined;
  const address = ownerTrackAddress(id);
  if (address) {
    if (address.owner !== did) return undefined;
    try { return (await places.listed(trackIdFromUri(`at://${did}/${trackCollection}/${address.rkey}`))).id; }
    catch (failure) { if (notThere(failure)) return undefined; throw failure; }
  }
  const hidden = ownerTrackAddress(hiddenTrackId(id, did, trackCollection) ?? '');
  return hidden && (await places.hidden(hidden.rkey))?.id;
}
