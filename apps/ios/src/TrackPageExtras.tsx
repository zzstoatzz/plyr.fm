import { useCallback, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { clock, parseChapters } from '@plyr/next-core/chapters';
import { api } from './api-client';
import { Heading, useResource, type Play } from './CatalogPieces';
import { Action } from './controls';
import { Chapters } from './NowPlayingDetails';
import { usePlayback, usePlaybackTime } from './playback';
import { shareLink } from './ShareLink';
import { Prose } from './Text';
import { TrackRows } from './TrackRows';

/** Plays this track from a point: seeks when it is already the one loaded, else starts it and seeks once it loads. */
function usePlayFrom(track: Track, onPlay: Play) {
  const player = usePlayback();
  const current = player.queue[player.index];
  const here = current?.id === track.id;
  const loaded = here && player.status.isLoaded;
  const [pending, setPending] = useState<number>();
  useEffect(() => {
    if (pending === undefined || !loaded || !player.canSeek) return;
    player.seek(pending);
    setPending(undefined);
  }, [pending, loaded, player]);
  return useCallback((seconds: number) => {
    if (loaded) { player.seek(seconds); if (!player.status.playing) player.setPlaying(true); return; }
    onPlay(track);
    if (!player.jam) setPending(seconds);
  }, [loaded, player, onPlay, track]);
}

/** The track's notes: its description, with a tracklist read from it that plays from each line, as on the web. */
export function TrackNotes({ track, onPlay }: { track: Track; onPlay: Play }) {
  const player = usePlayback();
  const duration = track.metadata.duration_seconds || 0;
  const { chapters, prose } = useMemo(() => parseChapters(track.metadata.description, duration), [track.metadata.description, duration]);
  const playFrom = usePlayFrom(track, onPlay);
  const here = player.queue[player.index]?.id === track.id;
  const time = usePlaybackTime(here);
  if (!track.metadata.description) return null;
  return <View testID="track-notes" style={{ alignSelf: 'stretch', gap: 12, marginTop: 8 }}>
    {prose ? <Prose links>{prose}</Prose> : null}
    {chapters.length > 0 && <Chapters chapters={chapters} position={here ? time : -1} playing={here && player.status.playing} seek={playFrom} />}
  </View>;
}

/** "share at 2:14" while this track plays, as on the web; the link opens the track there. */
export function ShareAt({ track }: { track: Track }) {
  const player = usePlayback();
  const here = player.queue[player.index]?.id === track.id;
  const at = Math.floor(usePlaybackTime(here));
  if (!here || at < 1) return null;
  return <Action label={`share at ${clock(at)}`} onPress={() => void shareLink(`/track/${encodeURIComponent(track.id)}?t=${at}`)} />;
}

/** More from the artist and what sounds like this, under the track, as on the web. */
export function TrackRelated({ track, onPlay }: { track: Track; onPlay: Play }) {
  const { id, artist, record } = track;
  const load = useCallback(async () => {
    const settle = <T,>(work: Promise<T>, fallback: T) => work.catch(() => fallback);
    const [more, similar] = await Promise.all([
      settle(api.tracks({ artist_did: artist.did, limit: 7 }).then(page => page.data.filter(other => other.id !== id).slice(0, 5)), [] as Track[]),
      settle(api.suggestions([record.uri], { limit: 10 }).then(page => page.data), [] as Track[]),
    ]);
    // "sounds like this" skips what "more from" already shows
    const shownAbove = new Set(more.map(other => other.id));
    return { more, similar: similar.filter(other => other.id !== id && !shownAbove.has(other.id)).slice(0, 5) };
  }, [id, artist.did, record.uri]);
  const { data } = useResource(load);
  const name = artist.profile.display_name || artist.profile.handle;
  if (!data || (!data.more.length && !data.similar.length)) return null;
  return <View testID="track-related" style={{ alignSelf: 'stretch', gap: 24, marginTop: 12 }}>
    {data.more.length > 0 && <View style={{ gap: 8 }}><Heading>more from {name}</Heading><TrackRows tracks={data.more} onPlay={(track, queue) => onPlay(track, queue ?? data.more, `more from ${name}`)} /></View>}
    {data.similar.length > 0 && <View style={{ gap: 8 }}><Heading>sounds like this</Heading><TrackRows tracks={data.similar} onPlay={(track, queue) => onPlay(track, queue ?? data.similar, 'sounds like this')} /></View>}
  </View>;
}
