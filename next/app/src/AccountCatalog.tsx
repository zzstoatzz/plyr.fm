import { AlbumRows, TrackRows } from './TrackRows';
import { AccountSection } from './AccountPieces';
import { PinnedCollection, PlaylistGrid } from './LibraryPieces';
import { reads } from './session-reads';
import type { ListSummary } from '@plyr/next-core/api';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { api } from './api-client';
import { onlyYou, playlistSpace, useOnlyYou } from './collections/only-you';
import { OnlyYouSwitch } from './collections/OnlyYouSwitch';
import { playlistIdFromUri, type AwaitStatus, type ListDetail, type Track } from '@plyr/next-core/api';
import { useAuth } from './auth';
import { getAuth } from './auth-state';
import {
  Heading, Status, errorMessage, usePages, type Play,
} from './CatalogPieces';
import { Action, Field, InlineLink, Copy } from './controls';
import { Sheet } from './Sheet';
import { createPds } from './pds';
import { CreateRecovery, EarlierCreates, useCreateRecovery } from './publishing/CreateRecovery';
import { LoadMore } from './LoadMore';

function usePds() {
  const { did, rpc } = useAuth();
  return useMemo(() => createPds({ did, rpc }), [did, rpc]);
}

function messageFor(status: AwaitStatus, saved = 'saved to your PDS.') {
  if (status === 'rejected') return 'saved to your PDS, but the catalog rejected the change.';
  if (status === 'pending') return 'saved to your PDS. the catalog is catching up.';
  return saved;
}

function useMutation() {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  async function run(action: () => Promise<string>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setMessage(undefined);
    try {
      setMessage(await action());
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return { busy, message, run, clear: () => setMessage(undefined) };
}

export function Library({ likesOnly, onPlay }: { likesOnly: boolean; onPlay: Play }) {
  const { ready, did, rpc } = useAuth();
  const [session, setSession] = useState({ rpc, version: 0 });
  if (session.rpc !== rpc) setSession({ rpc, version: session.version + 1 });
  if (!ready) return <Status loading />;
  if (!did) return <>
    {likesOnly && <Heading main>liked tracks</Heading>}
    <Copy>sign in to see your liked tracks and playlists.</Copy>
    <View style={styles.actions}><Action primary label="Sign in" href="/login" /></View>
  </>;
  return <AccountLibrary key={`${did}:${session.version}`} did={did} likesOnly={likesOnly} onPlay={onPlay} />;
}

type Whole<T> = { items?: T[]; failed?: boolean };
type Source<T> = { peek: (did: string) => T[] | undefined; load: (did: string) => Promise<T[]> };
/** a whole collection from the session's reads, re-read on demand; a re-read keeps what is drawn until the new copy lands */
function useWhole<T>(source: Source<T>, did: string, enabled: boolean) {
  const [value, setValue] = useState<Whole<T>>(() => ({ items: source.peek(did) }));
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    source.load(did).then(items => { if (live) setValue(previous => previous.items === items && !previous.failed ? previous : { items }); }, () => { if (live) setValue(previous => ({ items: previous.items, failed: true })); });
    return () => { live = false; };
  }, [source, did, enabled, version]);
  return { ...value, reload: useCallback(() => setVersion(current => current + 1), []) };
}

