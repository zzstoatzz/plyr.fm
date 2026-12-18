import { PlainError, sayFailure } from '@plyr/next-core/plain-error';
import { router, useIsFocused, useNavigation } from 'expo-router';
import { toast } from '../toast';
import { deletedScreens } from './deleted-screens';
import { confirmTrackDelete } from './confirm-delete';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Image, PixelRatio, Pressable, View } from 'react-native';
import { api } from '../api-client';
import { useAuth } from '../auth';
import { getAuth, type Auth } from '../auth-state';
import { useResource } from '../CatalogPieces';
import { BarButton, Sheet } from '../Sheet';
import { Action, Copy, Field } from '../controls';
import { pickMedia } from '../media-picker';
import { uploadQueue } from './upload-queue';
import { createPds, TrackRevisionConflict, type MediaFile } from '../pds';
import { isOpen } from '@plyr/next-core/access/policy';
import { recordTags } from '@plyr/next-core/publishing/track-tags';
import { TagsField } from './TagsField';
import { ContentLabels } from './ContentLabels';
import { recordSelfLabels } from '@plyr/next-core/content-labels';
import { Chip, clock, FieldError } from './UploadPieces';
import { displayUrl, trackArtwork } from '@plyr/next-core/artwork';
import { ImageSquare, PencilSimple, Waveform } from '../icons';
import { useAppearance } from '../appearance';
import { Text } from '../Text';
import { usePreviewUri } from './preview-uri';
import { pickArtwork } from './artwork';
import { canReplaceTrackAudio, validateReplacementAudio, TrackWriteUnconfirmed } from '@plyr/next-core/publishing/track-audio';
import { audienceOf } from '@plyr/next-core/access/audience';
import { choiceChanged, choiceDownloads, choiceRules, moveBlocked, moveWarning, settleMove, trackChoice } from '@plyr/next-core/access/track-choice';
import { describePolicy } from '@plyr/next-core/access/policy';
import { accessProblem, type AccessDraft, type UploadOptions } from '@plyr/next-core/publishing/upload-access';
import { ownerTrackAddress } from '@plyr/next-core/track-access';
import { AUDIO_SPACE_TYPE } from '../auth-config';
import { listPolicies } from '../access/policy-pds';
import { trackIdAfter, trackMoves } from '../access/track-choice';
import { RevealContext } from '../behaviors/keep-in-view';
import { AccessSection } from './AccessSection';
import { PrivateTrackForm } from './PrivateTrackForm';

function close(id: string) { router.canGoBack() ? router.back() : router.replace({ pathname: '/track/[id]', params: { id } }); }

type EditorNotice = { message: string; reload?: () => void };
type SaveAction = { label: string; disabled: boolean; onPress: () => void };
export type EditorFeedback = { busy: (value: boolean) => void; notice: (value?: EditorNotice) => void; save: (value?: SaveAction) => void };

export function TrackEditor({ id, section }: { id: string; /** a section to open at, like who-can-listen */ section?: string }) {
  const auth = useAuth();
  const [session, setSession] = useState({ rpc: auth.rpc, version: 0 });
  if (session.rpc !== auth.rpc) setSession({ rpc: auth.rpc, version: session.version + 1 });
  const key = `${id}:${auth.did}:${session.version}`;
  const owner = useRef({ key, busy: false });
  if (owner.current.key !== key) owner.current = { key, busy: false };
  const [notice, setNotice] = useState<{ key: string; value?: EditorNotice }>();
  const [save, setSave] = useState<{ key: string; value?: SaveAction }>();
  const feedback = useMemo<EditorFeedback>(() => ({
    busy(value) { if (owner.current.key === key) owner.current.busy = value; },
    notice(value) { if (owner.current.key === key) setNotice({ key, value }); },
    save(value) { if (owner.current.key === key) setSave({ key, value }); }
  }), [key]);
  const message = notice?.key === key ? notice.value : undefined;
  const action = save?.key === key ? save.value : undefined;
  const leave = () => { if (!owner.current.busy) close(id); };
  // A Modal outlives its screen losing focus, so the sheet must follow the route or it floats over other tabs.
  const focused = useIsFocused();
  const navigation = useNavigation();
  const deleted = useCallback((title: string) => {
    toast.success(`deleted "${title}"`);
    const state = navigation.getState();
    const count = state ? deletedScreens(state, id) : 1;
    if (state && count > 0 && count < state.routes.length) { router.dismiss(count); return; }
    if (router.canDismiss()) router.dismissAll();
    router.replace('/portal');
  }, [navigation, id]);
  return <Sheet title="edit track" close={leave} visible={focused} bar={{
    leading: <BarButton label="Cancel" onPress={leave} />,
    trailing: action && <BarButton strong label={action.label} disabled={action.disabled} onPress={action.onPress} />
  }} notice={message ? <>
    <Copy live>{message.message}</Copy>
    {message.reload && <Action label="Discard draft and reload" onPress={message.reload} />}
  </> : undefined}>
    {ownerTrackAddress(id) ? <PrivateTrackForm key={key} id={id} auth={auth} feedback={feedback} />
      : <EditorSession key={key} id={id} auth={auth} feedback={feedback} deleted={deleted} reveal={section === 'who-can-listen'} />}
  </Sheet>;
}

