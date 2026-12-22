import { PlainError } from '../plain-error.ts';
import { didDocument, pdsEndpoint } from '../identity.ts';
import { openProviders, receiptProvider, type ListRecords, type ReceiptProvider, type StoreProduct } from './providers.ts';

// the shops an artist sells through, from their settings ("get paid"), and
// what's for sale in them. a store is connected once; its products are then
// choosable under "people who bought it" when they choose who can listen.

export interface Store {
  provider: string;
  /** the account whose repo holds the shop's catalog */
  shop: string;
  /** the storefront DID that signs its receipts, for stores that ask for one */
  storefront?: string;
}

export const MAX_STORES = 8;

/** what the appview found at a storefront address (fm.plyr.unspecced.checkStorefront) */
export type StorefrontCheck = 'store' | 'not_a_store' | 'unreachable_address';

/**
 * the storefront DID for the web address an artist typed, once the appview
 * has seen a store there; otherwise a plain error saying what's wrong, shown
 * beside the field. stores that don't ask for a storefront need none.
 */
export async function findStorefront(provider: ReceiptProvider, address: string, check: (provider: string, storefront: string) => Promise<StorefrontCheck>): Promise<string | undefined> {
  if (!provider.storefront) return undefined;
  const did = provider.storefront.did(address);
  if (!did) throw new PlainError(`that isn't a web address. it looks like ${provider.storefront.placeholder}.`);
  const host = did.slice('did:web:'.length);
  const result = await check(provider.id, did);
  if (result === 'not_a_store') throw new PlainError(`${host} isn't a ${provider.name} store. use the address your ${provider.name} runs at.`);
  if (result !== 'store') throw new PlainError(`couldn't reach ${host}. check the address and try again.`);
  return did;
}
const DID = /^did:[a-z]+:[a-zA-Z0-9._:%-]+$/;

/** the stores part of the account's settings */
export function readStores(preferences: unknown): Store[] {
  const value = preferences && typeof preferences === 'object' ? (preferences as Record<string, unknown>).stores : undefined;
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const { provider, shop, storefront } = item as Record<string, unknown>;
    if (typeof provider !== 'string' || typeof shop !== 'string' || !DID.test(shop) || !receiptProvider(provider)) return [];
    return [{ provider, shop, ...(typeof storefront === 'string' && DID.test(storefront) ? { storefront } : {}) }];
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
    if (!response.ok) throw new PlainError('could not read that shop.');
    const body: unknown = await response.json();
    const object = body && typeof body === 'object' ? body as Record<string, unknown> : {};
    const records = Array.isArray(object.records) ? object.records.filter((item): item is { uri: string; value: unknown } => !!item && typeof item === 'object' && typeof (item as { uri?: unknown }).uri === 'string') : [];
    return { records, ...(typeof object.cursor === 'string' ? { cursor: object.cursor } : {}) };
  };
}

/** everything for sale in the artist's connected stores that count for them */
export async function storeProducts(stores: readonly Store[], storeProviders: unknown, list: ListRecords): Promise<StoreProduct[]> {
  const open = openProviders(storeProviders);
  const found = await Promise.all(stores.map(store => open.find(provider => provider.id === store.provider)?.products(store.shop, list, store.storefront) ?? []));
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

/**
 * a track's title as a store would list it: credits ("ft. …", "feat. …") and
 * punctuation dropped, so "i'm on fire - live ft. Woot Noot" matches
 * "I'm on fire ( live )"
 */
export function titleKey(title: string): string {
  return title.toLowerCase().replace(/[\s(\[-]+(ft|feat|featuring)\b.*$/u, '').replace(/[^\p{L}\p{N}']+/gu, ' ').trim();
}
const sameTitle = (a: string, b: string) => titleKey(a) === titleKey(b);
const names = (titles: string[], most = 3) => titles.length > most ? `${titles.slice(0, most).join(', ')} and ${titles.length - most} more` : titles.join(', ');

/** what buying it gets you, in one line: "5 files: a, b, c and 2 more", "sold alone · also in bike lane" */
export function productDetail(product: Pick<StoreProduct, 'kind' | 'files' | 'contents' | 'partOf' | 'soldAlone'>): string {
  if (product.kind === 'bundle') {
    if (!product.files) return '';
    const files = `${product.files} ${product.files === 1 ? 'file' : 'files'}`;
    return product.contents?.length ? `${files}: ${names(product.contents)}` : files;
  }
  const partOf = product.partOf?.length ? names(product.partOf, 2) : '';
  if (product.soldAlone) return partOf ? `sold alone · also in ${partOf}` : 'sold alone';
  return partOf ? `comes with ${partOf}` : 'not sold alone';
}

/**
 * what to offer for one track under "people who bought it": the track's own
 * single (same title) first, then every bundle. other singles only show once
 * ticked, so a shop with many tracks stays a short list.
 * tracks that share their ways in (an album) are never offered a single: buyers
 * of one track would get them all.
 */
export function productsFor(products: readonly StoreProduct[], title: string, ticked: (product: StoreProduct) => boolean = () => false, shared = false): StoreProduct[] {
  const own = shared ? [] : products.filter(product => product.kind === 'single' && sameTitle(product.title, title));
  return [...own, ...products.filter(product => !own.includes(product) && (product.kind === 'bundle' || ticked(product)))];
}

/**
 * the track's single, when a bundle was picked for it and the single is also
 * sold alone: picking the single lets in buyers of either, the bundle alone
 * shuts out people who bought just the track.
 */
export function singleInstead(products: readonly StoreProduct[], chosen: readonly StoreProduct[], title: string): { single: StoreProduct; bundles: StoreProduct[] } | undefined {
  const single = products.find(product => product.kind === 'single' && product.soldAlone && sameTitle(product.title, title));
  if (!single || chosen.some(product => product.good === single.good)) return undefined;
  const bundles = chosen.filter(product => product.kind === 'bundle' && product.provider === single.provider && single.partOf?.includes(product.title));
  return bundles.length ? { single, bundles } : undefined;
}

/** "not for sale · 5 files: …": the line under a product wherever it's picked */
export function productNote(product: StoreProduct): string {
  return [product.forSale ? '' : 'not for sale', productDetail(product)].filter(Boolean).join(' · ');
}

/** "rise is also sold alone ($2). pick it instead: people who bought it alone or with bike lane both get in." */
export function singleInsteadLine(found: { single: StoreProduct; bundles: StoreProduct[] }, format: (amount: number, currency: string) => string): string {
  const price = found.single.price ? ` (${productLine(found.single, format)})` : '';
  return `"${found.single.title}" is also sold alone${price}. pick it instead: people who bought it alone or with ${names(found.bundles.map(bundle => bundle.title), 2)} both get in.`;
}
