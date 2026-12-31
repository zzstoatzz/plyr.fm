import { PlainError, plainMessage } from '../plain-error.ts';
import type { Auth, Did } from '../auth-state';
import type { BuyLink, createPublicPds, MediaFile, NewTrack } from '../pds';
import type { CreateReservation } from './create-operation';
import { audioLabel, sniffAudioSource } from '../audio-format.ts';
import { uploadPublication, type ChunkReader, type UploadOperation, type UploadStatus, type UploadStorage, type transferParts } from './upload-model.ts';
import { originalOnPds, processingStep, retryDelay, transient, uploadInProgress, uploadRoute, type UploadJobView, type UploadPhase } from './upload-queue-model.ts';
import { pdsAudioLimit, refusedAsTooBig } from './pds-limit.ts';
import { repoOk, RepoResponseError, uploadRepoBlob, type RepoRpc } from './repo-rpc.ts';
import { canReplaceTrackAudio, validateReplacementAudio } from './track-audio.ts';
import type { UploadTransport } from './upload-transport';
import type { UploadRecoveryDisposition } from './upload-recovery';
import { draftInRecovery, queuedUploadDraft, reattachQueuedUpload, type QueuedUploadDraft, type QueuedUploadDrafts } from './queued-upload-draft.ts';

type Job = UploadJobView & { owner: Did; draft?: QueuedUploadDraft; input?: NewTrack; file?: MediaFile; operation?: UploadOperation; rkey?: string; uploadId?: string; handedOff?: boolean; buyLinkFor?: string;
  /** failed in a way the same upload could get past by going again (not a refusal that needs a change first) */
  again?: boolean;
  /** the published track getting new audio */
  replace?: { uri: string };
  /** stops this job's requests, waits and transfer when the artist stops it */
  abort?: AbortController; stopped?: boolean; work?: Promise<void>;
  /** called once the bytes are all in, so the next track can upload while this one converts */
  transferred?: () => void };
type Session = Pick<Auth<unknown>, 'did' | 'agent' | 'uploadStorage'>;
type Pds = ReturnType<typeof createPublicPds>;
// a converting track needs no bytes from here, so a few can wait on the converter while the next one uploads
const POLL_MS = 4_000, NUDGE_MS = 60_000, ATTEMPTS = 5, KEEP_FINISHED = 4;
// the server holds converting tracks in line for its converter, so bytes go up as fast as they can: once a
// track's bytes are in, its conversion no longer needs this tab. kept under the server's 12 open uploads per account
export const CONVERTING = 8;
export const STOPPED = 'upload stopped';
function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error(STOPPED));
    const stop = () => { clearTimeout(timer); reject(new Error(STOPPED)); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}
async function uploadOriginal(rpc: RepoRpc, file: MediaFile, contentType: string) {
  return (await repoOk(uploadRepoBlob(rpc, { input: await file.arrayBuffer(), headers: { 'content-type': contentType } }))).blob as Record<string, unknown>;
}
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');

