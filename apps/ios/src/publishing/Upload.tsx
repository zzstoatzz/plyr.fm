import { PlainError, sayFailure } from '@plyr/next-core/plain-error';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { usePrivateUploads } from './PrivateUploads';
import { useAuth } from '../auth';
import { getAuth, type Auth } from '../auth-state';
import { Pressable, View, type ScrollViewInstance } from 'react-native';
import { useAppearance } from '../appearance';
import { Action, Copy, Field, Page } from '../controls';
import { Text } from '../Text';
import { Globe, Tag, UserCircle } from '../icons';
import { pickAudioFiles, pickMedia, retype } from '../media-picker';
import type { MediaFile } from '../pds';
import { readLocal, removeLocal, writeLocal } from '../storage';
import { LargeUploads, useLargeUploads } from './LargeUploads';
import { limitLabel } from '@plyr/next-core/publishing/pds-limit';
import { usePdsAudioLimit } from './usePdsAudioLimit';
import { canonicalAudioType, needsPlyrStorage, originalOnPds, uploadInProgress } from '@plyr/next-core/publishing/upload-queue-model';
import { uploadQueue, useUploadQueue } from './upload-queue';
import { UploadQueueList } from './UploadQueue';
import { shareIntoAlbum, useSharedAudio } from './shared-audio';
import { UploadSignIn } from './UploadSignIn';
import { TagsField } from './TagsField';
import { normalizeTrackTags } from '@plyr/next-core/publishing/track-tags';
import { CreateRecovery, EarlierCreates, useCreateRecovery } from './CreateRecovery';
import { ChooseTrack, FieldError, FormCard, SwitchRow, TrackHero, UploadBar } from './UploadPieces';
import { ContentLabels } from './ContentLabels';
import { AccessSection } from './AccessSection';
import { FeatureField } from './FeatureField';
import { accessFromRules, accessProblem, accessRules, accessSummary, DEFAULT_OPTIONS, onlyYou, optionsFromInput, optionsInput, readAccessDraft, readUploadOptions, sellProblem, OPEN, type AccessDraft, type UploadOptions } from '@plyr/next-core/publishing/upload-access';
import { memberDid } from '@plyr/next-core/access/policy-read';
import type { FeaturedArtist } from '@plyr/next-core/pds';
import { UploadSimple } from '../icons';
import { pickArtwork } from './artwork';
import { useArtistName } from './artist-name';
import { QueuedUpload } from './QueuedUpload';
import { queuedDrafts } from './upload-storage';
import { draftInRecovery, type QueuedUploadDraft } from '@plyr/next-core/publishing/queued-upload-draft';
import type { AlbumPick } from '@plyr/next-core/publishing/album-picks';
import { AlbumPicker, useMyAlbums } from './AlbumPicker';
import { LoadFailed } from '../LoadFailed';

export default function Upload() {
  const auth = useAuth();
  const { visibility } = useLocalSearchParams<{ visibility?: string }>();
  const onlyYou = visibility === 'only-you';
  const [session, setSession] = useState({ rpc: auth.rpc, version: 0 });
  if (session.rpc !== auth.rpc) setSession({ rpc: auth.rpc, version: session.version + 1 });
  const scroll = useRef<ScrollViewInstance>(null);
  return <Page title="upload" scrollRef={scroll}>
    {!auth.ready ? <Copy>loading your account…</Copy> : !auth.did ? <UploadSignIn onlyYou={onlyYou} />
      : <TrackUpload key={`${auth.did}:${session.version}`} auth={auth} onlyYou={onlyYou} scroll={scroll} />}
  </Page>;
}

type Draft = { title: string; album: string; albumUri?: string; description: string; tags: string; named?: boolean; autoTag?: boolean; features: FeaturedArtist[]; explicit: boolean; sexual: boolean; access?: AccessDraft; options: UploadOptions };
type Problems = { audio?: string; artwork?: string; tags?: string; form?: string };

