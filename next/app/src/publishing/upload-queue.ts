import { PlainError } from '@plyr/next-core/plain-error';
import { useSyncExternalStore } from 'react';
import { CryptoDigestAlgorithm, digest, randomUUID } from 'expo-crypto';
import { trackIdFromUri } from '@plyr/next-core/api';
import { applyGenreTags } from '@plyr/next-core/publishing/genre-tags';
import { addBuyLink } from '@plyr/next-core/selling';
import { accountSettings } from '../preference-sync';
import { createUploadQueue } from '@plyr/next-core/publishing/upload-queue';
import { islandJob, uploadIsland } from '@plyr/next-core/publishing/upload-island';
import { getAuth, subscribeAuth } from '../auth-state';
import { measureAudioDuration } from '../media-picker';
import { createPds } from '../pds';
import { endUploadActivity, reportUploadActivity } from './upload-activity';
import { setPillSource } from '../job-pill';
import { uploadPillItems } from '@plyr/next-core/publishing/upload-pill';
import { openUploadReader } from './upload-reader';
import { sendParts } from './part-sender';
import { queuedDrafts, uploadStorage } from './upload-storage';
import { createUploadTransport } from './upload-transport';

export const uploadQueue = createUploadQueue({
  getAuth, createPds, measureAudioDuration, openUploadReader, sendParts, uploadStorage, queuedDrafts, createUploadTransport, randomUUID,
  sha256: bytes => digest(CryptoDigestAlgorithm.SHA256, bytes),
  applyGenreTags: (session, uri) => applyGenreTags(() => createPds(session()), uri),
  saveBuyLink: (session, subject, link) => {
    const account = session();
    if (!account.agent || !account.accountSync) throw new PlainError('sign in again to save buy links');
    return addBuyLink(accountSettings(account.agent, new AbortController().signal), subject, link);
  },
  onJob(job) {
    // the in-app pill draws from the queue's snapshot; this keeps the Lock Screen and Dynamic Island (Live Activity) in step
    // onJob runs before the queue republishes, so the snapshot may hold this job's previous step; `job` is current.
    const followed = islandJob(uploadQueue.snapshot(), job);
    const island = uploadIsland(followed.id === job.id ? job : followed);
    if (island) reportUploadActivity(`upload:${followed.id}`, island);
  },
  onDismiss(job) { endUploadActivity(`upload:${job.id}`); }
});

const feedPill = () => setPillSource('uploads', uploadPillItems(uploadQueue.snapshot().filter(job => job.owner === getAuth().did), true, job => job.cover,
  uri => `/track/${trackIdFromUri(uri)}`));
uploadQueue.subscribe(feedPill);
// another account's jobs leave the pill when the account changes, not at the queue's next step
subscribeAuth(feedPill);

export function useUploadQueue() {
  return useSyncExternalStore(uploadQueue.subscribe, uploadQueue.snapshot, uploadQueue.snapshot);
}
