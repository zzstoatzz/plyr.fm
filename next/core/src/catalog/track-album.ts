import type { ListSummary, Track } from '../api.ts';
import { createKeyedCache } from '../keyed-cache.ts';

export interface TrackAlbum { id: string; uri: string; name: string }

/** A track names its album by title only: the artist's album with that name, if one exists. */
export function albumFor(name: string | null | undefined, albums: readonly ListSummary[]): TrackAlbum | null {
  const wanted = name?.trim().toLowerCase();
  if (!wanted) return null;
  const found = albums.find(album => album.object === 'album' && album.metadata.name?.trim().toLowerCase() === wanted);
  return found ? { id: found.id, uri: found.record.uri, name: found.metadata.name ?? name!.trim() } : null;
}

/**
 * The album each track belongs to, for its link and its buy fallback. One lookup for every client,
 * so now playing, the track page and the buy link agree everywhere. Kept per artist for the session.
 */
export function createTrackAlbums(listAlbums: (did: string) => Promise<readonly ListSummary[]>, options: { freshFor?: number } = {}) {
  const byArtist = createKeyedCache(did => listAlbums(did), { freshFor: options.freshFor ?? 10 * 60_000 });
  return {
    /** What is known now: the album, null when it has none, undefined before the first answer. */
    peek(track: Pick<Track, 'artist' | 'metadata'>): TrackAlbum | null | undefined {
      if (!track.metadata.album) return null;
      const albums = byArtist.peek(track.artist.did);
      return albums ? albumFor(track.metadata.album, albums) : undefined;
    },
    async load(track: Pick<Track, 'artist' | 'metadata'>): Promise<TrackAlbum | null> {
      if (!track.metadata.album) return null;
      return albumFor(track.metadata.album, await byArtist.load(track.artist.did));
    },
  };
}