function readDraft(key: string): Draft | undefined {
  try {
    const value: unknown = JSON.parse(readLocal(key) ?? 'null');
    if (!value || typeof value !== 'object') return;
    const text = (field: string) => field in value && typeof (value as Record<string, unknown>)[field] === 'string' ? (value as Record<string, string>)[field] : '';
    const saved = value as Record<string, unknown>;
    const draft = { title: text('title'), album: text('album'), description: text('description'), tags: text('tags') };
    const features = Array.isArray(saved.features) ? saved.features.filter((item): item is FeaturedArtist => !!item && typeof item === 'object' && typeof item.did === 'string').slice(0, 10) : [];
    return Object.values(draft).some(Boolean) || features.length ? {
      ...draft, features,
      ...(typeof saved.albumUri === 'string' && saved.albumUri ? { albumUri: saved.albumUri } : {}),
      named: saved.named === true,
      autoTag: typeof saved.autoTag === 'boolean' ? saved.autoTag : undefined,
      explicit: saved.explicit === true,
      sexual: saved.sexual === true,
      access: 'access' in saved ? readAccessDraft(saved.access) : undefined,
      options: readUploadOptions(saved.options),
    } : undefined;
  } catch { return; }
}

function tagProblem(tags: string) {
  try { if (tags.trim()) normalizeTrackTags(tags.split('\n')); return; }
  catch (failure) { return sayFailure(failure, 'check the tags.'); }
}