function EditorSession({ id, auth, feedback, deleted, reveal }: { id: string; auth: Auth; feedback: EditorFeedback; deleted: (title: string) => void; reveal: boolean }) {
  const pds = useMemo(() => createPds(auth), [auth.did, auth.rpc]);
  const load = useCallback(async () => {
    const track = await api.track(id);
    if (track.artist.did !== auth.did) throw new PlainError('only the artist can edit this track.');
    const revision = await pds.myTrack(track.record.uri);
    const choice = await trackChoice(track, revision.value, AUDIO_SPACE_TYPE, space => listPolicies(track.artist.did, space));
    return { track, revision, choice, tags: recordTags(revision.value.tags) };
  }, [id, auth.did, pds]);
  const resource = useResource(load);
  const retry = useRef(resource.retry);
  retry.current = resource.retry;
  const reload = useCallback(() => retry.current(), []);
  if (resource.data) return <TrackForm key={resource.data.revision.cid} auth={auth} data={resource.data} reload={reload} feedback={feedback} deleted={deleted} reveal={reveal} />;
  return <>
    {resource.error ? <><Copy live>{resource.error}</Copy>{!resource.gone && <Action label="Retry loading track" onPress={resource.retry} />}</>
      : <Copy>loading track…</Copy>}
  </>;
}

type Data = { track: Awaited<ReturnType<typeof api.track>>; revision: Awaited<ReturnType<ReturnType<typeof createPds>['myTrack']>>; choice: Awaited<ReturnType<typeof trackChoice>>; tags?: string[] };

