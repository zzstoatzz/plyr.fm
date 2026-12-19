import { PlainError, sayFailure } from '@plyr/next-core/plain-error';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Image, PixelRatio, Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { trackIdFromUri } from '@plyr/next-core/api';
import { audienceOf } from '@plyr/next-core/access/audience';
import { choiceDownloads, choiceRules, moveBlocked, settleMove } from '@plyr/next-core/access/track-choice';
import { accessProblem, type AccessDraft, type UploadOptions } from '@plyr/next-core/publishing/upload-access';
import { ownerTrackAddress } from '@plyr/next-core/track-access';
import { displayUrl, trackArtwork } from '@plyr/next-core/artwork';
import { api } from '../api-client';
import { NSID } from '../auth-config';
import { getAuth, type Auth } from '../auth-state';
import { useResource } from '../CatalogPieces';
import { Action, Copy, Field } from '../controls';
import { ImageSquare, PencilSimple } from '../icons';
import type { MediaFile } from '../pds';
import { pickArtwork } from './artwork';
import { usePreviewUri } from './preview-uri';
import { useAppearance } from '../appearance';
import { toast } from '../toast';
import { trackMoves } from '../access/track-choice';
import { AccessSection } from './AccessSection';
import { FieldError } from './UploadPieces';
import { privatePds } from './private-pds';
import type { EditorFeedback } from './TrackEditor';

