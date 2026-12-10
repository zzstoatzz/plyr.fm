import type { Rule } from './policy.ts';

// storefronts an artist can sell through, so that buying there opens a closed
// track here. each one plyr.fm supports is reviewed and added by hand, here
// and as a verifier in next/backend/src/internal/space/providers.zig; a
// receipt rule naming any other provider opens nothing. the server says which
// of these count for an artist (the artist read's `store_providers`).

type ReceiptRule = Extract<Rule, { kind: 'receipt' }>;

/** something for sale in a shop, in the same shape whatever the store */
export interface StoreProduct {
  provider: string;
  /** the storefront DID that signs its receipts */
  storefront: string;
  /** the product's at-uri: what a receipt rule names */
  product: string;
  title: string;
  /** how many files buying it gets you */
  files: number;
  /** from the store's current listing, display only */
  price?: { amount: number; currency: string };
  forSale: boolean;
}

/** reads one page of a repo's collection; the caller owns the network */
export type ListRecords = (repo: string, collection: string, cursor?: string) => Promise<{ records: { uri: string; value: unknown }[]; cursor?: string }>;

export interface ReceiptProvider {
  /** the id receipt rules carry, e.g. 'bazaar' */
  id: string;
  /** how listeners and artists see it: "bought on {name}" */
  name: string;
  /** where a listener goes to buy what a rule names, when the store has a page for it */
  checkoutUrl(rule: ReceiptRule): string | undefined;
  /** everything `shop` (the DID whose repo holds the catalog) sells */
  products(shop: string, list: ListRecords): Promise<StoreProduct[]>;
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const MAX_PAGES = 10;

async function every(list: ListRecords, repo: string, collection: string): Promise<{ uri: string; value: unknown }[]> {
  const records: { uri: string; value: unknown }[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const next = await list(repo, collection, cursor);
    records.push(...next.records);
    if (!next.cursor || !next.records.length) break;
    cursor = next.cursor;
  }
  return records;
}

// bazaar (whereditgo.diamonds): products and their listings live in the
// merchant's repo; receipts are signed by the hosted storefront.
const BAZAAR = 'diamonds.whereditgo.bazaar';
export const BAZAAR_STOREFRONT = 'did:web:bazaar.whereditgo.diamonds';

/** bazaar's products in `shop`, priced from each one's newest active top-level listing */
export function bazaarProducts(shop: string, products: { uri: string; value: unknown }[], listings: { uri: string; value: unknown }[]): StoreProduct[] {
  const prefix = `at://${shop}/${BAZAAR}.catalog.product/`;
  const listed = new Map<string, { amount: number; currency: string; active: boolean; at: string }>();
  for (const { value } of listings) {
    if (!object(value) || !object(value.item) || typeof value.item.uri !== 'string' || value.parentListing !== undefined) continue;
    const price = object(value.price) && Number.isSafeInteger(value.price.amount) && typeof value.price.currency === 'string' && /^[A-Z]{3}$/.test(value.price.currency)
      ? { amount: value.price.amount as number, currency: value.price.currency } : undefined;
    if (!price) continue;
    const at = typeof value.createdAt === 'string' ? value.createdAt : '';
    const active = value.status === 'active';
    const seen = listed.get(value.item.uri);
    // an active listing wins over a paused one, then the newest
    if (seen && (seen.active && !active || seen.active === active && seen.at >= at)) continue;
    listed.set(value.item.uri, { ...price, active, at });
  }
  return products.flatMap(({ uri, value }): StoreProduct[] => {
    if (!uri.startsWith(prefix) || !object(value) || typeof value.title !== 'string' || !value.title.trim()) return [];
    const listing = listed.get(uri);
    return [{
      provider: 'bazaar', storefront: BAZAAR_STOREFRONT, product: uri, title: value.title.trim(),
      files: Array.isArray(value.items) ? value.items.length : 0,
      ...(listing ? { price: { amount: listing.amount, currency: listing.currency } } : {}),
      forSale: !!listing?.active,
    }];
  }).sort((a, b) => Number(b.forSale) - Number(a.forSale) || a.title.localeCompare(b.title));
}

/** the storefront's own page for a product, where a buyer buys it: https://{storefront host}/item/{product rkey} */
export function bazaarItemUrl(storefront: string, product: string): string | undefined {
  const host = /^did:web:([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i.exec(storefront)?.[1];
  const rkey = new RegExp(`^at://[^/]+/${BAZAAR.replaceAll('.', '\\.')}\\.catalog\\.product/([A-Za-z0-9._~:-]{1,512})$`).exec(product)?.[1];
  return host && rkey ? `https://${host.toLowerCase()}/item/${rkey}` : undefined;
}

const bazaar: ReceiptProvider = {
  id: 'bazaar',
  name: 'bazaar',
  checkoutUrl: rule => bazaarItemUrl(rule.storefront, rule.product),
  async products(shop, list) {
    const [products, listings] = await Promise.all([every(list, shop, `${BAZAAR}.catalog.product`), every(list, shop, `${BAZAAR}.catalog.listing`)]);
    return bazaarProducts(shop, products, listings);
  },
};

/** the providers plyr.fm supports */
export const RECEIPT_PROVIDERS: readonly ReceiptProvider[] = [bazaar];

export function receiptProvider(id: string, providers: readonly ReceiptProvider[] = RECEIPT_PROVIDERS): ReceiptProvider | undefined {
  return providers.find(provider => provider.id === id);
}

export function providerName(id: string, providers: readonly ReceiptProvider[] = RECEIPT_PROVIDERS): string {
  return receiptProvider(id, providers)?.name ?? 'another store';
}

/** the providers the server says count for this artist, that this build knows */
export function openProviders(storeProviders: unknown, providers: readonly ReceiptProvider[] = RECEIPT_PROVIDERS): ReceiptProvider[] {
  const ids = Array.isArray(storeProviders) ? storeProviders.filter((id): id is string => typeof id === 'string') : [];
  return providers.filter(provider => ids.includes(provider.id));
}
