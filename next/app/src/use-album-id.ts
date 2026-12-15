import { useEffect, useState } from 'react';
import { api } from './api-client';
import type { Track } from '@plyr/next-core/api';
import { createTrackAlbums, type TrackAlbum } from '@plyr/next-core/catalog/track-album';

export const trackAlbums = createTrackAlbums(async did => (await api.albums(did, { limit: 100 })).data);

/** The artist's album record this track names, once looked up. */
export function useAlbum(track: Track): TrackAlbum | null {
  const [found, setFound] = useState<{ track: string; album: TrackAlbum | null } | null>(null);
  const { album } = track.metadata;
  const did = track.artist.did;
  useEffect(() => {
    if (!album) return;
    let live = true;
    trackAlbums.load(track).then(result => { if (live) setFound({ track: track.id, album: result }); }, () => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [album, did, track.id]);
  if (found?.track === track.id) return found.album;
  return trackAlbums.peek(track) ?? null;
}

export function useAlbumId(track: Track): string | null {
  return useAlbum(track)?.id ?? null;
}
