import { PlainError, sayFailure } from '@plyr/next-core/plain-error';
import { toast } from '../toast';
import { createMMKV } from 'react-native-mmkv';
import { Directory, File as LocalFile, Paths } from 'expo-file-system';
import { randomUUID } from 'expo-crypto';
import { TID } from '@atproto/common-web';
import { albumName } from '@plyr/next-core/collections/album-membership';
import { readAlbumUploadPlan, type AlbumUploadPlan, type AlbumUploadSlot } from '@plyr/next-core/publishing/album-upload-plan';
import { albumUploadFinisher } from '@plyr/next-core/publishing/album-upload-finish';
import type { AlbumPick } from '@plyr/next-core/publishing/album-picks';
import { draftInRecovery, joinAlbumLater, queuedUploadDraft } from '@plyr/next-core/publishing/queued-upload-draft';
import { albumTrackAccess } from '@plyr/next-core/publishing/album-access';
import type { Rule } from '@plyr/next-core/access/policy';
import type { StoreProduct } from '@plyr/next-core/access/providers';
import { uploadInProgress } from '@plyr/next-core/publishing/upload-queue-model';
import type { FeaturedArtist, MediaFile, NewTrack } from '@plyr/next-core/pds';
import { getAuth, type Auth } from '../auth-state';
import { createPds } from '../pds';
import { uploadQueue } from './upload-queue';
import { queuedDrafts, uploadStorage } from './upload-storage';
import { NSID } from '../config';

/** One album at a time per account: the files upload as tracks, then the album is made from them in order. */
const plans = createMMKV({ id: 'plyr-next-album-uploads' });
const covers = createMMKV({ id: 'plyr-next-album-upload-covers' });
const busy = new Set<string>();
const finished = new Map<string, string>();
const listeners = new Set<() => void>();

export type AlbumTrack = { key: string; file: MediaFile; title: string; explicit: boolean; sexual: boolean; features: FeaturedArtist[] };
export type AlbumSettings = { tags?: string[]; autoTag: boolean } & Pick<NewTrack, 'downloadPolicy' | 'unlisted'> & {
  /** a closed album's ways in, shared by its tracks; none leaves it open */ rules?: Rule[];
  /** what the artist sells, so a track that's also sold alone keeps its own space */ products?: readonly StoreProduct[];
};
export type SlotState = 'done' | 'working' | 'waiting' | 'stopped';
export type AlbumProgress = { plan: AlbumUploadPlan; slots: { slot: AlbumUploadSlot; state: SlotState; detail?: string }[] };

const trackUri = (slot: AlbumUploadSlot) => `at://${slot.owner}/${NSID.track}/${slot.reservedRkey}`;
export const albumUri = (plan: AlbumUploadPlan) => `at://${plan.owner}/${NSID.list}/${plan.reservedRkey}`;
const changed = () => { for (const listener of listeners) listener(); };