function TrackForm({ auth, data, reload, feedback, deleted: leaveDeleted, reveal }: { auth: Auth; data: Data; reload: () => void; feedback: EditorFeedback; deleted: (title: string) => void; reveal: boolean }) {
  const { track, revision, choice } = data;
  const text = (key: string) => {
    const value = revision.value[key];
    return typeof value === 'string' ? value : '';
  };
  const [title, setTitle] = useState(text('title'));
  const [album, setAlbum] = useState(text('album'));
  const [description, setDescription] = useState(text('description'));
  const [tags, setTags] = useState((data.tags ?? []).join('\n'));
  const [tagsEdited, setTagsEdited] = useState(false);
  const [explicit, setExplicit] = useState(() => recordSelfLabels(revision.value).includes('explicit'));
  const [sexual, setSexual] = useState(() => recordSelfLabels(revision.value).includes('sexual'));
  const [artwork, setArtwork] = useState<MediaFile | null>();
  const [audio, setAudio] = useState<MediaFile>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [access, setAccess] = useState<AccessDraft>(choice.access);
  const [options, setOptions] = useState<UploadOptions>(choice.options);
  const [checked, setChecked] = useState(false);
  const audience = audienceOf(access);
  const moving = choiceChanged(choice, access);
  const blocked = moving ? moveBlocked(auth, choice.audience, audience) : undefined;
  // the details save before a move, so a move that fails retries against the record as it is now
  const latestRevision = useRef(revision);
  // plyr.fm storage serves the file openly, so a track kept there can only be open
  const plyrStorage = typeof revision.value.audioUrl === 'string' && !revision.value.audioBlob && !revision.value.audioSpace;
  const warning = moveWarning(track, choice.audience, audience, choice.access.ways.some(way => way.kind === 'supporter' || way.kind === 'purchase'));
  const scrollTo = useContext(RevealContext);
  const revealed = useRef(!reveal);
  const live = useRef(true), locked = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; feedback.busy(false); feedback.notice(); }; }, [feedback]);
  useEffect(() => { feedback.notice(error ? { message: error, reload: conflict ? reload : undefined } : undefined); }, [error, conflict, reload, feedback]);
  const current = () => live.current && getAuth().did === auth.did && getAuth().rpc === auth.rpc;

  async function save(deleting: boolean) {
    if (!current() || locked.current || saved || conflict) return;
    locked.current = true;
    feedback.busy(true);
    setBusy(true); setDeleting(deleting); setError(undefined);
    try {
      const pds = createPds(auth);
      if (deleting) {
        // The record is gone from the PDS once this resolves; the catalog follows on its own, so there is nothing left to edit.
        await pds.deleteTrack(track.record.uri);
        if (!current()) return;
        feedback.busy(false);
        leaveDeleted(track.metadata.title);
        return;
      }
      const from = choice.audience, to = audience;
      setChecked(true);
      const problem = moving ? moveBlocked(auth, from, to) ?? (to === 'supporters' ? accessProblem(access) : undefined) : undefined;
      if (problem) { locked.current = false; setError(problem); return; }
      if (audio && moving && to !== 'everyone') { locked.current = false; setError('save the new audio first, then change who can listen.'); return; }
      if (audio) await uploadQueue.checkReplacement(track.record.uri, audio);
      const rules = moving && to === 'supporters' ? await choiceRules(access) : [];
      let status = await pds.editTrack(track.record.uri, {
        title, album, description, artwork, tags: tagsEdited ? tags.split('\n') : undefined,
        listed: to === 'only-you' ? undefined : options.listed, downloads: to === 'only-you' ? undefined : choiceDownloads(access, options), explicit, sexual,
      }, latestRevision.current);
      if (!current()) return;
      if (moving) {
        latestRevision.current = await pds.myTrack(track.record.uri);
        if (!current()) return;
        const cid = await trackMoves(auth).move(track.record.rkey, from, to, rules);
        if (!current()) return;
        status = await settleMove(api.awaitRecord, track.record.uri, cid);
        if (!current()) return;
        toast.success(to === 'only-you' ? 'only you can see it now.' : to === 'everyone' ? 'anyone can play it now.' : 'saved who can listen.');
      }
      if (audio) {
        await uploadQueue.replaceAudio(track.record.uri, audio, title || track.metadata.title, track.media?.artwork?.url ?? undefined);
      }
      setSaved(true);
      if (to === 'only-you' || status === 'indexed' || status === 'deleted' || status === 'absent') {
        router.replace({ pathname: '/track/[id]', params: { id: trackIdAfter(auth.did!, track.record.rkey, track.id, to) } });
        return;
      }
      setError(status === 'rejected' ? 'saved to your PDS. the catalog rejected the change.' : 'saved to your PDS. the catalog is catching up.');
    } catch (failure) {
      locked.current = false;
      if (current()) {
        setConflict(failure instanceof TrackRevisionConflict || failure instanceof TrackWriteUnconfirmed);
        setError(sayFailure(failure, 'could not update track.'));
      }
    } finally { if (current()) { setBusy(false); feedback.busy(false); } }
  }

  function confirmDelete() {
    confirmTrackDelete(track.metadata.title, () => void save(true));
  }

  function chooseAudio() {
    void pickMedia('audio/*').then(file => {
      if (!file || !current()) return;
      validateReplacementAudio(revision.value, file);
      setAudio(file); setError(undefined);
    }).catch(failure => { if (current()) setError(sayFailure(failure, 'could not open audio.')); });
  }

  const saveLabel = busy && !deleting ? 'Saving…' : 'Save';
  const saveDisabled = busy || conflict || !title.trim() || saved;
  const latestSave = useRef(save);
  latestSave.current = save;
  useEffect(() => { feedback.save({ label: saveLabel, disabled: saveDisabled, onPress: () => void latestSave.current(false) }); }, [feedback, saveLabel, saveDisabled]);
  useEffect(() => () => feedback.save(), [feedback]);

  function changeCover() {
    const choose = () => void pickArtwork().then(file => { if (file && current()) setArtwork(file); })
      .catch(failure => { if (current()) setError(sayFailure(failure, 'could not open cover art.')); });
    if (!cover) return choose();
    Alert.alert('cover', undefined, [
      { text: 'Choose a new cover', onPress: choose },
      { text: 'Remove cover', style: 'destructive', onPress: () => setArtwork(null) },
      { text: 'Cancel', style: 'cancel' }
    ]);
  }

  const theme = useAppearance();
  const picked = usePreviewUri(artwork ?? null);
  const cover = artwork === null ? undefined : picked ?? trackArtwork(track);
  if (saved) return <Action label="View track" onPress={() => router.replace({ pathname: '/track/[id]', params: { id: track.id } })} />;
  const replaceable = isOpen(track) && canReplaceTrackAudio(revision.value);
  return <>
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 14 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={cover ? 'Change cover' : 'Add a cover'} disabled={busy} onPress={changeCover}
        style={({ pressed }) => ({ width: 84, height: 84, borderRadius: 12, overflow: 'hidden', opacity: pressed ? 0.8 : 1,
          backgroundColor: theme.surface, borderWidth: cover ? 0 : 1, borderStyle: 'dashed', borderColor: theme.line, alignItems: 'center', justifyContent: 'center' })}>
        {cover ? <Image source={{ uri: displayUrl(cover, 84, PixelRatio.get()) }} style={{ width: '100%', height: '100%' }} /> : <ImageSquare size={28} color={theme.faint} />}
        <View style={{ position: 'absolute', right: 6, bottom: 6, width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: '#0000008c' }}>
          <PencilSimple size={14} color="#ffffff" />
        </View>
      </Pressable>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Field label="Title" value={title} onChangeText={setTitle} maxLength={256} editable={!busy} />
      </View>
    </View>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      {!!track.metadata.duration_seconds && <Chip strong label={clock(track.metadata.duration_seconds)} />}
      {audio ? <><Chip label={`new audio · ${audio.name}`} /><Chip label="keep current audio" onPress={busy ? undefined : () => setAudio(undefined)} /></>
        : replaceable && <Chip icon={Waveform} label="replace audio" onPress={busy || conflict ? undefined : chooseAudio} />}
    </View>
    {artwork === null && <Copy>the cover will be removed when you save.</Copy>}
    {audio && <Copy>the new audio uploads in the background and the track plays its current audio until it’s ready. title, likes and playlists stay. keep your original: this can't be undone here.</Copy>}
    {!title.trim() && <FieldError>a track needs a title.</FieldError>}
    <Field label="Album" value={album} onChangeText={setAlbum} maxLength={256} editable={!busy} placeholder="optional" />
    <TagsField value={tags} onChange={value => { setTags(value); setTagsEdited(true); }} disabled={busy} />
    <Field label="Description" value={description} onChangeText={setDescription} maxLength={5000} multiline editable={!busy} placeholder="liner notes, credits, lyrics…" style={{ minHeight: 110 }} />
    <ContentLabels explicit={explicit} sexual={sexual} onExplicit={setExplicit} onSexual={setSexual} disabled={busy} />
    <View style={{ gap: 8, marginTop: 8 }} onLayout={event => { if (!revealed.current) { revealed.current = true; scrollTo?.(Math.max(0, event.nativeEvent.layout.y - 8)); } }}>
      <AccessSection access={access} onChange={next => { setAccess(next); setError(undefined); }} options={options} onOptions={setOptions}
        artist={track.metadata.artist_name || track.artist.profile.display_name || track.artist.profile.handle} title={title || track.metadata.title} artwork={artwork ?? null}
        disabled={busy || conflict} checked={checked} plyrStorage={plyrStorage} selling={false} warning={warning}
        locked={plyrStorage ? 'this track’s audio is stored on plyr.fm, so it stays open to everyone.' : undefined} />
      {choice.shared && audience === 'supporters' && <Copy>this track shares its ways in with others it was closed with, so changing them changes those too.</Copy>}
      {!!choice.others.length && <Copy>also set up elsewhere, and left as it is: {choice.others.map(describePolicy).join(', ')}.</Copy>}
      {blocked && <><FieldError>{blocked}</FieldError>
        <Action label="Sign in again" href={{ pathname: '/login', params: { return_to: `/edit-track/${encodeURIComponent(track.id)}` } }} /></>}
    </View>
    <Pressable accessibilityRole="button" accessibilityLabel="Delete track" disabled={busy || conflict} onPress={confirmDelete} hitSlop={8}
      style={({ pressed }) => ({ alignSelf: 'center', paddingVertical: 14, opacity: busy || conflict ? 0.4 : pressed ? 0.6 : 1 })}>
      <Text style={{ color: theme.danger, fontFamily: theme.fontFamily, fontSize: 16 * theme.scale }}>{busy && deleting ? 'deleting…' : 'delete track'}</Text>
    </Pressable>
  </>;
}
