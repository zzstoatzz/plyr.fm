import type { Track } from './api.ts';

export function isPrivateTrack(track: Track): boolean {
  return track.access.visibility === 'private' || track.record.uri.includes('/space/');
}

/**
 * What plays along with a track started from a list. Only-you tracks have their own queue on this device and never enter
 * the account's or a jam's, so each kind takes only its own: a list that holds both must not stop either from playing.
 */
export function playsWith(track: Track, collection: readonly Track[] = [track]): { tracks: Track[]; at: number } {
  const hidden = isPrivateTrack(track);
  const tracks = collection.filter(item => isPrivateTrack(item) === hidden && (!hidden || item.artist.did === track.artist.did));
  // a list can hold a track twice: the one pressed comes first
  const pressed = tracks.indexOf(track);
  const at = pressed < 0 ? tracks.findIndex(item => item.record.uri === track.record.uri) : pressed;
  return at < 0 ? { tracks: [track], at: 0 } : { tracks, at };
}

export function ownerTrackAddress(id: string): { owner: string; rkey: string } | undefined {
  const match = /^(did:(?:plc|web):[^|/?#]+)\|([a-zA-Z0-9._~:-]{1,512})$/.exec(id);
  if (!match || match[2] === '.' || match[2] === '..') return;
  return { owner: match[1], rkey: match[2] };
}