function AccountLibrary({ did, likesOnly, onPlay }: { did: string; likesOnly: boolean; onPlay: Play }) {
  const auth = useAuth();
  const pds = usePds();
  const recovery = useCreateRecovery(auth, 'playlist');
  const router = useRouter();
  const [name, setName] = useState('');
  const [hidden, setHidden] = useState(false);
  const onlyYouLists = useOnlyYou(auth);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<string>();
  const mutation = useMutation();
  const loadLikes = useCallback((cursor?: string) => likesOnly
    ? api.actorLikes(did, { limit: 30, cursor })
    : Promise.resolve({ object: 'list' as const, data: [], has_more: false }), [did, likesOnly]);
  const likes = usePages(loadLikes);
  // the overview reads whole collections: the pinned tiles count, play and shuffle all of them
  const allLikes = useWhole(reads.likes, did, !likesOnly);
  const uploads = useWhole(reads.uploads, did, !likesOnly);
  const playlists = useWhole<ListSummary>(reads.playlists, did, !likesOnly);
  const focus = useRef({ visited: false, active: false });
  const reloadLikes = likes.reload;
  const reloadAllLikes = allLikes.reload;
  const reloadUploads = uploads.reload;
  const reloadPlaylists = playlists.reload;
  useFocusEffect(useCallback(() => {
    focus.current.active = true;
    if (focus.current.visited) {
      reloadLikes();
      reloadAllLikes();
      reloadUploads();
      reloadPlaylists();
    }
    focus.current.visited = true;
    return () => { focus.current.active = false; };
  }, [reloadLikes, reloadAllLikes, reloadUploads, reloadPlaylists]));
  function create() {
    void mutation.run(async () => {
      try {
        if (hidden) {
          const list = await playlistSpace(auth).create(name);
          if (getAuth().rpc !== auth.rpc) return '';
          if (auth.did) onlyYou.put(auth.did, list);
          setCreating(false); setName(''); setHidden(false);
          if (focus.current.active) router.push({ pathname: '/playlist/[id]', params: { id: list.id } });
          return 'playlist created.';
        }
        const { uri, status } = await pds.createPlaylist(name);
        if (getAuth().rpc !== auth.rpc) return '';
        setCreating(false); setCreated(uri); setName('');
        if (status === 'indexed' && focus.current.active) router.push({ pathname: '/playlist/[id]', params: { id: playlistIdFromUri(uri) } });
        return messageFor(status, 'playlist created.');
      } finally {
        const pending = await recovery.refresh();
        if (pending.length && getAuth().rpc === auth.rpc) setCreating(false);
      }
    });
  }
  const likedTracks = <>
    <TrackRows tracks={likes.data} onPlay={onPlay} />
    <Status loading={likes.loading} error={likes.error} retry={likes.more} empty={!likes.data.length ? 'no liked tracks yet.' : undefined} />
    {likesOnly && <LoadMore more={likes.cursor} loading={likes.loading} error={likes.error} load={likes.more} />}
  </>;
  if (likesOnly) return <><Heading main>liked tracks</Heading>{likedTracks}</>;
  const newBlocked = recovery.loading || !!recovery.error || !!recovery.operations.length;
  return <>
    <View style={styles.links}><InlineLink href="/playlists">browse playlists</InlineLink></View>
    <View style={styles.pinned}>
      <PinnedCollection liked title="liked tracks" href="/liked" tracks={allLikes.items} failed={allLikes.failed && !allLikes.items} onPlay={onPlay} />
      {uploads.items?.length ? <PinnedCollection title="your uploads" href="/portal" tracks={uploads.items} onPlay={onPlay} /> : null}
    </View>
    <CreateRecovery auth={auth} recovery={recovery} kind="playlist" onDismiss={() => { setCreated(undefined); mutation.clear(); }} />
    <EarlierCreates auth={auth} recovery={recovery} kind="playlist" />
    {!creating && !recovery.operations.length && <>
      <Status empty={mutation.message} />
      {created && <InlineLink standalone href={{ pathname: '/playlist/[id]', params: { id: playlistIdFromUri(created) } }}>open created playlist</InlineLink>}
    </>}
    <AccountSection title={playlists.items ? `playlists · ${onlyYouLists.data.length + playlists.items.length}` : 'playlists'}>
      {onlyYouLists.error ? <Status error={onlyYouLists.error} /> : null}
      {playlists.failed && !playlists.items ? <Status error="could not load your playlists." retry={playlists.reload} /> : null}
      <PlaylistGrid lists={[...onlyYouLists.data, ...(playlists.items ?? [])]} newDisabled={newBlocked} onNew={() => { mutation.clear(); setCreating(true); }} />
    </AccountSection>
    {creating && <Sheet title="new playlist" close={() => { if (!mutation.busy) setCreating(false); }}>
      <Field label="Playlist name" value={name} onChangeText={setName} maxLength={64} editable={!mutation.busy} autoFocus />
      <OnlyYouSwitch value={hidden} onChange={setHidden} allowed={auth.playlistSpaces} disabled={mutation.busy} />
      <Status loading={mutation.busy} error={mutation.message} />
      <View style={styles.actions}>
        <Action primary label="Create playlist" disabled={mutation.busy || !name.trim()} onPress={create} />
        <Action label="Cancel" disabled={mutation.busy} onPress={() => setCreating(false)} />
      </View>
    </Sheet>}
  </>;
}

export function CollectionRows({ list, tracks, onPlay }: { list: ListDetail; tracks: Track[]; onPlay: Play }) {
  const play: Play = (track, queue) => onPlay(track, queue, list.metadata.name ?? 'collection');
  return list.object === 'album' ? <AlbumRows tracks={tracks} onPlay={play} /> : <TrackRows tracks={tracks} onPlay={play} />;
}

const styles = StyleSheet.create({
  group: { gap: 8 },
  wide: { flexBasis: '100%', gap: 8 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  links: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: -4 },
  pinned: { gap: 10 },
  input: { padding: 13, minHeight: 46, borderRadius: 9 },
});