/** an only-you track lives in the private space: its cover and title are rewritten there, and who can listen moves it out */
export function PrivateTrackForm({ id, auth, feedback }: { id: string; auth: Auth; feedback: EditorFeedback }) {
  const theme = useAppearance();
  const rkey = ownerTrackAddress(id)!.rkey;
  const pds = useMemo(() => privatePds(auth), [auth.did, auth.rpc]);
  const load = useCallback(async () => {
    if (ownerTrackAddress(id)?.owner !== auth.did) throw new PlainError('only the artist can edit this track.');
    const found = await pds.track(rkey);
    if (!found) throw new PlainError('couldn’t find this track.');
    return found;
  }, [id, rkey, auth.did, pds]);
  const resource = useResource(load);
  const [title, setTitle] = useState<string>();
  // undefined keeps the current cover, null removes it
  const [artwork, setArtwork] = useState<MediaFile | null>();
  const [edited, setEdited] = useState<NonNullable<typeof resource.data>>();
  const [access, setAccess] = useState<AccessDraft>({ closed: true, ways: [] });
  const [options, setOptions] = useState<UploadOptions>({ listed: true });
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const audience = audienceOf(access);
  const moving = audience !== 'only-you';
  const blocked = moving ? moveBlocked(auth, 'only-you', audience) : undefined;
  const track = edited ?? resource.data;
  const name = title ?? track?.metadata.title ?? '';
  const renamed = !!track && name.trim() !== track.metadata.title;
  const detailsChanged = renamed || artwork !== undefined;
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; feedback.busy(false); feedback.notice(); }; }, [feedback]);
  useEffect(() => { feedback.notice(error ? { message: error } : undefined); }, [error, feedback]);
  const current = () => live.current && getAuth().did === auth.did && getAuth().rpc === auth.rpc;

  async function save() {
    if (!track || busy || (!moving && !detailsChanged)) return;
    if (!name.trim()) { setError('a track needs a title.'); return; }
    setChecked(true);
    const problem = (detailsChanged && !auth.privateEditing ? 'sign in again to edit this track.' : undefined)
      ?? blocked ?? (audience === 'supporters' ? accessProblem(access) : undefined);
    if (problem) { setError(problem); return; }
    setBusy(true); feedback.busy(true); setError(undefined);
    try {
      if (detailsChanged) {
        const saved = await pds.edit(rkey, { ...(renamed ? { title: name } : {}), ...(artwork !== undefined ? { artwork } : {}) });
        if (!current()) return;
        setEdited(saved); setArtwork(undefined); setTitle(undefined);
        if (!moving) {
          feedback.busy(false);
          toast.success('saved.');
          router.replace({ pathname: '/track/[id]', params: { id } });
          return;
        }
      }
      const rules = audience === 'supporters' ? await choiceRules(access) : [];
      const downloads = choiceDownloads(access, options);
      const cid = await trackMoves(auth).move(rkey, 'only-you', audience, rules, { ...(options.listed ? {} : { visibility: 'unlisted' }), ...(downloads ? { downloadPolicy: downloads } : {}) });
      if (!current()) return;
      const uri = `at://${auth.did}/${NSID.track}/${rkey}`;
      const status = await settleMove(api.awaitRecord, uri, cid);
      if (!current()) return;
      feedback.busy(false);
      if (status !== 'indexed') {
        // the track page would say not found until the catalog has it
        toast.success('saved. it shows up on plyr.fm in a moment.');
        router.replace('/portal');
        return;
      }
      toast.success(audience === 'everyone' ? 'anyone can play it now.' : 'saved who can listen.');
      router.replace({ pathname: '/track/[id]', params: { id: trackIdFromUri(uri) } });
    } catch (failure) {
      if (current()) setError(sayFailure(failure, moving ? 'could not change who can listen. try again.' : 'could not save your changes. try again.'));
    } finally { if (current()) { setBusy(false); feedback.busy(false); } }
  }
  const latest = useRef(save);
  latest.current = save;
  const label = busy ? 'Saving…' : 'Save', disabled = busy || !track || (!moving && !detailsChanged);
  useEffect(() => { feedback.save({ label, disabled, onPress: () => void latest.current() }); }, [feedback, label, disabled]);
  useEffect(() => () => feedback.save(), [feedback]);

  const picked = usePreviewUri(artwork ?? null);
  const cover = artwork === null ? undefined : picked ?? (track ? trackArtwork(track) : undefined);
  function changeCover() {
    const choose = () => void pickArtwork().then(file => { if (file && current()) { setArtwork(file); setError(undefined); } })
      .catch(failure => { if (current()) setError(sayFailure(failure, 'could not open cover art.')); });
    if (!cover) return choose();
    Alert.alert('cover', undefined, [
      { text: 'Choose a new cover', onPress: choose },
      // a cover picked here is dropped first; only then does remove take off the saved one
      artwork && track?.media.artwork ? { text: 'Keep current cover', onPress: () => setArtwork(undefined) }
        : { text: 'Remove cover', style: 'destructive', onPress: () => setArtwork(artwork || !track?.media.artwork ? undefined : null) },
      { text: 'Cancel', style: 'cancel' }
    ]);
  }

  if (!track) return resource.error
    ? <><Copy live>{resource.error}</Copy>{!resource.gone && <Action label="Retry loading track" onPress={resource.retry} />}</>
    : <Copy>loading track…</Copy>;
  return <>
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 14 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={cover ? 'Change cover' : 'Add a cover'} disabled={busy || !auth.privateEditing} onPress={changeCover}
        style={({ pressed }) => ({ width: 84, height: 84, borderRadius: 12, overflow: 'hidden', opacity: pressed ? 0.8 : 1,
          backgroundColor: theme.surface, borderWidth: cover ? 0 : 1, borderStyle: 'dashed', borderColor: theme.line, alignItems: 'center', justifyContent: 'center' })}>
        {cover ? <Image source={{ uri: displayUrl(cover, 84, PixelRatio.get()) }} style={{ width: '100%', height: '100%' }} /> : <ImageSquare size={28} color={theme.faint} />}
        <View style={{ position: 'absolute', right: 6, bottom: 6, width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: '#0000008c' }}>
          <PencilSimple size={14} color="#ffffff" />
        </View>
      </Pressable>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Field label="Title" value={name} onChangeText={value => { setTitle(value); setError(undefined); }} maxLength={256} editable={!busy && auth.privateEditing} />
      </View>
    </View>
    {!auth.privateEditing && <><Copy>sign in again to change the cover or title.</Copy>
      <Action label="Sign in again" href={{ pathname: '/login', params: { return_to: `/edit-track/${encodeURIComponent(id)}` } }} /></>}
    {artwork === null && <Copy>the cover will be removed when you save.</Copy>}
    {!name.trim() && <FieldError>a track needs a title.</FieldError>}
    <AccessSection access={access} onChange={next => { setAccess(next); setError(undefined); }} options={options} onOptions={setOptions}
      artist={track.metadata.artist_name || track.artist.profile.display_name || track.artist.profile.handle} title={name || track.metadata.title} artwork={artwork ?? null}
      disabled={busy} checked={checked} selling={false} />
    {blocked && <><FieldError>{blocked}</FieldError>
      <Action label="Sign in again" href={{ pathname: '/login', params: { return_to: `/edit-track/${encodeURIComponent(id)}` } }} /></>}
  </>;
}
