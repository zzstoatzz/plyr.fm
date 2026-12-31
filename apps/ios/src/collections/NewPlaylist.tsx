import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { playlistIdFromUri } from '@plyr/next-core/api';
import { trackArtwork } from '@plyr/next-core/artwork';
import { catalogRuntime } from '@plyr/next-core/catalog/runtime';
import { UNTITLED_PLAYLIST } from '@plyr/next-core/collections/playlist-maker';
import { useInJam } from '../playback-context';
import { tracksContext } from '@plyr/next-core/play-context';
import { useAppearance } from '../appearance';
import { useAuth } from '../auth';
import type { Auth } from '../auth-state';
import { ActionRow } from '../ActionRow';
import { Cover, Status, type Play } from '../CatalogPieces';
import { Copy, inputFontSize, SignInPrompt } from '../controls';
import { BLEED, Chip, HeroBackdrop, PlayPill, Round, TOP, shuffled } from '../HeroPieces';
import { CaretDown, Globe, Lock, MusicNote, PencilSimple, ShareNetwork, Shuffle } from '../icons';
import { CreateRecovery, useCreateRecovery } from '../publishing/CreateRecovery';
import { shareLink } from '../ShareLink';
import { Sheet } from '../Sheet';
import { Text } from '../Text';
import { TrackRows } from '../TrackRows';
import { PlaylistAdd } from './PlaylistAdd';
import { newPlaylist, usePlaylistMaker } from './playlist-making';

const COVER = 104;

/** The playlist's own page from the start: name it, or just add a track, and it's made. */
export function NewPlaylist({ onPlay }: { onPlay: Play }) {
  const auth = useAuth();
  const [session, setSession] = useState({ rpc: auth.rpc, version: 0 });
  if (session.rpc !== auth.rpc) setSession({ rpc: auth.rpc, version: session.version + 1 });
  if (!auth.ready) return <Status loading />;
  if (!auth.did || !auth.rpc) return <SignInPrompt to="/playlist/new">sign in to make a playlist.</SignInPrompt>;
  return <Making key={`${auth.did}:${session.version}`} auth={auth} did={auth.did} onPlay={onPlay} />;
}

