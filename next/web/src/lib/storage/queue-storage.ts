import { PlainError } from '@plyr/next-core/plain-error';
import { mergeQueueMutations, queueMutations } from '@plyr/next-core/queue-mutation';
import { applyQueueProgress, newerProgress, queueCheckpoint, type QueueStorage } from '@plyr/next-core/queue-checkpoint';

// IndexedDB writes started in pagehide often never commit on Safari, so the
// newest position is also kept synchronously in localStorage.
const latestKey = (owner: string) => `plyr-next-queue:${owner}:progress`;
function latest(owner: string): unknown {
  try { return JSON.parse(localStorage.getItem(latestKey(owner)) ?? 'null'); } catch { return null; }
}

let database: Promise<IDBDatabase> | undefined;
function open(): Promise<IDBDatabase> {
  if (!database) database = new Promise((resolve, reject) => {
    const request = indexedDB.open('plyr-next-queue', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('checkpoints');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { database = undefined; reject(request.error); };
  });
  return database;
}
async function write(key: string, value: unknown): Promise<void> {
  const database = await open();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction('checkpoints', 'readwrite');
    transaction.objectStore('checkpoints').put(value, key);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}
export const queueStorage: QueueStorage = {
  async loadMutations(owner) {
    const database = await open();
    return new Promise((resolve, reject) => {
      const request = database.transaction('checkpoints', 'readonly').objectStore('checkpoints').get(owner + ':mutations');
      request.onsuccess = () => resolve(queueMutations(request.result, owner));
      request.onerror = () => reject(request.error);
    });
  },
  async saveMutations(owner, entries, remove) {
    const database = await open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction('checkpoints', 'readwrite');
      const store = transaction.objectStore('checkpoints');
      const request = store.get(owner + ':mutations');
      let merged: typeof entries = [];
      request.onsuccess = () => {
        try {
          merged = mergeQueueMutations(queueMutations(request.result, owner), queueMutations({ owner, entries }, owner), remove);
          store.put({ owner, entries: merged }, owner + ':mutations');
        } catch { transaction.abort(); }
      };
      transaction.oncomplete = () => resolve(merged);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error ?? new Error('could not save your queue change'));
    });
  },
  async load(owner) {
    const database = await open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction('checkpoints', 'readonly');
      const store = transaction.objectStore('checkpoints');
      const snapshot = store.get(owner);
      const progress = store.get(owner + ':progress');
      transaction.oncomplete = () => resolve(applyQueueProgress(snapshot.result, newerProgress(progress.result, latest(owner)), owner));
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  },
  async save(owner, snapshot) { const safe = queueCheckpoint(snapshot, owner); if (!safe) throw new PlainError('could not save this queue'); await write(owner, safe); },
  progress: (owner, progress) => write(owner + ':progress', progress),
  latest(owner, progress) { try { localStorage.setItem(latestKey(owner), JSON.stringify(progress)); } catch { /* storage full or blocked */ } },
};
