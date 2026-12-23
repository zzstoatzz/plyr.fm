/** An IndexedDB database holding one store, opened when it's first needed. A failed open is tried again next time. */
export function databaseFor(name: string, store: string, options?: IDBObjectStoreParameters): () => Promise<IDBDatabase> {
	let database: Promise<IDBDatabase> | undefined;
	return () => database ??= new Promise((resolve, reject) => {
		const request = indexedDB.open(name, 1);
		request.onupgradeneeded = () => { request.result.createObjectStore(store, options); };
		request.onsuccess = () => { resolve(request.result); };
		request.onerror = () => { database = undefined; reject(request.error); };
	});
}