export function subscribeAlbumUploads(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function savedAlbumUpload(owner: string): AlbumUploadPlan | undefined {
  const value = plans.getString(owner);
  return value === undefined ? undefined : readAlbumUploadPlan(JSON.parse(value), owner as AlbumUploadPlan['owner']);
}

/** The album the last finished upload made, for the screen to link. */
export function finishedAlbum(owner: string) { return finished.get(owner); }

export function albumUploadCover(plan: AlbumUploadPlan): MediaFile | undefined {
  const value = covers.getString(plan.id);
  if (!value) return;
  const { uri, name, type, size } = JSON.parse(value) as { uri: string; name: string; type: string; size: number };
  const file = new LocalFile(uri);
  if (!file.exists) return;
  return { uri, name, type, size, arrayBuffer: () => file.arrayBuffer() };
}

// the picker's copy lives in the cache, which iOS can clear before the album is made
const coverFolder = () => new Directory(Paths.document, 'plyr-album-upload-covers');

async function keepCover(planId: string, cover: MediaFile & { uri: string }) {
  const folder = coverFolder();
  if (!folder.exists) folder.create({ intermediates: true, idempotent: true });
  const extension = /\.([a-z0-9]+)$/i.exec(cover.name)?.[1] ?? 'jpg';
  const kept = new LocalFile(folder, `${planId}.${extension}`);
  if (kept.exists) kept.delete();
  await new LocalFile(cover.uri).copy(kept);
  return kept.uri;
}

function forget(plan: AlbumUploadPlan) {
  const value = covers.getString(plan.id);
  if (value) {
    try { const kept = new LocalFile((JSON.parse(value) as { uri: string }).uri); if (kept.uri.startsWith(coverFolder().uri) && kept.exists) kept.delete(); }
    catch { /* a cover that can't be removed is only a stray file */ }
  }
  plans.remove(plan.owner);
  problems.delete(plan.owner);
  covers.remove(plan.id);
  changed();
}

/** `into`: one of the artist's albums the tracks go onto the end of, in the listed order, instead of a new album. */
export async function startAlbumUpload(auth: Auth, artist: string, name: string, cover: MediaFile | null, tracks: AlbumTrack[], settings: AlbumSettings, into?: AlbumPick) {
  const owner = auth.did;
  if (!owner) throw new PlainError('sign in first.');
  if (savedAlbumUpload(owner)) throw new PlainError('finish the album already uploading first.');
  if (!tracks.length || tracks.length > 500) throw new PlainError('an album holds between 1 and 500 tracks.');
  if (into && (await createPds(auth).albumOrganization().read(into.uri)).value.items.length + tracks.length > 500) throw new PlainError('albums hold at most 500 tracks.');
  const title = albumName(into ? into.name : name);
  if (into && settings.rules?.length) throw new PlainError('tracks added to an album are open to everyone.');
  const albumKey = TID.nextStr();
  const entries = tracks.map(track => ({
    id: randomUUID(), reservedRkey: TID.nextStr(),
    input: {
      file: track.file, title: track.title.trim(), artist, album: title, tags: settings.tags, autoTag: settings.autoTag,
      ...(track.features.length ? { features: track.features } : {}), ...(track.explicit ? { explicit: true } : {}), ...(track.sexual ? { sexual: true } : {}), ...(settings.downloadPolicy ? { downloadPolicy: settings.downloadPolicy } : {}), ...(settings.unlisted ? { unlisted: true } : {}),
      ...albumTrackAccess(settings.rules ?? [], settings.products ?? [], albumKey, track.title.trim())
    } satisfies NewTrack
  }));
  const plan: AlbumUploadPlan = {
    owner: owner as AlbumUploadPlan['owner'], id: randomUUID(), reservedRkey: albumKey, name: title, ...(into ? { into: into.uri } : {}),
    slots: entries.map(({ input, id, reservedRkey }) => ({ ...queuedUploadDraft(input, owner as AlbumUploadPlan['owner'], id, reservedRkey), reservedRkey }))
  };
  // held until every track is queued, so a queue update in between can't read the album as finished
  busy.add(owner);
  try {
    if (cover?.uri && !into) {
      // the picker's copy still works for an album made before the cache is cleared
      const uri = await keepCover(plan.id, { ...cover, uri: cover.uri }).catch(() => cover.uri!);
      covers.set(plan.id, JSON.stringify({ uri, name: cover.name, type: cover.type, size: cover.size }));
    }
    plans.set(owner, JSON.stringify(readAlbumUploadPlan(plan, plan.owner)));
    for (const { input, id, reservedRkey } of entries) await uploadQueue.add(input, { owner: plan.owner, id, reservedRkey });
  } finally {
    busy.delete(owner);
    changed();
  }
  // a track that finished while the album was still being queued asked to finish it and was turned away
  void finisher.request(owner);
  return plan;
}

/** Where each track stands; reads the PDS for tracks the queue no longer holds. */
export async function albumProgress(auth: Auth): Promise<AlbumProgress | undefined> {
  const plan = auth.did ? savedAlbumUpload(auth.did) : undefined;
  if (!plan) return;
  const organization = createPds(auth).albumOrganization();
  const jobs = uploadQueue.snapshot();
  // a large upload still being processed resumes from storage after a restart, so it still counts as uploading
  const transfers = new Set((await uploadStorage.load(plan.owner)).map(operation => operation.draftId));
  const slots = await Promise.all(plan.slots.map(async slot => {
    const job = jobs.findLast(item => item.owner === plan.owner && item.draftId === slot.id);
    if (job && (uploadInProgress(job.phase) || job.phase === 'awaiting-publication')) return { slot, state: job.phase === 'waiting' ? 'waiting' as const : 'working' as const, detail: job.phase === 'uploading' && job.progress ? `${Math.round(job.progress * 100)}%` : job.phase };
    if (await organization.readUpload(trackUri(slot))) return { slot, state: 'done' as const };
    // a stored transfer is still moving only while nothing has stopped it; a failed one waits in upload recovery
    if (transfers.has(slot.id) && job?.phase !== 'failed') return { slot, state: 'working' as const, detail: 'processing' };
    return { slot, state: 'stopped' as const, detail: job?.error ? `didn’t finish: ${job.error}` : 'waiting in upload recovery' };
  }));
  return { plan, slots };
}

/**
 * Stops the album upload: tracks still uploading or converting stop and their stored copies go,
 * finished tracks stay in the artist's uploads, and no album is made. Nothing is left to block the next one.
 */
export async function stopAlbumUpload(auth: Auth) {
  const owner = auth.did;
  const plan = owner ? savedAlbumUpload(owner) : undefined;
  if (!owner || !plan || busy.has(owner)) return;
  busy.add(owner);
  try {
    await uploadQueue.stop(plan.slots.map(slot => slot.id));
    forget(plan);
  } finally {
    busy.delete(owner);
    changed();
  }
}

/**
 * Asks for the album to be made once no track is still uploading. Call it on every queue change:
 * a change during a run runs it again after, and a failed run tries again, so the last track's change is never lost.
 */
export function finishAlbumUpload(auth: Auth) {
  return auth.did ? finisher.request(auth.did) : Promise.resolve();
}

/** A person's own "try again": the old problem clears while the retries run. */
export function retryAlbumUpload(auth: Auth) {
  if (auth.did && problems.delete(auth.did)) changed();
  return finishAlbumUpload(auth);
}

const problems = new Map<string, unknown>();
/** Why the album couldn't be made after every retry, until a later try works. */
export function albumUploadProblem(owner: string) { return problems.get(owner); }

const finisher = albumUploadFinisher<string>({
  run: async owner => {
    const auth = getAuth();
    // while the album is starting or stopping it waits; starting asks again when it's done
    if (auth.did === owner) await makeAlbum(auth);
  },
  onFailed: (owner, failure) => {
    if (failure === undefined ? !problems.delete(owner) : problems.get(owner) === failure) return;
    if (failure !== undefined) problems.set(owner, failure);
    changed();
  }
});

// starting, stopping or making the album reads and rewrites its drafts; a person's stop or retry waits its turn
async function idle(owner: string) {
  while (busy.has(owner)) await new Promise(resolve => setTimeout(resolve, 200));
}

const draftOf = (id: string) => uploadQueue.snapshot().find(job => job.id === id)?.draftId ?? id;

/**
 * Stops these uploads (by job id). If any is a track of the album being uploaded, the whole album stops,
 * the same as "Stop this album": no album is made from part of it.
 */
export async function stopUploads(auth: Auth, ids: readonly string[]) {
  if (!auth.did) return;
  await idle(auth.did);
  const plan = savedAlbumUpload(auth.did);
  const album = plan ? ids.filter(id => plan.slots.some(slot => slot.id === draftOf(id))) : [];
  if (album.length) await stopAlbumUpload(auth);
  const rest = ids.filter(id => !album.includes(id));
  if (rest.length) await uploadQueue.stop(rest);
}

/** A failed track sent again; once the album is made, it joins it at the end. */
export async function retryUpload(auth: Auth, id: string) {
  if (!auth.did) return;
  await idle(auth.did);
  await uploadQueue.retry(id).catch(failure => { toast.error(sayFailure(failure, 'couldn’t start it again. try from the upload page.')); });
}

/** Make the album from the tracks that made it; the rest stay in upload recovery. */
async function makeAlbum(auth: Auth): Promise<string | undefined> {
  const owner = auth.did;
  if (!owner || busy.has(owner)) return;
  // read nothing while a track is still moving, so stop isn't held off by checks that can't finish the album yet
  const saved = savedAlbumUpload(owner);
  if (!saved || uploadQueue.snapshot().some(job => job.owner === owner && saved.slots.some(slot => slot.id === job.draftId)
    && (uploadInProgress(job.phase) || job.phase === 'awaiting-publication'))) return;
  busy.add(owner);
  try {
    const progress = await albumProgress(auth);
    if (!progress || progress.slots.some(item => item.state === 'working' || item.state === 'waiting')) return;
    const { plan } = progress;
    const pds = createPds(auth);
    const organization = pds.albumOrganization();
    const existing = plan.into ? null : await organization.read(albumUri(plan)).catch(() => null);
    if (existing) { finished.set(owner, existing.uri); forget(plan); return existing.uri; }
    const ready: { uri: string; cid: string }[] = [], left: AlbumUploadSlot[] = [];
    for (const { slot, state } of progress.slots) {
      if (state === 'done') { const reference = await organization.readUpload(trackUri(slot)); if (reference) ready.push(reference); continue; }
      // a track that didn't finish stays in upload recovery to try again on its own
      const [creates, transfers] = await Promise.all([pds.pendingCreates('track'), uploadStorage.load(owner)]);
      if (draftInRecovery(slot, creates, transfers)) continue;
      if (!await queuedDrafts.has(slot)) await queuedDrafts.put(slot).catch(() => undefined);
      left.push(slot);
    }
    if (!ready.length) { forget(plan); return; }
    if (plan.into) {
      // each join skips a track already there, so a retry after a partial run carries on in the same order
      for (const track of ready) await organization.appendUpload(plan.into, track.uri);
      await joinAlbumLater(queuedDrafts, left, plan.into);
      finished.set(owner, plan.into);
      forget(plan);
      return plan.into;
    }
    const result = await organization.createFromUploads(plan.name, ready, albumUploadCover(plan), {
      id: plan.id, reservedRkey: plan.reservedRkey, handedOff: async () => { finished.set(owner, albumUri(plan)); await joinAlbumLater(queuedDrafts, left, albumUri(plan)); forget(plan); }
    });
    finished.set(owner, result.uri);
    forget(plan);
    if (result.status === 'indexed') {
      const accepted = (await pds.pendingCreates('album')).find(operation => operation.uri === result.uri && operation.cid);
      if (accepted) await pds.dismissCreate(accepted).catch(() => undefined);
    }
    return result.uri;
  } finally {
    busy.delete(owner);
    changed();
  }
}
