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

/** The public address of `did`'s own only-you track, from its private one; undefined for any other address. */
export function listedTrackId(id: string, did: string | null | undefined, trackCollection: string): string | undefined {
  const address = ownerTrackAddress(id);
  return did && address?.owner === did ? trackIdFromUri(`at://${did}/${trackCollection}/${address.rkey}`) : undefined;
}

/** `did`'s own only-you copy of the track that was at the public address `id`; undefined when it isn't theirs or isn't there. */
export async function hiddenCopy(id: string, did: string | null | undefined, trackCollection: string, hidden: TrackPlaces['hidden']): Promise<Track | undefined> {
  const address = ownerTrackAddress(hiddenTrackId(id, did, trackCollection) ?? '');
  return address && hidden(address.rkey);
}

/** `did`'s own track as plyr.fm lists it now, when its private address no longer holds it. */
export async function listedCopy(id: string, did: string | null | undefined, trackCollection: string, listed: TrackPlaces['listed']): Promise<Track | undefined> {
  const address = listedTrackId(id, did, trackCollection);
  if (!address) return undefined;
  try { return await listed(address); }
  catch (failure) { if (notThere(failure)) return undefined; throw failure; }
}

/** The public version of `did`'s own only-you track once it's public; plyr.fm is only asked when it has left the private space. */
export async function madePublic(track: Track, did: string | null | undefined, trackCollection: string, places: TrackPlaces): Promise<Track | undefined> {
  const address = ownerTrackAddress(track.id);
  if (!did || address?.owner !== did || await places.hidden(address.rkey)) return undefined;
  return listedCopy(track.id, did, trackCollection, places.listed);
}

/** Where `did`'s own track is now, when nothing is at `id`; undefined when it isn't theirs or is gone from both places. */
export async function movedTrackId(id: string, did: string | null, trackCollection: string, places: TrackPlaces): Promise<string | undefined> {
  if (!did) return undefined;
  const copy = ownerTrackAddress(id) ? await listedCopy(id, did, trackCollection, places.listed) : await hiddenCopy(id, did, trackCollection, places.hidden);
  return copy?.id;
}
