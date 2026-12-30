import { useAppearance } from './appearance';
import { Check, ListPlus, Plus, DotsThree as Ellipsis } from './icons';
import { accessLabel } from '@plyr/next-core/access/label';
import { isOpen } from '@plyr/next-core/access/policy';
import { AUDIO_SPACE_TYPE } from './auth-config';
import { EditTrackButton } from './EditTrackButton';
import { ownerTrackAddress } from '@plyr/next-core/track-access';
import { useAuth } from './auth';
import { getAuth } from './auth-state';
import { privatePds } from './publishing/private-pds';
import { useTrackAddress } from './track-address';
import { PrivateTrackDelete } from './publishing/PrivateTrackDelete';
import { pressLabel, tracksContext } from '@plyr/next-core/play-context';
import { catalogChanged } from '@plyr/next-core/catalog/changes';
import { router, useFocusEffect, useLocalSearchParams, useNavigation } from 'expo-router';
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';
import { ScrollEdgeProvider, useScrollEdge } from './behaviors/scroll-edge';
import { PauseGlyph as PauseIcon, PlayGlyph as PlayIcon } from './PlayerGlyph';
import { api } from './api-client';
import { spacePlaylists } from './collections/only-you';
import { OnlyYouPlaylist } from './collections/OnlyYouPlaylist';
import { type Track } from '@plyr/next-core/api';
import {
  Status,
  useResource, type Play, type TrackActions,
} from './CatalogPieces';
import { Search } from './Search';
import { PlaylistsBrowse } from './PlaylistsBrowse';
import { Home } from './Home';
import { CollectionHero } from './CollectionHero';
import { TrackPresentation } from './TrackPresentation';
import { ShareAt, TrackNotes, TrackRelated } from './TrackPageExtras';
import { TrackComments } from './TrackComments';
import { PlayerControl } from './PlayerControl';
import { usePlaybackActions } from './playback';
import { useInJam, usePlayContext } from './playback-context';
import { TrackLikes } from './TrackLikes';
import { TrackMentions } from './TrackMentions';
import { trackMentions } from './track-extras';
import { InlineLink, pageFrame, Copy, PageScrollProvider, usePageScrollHost } from './controls';
import { ArtistProfile } from './ArtistProfile';
import { ShareLink, shareLink } from './ShareLink';
import { TrackMenu } from './TrackMenu';
import { usePlayCount } from './use-play-count';
import { CollectionRows, Library } from './AccountCatalog';
import { CollectionEditor } from './collections/CollectionEditor';
import { NewPlaylist } from './collections/NewPlaylist';
import { PlaylistAdd } from './collections/PlaylistAdd';
import { useAdding } from './collections/playlist-making';
import { useCollectionOrder } from './collections/use-collection-order';
import { offerFor, supportLink } from '@plyr/next-core/selling';
import { useSeller } from './selling/use-selling';
import { TrackSelling } from './selling/TrackSelling';
import { BlockedNotice } from './moderation/BlockedNotice';
import { useBlocked } from './moderation/blocking';


function TrackPlayCount({ track }: { track: Track }) {
  const count = usePlayCount(track.id, track.metrics.play_count);
  return <Copy>{count} {count === 1 ? 'play' : 'plays'}</Copy>;
}

