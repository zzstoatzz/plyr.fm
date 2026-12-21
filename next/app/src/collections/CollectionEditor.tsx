import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Image, PixelRatio, Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { sayFailure } from '@plyr/next-core/plain-error';
import type { ListDetail, Track } from '@plyr/next-core/api';
import { collectionArtwork, displayUrl } from '@plyr/next-core/artwork';
import { moveItem } from '@plyr/next-core/behaviors/reorder';
import type { AlbumEntry } from '@plyr/next-core/collections/album-membership';
import { draftChanged, playlistSteps } from '@plyr/next-core/collections/collection-draft';
import { CollectionOrderConflict, CollectionOrderUnconfirmed, type CollectionRevision } from '@plyr/next-core/collections/collection-order';
import { getAuth, type Auth } from '../auth-state';
import { createPds, type MediaFile } from '../pds';
import { useAppearance } from '../appearance';
import { BarButton, Sheet } from '../Sheet';
import { Action, Copy, Field } from '../controls';
import { ActionRow } from '../ActionRow';
import { Text } from '../Text';
import { toast } from '../toast';
import { formatDuration } from '../home-state';
import { ImageSquare, Lock, PencilSimple } from '../icons';
import { WaveLoading } from '../WaveLoading';
import { AccessSheet } from '../access/AccessSheet';
import { pickArtwork } from '../publishing/artwork';
import { usePreviewUri } from '../publishing/preview-uri';
import { AlbumTracks, OwnTrackSearch } from './AlbumTracks';
import { resolveAlbumTracks } from './album-tracks';
import { onlyYou, playlistSpace } from './only-you';

export type EditedCollection = { revision: CollectionRevision; tracks: Track[] };

/**
 * Everything about an album or playlist in one sheet: cover and name, tracks that move by their grip and swipe away,
 * tracks to add (albums), who can listen, delete. One Save writes it all.
 */
