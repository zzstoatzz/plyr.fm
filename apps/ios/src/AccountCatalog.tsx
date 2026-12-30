import { AlbumRows, TrackRows } from './TrackRows';
import { AccountSection } from './AccountPieces';
import { EveryonesPlaylists, PinnedCollection, PlaylistGrid } from './LibraryPieces';
import { reads } from './session-reads';
import type { ListSummary } from '@plyr/next-core/api';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { api } from './api-client';
import { useOnlyYou } from './collections/only-you';
import type { ListDetail, Track } from '@plyr/next-core/api';
import { useAuth } from './auth';
import {
  Heading, Status, usePages, type Play,
} from './CatalogPieces';
import { SignInPrompt } from './controls';
import { CreateRecovery, EarlierCreates, useCreateRecovery } from './publishing/CreateRecovery';
import { LoadMore } from './LoadMore';

export function Library({ likesOnly, onPlay }: { likesOnly: boolean; onPlay: Play }) {
  const { ready, did, rpc } = useAuth();
  const [session, setSession] = useState({ rpc, version: 0 });
  if (session.rpc !== rpc) setSession({ rpc, version: session.version + 1 });
  if (!ready) return <Status loading />;
  if (!did) return <>
    {likesOnly && <Heading main>liked tracks</Heading>}
    <SignInPrompt to="/library">sign in to see your liked tracks and playlists.</SignInPrompt>
  </>;
  return <AccountLibrary key={`${did}:${session.version}`} did={did} likesOnly={likesOnly} onPlay={onPlay} />;
}

type Whole<T> = { items?: T[]; failed?: boolean };
type Source<T> = { peek: (did: string) => T[] | undefined; load: (did: string) => Promise<T[]> };
/** a whole collection from the session's reads, re-read on demand; a re-read keeps what is drawn until the new copy lands */
function useWhole<T>(source: Source<T>, did: string, enabled: boolean) {
  const [value, setValue] = useState<Whole<T>>(() => ({ items: source.peek(did) }));
  // a visit to the tab reads again, and draws nothing unless something came back different
  const latest = useRef(0);
  const reload = useCallback(() => {
    if (!enabled) return;
    const request = ++latest.current;
    source.load(did).then(items => { if (request === latest.current) setValue(previous => previous.items === items && !previous.failed ? previous : { items }); },
      () => { if (request === latest.current) setValue(previous => previous.failed ? previous : { items: previous.items, failed: true }); });
  }, [source, did, enabled]);
  useEffect(() => { reload(); return () => { latest.current++; }; }, [reload]);
  return { ...value, reload };
}

function AccountLibrary({ did, likesOnly, onPlay }: { did: string; likesOnly: boolean; onPlay: Play }) {
  const auth = useAuth();
  const recovery = useCreateRecovery(auth, 'playlist');
  const onlyYouLists = useOnlyYou(auth);
  const loadLikes = useCallback((cursor?: string) => likesOnly
    ? api.actorLikes(did, { limit: 30, cursor })
    : Promise.resolve({ object: 'list' as const, data: [], has_more: false }), [did, likesOnly]);
  const likes = usePages(loadLikes);
  // the overview reads whole collections: the pinned tiles count, play and shuffle all of them
  const allLikes = useWhole(reads.likes, did, !likesOnly);
  const uploads = useWhole(reads.uploads, did, !likesOnly);
  const playlists = useWhole<ListSummary>(reads.playlists, did, !likesOnly);
  const visited = useRef(false);
  const revalidateLikes = likes.revalidate;
  const reloadAllLikes = allLikes.reload;
  const reloadUploads = uploads.reload;
  const reloadPlaylists = playlists.reload;
  useFocusEffect(useCallback(() => {
    if (visited.current) {
      if (likesOnly) void revalidateLikes();
      reloadAllLikes();
      reloadUploads();
      reloadPlaylists();
    }
    visited.current = true;
  }, [likesOnly, revalidateLikes, reloadAllLikes, reloadUploads, reloadPlaylists]));
  const likedTracks = <>
    <TrackRows tracks={likes.data} onPlay={(track, queue) => onPlay(track, queue, 'liked tracks')} />
    <Status loading={likes.loading} error={likes.error} retry={likes.more} empty={!likes.data.length ? 'no liked tracks yet.' : undefined} />
    {likesOnly && <LoadMore more={likes.cursor} loading={likes.loading} error={likes.error} load={likes.more} />}
  </>;
  if (likesOnly) return <><Heading main>liked tracks</Heading>{likedTracks}</>;
  return <>
    <View style={styles.pinned}>
      <PinnedCollection liked title="liked tracks" href="/liked" tracks={allLikes.items} failed={allLikes.failed && !allLikes.items} onPlay={onPlay} />
      {uploads.items?.length ? <PinnedCollection title="your uploads" href="/portal" tracks={uploads.items} onPlay={onPlay} /> : null}
      <EveryonesPlaylists />
    </View>
    <CreateRecovery auth={auth} recovery={recovery} kind="playlist" onDismiss={() => {}} />
    <EarlierCreates auth={auth} recovery={recovery} kind="playlist" />
    <AccountSection title={playlists.items ? `playlists · ${onlyYouLists.data.length + playlists.items.length}` : 'playlists'}>
      {onlyYouLists.error ? <Status error={onlyYouLists.error} /> : null}
      {playlists.failed && !playlists.items ? <Status error="could not load your playlists." retry={playlists.reload} /> : null}
      <PlaylistGrid lists={[...onlyYouLists.data, ...(playlists.items ?? [])]} newHref="/playlist/new" />
    </AccountSection>
  </>;
}

export function CollectionRows({ list, tracks, onPlay }: { list: ListDetail; tracks: Track[]; onPlay: Play }) {
  const play: Play = (track, queue) => onPlay(track, queue, list.metadata.name ?? list.object);
  return list.object === 'album' ? <AlbumRows tracks={tracks} onPlay={play} /> : <TrackRows tracks={tracks} onPlay={play} />;
}

const styles = StyleSheet.create({
  group: { gap: 8 },
  wide: { flexBasis: '100%', gap: 8 },
  pinned: { gap: 10 },
  input: { padding: 13, minHeight: 46, borderRadius: 9 },
});