function TrackDetail({ id: opened, onPlay, onEnqueue, trackActions }: {
  id: string; onPlay: Play; onEnqueue: (track: Track) => void; trackActions?: TrackActions;
}) {
  const account = useAuth();
  const { id, find } = useTrackAddress(opened);
  const address = ownerTrackAddress(id);
  const rkey = address?.rkey;
  const owner = address?.owner === account.did ? account.did : null;
  const rpc = owner ? account.rpc : null;
  const pds = useMemo(() => owner && rpc ? privatePds(account) : undefined, [owner, rpc]);
  const load = useCallback(async () => {
    if (!rkey) {
      // asked for beside the track, so the button is there when the page is instead of pushing it down after
      if (id.startsWith('trk_')) void trackMentions.load(id).catch(() => {});
      return await find(() => api.track(id));
    }
    return pds ? (await find(() => pds.track(rkey))) ?? null : null;
  }, [id, rkey, pds, find]);
  const result = useResource(load, 0, true);
  // coming back from edit track shows what changed
  const focus = useRef({ visited: false, revisit: result.revisit });
  focus.current.revisit = result.revisit;
  useFocusEffect(useCallback(() => {
    if (focus.current.visited) focus.current.revisit();
    focus.current.visited = true;
  }, []));
  const inJam = useInJam();
  const { state, does, pause: playing, press } = usePlayContext(tracksContext(result.data ? [result.data] : []));
  const loadPending = useCallback(async () => pds ? await pds.pending() : [], [pds]);
  const pending = useResource(loadPending);
  const loadCollection = useCallback(async () => pds ? await (await pds.list()).covered : [], [pds]);
  const collection = useResource(loadCollection);
  const navigation = useNavigation();
  const track = result.data;
  const player = usePlaybackActions();
  const [actionsOpen, setActionsOpen] = useState(false);
  const { large } = useAppearance();
  const blocked = useBlocked();
  if (rkey && (!account.ready || !owner || !rpc || track === null || track && track.artist.did !== owner)) {
    return account.ready ? <Status error="couldn't find this track." /> : <Status loading />;
  }
  if (!track) return <Status loading={!result.error} error={result.error} retry={result.gone ? undefined : result.retry} />;
  if (pds) {
    const loaded = collection.data ?? [];
    const queue = loaded.some(item => item.record.uri === track.record.uri) ? loaded : [track, ...loaded];
    const opening = state === 'idle' && !collection.data && !collection.error;
    const waiting = !!pending.data?.some(upload => upload.uri === track.record.uri);
    return <TrackPresentation track={track}
      controls={<PlayerControl primary large glow={playing} icon={playing ? PauseIcon : PlayIcon} label={playing ? 'Pause' : 'Play'}
        busy={state === 'starting' || opening} onPress={() => { if (!opening) press(() => onPlay(track, queue)); }} />}
      stats={<Copy>only you</Copy>}
      utilities={waiting
        ? <InlineLink href={{ pathname: '/upload', params: { visibility: 'only-you' } }}>finish upload</InlineLink>
        : pending.error ? <Status error={pending.error} retry={pending.retry} />
          : pending.data && <><EditTrackButton id={track.id} /><PrivateTrackDelete compact key={track.record.uri} track={track} auth={account} deletion={pds.deletion} deleted={() => {
            if (getAuth().rpc !== rpc) return;
            player.forgetPrivateTrack(track.record.uri);
            catalogChanged(track.artist.did, 'tracks');
            if (navigation.isFocused()) router.dismissTo('/portal');
          }} /></>} />;
  }
  const mine = account.did === track.artist.did;
  // held to the edges: the number and faces grow away from the heart, which never moves under a finger.
  // at large text sizes play takes a line of its own, and these two share the next one
  const side: ViewStyle = { flexGrow: 1, flexShrink: 1, flexBasis: large ? '40%' : 0 };
  const likes = <View style={[side, { alignItems: 'flex-start' }]}><TrackLikes faces={3} track={track} /></View>;
  if (blocked.has(track.artist.did)) return <BlockedNotice did={track.artist.did} name={track.artist.profile.display_name || track.artist.profile.handle} />;
  return <>
    <TrackPresentation track={track}
      controls={<>
        {!large && likes}
        <View style={{ ...(large ? { width: '100%' } : { flex: 1 }), alignItems: 'center' }}><PlayerControl primary large glow={playing} icon={{ play: PlayIcon, pause: PauseIcon, add: Plus, added: Check }[does]}
          label={does === 'pause' ? 'Pause' : does === 'play' ? 'Play' : pressLabel(does, track.metadata.title)}
          busy={state === 'starting'}
          onPress={() => press(() => onPlay(track))} /></View>
        {large && likes}
        <View style={[side, { alignItems: 'flex-end' }]}>{!inJam && <PlayerControl icon={ListPlus} label="Add to queue" onPress={() => onEnqueue(track)} />}</View>
      </>}
      stats={<><TrackPlayCount track={track} /><TrackMentions id={track.id} /></>}
      byline={mine && !isOpen(track) ? accessLabel(track, AUDIO_SPACE_TYPE) : undefined}
      utilities={<>
        <ShareLink compact path={`/track/${encodeURIComponent(track.id)}`} />
        {mine && <EditTrackButton id={track.id} />}
        <PlayerControl icon={Ellipsis} label="More" onPress={() => setActionsOpen(true)} />
        <ShareAt track={track} />
      </>}
      access={<TrackSelling track={track} viewer={account.did} />}
      comments={<TrackComments track={track} />}
      notes={<TrackNotes track={track} onPlay={onPlay} />}
      related={<TrackRelated track={track} onPlay={onPlay} />} />
    {actionsOpen && <TrackMenu track={track} close={() => setActionsOpen(false)} actions={trackActions?.(track)} />}
  </>;
}

