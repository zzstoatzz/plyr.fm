import type { PackDraft } from '@plyr/next-core/icon-packs';
import { databaseFor } from './database';

// packs nobody else has seen live on this device, drawings and all. localStorage is too small for thirty drawings.
const open = databaseFor('plyr-next-icon-packs', 'drafts');

async function run<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
	const transaction = (await open()).transaction('drafts', mode);
	return new Promise((resolve, reject) => {
		const request = act(transaction.objectStore('drafts'));
		transaction.oncomplete = () => resolve(request.result);
		transaction.onerror = transaction.onabort = () => reject(transaction.error);
	});
}

/** `id` is how the device says it's wearing one: `draft:` and a time */
export type LocalPack = PackDraft & { id: string };
export const isLocalPack = (id: string) => id.startsWith('draft:');
export const newLocalId = () => `draft:${Date.now()}`;
export const localPacks = () => run<LocalPack[]>('readonly', store => store.getAll()).then(packs => packs.reverse());
export const localPack = (id: string) => run<LocalPack | undefined>('readonly', store => store.get(id));
export const keepLocalPack = (pack: LocalPack) => run('readwrite', store => store.put(pack, pack.id)).then(() => undefined);
export const dropLocalPack = (id: string) => run('readwrite', store => store.delete(id)).then(() => undefined);