function Making({ auth, did, onPlay }: { auth: Auth; did: string; onPlay: Play }) {
  const inJam = useInJam();
  const theme = useAppearance();
  const [maker] = useState(newPlaylist);
  const list = usePlaylistMaker(maker);
  const { tracks, made, saving } = list;
  useEffect(() => maker.keepName, [maker]);
  const [naming, setNaming] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const recovery = useCreateRecovery(auth, 'playlist');
  const { refresh } = recovery;
  // a playlist that couldn't be confirmed says so here, on the way in and after a failed first track
  useEffect(() => { if (!saving && !made) void refresh(); }, [saving, made, refresh]);
  const unconfirmed = made || saving ? [] : recovery.operations.filter(operation => !operation.cid);

  const title = list.name.trim() || UNTITLED_PLAYLIST;
  // an only-you playlist's name never goes to the queue service
  const playLabel = list.onlyYou ? 'playlist' : title;
  const queue = [...tracks];
  const covers = [...new Set(tracks.flatMap(track => trackArtwork(track) ?? []))].slice(0, 4);
  const seconds = tracks.reduce((total, track) => total + (track.metadata.duration_seconds ?? 0), 0);
  const Who = list.onlyYou ? Lock : Globe;
  const who = list.onlyYou ? 'only you' : 'everyone';
  function choose(onlyYou: boolean) { maker.choose(onlyYou); setChoosing(false); }

  return <>
    <View style={styles.hero}>
      {covers[0] ? <HeroBackdrop uri={covers[0]} height={Math.round(TOP + COVER * 2.4)} /> : null}
      <View style={styles.identity}>
        {covers.length === 4 ? <View style={styles.collage}>{covers.map(uri => <Cover key={uri} uri={uri} size={COVER / 2} radius={0} />)}</View>
          : covers[0] ? <Cover uri={covers[0]} size={COVER} radius={12} />
            : <View style={[styles.blank, { borderColor: theme.line }]}><MusicNote size={28} color={theme.faint} /></View>}
        <View style={styles.words}>
          <TextInput accessibilityLabel="playlist name" placeholder="name your playlist" placeholderTextColor={theme.faint} value={list.name} onChangeText={maker.rename} maxLength={64}
            returnKeyType="done" onFocus={() => setNaming(true)} onBlur={() => { setNaming(false); maker.keepName(); }}
            style={[styles.name, { color: theme.text, fontFamily: theme.fontFamily, fontSize: inputFontSize(theme.scale) * 1.45, borderColor: naming || !tracks.length ? theme.accent : 'transparent' }]} />
          <View style={styles.meta}>
            {tracks.length ? <>
              <Chip value={who} />
              <Chip value={String(tracks.length)} label={tracks.length === 1 ? 'track' : 'tracks'} />
              {seconds > 0 ? <Chip value={catalogRuntime(seconds)} /> : null}
            </> : <Pressable accessibilityRole="button" accessibilityLabel={`who can see it: ${who}`} onPress={() => setChoosing(true)}
              style={({ pressed }) => [styles.who, { backgroundColor: theme.raised, opacity: pressed ? 0.7 : 1 }]}>
              <Who size={15} color={theme.muted} />
              <Text style={{ color: theme.text, fontSize: 14 * theme.scale, fontWeight: '600' }}>{who}</Text>
              <CaretDown size={13} color={theme.muted} />
            </Pressable>}
          </View>
        </View>
      </View>
      {tracks.length ? <View style={[styles.controls, theme.large && { flexWrap: 'wrap', justifyContent: 'center' }]}>
        <PlayPill context={tracksContext(queue)} name={title} iconSize={18} start={() => onPlay(queue[0], queue, playLabel)} />
        {tracks.length > 1 && !inJam ? <Round label={`Shuffle ${title}`} onPress={() => { const order = shuffled(queue); onPlay(order[0], order, playLabel); }}><Shuffle size={20} color={theme.text} /></Round> : null}
        {made && !list.onlyYou ? <Round label={`Share ${title}`} onPress={() => void shareLink(`/playlist/${encodeURIComponent(made.id)}`)}><ShareNetwork size={20} color={theme.text} /></Round> : null}
        {made ? <Round label={`Edit ${title}`} disabled={saving} onPress={() => router.replace({ pathname: '/playlist/[id]', params: { id: made.id, edit: '1' } })}><PencilSimple size={20} color={theme.text} /></Round> : null}
      </View> : null}
    </View>
    {tracks.length ? <TrackRows tracks={queue} onPlay={(track, from) => onPlay(track, from, playLabel)} /> : null}
    {unconfirmed.length || recovery.error ? <CreateRecovery auth={auth} recovery={{ ...recovery, operations: unconfirmed, loading: false }} kind="playlist" onDismiss={() => {}}
      finished={operation => router.replace({ pathname: '/playlist/[id]', params: { id: playlistIdFromUri(operation.uri) } })} />
      : <PlaylistAdd did={did} tracks={tracks} name={list.name} onlyYou={list.onlyYou} id={made?.id} add={maker.add} />}
    {choosing ? <Sheet title="who can see it" close={() => setChoosing(false)}>
      <ActionRow icon={Globe} label="everyone" selected={!list.onlyYou} onPress={() => choose(false)} />
      <ActionRow icon={Lock} label="only you" selected={list.onlyYou} disabled={!auth.playlistSpaces} onPress={() => choose(true)} />
      {!auth.playlistSpaces ? <Copy>sign in again to make one only you can see.</Copy> : null}
    </Sheet> : null}
  </>;
}

const styles = StyleSheet.create({
  hero: { marginHorizontal: -BLEED, marginTop: -TOP, paddingHorizontal: BLEED, paddingTop: TOP + 8, gap: 16 },
  identity: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  blank: { width: COVER, height: COVER, borderRadius: 12, borderWidth: 1.5, borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center' },
  collage: { width: COVER, height: COVER, flexDirection: 'row', flexWrap: 'wrap', borderRadius: 12, overflow: 'hidden' },
  words: { flex: 1, minWidth: 0, gap: 10 },
  name: { minHeight: 44, paddingVertical: 4, borderBottomWidth: 1.5, fontWeight: '700', letterSpacing: -0.4 },
  meta: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  who: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 44, paddingHorizontal: 14, borderRadius: 22 },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 10 },
});
