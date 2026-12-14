import { PlainError } from '@plyr/next-core/plain-error';
import { createMMKV } from 'react-native-mmkv';
import { createKey, scopedCreate, sameRecord, type CreateStorage } from '@plyr/next-core/publishing/create-operation';
import { queuedDrafts } from './upload-storage';

const storage = createMMKV({ id: 'plyr-next-pending-creates' });
export const createStorage: CreateStorage = {
  async load(owner, collection) {
    return storage.getAllKeys().filter(key => key.startsWith(`${owner}/${collection}/`))
      .map(key => scopedCreate(JSON.parse(storage.getString(key) ?? 'null'), owner, collection, key));
  },
  async accept(operation, cid) {
    const key = createKey(operation), value = storage.getString(key);
    if (value) storage.set(key, JSON.stringify({ ...scopedCreate(JSON.parse(value), operation.owner, operation.collection, key), cid }));
  },
  async put(operation) {
    const value = JSON.stringify(operation), key = createKey(operation);
    const previous = storage.getString(key);
    if (previous !== undefined) {
      const existing = scopedCreate(JSON.parse(previous), operation.owner, operation.collection, key);
      if (!sameRecord(existing.record, operation.record)) throw new PlainError('another creation uses this address.');
      return;
    }
    storage.set(key, value);
    if (storage.getString(key) !== value) throw new PlainError('could not save recovery information.');
  },
  async delete(operation) {
    if (operation.draftId) await queuedDrafts.take({ owner: operation.owner, id: operation.draftId });
    storage.remove(createKey(operation));
  },
  async archive(operation, archived) {
    const key = createKey(operation), value = storage.getString(key);
    if (!value) throw new PlainError('could not find this creation attempt.');
    const updated = JSON.stringify({ ...scopedCreate(JSON.parse(value), operation.owner, operation.collection, key), archived });
    storage.set(key, updated);
    if (storage.getString(key) !== updated) throw new PlainError('could not update this creation attempt.');
  },
};
