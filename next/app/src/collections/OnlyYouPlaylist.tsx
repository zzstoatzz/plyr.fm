import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import type { ListDetail } from '@plyr/next-core/api';
import { sayFailure } from '@plyr/next-core/plain-error';
import { useAppearance } from '../appearance';
import { useAuth } from '../auth';
import { getAuth, type Auth } from '../auth-state';
import { Status, useResource, type Play } from '../CatalogPieces';
import { CollectionHero } from '../CollectionHero';
import { Action, Copy, Field } from '../controls';
import { ArrowCounterClockwise, X } from '../icons';
import { usePlayback } from '../playback-context';
import { Sheet } from '../Sheet';
import { Text } from '../Text';
import { TrackRows } from '../TrackRows';
import { onlyYou, onlyYouDetail, playlistSpace } from './only-you';

// the play label goes to plyr.fm's queue service, so an only-you playlist's name never does
const PLAY_LABEL = 'playlist';

/** an only-you playlist, read by its owner's own app from their own space; anyone else gets not-found */
export function OnlyYouPlaylist({ owner, rkey, onPlay }: { owner: string; rkey: string; onPlay: Play }) {
  const auth = useAuth();
  if (!auth.ready) return <Status loading />;
  if (auth.did !== owner || !auth.rpc) return <Copy>we couldn’t find that playlist.</Copy>;
  return <Owned key={String(auth.did)} auth={auth} rkey={rkey} onPlay={onPlay} />;
}

function Owned({ auth, rkey, onPlay }: { auth: Auth; rkey: string; onPlay: Play }) {
  // null is gone; keyed by account and session, not every auth update
  const { did, rpc } = auth;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(() => onlyYouDetail(auth, rkey).then(found => found ?? null), [did, rpc, rkey]);
  const result = useResource(load, 0, true);
  const player = usePlayback();
  const [editing, setEditing] = useState(false);
  const focus = useRef({ visited: false, retry: result.retry });
  focus.current.retry = result.retry;
  useFocusEffect(useCallback(() => {
    if (focus.current.visited) focus.current.retry();
    focus.current.visited = true;
  }, []));
  if (result.data === undefined && !result.error) return <Status loading />;
  const list = result.data;
  if (!list) return result.error ? <Status error={result.error} retry={result.retry} /> : <Copy>this playlist is gone.</Copy>;
  const tracks = list.members.flatMap(member => member.track ? [member.track] : []);
  const title = list.metadata.name ?? 'playlist';
  const missing = list.metrics.member_count - tracks.length;
  return <>
    <CollectionHero list={list} tracks={tracks} title={title} onlyYou
      onPlay={(track, queue) => onPlay(track, queue, PLAY_LABEL)}
      onEnqueue={() => player.enqueueAll(tracks, PLAY_LABEL)} />
    {missing > 0 && <Copy>{missing} no longer available.</Copy>}
    <Action label="Edit playlist" onPress={() => setEditing(true)} />
    <TrackRows tracks={tracks} onPlay={(track, queue) => onPlay(track, queue, PLAY_LABEL)} />
    {!list.members.length && <Copy>no tracks yet. add some from any track’s menu.</Copy>}
    {editing && <Editor auth={auth} list={list} close={() => setEditing(false)} saved={() => { setEditing(false); result.retry(); }} />}
  </>;
}

function Editor({ auth, list, close, saved }: { auth: Auth; list: ListDetail; close: () => void; saved: () => void }) {
  const theme = useAppearance();
  const router = useRouter();
  const [name, setName] = useState(list.metadata.name ?? '');
  const [removed, setRemoved] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const pds = playlistSpace(auth);
  const rkey = list.record.rkey;
  const current = () => getAuth().rpc === auth.rpc;
  const changed = name.trim() !== (list.metadata.name ?? '') || removed.length > 0;

  async function run(work: () => Promise<void>, fallback: string) {
    setBusy(true);
    setError(undefined);
    try { await work(); }
    catch (failure) { if (current()) setError(sayFailure(failure, fallback)); }
    finally { if (current()) setBusy(false); }
  }
  const save = () => run(async () => {
    if (name.trim() !== (list.metadata.name ?? '')) await pds.rename(rkey, name);
    for (const uri of removed) await pds.remove(rkey, uri);
    if (!current()) return;
    if (auth.did) void onlyYou.open(auth.did, true);
    saved();
  }, 'could not save this playlist. try again.');
  const remove = () => run(async () => {
    await pds.delete(rkey);
    if (!current()) return;
    if (auth.did) onlyYou.drop(auth.did, list.id);
    close();
    router.back();
  }, 'could not delete this playlist. try again.');

  return <Sheet title="edit playlist" close={() => { if (!busy) close(); }}>
    <Field label="Playlist name" value={name} onChangeText={setName} maxLength={64} editable={!busy} />
    {list.members.map(member => {
      const gone = removed.includes(member.subject.uri);
      const label = member.track?.metadata.title ?? 'track unavailable';
      return <View key={member.position} style={[styles.row, { borderColor: theme.border }]}>
        <Text numberOfLines={1} style={{ flex: 1, color: gone ? theme.faint : theme.text, textDecorationLine: gone ? 'line-through' : 'none', fontSize: 15 * theme.scale }}>{label}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={gone ? `keep ${label}` : `remove ${label}`} disabled={busy} hitSlop={8}
          onPress={() => setRemoved(gone ? removed.filter(uri => uri !== member.subject.uri) : [...removed, member.subject.uri])}>
          {gone ? <ArrowCounterClockwise size={20} color={theme.muted} /> : <X size={20} color={theme.muted} />}
        </Pressable>
      </View>;
    })}
    {error ? <Status error={error} /> : null}
    <View style={styles.actions}>
      <Action primary label={busy ? 'Saving…' : 'Save'} disabled={busy || !changed || !name.trim()} onPress={() => void save()} />
      <Action label="Cancel" disabled={busy} onPress={close} />
      <Action destructive label={confirming ? 'Delete it for good' : 'Delete playlist'} disabled={busy} onPress={() => confirming ? void remove() : setConfirming(true)} />
    </View>
  </Sheet>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44, borderBottomWidth: StyleSheet.hairlineWidth },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
});
