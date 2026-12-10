import { didDocument, pdsEndpoint } from '../identity.ts';
import { openProviders, receiptProvider, type ListRecords, type ReceiptProvider, type StoreProduct } from './providers.ts';

// the shops an artist sells through, from their settings ("get paid"), and
// what's for sale in them. a store is connected once; its products are then
// choosable under "people who bought it" when they choose who can listen.

export interface Store { provider: string; shop: string }

export const MAX_STORES = 8;
const DID = /^did:[a-z]+:[a-zA-Z0-9._:%-]+$/;

/** the stores part of the account's settings */
export function readStores(preferences: unknown): Store[] {
  const value = preferences && typeof preferences === 'object' ? (preferences as Record<string, unknown>).stores : undefined;
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const { provider, shop } = item as Record<string, unknown>;
    return typeof provider === 'string' && typeof shop === 'string' && DID.test(shop) && receiptProvider(provider) ? [{ provider, shop }] : [];
  }).slice(0, MAX_STORES);
}

/** the list with `store` connected, replacing an earlier shop for the same store */
export function withStore(stores: readonly Store[], store: Store): Store[] {
  return [...stores.filter(item => item.provider !== store.provider), store].slice(0, MAX_STORES);
}

export function withoutStore(stores: readonly Store[], provider: string): Store[] {
  return stores.filter(item => item.provider !== provider);
}

/** listRecords against each repo's own PDS */
export function publicRecords(signal?: AbortSignal): ListRecords {
  return async (repo, collection, cursor) => {
    const params = new URLSearchParams({ repo, collection, limit: '100', ...(cursor ? { cursor } : {}) });
    const response = await fetch(`${await pdsEndpoint(repo)}/xrpc/com.atproto.repo.listRecords?${params}`, { signal });
    if (!response.ok) throw new Error('could not read that shop.');
    const body: unknown = await response.json();
    const object = body && typeof body === 'object' ? body as Record<string, unknown> : {};
    const records = Array.isArray(object.records) ? object.records.filter((item): item is { uri: string; value: unknown } => !!item && typeof item === 'object' && typeof (item as { uri?: unknown }).uri === 'string') : [];
    return { records, ...(typeof object.cursor === 'string' ? { cursor: object.cursor } : {}) };
  };
}

/** everything for sale in the artist's connected stores that count for them */
export async function storeProducts(stores: readonly Store[], storeProviders: unknown, list: ListRecords): Promise<StoreProduct[]> {
  const open = openProviders(storeProviders);
  const found = await Promise.all(stores.map(store => open.find(provider => provider.id === store.provider)?.products(store.shop, list) ?? []));
  return found.flat();
}

/** "$5", "for sale", or "not for sale": the same line for every store */
export function productLine(product: Pick<StoreProduct, 'price' | 'forSale'>, format: (amount: number, currency: string) => string): string {
  if (!product.forSale) return 'not for sale';
  return product.price ? format(product.price.amount, product.price.currency).replace(/[.,]00(?=\D*$)/, '') : 'for sale';
}

/** the shop's handle, for showing which shop is connected; the DID when it has none */
export async function shopHandle(shop: string): Promise<string> {
  const doc = await didDocument(shop).catch(() => undefined);
  const handle = doc?.alsoKnownAs?.find(name => name.startsWith('at://'))?.slice('at://'.length);
  return handle || shop;
}

export interface MyStores { open: ReceiptProvider[]; stores: Store[]; products: StoreProduct[] }
export const NO_STORES: MyStores = { open: [], stores: [], products: [] };

/** the artist's connected stores and what's for sale in them; nothing when stores aren't open to them */
export async function myStores(storeProviders: unknown, settings: () => Promise<unknown>, signal?: AbortSignal): Promise<MyStores> {
  const open = openProviders(storeProviders);
  if (!open.length) return NO_STORES;
  const stores = readStores(await settings());
  return { open, stores, products: await storeProducts(stores, storeProviders, publicRecords(signal)) };
}