export function CollectionEditor({ auth, list, onlyYouList = false, close, saved, accessChanged }: {
  auth: Auth; list: ListDetail;
  /** a playlist kept in the owner's only-you space: no cover, no audience, saved there */
  onlyYouList?: boolean;
  close: () => void;
  /** after a save; only-you playlists pass nothing and reload */
  saved: (edit?: EditedCollection) => void;
  /** who can listen may have changed */
  accessChanged?: () => void;
}) {
  const theme = useAppearance();
  const album = list.object === 'album';
  const noun = album ? 'album' : 'playlist';
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const pds = useMemo(() => createPds(auth), [auth.did, auth.rpc]);
  const ordering = useMemo(() => album ? pds.albumOrganization() : pds.collectionOrder('playlist'), [pds, album]);
  const [revision, setRevision] = useState<CollectionRevision>();
  const [known, setKnown] = useState<Track[]>(() => list.members.flatMap(member => member.track ? [member.track] : []));
  const [entries, setEntries] = useState<AlbumEntry[]>(() => onlyYouList ? list.members.map((_, index) => index) : []);
  const [name, setName] = useState(list.metadata.name ?? '');
  const [artwork, setArtwork] = useState<MediaFile>();
  const [loading, setLoading] = useState(!onlyYouList);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [conflict, setConflict] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [access, setAccess] = useState(false);
  const live = useRef(true);
  const reader = useRef<AbortController | undefined>(undefined);
  useEffect(() => { live.current = true; return () => { live.current = false; reader.current?.abort(); }; }, []);
  const current = useCallback(() => live.current && getAuth().rpc === auth.rpc, [auth.rpc]);

  const load = useCallback(async () => {
    if (onlyYouList) return;
    reader.current?.abort();
    const request = reader.current = new AbortController();
    setLoading(true); setError(undefined);
    try {
      const latest = await ordering.read(list.record.uri);
      const shown = list.members.flatMap(member => member.track ? [member.track] : []);
      const tracks = await resolveAlbumTracks(latest, shown, request.signal);
      if (!current() || reader.current !== request) return;
      setKnown(tracks); setRevision(latest); setEntries(latest.value.items.map((_, index) => index));
      setName(typeof latest.value.name === 'string' ? latest.value.name : list.metadata.name ?? '');
      setArtwork(undefined); setConflict(false); setConfirming(false);
    } catch (failure) {
      if (current() && reader.current === request) setError(sayFailure(failure, `could not load this ${noun}.`));
    } finally { if (current() && reader.current === request) setLoading(false); }
  }, [onlyYouList, ordering, list, current, noun]);
  useEffect(() => { void load(); }, [load]);

  const uriAt = (entry: AlbumEntry) => typeof entry !== 'number' ? entry.record.uri
    : onlyYouList ? list.members[entry]?.subject.uri : revision?.value.items[entry]?.subject.uri;
  const rows = entries.map(entry => {
    const uri = uriAt(entry);
    const track = typeof entry !== 'number' ? entry : known.find(item => item.record.uri === uri);
    const seconds = track?.metadata.duration_seconds;
    return { key: typeof entry === 'number' ? `kept:${entry}` : `added:${uri}`, title: track?.metadata.title ?? 'unavailable track', detail: seconds ? formatDuration(seconds) : undefined };
  });
  const baseCount = onlyYouList ? list.members.length : revision?.value.items.length ?? 0;
  const baseName = onlyYouList ? list.metadata.name ?? '' : typeof revision?.value.name === 'string' ? revision.value.name : list.metadata.name ?? '';
  const ready = onlyYouList || !!revision;
  const changed = ready && draftChanged({ name, entries, cover: !!artwork }, { name: baseName, count: baseCount });
  const locked = busy || conflict || confirming;

  function change(update: (value: AlbumEntry[]) => AlbumEntry[]) { setEntries(update); setError(undefined); }

  async function save() {
    if (!changed || locked || !name.trim()) return;
    setBusy(true); setError(undefined);
    try {
      if (onlyYouList) {
        const space = playlistSpace(auth);
        const rkey = list.record.rkey;
        if (name.trim() !== baseName.trim()) await space.rename(rkey, name);
        const steps = playlistSteps(list.members.map(member => member.subject.uri), entries);
        for (const uri of steps.removed) await space.remove(rkey, uri);
        if (steps.order) await space.reorder(rkey, steps.order);
        if (!current()) return;
        if (auth.did) void onlyYou.open(auth.did, true);
        saved(); close();
        return;
      }
      if (!revision) return;
      const result = album ? await pds.albumOrganization().save(revision, entries, name.trim(), artwork)
        : await pds.collectionOrder('playlist').write(revision, entries.flatMap(entry => typeof entry === 'number' ? [revision.value.items[entry]] : []), name.trim());
      if (!current()) return;
      saved({ revision: result.revision, tracks: [...known, ...entries.filter((entry): entry is Track => typeof entry !== 'number')] });
      if (result.status === 'rejected') toast.error(`saved, but plyr.fm couldn’t show the new ${noun} yet`);
      close();
    } catch (failure) {
      if (!current()) return;
      setConflict(failure instanceof CollectionOrderConflict || failure instanceof CollectionOrderUnconfirmed);
      setError(sayFailure(failure, `could not save this ${noun}. try again.`));
    } finally { if (live.current) setBusy(false); }
  }

  async function remove() {
    if (busy) return;
    setBusy(true); setError(undefined);
    try {
      if (onlyYouList) {
        await playlistSpace(auth).delete(list.record.rkey);
        if (!current()) return;
        if (auth.did) onlyYou.drop(auth.did, list.id);
        close(); router.back();
        return;
      }
      const status = await pds.deleteCollection(list.record.uri, list.object, revision?.cid);
      if (!current()) return;
      toast.success(`deleted "${list.metadata.name ?? noun}"`);
      close();
      if (status === 'deleted' || status === 'absent') router.replace('/library');
    } catch (failure) {
      if (!current()) return;
      setConfirming(false);
      setConflict(failure instanceof CollectionOrderConflict);
      setError(sayFailure(failure, `could not delete this ${noun}. try again.`));
    } finally { if (live.current) setBusy(false); }
  }

  function leave() {
    if (busy) return;
    if (!changed) return close();
    Alert.alert('discard your changes?', undefined, [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: close },
    ]);
  }

  function chooseCover() {
    void pickArtwork().then(file => { if (file && current()) setArtwork(file); })
      .catch(failure => { if (current()) setError(sayFailure(failure, 'could not open that image.')); });
  }
  const picked = usePreviewUri(artwork ?? null);
  const cover = picked ?? collectionArtwork(list);
  const selected = entries.flatMap(entry => { const uri = uriAt(entry); return uri ? [uri] : []; });

  return <Sheet title={`edit ${noun}`} close={leave} bar={{
    leading: <BarButton label="Cancel" onPress={leave} />,
    trailing: <BarButton strong label={busy && !confirming ? 'Saving…' : 'Save'} disabled={!changed || locked || !name.trim()} onPress={() => void save()} />,
  }} notice={error ? <>
    <Copy live>{error}</Copy>
    {conflict && <Action label={`Reload the latest ${noun}`} disabled={busy} onPress={() => void load()} />}
  </> : undefined}>
    {loading ? <WaveLoading label={`Loading ${noun}`} /> : !ready ? <Action label={`Retry loading ${noun}`} onPress={() => void load()} /> : <>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 14 }}>
        {album && <Pressable accessibilityRole="button" accessibilityLabel={cover ? 'Change cover' : 'Add a cover'} disabled={locked} onPress={chooseCover}
          style={({ pressed }) => ({ width: 84, height: 84, borderRadius: 12, overflow: 'hidden', opacity: pressed ? 0.8 : 1,
            backgroundColor: theme.surface, borderWidth: cover ? 0 : 1, borderStyle: 'dashed', borderColor: theme.line, alignItems: 'center', justifyContent: 'center' })}>
          {cover ? <Image source={{ uri: picked ?? displayUrl(cover, 84, PixelRatio.get()) }} style={{ width: '100%', height: '100%' }} /> : <ImageSquare size={28} color={theme.faint} />}
          <View style={{ position: 'absolute', right: 6, bottom: 6, width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: '#0000008c' }}>
            <PencilSimple size={14} color="#ffffff" />
          </View>
        </Pressable>}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Field label={album ? 'Album name' : 'Playlist name'} value={name} onChangeText={setName} maxLength={64} editable={!locked} />
        </View>
      </View>
      {!name.trim() && <Copy>{`a ${noun} needs a name.`}</Copy>}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginTop: 4 }}>
        <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale, fontWeight: '700' }}>{`tracks · ${entries.length}`}</Text>
        {entries.length > 1 && <Text style={{ color: theme.faint, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale }}>hold the grip to move</Text>}
      </View>
      {entries.length ? <AlbumTracks entries={rows} disabled={locked}
        move={(from, to) => change(value => moveItem(value, from, to))}
        remove={index => change(value => value.filter((_, position) => position !== index))} />
        : <Copy>{album ? 'no tracks yet. add some below.' : 'no tracks left. save to empty this playlist.'}</Copy>}
      {album && auth.did && <OwnTrackSearch did={auth.did} selected={selected} disabled={locked || entries.length >= 500}
        add={track => { setKnown(value => [...value, track]); change(value => [...value, track]); }} />}
      {!onlyYouList && <ActionRow icon={Lock} label="who can listen" disabled={busy} onPress={() => setAccess(true)} />}
      {confirming ? <View style={{ gap: 8, marginTop: 8 }}>
        <Copy live>{album ? 'delete this album? its tracks stay published.' : 'delete this playlist? the tracks in it stay where they are.'}</Copy>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Action primary destructive label={busy ? 'Deleting…' : 'Delete it'} disabled={busy} onPress={() => void remove()} />
          <Action label={`Keep ${noun}`} disabled={busy} onPress={() => setConfirming(false)} />
        </View>
      </View> : <View style={{ alignItems: 'center', marginTop: 8 }}>
        <Action destructive label={`Delete ${noun}`} disabled={busy} onPress={() => setConfirming(true)} />
      </View>}
    </>}
    {access && <AccessSheet close={() => { setAccess(false); accessChanged?.(); if (!changed) void load(); }} leave={close} subject={{ noun, tracks: known, skey: list.record.rkey,
      returnTo: `/${noun}/${list.id}` }} />}
  </Sheet>;
}