function Collection({ id, album, edit, onPlay }: { id: string; album: boolean; edit: boolean; onPlay: Play }) {
  const load = useCallback(() => album ? api.album(id) : api.playlist(id), [id, album]);
  const result = useResource(load, 0, true);
  const { list: known, saved } = useCollectionOrder(result.data);
  const seller = useSeller(known?.owner.did);
  const player = usePlaybackActions();
  const auth = useAuth();
  const mine = !!auth.did && auth.did === known?.owner.did;
  const { list, maker, saving, edited } = useAdding(known, { mine: mine && !!auth.rpc, reread: result.retry });
  const [editing, setEditing] = useState(edit);
  // a new session for the same account starts the editor over
  const [session, setSession] = useState({ rpc: auth.rpc, version: 0 });
  if (session.rpc !== auth.rpc) setSession({ rpc: auth.rpc, version: session.version + 1 });
  const focus = useRef({ visited: false, revisit: result.revisit });
  focus.current.revisit = result.revisit;
  useFocusEffect(useCallback(() => {
    if (focus.current.visited) focus.current.revisit();
    focus.current.visited = true;
  }, []));
  if (!known || !list) return <Status loading={!result.error} error={result.error} retry={result.gone ? undefined : result.retry} />;
  const tracks = list.members.flatMap((member) => member.track ? [member.track] : []);
  const title = list.metadata.name ?? (album ? 'album' : 'playlist');
  const missing = known.metrics.member_count - known.members.filter(member => member.track).length;
  return <>
    <CollectionHero list={list} tracks={tracks} title={title}
      offer={offerFor(seller, [list.record.uri])} support={supportLink(seller)}
      onPlay={(track, queue) => onPlay(track, queue, title)}
      onEnqueue={() => player.enqueueAll(tracks, title)}
      onShare={() => void shareLink(`/${album ? 'album' : 'playlist'}/${encodeURIComponent(id)}`)}
      onEdit={mine ? () => setEditing(true) : undefined} editDisabled={saving} />
    {missing > 0 && <Copy>{!tracks.length
      ? `${missing === 1 ? 'the track in this ' : 'the tracks in this '}${album ? 'album' : 'playlist'} ${missing === 1 ? 'was' : 'were'} deleted or can't be loaded right now.`
      : `${missing} no longer available.`}</Copy>}
    <CollectionRows list={list} tracks={tracks} onPlay={onPlay} />
    {maker && !editing && <PlaylistAdd key={list.record.uri} did={list.owner.did} tracks={tracks} name={title} onlyYou={false} id={list.id} add={maker.add} />}
    {editing && mine && <CollectionEditor key={`${auth.did}:${session.version}`} auth={auth} list={list} close={() => setEditing(false)} accessChanged={result.retry}
      saved={edit => { if (!edit || getAuth().rpc !== auth.rpc) return; saved(edit.revision, edit.tracks); edited(); result.retry(); }} />}
  </>;
}

export type CatalogScreen = 'home' | 'search' | 'playlists' | 'track' | 'album' | 'playlist' | 'new-playlist' | 'artist' | 'library' | 'liked';

export function Catalog({
  screen, onPlay, onEnqueue, trackActions,
}: { screen: CatalogScreen; onPlay: Play; onEnqueue: (track: Track) => void; trackActions?: TrackActions }) {
  const colors = useAppearance();
  const { id, handle, edit } = useLocalSearchParams<{ id?: string; handle?: string; edit?: string }>();
  const scroll = useScrollEdge();
  const host = usePageScrollHost();
  let content: ReactNode;
  if (screen === 'home') return <Home onPlay={onPlay} />;
  else if (screen === 'search') content = <Search onPlay={onPlay} />;
  else if (screen === 'playlists') content = <PlaylistsBrowse />;
  else if (screen === 'new-playlist') content = <NewPlaylist onPlay={onPlay} />;
  else if (screen === 'library' || screen === 'liked') content = <Library likesOnly={screen === 'liked'} onPlay={onPlay} />;
  else if (screen === 'track' && id) content = <TrackDetail key={id} id={id} onPlay={onPlay} onEnqueue={onEnqueue} trackActions={trackActions} />;
  else if ((screen === 'album' || screen === 'playlist') && id) {
    const address = screen === 'playlist' ? spacePlaylists.parseId(id) : undefined;
    content = address ? <OnlyYouPlaylist key={id} owner={address.owner} rkey={address.rkey} edit={!!edit} onPlay={onPlay} />
      : <Collection key={id} id={id} album={screen === 'album'} edit={!!edit} onPlay={onPlay} />;
  } else if (screen === 'artist' && handle) content = <ArtistProfile key={handle} handle={handle} onPlay={onPlay} />;
  else content = <Copy>this catalog link is incomplete.</Copy>;
  return <ScrollView {...scroll.props} ref={host.ref} scrollEnabled={!host.dragging}
    onScroll={event => { host.track.onScroll(event); scroll.props.onScroll(event); }}
    onContentSizeChange={(width, height) => { host.track.onContentSizeChange(width, height); scroll.props.onContentSizeChange(width, height); }}
    onLayout={event => { host.track.onLayout(event); scroll.props.onLayout(event); }}
    style={{ flex: 1, backgroundColor: colors.background }} contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" keyboardDismissMode={screen === 'search' || screen.endsWith('playlist') ? 'on-drag' : undefined} scrollToOverflowEnabled={screen.endsWith('playlist')} automaticallyAdjustKeyboardInsets>
    <PageScrollProvider value={host.page}><ScrollEdgeProvider edge={scroll.edge}><View style={styles.page}>{content}</View></ScrollEdgeProvider></PageScrollProvider>
  </ScrollView>;
}

const styles = StyleSheet.create({
  page: { ...pageFrame, paddingTop: 16, paddingBottom: 32, gap: 16 },
});