function TrackUpload({ auth, onlyYou: startOnlyYou, scroll }: { auth: Auth; onlyYou: boolean; scroll: RefObject<ScrollViewInstance | null> }) {
  const [restored] = useState(() => readDraft(`plyr-upload-draft:${auth.did}`));
  const [file, setFile] = useState<MediaFile | null>(null);
  const [artwork, setArtwork] = useState<MediaFile | null>(null);
  const [title, setTitle] = useState(restored?.title ?? '');
  const [description, setDescription] = useState(restored?.description ?? '');
  const [tags, setTags] = useState(restored?.tags ?? '');
  const [features, setFeatures] = useState<FeaturedArtist[]>(restored?.features ?? []);
  const [explicit, setExplicit] = useState(restored?.explicit ?? false);
  const [sexual, setSexual] = useState(restored?.sexual ?? false);
  const [options, setOptions] = useState<UploadOptions>(restored?.options ?? { ...DEFAULT_OPTIONS });
  const [access, setAccess] = useState<AccessDraft>(() => startOnlyYou && !restored?.access?.closed ? { closed: true, ways: [] } : restored?.access ?? { ...OPEN });
  // each way's problem shows once a submit has tried, not while typing
  const [checked, setChecked] = useState(false);
  const accessAt = useRef(0);
  const privateUploads = usePrivateUploads(auth);
  const navigation = useNavigation();
  const live = useRef(true);
  const draftKey = `plyr-upload-draft:${auth.did}`;
  // The title the last audio file gave, so a later pick may replace it; a typed title is never replaced.
  const autoTitle = useRef<string | undefined>(restored?.named ? restored.title : undefined);
  // album is the name written on the track; target is the album it joins, found again by uri (or name) once albums load
  const [album, setAlbum] = useState(restored?.album ?? '');
  const albums = useMyAlbums(auth.did);
  const [target, setTarget] = useState<AlbumPick>();
  const wantedAlbum = useRef(restored?.albumUri);
  useEffect(() => {
    if (target || !albums.length) return;
    const named = album.trim().toLowerCase();
    const found = albums.find(pick => pick.uri === wantedAlbum.current) ?? (named ? albums.find(pick => pick.name.trim().toLowerCase() === named) : undefined);
    if (found) { setTarget(found); setAlbum(found.name); }
  }, [albums, target, album]);
  const loose = !target && album.trim() ? album.trim() : undefined;
  const chooseAlbum = (pick?: AlbumPick) => { wantedAlbum.current = pick?.uri; setTarget(pick); setAlbum(pick?.name ?? ''); };
  const autoTagKey = `plyr-auto-tag:${auth.did}`;
  const [autoTag, setAutoTag] = useState(() => restored?.autoTag ?? readLocal(autoTagKey) === 'yes');
  const [problems, setProblems] = useState<Problems>({});
  const [draftProblem, setDraftProblem] = useState('');
  const [queuedProblem, setQueuedProblem] = useState('');
  const [savedDrafts, setSavedDrafts] = useState<QueuedUploadDraft[]>([]);
  const submitting = useRef(false);
  const [saving, setSaving] = useState(false);
  const [reattach, setReattach] = useState(!!restored);
  const queue = useUploadQueue();
  const busy = uploadQueue.busy();
  const recovery = useCreateRecovery(auth, 'track');
  const uploads = useLargeUploads(auth, recovery.refresh, () => {});
  const ours = (operation: { rkey: string }) => busy.rkeys.has(operation.rkey) || uploads.operations.some(upload => upload.rkey === operation.rkey);
  const creationRecovery = { ...recovery, operations: recovery.operations.filter(operation => !ours(operation)), archived: recovery.archived.filter(operation => !ours(operation)) };
  const pdsLimit = usePdsAudioLimit(auth.rpc, !!file);
  const service = !!file && needsPlyrStorage(file, access.closed, pdsLimit);
  // the artist agrees only when plyr.fm would hold the sole copy; otherwise their PDS keeps the original
  const soleCopy = service && !originalOnPds(file, pdsLimit);
  const privateTrack = onlyYou(access);
  const summary = accessSummary(access);
  const tooLargeClosed = access.closed && !!file && file.size > pdsLimit;
  // a closed track needs this session to be allowed to close music and write who can listen
  const needsSettings = !privateTrack && !!options.sell && !auth.accountSync;
  const accessSignIn = access.closed && !(privateTrack ? auth.privatePublishing : auth.closing && auth.policyEditing);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const settled = queue.filter(job => !uploadInProgress(job.phase)).map(job => job.id).join();
  useEffect(() => { void recovery.refresh(); void uploads.refresh(); }, [settled]);
  const refreshDrafts = useCallback(async () => {
    const current = () => live.current && getAuth().did === auth.did && getAuth().rpc === auth.rpc;
    try {
      const next = auth.did ? await queuedDrafts.load(auth.did) : [];
      if (current()) { setSavedDrafts(next); setQueuedProblem(''); }
    } catch {
      if (current()) setQueuedProblem('could not load queued uploads. try again.');
    }
  }, [auth.did, auth.rpc]);
  const linkedDrafts = [...recovery.operations, ...recovery.archived, ...uploads.operations].map(operation => operation.draftId).join();
  useEffect(() => { void refreshDrafts(); }, [refreshDrafts, settled, linkedDrafts]);
  // Everything typed survives a reload, a crash or the sign-in-again round trip; files are chosen again.
  const editorDraft = JSON.stringify({ title, album, albumUri: target?.uri, description, tags, autoTag, features, explicit, sexual, access, options, named: !!title && title === autoTitle.current });
  const latestDraft = useRef({ file, artwork, editorDraft });
  latestDraft.current = { file, artwork, editorDraft };
  useEffect(() => {
    try {
      if (title || album || description || tags || features.length) {
        writeLocal(draftKey, editorDraft);
        if (readLocal(draftKey) !== editorDraft) throw new Error('draft was not saved');
      } else removeLocal(draftKey);
      setDraftProblem('');
    } catch { setDraftProblem('changes to this draft could not be saved on this device.'); }
  }, [draftKey, editorDraft, title, album, description, tags, features.length]);
  const artist = useArtistName(auth);
  const current = () => live.current && getAuth().did === auth.did && getAuth().rpc === auth.rpc;
  const tagError = tagProblem(tags);
  const theme = useAppearance();
  const editing = !!file || !!artwork || reattach || !!(title || album || description || tags || features.length);

  function takeAudio(picked: MediaFile) {
    const item = retype(picked, canonicalAudioType(picked));
    setFile(item); setReattach(false);
    setProblems(previous => ({ ...previous, audio: undefined, form: undefined }));
    // Name the track after the file only when no title was typed.
    const named = item.name.replace(/\.[^.]+$/, '').slice(0, 256);
    if (!title.trim() || title === autoTitle.current) { setTitle(named); autoTitle.current = named; }
  }
  // the empty page is one door: one file makes a track, several make an album
  async function chooseAudio(several = false) {
    try {
      const picked = several ? await pickAudioFiles() : [await pickMedia('audio/*')].filter((item): item is MediaFile => !!item);
      if (!current() || !picked.length) return;
      if (picked.length > 1) { shareIntoAlbum(picked); router.navigate('/create-album'); return; }
      takeAudio(picked[0]!);
    } catch (failure) {
      if (current()) setProblems(previous => ({ ...previous, audio: sayFailure(failure, 'could not open that file.') }));
    }
  }
  async function chooseArtwork() {
    try {
      const item = await pickArtwork();
      if (!item || !current()) return;
      setArtwork(item);
      setProblems(previous => ({ ...previous, artwork: undefined, form: undefined }));
    } catch (failure) {
      if (current()) setProblems(previous => ({ ...previous, artwork: sayFailure(failure, 'could not open that image.') }));
    }
  }
  useSharedAudio(files => {
    if (!current()) return;
    // several recordings at once are an album: the album screen asks where they go
    if (files.length > 1) { shareIntoAlbum(files); router.navigate('/create-album'); return; }
    try { takeAudio(files[0]); } catch (failure) { setProblems(previous => ({ ...previous, audio: sayFailure(failure, 'could not open the shared file.') })); }
  }, message => { if (current()) setProblems(previous => ({ ...previous, audio: message })); });

  async function editAgain(id: string) {
    const input = await uploadQueue.takeBack(id, input => {
      if (!current()) throw new PlainError('reopen the upload page to edit this draft.');
      const previous = readLocal(draftKey);
      const saved = JSON.stringify({ title: input.title, album: input.album, albumUri: input.addTo, description: input.description, tags: input.tags?.join('\n'), autoTag: !!input.autoTag, features: input.features ?? [], explicit: !!input.explicit, sexual: !!input.sexual, access: accessFromRules(input.waysIn), options: optionsFromInput(input) });
      writeLocal(draftKey, saved);
      if (readLocal(draftKey) !== saved) throw new PlainError('could not save the editor draft.');
      return () => {
        if (readLocal(draftKey) !== saved) return;
        if (previous === null) removeLocal(draftKey);
        else writeLocal(draftKey, previous);
      };
    }).catch(failure => {
      if (current()) setProblems(previous => ({ ...previous, form: sayFailure(failure, 'could not reopen the upload. try again.') }));
    });
    if (!input || !current()) return;
    setFile(input.file); setArtwork(input.artwork ?? null); setTitle(input.title); setAlbum(input.album ?? '');
    wantedAlbum.current = input.addTo; setTarget(undefined);
    setDescription(input.description ?? ''); setTags(input.tags?.join('\n') ?? '');
    setAutoTag(!!input.autoTag); setFeatures(input.features ?? []); setExplicit(!!input.explicit); setSexual(!!input.sexual); setAccess(accessFromRules(input.waysIn)); setOptions(optionsFromInput(input));
    setReattach(false); setChecked(false); setProblems({});
  }

  function clearEditor() {
    autoTitle.current = undefined;
    wantedAlbum.current = undefined; setTarget(undefined);
    setFile(null); setArtwork(null); setTitle(''); setAlbum(''); setDescription(''); setTags(''); setFeatures([]); setExplicit(false); setSexual(false);
    setAccess({ ...OPEN }); setOptions({ ...DEFAULT_OPTIONS }); setChecked(false); setProblems({});
  }

  const blocked = saving || needsSettings || privateUploads.busy || !file || !title.trim() || !artist || !!tagError || tooLargeClosed || accessSignIn
    || (privateTrack ? privateUploads.blocked : service && !auth.uploadStorage);

  async function upload() {
    const problem = accessProblem(access) ?? (privateTrack ? undefined : sellProblem(options.sell));
    if (problem) {
      setChecked(true);
      setProblems(previous => ({ ...previous, form: problem }));
      scroll.current?.scrollTo({ y: Math.max(0, accessAt.current - 16), animated: true });
      return;
    }
    if (submitting.current || !current() || blocked || !file || !artist) return;
    submitting.current = true;
    setSaving(true);
    setProblems(previous => ({ ...previous, form: undefined }));
    const submitted = { file, artwork, editorDraft };
    const unchanged = () => current() && latestDraft.current.file === submitted.file && latestDraft.current.artwork === submitted.artwork && latestDraft.current.editorDraft === submitted.editorDraft;
    const clearSaved = () => {
      try {
        if (readLocal(draftKey) === editorDraft) removeLocal(draftKey);
      } catch {
        if (current()) setDraftProblem('the upload was queued, but this device could not clear the editor draft.');
      }
    };
    try {
      const list = tags.trim() ? tags.split('\n') : undefined;
      if (privateTrack) {
        if (!await privateUploads.save({ file, artwork, title, artist, description, tags: list ?? [] })) return;
        clearSaved();
        if (unchanged()) clearEditor();
        if (current() && navigation.isFocused()) router.replace('/portal');
        return;
      }
      const waysIn = await accessRules(access, memberDid);
      // a closed track can't join an album; it keeps the name only
      // a saved choice still joins when the albums haven't loaded
      const joined = access.closed ? undefined : target?.uri ?? (album.trim() ? wantedAlbum.current : undefined);
      await uploadQueue.add({ file, artwork, title, artist, album, ...(joined ? { addTo: joined } : {}), description, tags: list, autoTag,
        ...(features.length ? { features } : {}), ...(explicit ? { explicit: true } : {}), ...(sexual ? { sexual: true } : {}), ...(waysIn.length ? { waysIn } : {}), ...optionsInput(options, access, service) });
      clearSaved();
      if (unchanged()) clearEditor();
    } catch (failure) {
      if (current()) setProblems(previous => ({ ...previous, form: sayFailure(failure, 'could not start the upload.') }));
    } finally {
      submitting.current = false;
      if (current()) setSaving(false);
    }
  }

  return <>
    <UploadQueueList onEdit={saving ? undefined : id => void editAgain(id)} />
    {!!queuedProblem && <LoadFailed message={queuedProblem} retry={() => void refreshDrafts()} />}
    {savedDrafts.filter(draft => !draftInRecovery(draft, recovery.operations, recovery.archived, uploads.operations) &&
      !queue.some(job => job.id === draft.id)).map(draft =>
      <QueuedUpload key={draft.id} draft={draft} refresh={refreshDrafts} />)}
    <LargeUploads uploads={uploads} skip={busy.uploadIds} />
    <EarlierCreates auth={auth} recovery={creationRecovery} kind="track" />
    {privateUploads.view}
    {creationRecovery.loading || creationRecovery.error || creationRecovery.operations.length ? <CreateRecovery auth={auth} recovery={creationRecovery} kind="track" onDismiss={() => {}} /> : <>
      {editing ? <TrackHero artwork={artwork} onArtwork={() => void chooseArtwork()} onRemoveArtwork={() => setArtwork(null)} title={title} setTitle={setTitle}
        artist={artist} file={file} reattach={reattach} onAudio={() => void chooseAudio()}>
        {problems.audio && <FieldError>{problems.audio}</FieldError>}
        {problems.artwork && <FieldError>{problems.artwork}</FieldError>}
        {soleCopy && <Copy>too big for your account, so plyr.fm will hold this one for you.</Copy>}
        {service && !auth.uploadStorage && <View style={{ alignSelf: 'stretch', gap: 4, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: theme.hairline, backgroundColor: theme.surface }}>
          <Copy>sign in again to finish this upload. what you typed stays here; you will choose the file again.</Copy><Action label="Sign in again" href={{ pathname: '/login', params: { return_to: '/upload' } }} />
        </View>}
      </TrackHero> : <ChooseTrack several={!privateTrack} onPress={() => void chooseAudio(!privateTrack)}>
        {problems.audio && <FieldError>{problems.audio}</FieldError>}
      </ChooseTrack>}
      {editing && <FormCard>
        {!privateTrack && <>
          <AlbumPicker albums={albums} target={target} onChange={chooseAlbum} loose={loose} disabled={saving || access.closed} />
          {access.closed && <Copy>closed tracks can't join an album yet. make it open to add it to one.</Copy>}
          {!albums.length && !loose && <Copy>no albums yet. choose or share several files at once to make one.</Copy>}
          <FeatureField value={features} onChange={setFeatures} disabled={saving} owner={auth.did ?? undefined} />
        </>}
        <View style={{ gap: 8 }}>
          <TagsField value={tags} onChange={setTags} disabled={false} />
          {tagError && <FieldError>{tagError}</FieldError>}
        </View>
        {privateTrack ? <Copy>album, featuring, auto-tag and content labels apply once someone else can listen.</Copy>
          : <SwitchRow label="auto-tag genres" detail="adds a few genre tags after upload." value={autoTag}
            onChange={value => { setAutoTag(value); if (value) writeLocal(autoTagKey, 'yes'); else removeLocal(autoTagKey); }} />}
        <Field label="Description" value={description} onChangeText={setDescription} maxLength={5000} multiline placeholder="liner notes, credits, lyrics…" style={{ minHeight: 110 }} />
        {description.length > 4500 && <Copy>{description.length} / 5000</Copy>}
        {!privateTrack && <ContentLabels explicit={explicit} sexual={sexual} onExplicit={setExplicit} onSexual={setSexual} />}
      </FormCard>}
      {editing && <View onLayout={event => { accessAt.current = event.nativeEvent.layout.y; }}>
        <AccessSection access={access} onChange={next => { setAccess(next); setProblems(previous => ({ ...previous, form: undefined })); }} title={title}
          disabled={saving} checked={checked} needsSignIn={accessSignIn}
          options={options} onOptions={setOptions} plyrStorage={service} needsSettings={needsSettings} />
      </View>}
      {tooLargeClosed && <FieldError>closed tracks can be up to {limitLabel(pdsLimit)} for now. choose a smaller file, or make it open.</FieldError>}
      {draftProblem && <FieldError>{draftProblem}</FieldError>}
      {problems.form && <FieldError>{problems.form}</FieldError>}
      {privateUploads.problem && <FieldError>{privateUploads.problem}</FieldError>}
      {editing && <UploadBar summary={<Pressable accessibilityRole="button" accessibilityLabel={`who can listen: ${summary.label}${summary.detail ? `, ${summary.detail}` : ''}`} accessibilityHint="shows who can listen"
        onPress={() => scroll.current?.scrollTo({ y: Math.max(0, accessAt.current - 16), animated: true })}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, maxWidth: '55%', paddingHorizontal: 12, borderRadius: 22, backgroundColor: pressed ? theme.hover : theme.raised })}>
        {!access.closed ? <Globe size={16} color={theme.muted} /> : access.ways.length ? <Tag size={16} color={theme.muted} /> : <UserCircle size={16} color={theme.muted} />}
        <View style={{ flexShrink: 1 }}>
          <Text numberOfLines={1} style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, fontWeight: '700' }}>{summary.label}</Text>
          {!!summary.detail && <Text numberOfLines={1} style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 12 * theme.scale }}>{summary.detail}</Text>}
        </View>
      </Pressable>}>
        <Action primary icon={UploadSimple} label={saving ? 'Saving…' : 'Upload'} onPress={() => void upload()} disabled={blocked} />
      </UploadBar>}
      {editing && <Copy>by uploading you confirm you have the rights to share this.{file && !privateTrack ? ' you can keep browsing while it uploads.' : ''}</Copy>}
    </>}
  </>;
}