export function createUploadQueue<Rpc extends RepoRpc>({
  getAuth, createPds, measureAudioDuration, openUploadReader, sendParts, uploadStorage, queuedDrafts, createUploadTransport,
  applyGenreTags, saveBuyLink, randomUUID, sha256, onJob, onDismiss
}: {
  getAuth: () => Auth<Rpc>;
  createPds: (auth: Auth<Rpc>) => Pds;
  measureAudioDuration: (file: MediaFile) => Promise<number | undefined>;
  openUploadReader: (file: MediaFile) => ChunkReader;
  sendParts: (operation: UploadOperation, reader: ChunkReader, transport: UploadTransport, hash: Parameters<typeof transferParts>[3], signal: AbortSignal, onProgress: Parameters<typeof transferParts>[5]) => Promise<UploadStatus>;
  uploadStorage: UploadStorage;
  queuedDrafts: QueuedUploadDrafts;
  createUploadTransport: (auth: Session, operation: UploadOperation, assertCurrent: () => void, signal: AbortSignal) => UploadTransport;
  applyGenreTags: (session: () => Auth<Rpc>, uri: string) => Promise<void>;
  /** adds the artist's buy link for a release, or removes it when `link` is absent; absent where a client can't write them */
  saveBuyLink?: (session: () => Auth<Rpc>, subject: string, link: BuyLink | undefined) => Promise<void>;
  randomUUID: () => string;
  sha256: (bytes: Uint8Array<ArrayBuffer>) => Promise<ArrayBuffer>;
  onJob?: (job: UploadJobView) => void;
  onDismiss?: (job: UploadJobView) => void;
}) {
  let jobs: Job[] = [];
  let snapshot: readonly UploadJobView[] = [];
  let running = false;
  const converting = new Set<Promise<void>>();
  const listeners = new Set<() => void>();

  function publish() {
    // a batch (an album's tracks, or a lone track) goes only once all of it is finished, and whole, oldest first
    const batch = (job: Job) => job.input?.album?.trim() || job.draft?.album?.trim() || job.id;
    const finishedJob = (job: Job) => job.phase === 'done' || (job.phase === 'failed' && !job.input);
    const open = new Set(jobs.filter(job => !finishedJob(job)).map(batch));
    const finished = [...new Set(jobs.filter(job => finishedJob(job) && !open.has(batch(job))).map(batch))];
    const old = new Set(finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED)));
    const stale = new Set(jobs.filter(job => old.has(batch(job))));
    if (stale.size) jobs = jobs.filter(job => !stale.has(job));
    snapshot = jobs.map(({ id, owner, title, phase, progress, uri, error, draft, operation, kind, input, cover, step, route }) => {
      const group = input?.album ?? draft?.album, image = cover ?? input?.artwork ?? undefined;
      return { id, draftId: draft?.id ?? operation?.draftId, owner, title, phase, progress, uri, error, ...(step ? { step } : {}), ...(route ? { route } : {}),
        ...(kind ? { kind } : {}), ...(group ? { group } : {}), ...(image ? { cover: image } : {}) };
    });
    for (const listener of listeners) listener();
  }

  function patch(job: Job, change: Partial<Job>) {
    Object.assign(job, change);
    onJob?.(job);
    publish();
  }

  function remove(job: Job) {
    jobs = jobs.filter(item => item !== job);
    onDismiss?.(job);
    publish();
  }

  // The PDS client won't reserve a new address while an earlier create is unsettled, so reserving
  // and publishing take turns: a track starting never collides with one being written.
  let records: Promise<unknown> = Promise.resolve();
  function oneRecordAtATime<T>(task: () => Promise<T>): Promise<T> {
    const turn = records.then(task, task);
    records = turn.catch(() => undefined);
    return turn;
  }

  function live(job: Job) {
    if (job.stopped || job.abort?.signal.aborted) throw new Error(STOPPED);
  }

  function session(job: Pick<Job, 'owner'> & Partial<Pick<Job, 'stopped' | 'abort'>>): Auth<Rpc> {
    if (job.stopped || job.abort?.signal.aborted) throw new Error(STOPPED);
    const auth = getAuth();
    if (auth.did !== job.owner || !auth.rpc) throw new PlainError('sign in to the account that started it');
    return auth;
  }

  async function withRetries<T>(job: Job, step: () => Promise<T>): Promise<T> {
    const phase = job.phase;
    try {
      for (let attempt = 0; ; attempt++) {
        live(job);
        try { return await step(); }
        catch (failure) {
          live(job);
          if (attempt + 1 >= ATTEMPTS || !transient(failure)) throw failure;
          if (job.phase !== 'retrying') patch(job, { phase: 'retrying' });
          await sleep(retryDelay(attempt), job.abort?.signal);
          session(job);
        }
      }
    } finally {
      if (job.phase === 'retrying') patch(job, { phase });
    }
  }

  async function finishCreate(job: Job, uri: string, autoTag?: boolean, operation?: UploadOperation, addTo?: string) {
    // the track is already up, so an album that can't take it is reported on the finished upload, not as a failure.
    // it joins before the stored operation goes, so a reload in between still knows which album it was for
    if (addTo) patch(job, { step: 'album' });
    const albumProblem = addTo ? await withRetries(job, () => createPds(session(job)).albumOrganization().appendUpload(addTo, uri))
      .then(() => undefined, () => 'could not add it to the album') : undefined;
    const pds = createPds(session(job));
    const pending = (await pds.pendingCreates('track')).find(item => item.uri === uri);
    if (pending) await pds.dismissCreate(pending).catch(() => undefined);
    if (operation) await uploadStorage.delete(operation).catch(() => undefined);
    patch(job, { phase: 'done', uri, ...(albumProblem ? { error: albumProblem } : {}) });
    if (autoTag) void applyGenreTags(() => session(job), uri).catch(() => undefined);
  }

  async function runPds(job: Job, input: NewTrack, reservation: CreateReservation, draft: QueuedUploadDraft) {
    const handedOff = async () => {
      job.handedOff = true;
      await queuedDrafts.take(draft);
    };
    try {
      live(job);
      await withRetries(job, () => createPds(session(job)).uploadTrack(input, reservation, { id: draft.id, handedOff }, step => patch(job, { step })));
    } catch (failure) {
      // A reauthentication or lost reply can interrupt a create that still reached the PDS: settle it at the same address.
      const pds = createPds(session(job));
      const pending = (await pds.pendingCreates('track')).find(item => item.rkey === reservation.rkey && item.draftId === draft.id);
      if (!pending) throw failure;
      await handedOff();
      if ((await withRetries(job, () => pds.recoverCreate(pending, true))).state !== 'accepted') throw failure;
    }
    patch(job, { phase: 'publishing' });
    await finishCreate(job, reservation.uri, input.autoTag, undefined, input.addTo);
  }

  async function runService(job: Job, operation: UploadOperation) {
    session(job);
    const abort = job.abort ?? new AbortController();
    // Read the account at each request so a same-account sign-in mid-transfer carries on with the fresh session.
    const current = { get did() { return session(job).did; }, get agent() { return session(job).agent; }, get uploadStorage() { return session(job).uploadStorage; } };
    const transport = createUploadTransport(current, operation, () => { session(job); }, abort.signal);
    let status: UploadStatus = await withRetries(job, () => transport.start());
    if (status.state === 'completing') status = await withRetries(job, () => transport.finish());
    if (status.state === 'transferring') {
      const file = job.file;
      if (!file) throw new PlainError('reselect the original file on the upload page');
      status = await withRetries(job, () => sendParts(operation, openUploadReader(file), transport,
        async bytes => hex(await sha256(bytes)), abort.signal,
        (sent, checking) => patch(job, { phase: 'uploading', step: undefined, progress: checking ? undefined : sent / operation.sizeBytes })));
    }
    // every byte is in: the converter and the server's own checks carry it from here
    job.transferred?.();
    let retried = false, nudged = Date.now();
    for (;;) {
      const step = processingStep(status);
      if (step === 'publish') break;
      if (step === 'stop') throw new PlainError(status.processingFailure === 'output_budget_exceeded' ? 'the mp3 came out larger than expected' : 'this upload needs attention');
      if (step === 'retry') {
        if (retried) throw new PlainError('conversion failed. the original is kept');
        retried = true;
        status = await withRetries(job, () => transport.retryProcessing());
        continue;
      }
      if (job.phase !== 'processing') patch(job, { phase: 'processing', step: undefined, progress: undefined });
      await sleep(POLL_MS, abort.signal);
      const nudge = Date.now() - nudged > NUDGE_MS;
      if (nudge) nudged = Date.now();
      status = await withRetries(job, () => nudge ? transport.finish() : transport.status());
    }
    live(job);
    await oneRecordAtATime(() => publishService(job, operation, transport, status));
  }

  async function publishService(job: Job, operation: UploadOperation, transport: UploadTransport, status: UploadStatus) {
    live(job);
    patch(job, { phase: 'publishing', step: 'record' });
    if (status.state !== 'published') {
      const audioUrl = status.audioUrl!, ready = uploadPublication(operation, status);
      if (operation.replaces) await withRetries(job, () => createPds(session(job)).replaceTrackAudio(operation.uri, { audioUrl, original: operation.replaces!.original,
        fileType: String(ready.record.fileType), duration: typeof ready.record.duration === 'number' ? ready.record.duration : undefined }));
      else if ((await withRetries(job, () => createPds(session(job)).uploadedTrack(ready, audioUrl, true))).state !== 'accepted') throw new PlainError('a different record already uses this address');
      patch(job, { step: 'live' });
      for (let check = 0; status.state !== 'published' && check < 3; check++) {
        if (check) await sleep(POLL_MS);
        status = await withRetries(job, () => transport.activate());
      }
    }
    if (status.state !== 'published') return patch(job, { phase: 'awaiting-publication' });
    if (operation.replaces) return patch(job, { phase: 'done', uri: operation.uri });
    await finishCreate(job, operation.uri, operation.autoTag, operation, operation.addTo);
  }

  /** What the file's bytes are, read in ranges so a long file is never read whole. */
  async function sniffFile(file: MediaFile) {
    const reader = openUploadReader(file);
    try { return await sniffAudioSource(reader); } finally { reader.close(); }
  }

  async function draftAvailable(draft: QueuedUploadDraft) {
    const pds = createPds(session(draft));
    const [creates, uploads] = await Promise.all([pds.pendingCreates('track'), uploadStorage.load(draft.owner)]);
    // Recovery deletes a linked draft before removing its operation.
    return !draftInRecovery(draft, creates, uploads) && queuedDrafts.has(draft);
  }

  /** The original on the artist's PDS, or undefined when it's too big for it: plyr.fm storage then holds the only copy. */
  async function keepOriginal(job: Job, file: MediaFile, contentType: string, limit: number) {
    if (!originalOnPds(file, limit)) return;
    patch(job, { step: 'original' });
    try { return await withRetries(job, () => uploadOriginal(session(job).rpc!, file, contentType)); }
    catch (failure) { if (!refusedAsTooBig(failure)) throw failure; }
  }

  async function runDraft(job: Job, input: NewTrack, draft: QueuedUploadDraft) {
    if (!await draftAvailable(draft)) {
      job.input = undefined;
      job.file = undefined;
      throw new PlainError('this queued upload has already moved to upload recovery');
    }
    const auth = session(job), pds = createPds(auth);
    patch(job, { step: 'reading' });
    const duration = input.duration ?? await measureAudioDuration(input.file).catch(() => undefined);
    const ready = { ...input, duration };
    const format = await sniffFile(input.file);
    const closed = !!input.waysIn?.length;
    let limit = await pdsAudioLimit(auth.rpc!);
    let route = uploadRoute(input.file, format, duration, closed, limit);
    const takeRoute = () => {
      patch(job, { route: route.kind });
      if (route.kind === 'service' && !auth.uploadStorage) throw new PlainError('sign in again to allow plyr.fm storage');
      if (route.kind === 'service' && input.downloadPolicy && input.downloadPolicy !== 'open') throw new PlainError('downloads stay on for tracks in plyr.fm storage');
    };
    takeRoute();
    if (input.buyLink && !saveBuyLink) throw new PlainError('sign in again to save buy links');
    live(job);
    const reservation = await oneRecordAtATime(() => pds.reserveCreate('track', draft.reservedRkey)).catch(() => { throw new PlainError('finish the earlier upload first'); });
    session(job);
    patch(job, { phase: 'uploading', rkey: reservation.rkey });
    // saved before the track exists, so a crash after publishing can't lose it; taken back if the upload fails before that
    if (input.buyLink) { await withRetries(job, () => saveBuyLink!(() => session(job), reservation.uri, input.buyLink!)); job.buyLinkFor = reservation.uri; }
    if (route.kind === 'pds') {
      try { return await oneRecordAtATime(() => runPds(job, ready, reservation, draft)); }
      catch (failure) {
        // a PDS that never said its limit, or a proxy with a smaller one: an open track goes to plyr.fm storage instead
        if (closed || job.step !== 'audio' || !refusedAsTooBig(failure)) throw failure;
        limit = 0;
        route = uploadRoute(input.file, format, duration, closed, limit);
        takeRoute();
      }
    }
    const label = audioLabel(format!);
    // the original stays the artist's: on their PDS whenever it fits a blob, beside plyr.fm's playable copy
    const original = await keepOriginal(job, input.file, label.contentType, limit);
    // it sends the cover to the PDS, so a dropped connection there tries again like every other request
    const record = await withRetries(job, () => createPds(session(job)).prepareTrackRecord(ready, step => patch(job, { step })));
    live(job);
    const operation: UploadOperation = { ...reservation, draftId: draft.id, record: { ...record, fileType: label.fileType, ...(original ? { audioBlob: original } : {}) }, uploadId: randomUUID(),
      name: input.file.name, sizeBytes: input.file.size, ...label, ...(route.kind === 'service' && route.processing ? { processing: route.processing } : {}), ...(input.autoTag ? { autoTag: true } : {}), ...(input.addTo ? { addTo: input.addTo } : {}) };
    await uploadStorage.put(operation);
    job.handedOff = true;
    await queuedDrafts.take(draft);
    patch(job, { operation, uploadId: operation.uploadId });
    return runService(job, operation);
  }

  async function checkReplacement(uri: string, file: MediaFile) {
    const owner = getAuth().did;
    if (!owner) throw new PlainError('sign in first.');
    if (!uri.startsWith(`at://${owner}/`)) throw new PlainError('you can only change your own tracks.');
    uploadRoute(file, await sniffFile(file));
    if (jobs.some(job => job.replace?.uri === uri && uploadInProgress(job.phase))) throw new PlainError('this track is already getting new audio.');
    return owner;
  }

  /** New audio for a published track, routed like a new upload by what its bytes are; the track keeps its old audio until the last step. */
  async function runReplace(job: Job, uri: string, file: MediaFile) {
    const auth = session(job), pds = createPds(auth);
    patch(job, { step: 'reading' });
    const current = await withRetries(job, () => pds.myTrack(uri));
    if (!canReplaceTrackAudio(current.value as Record<string, unknown>)) throw new PlainError('replace protected or restricted audio in the current app.');
    validateReplacementAudio(current.value as Record<string, unknown>, file);
    const duration = await measureAudioDuration(file).catch(() => undefined);
    const format = await sniffFile(file);
    let limit = await pdsAudioLimit(auth.rpc!);
    let route = uploadRoute(file, format, duration, false, limit);
    const label = audioLabel(format!);
    live(job);
    patch(job, { phase: 'uploading', progress: undefined, route: route.kind, step: route.kind === 'pds' ? 'audio' : undefined });
    if (route.kind === 'pds') {
      let blob: Record<string, unknown> | undefined;
      try { blob = await withRetries(job, () => uploadOriginal(session(job).rpc!, file, label.contentType)); }
      catch (failure) { if (!refusedAsTooBig(failure)) throw failure; }
      if (blob) {
        patch(job, { phase: 'publishing', step: 'record' });
        await withRetries(job, () => createPds(session(job)).replaceTrackAudio(uri, { blob, file, duration, fileType: label.fileType }));
        patch(job, { phase: 'done', uri });
        return;
      }
      limit = 0;
      route = uploadRoute(file, format, duration, false, limit);
      patch(job, { route: route.kind, step: undefined });
    }
    if (!auth.uploadStorage) throw new PlainError('sign in again to allow plyr.fm storage');
    const original = await keepOriginal(job, file, label.contentType, limit);
    const [, , , collection, rkey] = uri.split('/');
    live(job);
    const operation: UploadOperation = { owner: job.owner, collection, rkey, uri, record: { ...(current.value as Record<string, unknown>), fileType: label.fileType },
      uploadId: randomUUID(), name: file.name, sizeBytes: file.size, ...label, ...(route.kind === 'service' && route.processing ? { processing: route.processing } : {}), replaces: original ? { original } : {} };
    patch(job, { operation, uploadId: operation.uploadId });
    return runService(job, operation);
  }

  async function run(job: Job) {
    if (job.replace && job.file && !job.operation) return runReplace(job, job.replace.uri, job.file);
    if (job.operation) return runService(job, job.operation);
    const { draft, input } = job;
    if (!draft || !input) throw new PlainError('the queued upload is missing its draft');
    return queuedDrafts.withLock(draft, () => runDraft(job, input, draft));
  }

  function alreadyQueued(operation: UploadOperation) {
    return jobs.some(job => job.owner === operation.owner && job.uploadId === operation.uploadId &&
      (uploadInProgress(job.phase) || job.phase === 'done'));
  }

  function enqueueSaved(operation: UploadOperation, file?: MediaFile) {
    if (alreadyQueued(operation)) return;
    const title = typeof operation.record.title === 'string' ? operation.record.title : operation.name;
    const job: Job = { id: randomUUID(), owner: operation.owner, title, phase: 'waiting', operation, file, uploadId: operation.uploadId, rkey: operation.rkey, route: 'service' };
    const previous = jobs.find(item => item.owner === operation.owner && item.uploadId === operation.uploadId && item.phase === 'awaiting-publication');
    if (previous) onDismiss?.(previous);
    jobs = [...jobs.filter(item => item !== previous), job];
    patch(job, {});
  }

  /** Runs one job to its end, recording why it didn't finish; never rejects. */
  async function settle(job: Job) {
    try {
      await run(job);
      job.input = undefined; job.file = undefined;
    } catch (failure) {
      if (job.stopped) return;
      if (job.handedOff) { job.input = undefined; job.file = undefined; }
      else if (job.buyLinkFor) { const subject = job.buyLinkFor; job.buyLinkFor = undefined; void saveBuyLink?.(() => session({ owner: job.owner }), subject, undefined).catch(() => undefined); }
      // a replacement's storage copy is named by no record until its last step, so it goes rather than wait out its expiry
      if (job.replace && job.operation) void createUploadTransport(getAuth(), job.operation, () => undefined, new AbortController().signal).cancel().catch(() => undefined);
      job.again = transient(failure) || !(failure instanceof PlainError || failure instanceof RepoResponseError);
      patch(job, { phase: 'failed', error: plainMessage(failure)?.replace(/\.$/, '') });
    } finally {
      job.transferred?.();
    }
  }

  // one transfer at a time; a job whose bytes are all in waits for its conversion beside the next one's upload
  async function drain() {
    if (running) return;
    running = true;
    try {
      const next = () => jobs.find(item => item.phase === 'waiting' && !item.stopped);
      for (let job = next(); job; job = next()) {
        if (converting.size >= CONVERTING) { await Promise.race(converting); continue; }
        const current = job;
        let transferred = () => {};
        const handoff = new Promise<void>(resolve => { transferred = resolve; });
        current.transferred = transferred;
        current.abort = new AbortController();
        const work = current.work = settle(current);
        await Promise.race([work, handoff]);
        converting.add(work);
        void work.finally(() => { converting.delete(work); });
      }
    } finally { running = false; }
  }

  /**
   * Stops a job wherever it is: no more bytes or polls, the plyr.fm storage copy and its conversion
   * dropped, its saved recovery entry and queued draft let go. A track whose record is already written
   * stays, since it is up; stopping never removes a published track.
   */
  async function stop(job: Job) {
    if (job.stopped || !(uploadInProgress(job.phase) || job.phase === 'failed')) return;
    // a track writing its record is up: it finishes and settles, so nothing it saved blocks the next upload
    if (job.phase === 'publishing') return void await job.work;
    job.stopped = true;
    job.abort?.abort();
    await job.work;
    // a record written while the stop landed means the track is up; it stays, with its buy link
    if (['publishing', 'done'].includes(job.phase as UploadPhase)) return;
    remove(job);
    const operation = job.operation;
    if (operation) {
      const auth = getAuth();
      if (auth.did === operation.owner) {
        await createUploadTransport(auth, operation, () => undefined, new AbortController().signal).cancel().catch(() => undefined);
        await uploadStorage.delete(operation).catch(() => undefined);
      }
    }
    if (job.draft && !job.handedOff) await queuedDrafts.take(job.draft).catch(() => undefined);
    if (job.buyLinkFor) void saveBuyLink?.(() => session({ owner: job.owner }), job.buyLinkFor, undefined).catch(() => undefined);
  }

  // failed before anything was handed to the PDS or plyr.fm storage, with its file still in hand
  const retryable = (job: Job) => job.owner === getAuth().did && job.phase === 'failed' && !!job.again && !!job.input && !!job.draft && !job.handedOff;

  function enqueueDraft(draft: QueuedUploadDraft, input: NewTrack) {
    const job: Job = { id: draft.id, owner: draft.owner, title: draft.title.trim(), phase: 'waiting', draft, input, file: input.file };
    jobs = [...jobs, job];
    patch(job, {});
    void drain();
  }

  return {
    /** Refuses new audio the queue would refuse, before an editor saves anything else. */
    checkReplacement,
    /** New audio for one of your published tracks, carried on in the background like an upload. */
    async replaceAudio(uri: string, file: MediaFile, title: string, cover?: string) {
      const owner = await checkReplacement(uri, file);
      const job: Job = { id: randomUUID(), owner, title: title.trim() || file.name, phase: 'waiting', kind: 'replace', replace: { uri }, file, uri, ...(cover ? { cover } : {}) };
      jobs = [...jobs, job];
      patch(job, {});
      void drain();
      return job.id;
    },
    async add(input: NewTrack, planned?: { owner: Did; id: string; reservedRkey: string }) {
      const owner = getAuth().did;
      if (!owner) throw new PlainError('sign in first.');
      if (planned && planned.owner !== owner) throw new PlainError('sign in to the account that started it');
      uploadRoute(input.file, await sniffFile(input.file), undefined, !!input.waysIn?.length);
      const draft = queuedUploadDraft(input, owner, planned?.id ?? randomUUID(), planned?.reservedRkey);
      await queuedDrafts.put(draft);
      if (getAuth().did === owner) enqueueDraft(draft, input);
      return draft.id;
    },
    reattach(draft: QueuedUploadDraft, file: MediaFile, artwork?: MediaFile) {
      if (draft.owner !== getAuth().did) throw new PlainError('sign in to the account that queued it.');
      const previous = jobs.find(job => job.id === draft.id && job.owner === draft.owner);
      if (previous && !(draft.reservedRkey && previous.phase === 'failed' && !previous.handedOff)) return;
      // the saved copy can have changed since the page read it (its album made meanwhile names the album)
      void queuedDrafts.load(draft.owner).then(saved => saved.find(item => item.id === draft.id) ?? draft, () => draft).then(current => {
        const input = reattachQueuedUpload(current, file, artwork);
        if (previous) remove(previous);
        enqueueDraft(current, input);
      });
    },
    /** Pick up saved plyr-storage uploads whose bytes already arrived, e.g. after a reload. */
    async resume(owner: Did) {
      const account = getAuth();
      if (account.did !== owner || !account.rpc) return;
      const assertCurrent = () => { if (getAuth().rpc !== account.rpc) throw new PlainError('account changed.'); };
      const pds = createPds(account), pending = await pds.pendingCreates('track');
      for (const operation of await uploadStorage.load(owner)) {
        if (jobs.some(job => job.uploadId === operation.uploadId && job.phase !== 'awaiting-publication') || pending.some(item => item.rkey === operation.rkey && item.archived)) continue;
        const status = await createUploadTransport(account, operation, assertCurrent, new AbortController().signal).status().catch(() => undefined);
        if (!status || !['completing', 'processing', 'complete', 'published'].includes(status.state)) continue;
        enqueueSaved(operation);
      }
      void drain();
    },
    /** Carry on with a saved upload; a transfer that stopped part way needs its original file. */
    continue(operation: UploadOperation, file?: MediaFile) {
      if (alreadyQueued(operation)) return;
      enqueueSaved(operation, file);
      void drain();
    },
    /** A failed upload's form entries, taken out of the queue so they can be edited and sent again. */
    async takeBack(id: string, saveEditor: (input: NewTrack) => () => void): Promise<NewTrack | undefined> {
      const job = jobs.find(item => item.id === id && item.owner === getAuth().did && item.phase === 'failed' && item.input);
      if (!job) return;
      const { draft, input } = job;
      if (!draft || draft.reservedRkey || !input) return;
      return queuedDrafts.withLock(draft, async () => {
        if (!await draftAvailable(draft)) {
          remove(job);
          throw new PlainError('this queued upload was already opened elsewhere');
        }
        const undo = saveEditor(input);
        try {
          if (!await queuedDrafts.take(draft)) throw new PlainError('could not reopen the queued upload.');
        } catch (failure) {
          undo();
          throw failure;
        }
        remove(job);
        return input;
      });
    },
    /**
     * Sends a failed upload again as it was. It reads its saved draft, so an album track keeps its address
     * and, if the album was made while it was failed, joins it at the end.
     */
    async retry(id: string) {
      const job = jobs.find(item => item.id === id && retryable(item));
      if (!job?.draft || !job.input) return;
      // a second tap while the draft is read finds nothing to retry
      job.again = false;
      const saved = (await queuedDrafts.load(job.owner)).find(draft => draft.id === job.draft!.id);
      if (!saved) { remove(job); throw new PlainError('this upload has already moved to upload recovery'); }
      // the same place in the list, so an album keeps its numbering
      const input = { ...job.input, ...(saved.addTo ? { addTo: saved.addTo } : {}) };
      const next: Job = { id: saved.id, owner: saved.owner, title: saved.title.trim(), phase: 'waiting', draft: saved, input, file: input.file };
      jobs = jobs.map(item => item === job ? next : item);
      patch(next, {});
      void drain();
    },
    retryable: (id: string) => jobs.some(job => job.id === id && retryable(job)),
    dismissRecovery(operation: UploadOperation, disposition: UploadRecoveryDisposition) {
      if (operation.owner !== getAuth().did) return;
      const job = jobs.find(item => item.phase === 'awaiting-publication' && item.owner === operation.owner &&
        item.uploadId === operation.uploadId && item.operation?.uri === operation.uri);
      if (job) remove(job);
      if (disposition === 'published' && !alreadyQueued(operation)) {
        if (operation.autoTag) void applyGenreTags(() => session(operation), operation.uri).catch(() => undefined);
        if (operation.addTo) void createPds(session(operation)).albumOrganization().appendUpload(operation.addTo, operation.uri).catch(() => undefined);
      }
    },
    /** Stops these uploads (by job or draft id) and cleans up after them; finished ones are left as they are. */
    async stop(ids: readonly string[]) {
      const auth = getAuth(), owner = auth.did;
      if (!owner) return;
      const chosen = jobs.filter(job => job.owner === owner && (ids.includes(job.id) || (!!job.draft?.id && ids.includes(job.draft.id)) || (!!job.operation?.draftId && ids.includes(job.operation.draftId))));
      await Promise.all(chosen.map(stop));
      // and the ones the queue isn't driving: a transfer saved for recovery, a draft waiting for its file
      for (const operation of await uploadStorage.load(owner)) {
        if (!operation.draftId || !ids.includes(operation.draftId) || jobs.some(job => job.uploadId === operation.uploadId)) continue;
        const cancelled = await createUploadTransport(auth, operation, () => undefined, new AbortController().signal).cancel().then(status => status.state === 'cancelled', () => false);
        if (cancelled) await uploadStorage.delete(operation).catch(() => undefined);
      }
      for (const draft of await queuedDrafts.load(owner)) if (ids.includes(draft.id)) await queuedDrafts.take(draft).catch(() => undefined);
    },
    stoppable: (id: string) => jobs.some(job => job.id === id && job.owner === getAuth().did && uploadInProgress(job.phase) && job.phase !== 'publishing'),
    /** Creations and transfers the queue is driving, so recovery screens leave them alone. */
    busy() {
      const active = jobs.filter(job => uploadInProgress(job.phase));
      return { rkeys: new Set(active.flatMap(job => job.rkey ? [job.rkey] : [])), uploadIds: new Set(active.flatMap(job => job.uploadId ? [job.uploadId] : [])) };
    },
    active: () => jobs.some(job => uploadInProgress(job.phase)),
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    snapshot: () => snapshot,
    editable: (id: string) => jobs.some(job => job.id === id && job.owner === getAuth().did && job.phase === 'failed' && !!job.input && !job.draft?.reservedRkey),
  };
}
