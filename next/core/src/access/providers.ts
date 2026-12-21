import type { Rule } from './policy.ts';

// storefronts an artist can sell through, so that buying there opens a closed
// track here. each one plyr.fm supports is reviewed and added by hand, here
// and as a verifier in next/backend/src/internal/space/providers.zig; a
// receipt rule naming any other provider opens nothing. the server says which
// of these count for an artist (the artist read's `store_providers`).

type ReceiptRule = Extract<Rule, { kind: 'receipt' }>;

/**
 * something for sale in a shop, in the same shape whatever the store. a store
 * sells bundles (an album, a tape) and singles (one track, sold alone or only
 * inside bundles). a rule naming a single is met by buying it alone or by
 * buying any bundle it comes in, so a track sold both ways names its single.
 */
export interface StoreProduct {
  provider: string;
  /** the receipt record type its store writes: a receipt rule's format */
  format: string;
  /** the store DID that signs its receipts: a receipt rule's issuer */
  issuer: string;
  /** its at-uri in the store's catalog: what a receipt rule names as its good */
  good: string;
  kind: 'bundle' | 'single';
  title: string;
  /** how many files buying it gets you */
  files: number;
  /** a bundle's singles, by title */
  contents?: string[];
  /** the bundles a single also comes in, by title */
  partOf?: string[];
  /** from the store's current listing of this product itself, display only */
  price?: { amount: number; currency: string };
  /** a single is for sale when it's sold alone or comes in a bundle for sale */
  forSale: boolean;
  /** a single with its own listing; always true for a bundle that's for sale */
  soldAlone?: boolean;
}

/** reads one page of a repo's collection; the caller owns the network */
export type ListRecords = (repo: string, collection: string, cursor?: string) => Promise<{ records: { uri: string; value: unknown }[]; cursor?: string }>;

export interface ReceiptProvider {
  /** the store's short id, as the stores setting and the server name it, e.g. 'bazaar' */
  id: string;
  /** the receipt record type it writes into buyers' repos: a receipt rule's format */
  format: string;
  /** how listeners and artists see it: "bought on {name}" */
  name: string;
  /** where a listener goes to buy what a rule names, when the store has a page for it */
  checkoutUrl(rule: ReceiptRule): string | undefined;
  /**
   * stores whose receipts are signed by a storefront of the seller's own (a
   * did:web on their domain), not by the shop account, ask for it when
   * connecting: the storefront DID is the issuer of every rule for the shop
   */
  storefront?: { ask: string; placeholder: string; did(address: string): string | undefined };
  /** everything `shop` (the DID whose repo holds the catalog) sells, signed for by `storefront` */
  products(shop: string, list: ListRecords, storefront?: string): Promise<StoreProduct[]>;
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
// merchant's repo; receipts are signed by the merchant's own storefront, one
// self-hosted instance per seller, as did:web:{its domain}. nothing in the
// merchant's repo names that domain, so the artist gives it when connecting.
const BAZAAR = 'diamonds.whereditgo.bazaar';
/**
 * whereditgo.diamonds' own storefront: the issuer for a bazaar store saved
 * before stores carried a storefront (only that shop was connected then)
 */
export const BAZAAR_STOREFRONT = 'did:web:bazaar.whereditgo.diamonds';
export const BAZAAR_RECEIPT = `${BAZAAR}.purchase.receipt`;

type Listed = { amount: number; currency: string; active: boolean; at: string };
type Row = { uri: string; value: unknown };
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;

/**
 * bazaar's products in `shop`: its bundles (catalog.product) and singles
 * (catalog.item), each priced from its newest active listing. a bundle's
 * listing is top-level; a single's may sit under a bundle's listing.
 */
export function bazaarProducts(shop: string, products: Row[], listings: Row[], items: Row[] = [], issuer: string = BAZAAR_STOREFRONT): StoreProduct[] {
  const productPrefix = `at://${shop}/${BAZAAR}.catalog.product/`;
  const itemPrefix = `at://${shop}/${BAZAAR}.catalog.item/`;
  const listed = new Map<string, Listed>();
  for (const { value } of listings) {
    if (!object(value) || !object(value.item) || typeof value.item.uri !== 'string') continue;
    if (value.item.uri.startsWith(productPrefix) && value.parentListing !== undefined) continue;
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
  const titles = new Map(items.flatMap(({ uri, value }): [string, string][] => {
    const title = uri.startsWith(itemPrefix) && object(value) ? text(value.title) : undefined;
    return title ? [[uri, title]] : [];
  }));
  const priced = (uri: string) => { const listing = listed.get(uri); return listing ? { price: { amount: listing.amount, currency: listing.currency } } : {}; };
  const bundlesOf = new Map<string, StoreProduct[]>();
  const bundles = products.flatMap(({ uri, value }): StoreProduct[] => {
    const title = uri.startsWith(productPrefix) && object(value) ? text(value.title) : undefined;
    if (!title || !object(value)) return [];
    const inside = Array.isArray(value.items) ? value.items.flatMap(item => object(item) && typeof item.uri === 'string' ? [item.uri] : []) : [];
    const forSale = !!listed.get(uri)?.active;
    const bundle: StoreProduct = {
      provider: 'bazaar', format: BAZAAR_RECEIPT, issuer, good: uri, kind: 'bundle', title, files: Array.isArray(value.items) ? value.items.length : 0,
      contents: inside.flatMap(item => titles.get(item) ?? []), ...priced(uri), forSale, soldAlone: forSale,
    };
    for (const item of inside) bundlesOf.set(item, [...bundlesOf.get(item) ?? [], bundle]);
    return [bundle];
  });
  // a single counts when it can be bought: alone, or inside a bundle
  const singles = [...titles].flatMap(([uri, title]): StoreProduct[] => {
    const parents = bundlesOf.get(uri) ?? [];
    if (!parents.length && !listed.has(uri)) return [];
    const soldAlone = !!listed.get(uri)?.active;
    return [{
      provider: 'bazaar', format: BAZAAR_RECEIPT, issuer, good: uri, kind: 'single', title, files: 1,
      partOf: parents.map(bundle => bundle.title), ...priced(uri), soldAlone, forSale: soldAlone || parents.some(bundle => bundle.forSale),
    }];
  });
  return [...bundles, ...singles].sort((a, b) => Number(b.forSale) - Number(a.forSale) || Number(a.kind === 'single') - Number(b.kind === 'single') || a.title.localeCompare(b.title));
}

/**
 * a storefront's did:web from its web address, as a seller types it:
 * "shop.example.com", "https://shop.example.com/", or the DID itself
 */
export function webStorefront(address: string): string | undefined {
  const text = address.trim().toLowerCase();
  const host = text.startsWith('did:web:') ? text.slice('did:web:'.length) : text.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) && !/(^|\.)-|-($|\.)/.test(host) ? `did:web:${host}` : undefined;
}

/** the storefront's own page for a product or single, where a buyer buys it: https://{storefront host}/item/{rkey} */
export function bazaarItemUrl(issuer: string, good: string): string | undefined {
  const host = /^did:web:([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i.exec(issuer)?.[1];
  const rkey = new RegExp(`^at://[^/]+/${BAZAAR.replaceAll('.', '\\.')}\\.catalog\\.(?:product|item)/([A-Za-z0-9._~:-]{1,512})$`).exec(good)?.[1];
  return host && rkey ? `https://${host.toLowerCase()}/item/${rkey}` : undefined;
}

const bazaar: ReceiptProvider = {
  id: 'bazaar',
  format: BAZAAR_RECEIPT,
  name: 'bazaar',
  checkoutUrl: rule => bazaarItemUrl(rule.issuer, rule.good),
  storefront: { ask: "your store's web address", placeholder: 'shop.example.com', did: webStorefront },
  async products(shop, list, storefront) {
    const [products, listings, items] = await Promise.all(['product', 'listing', 'item'].map(name => every(list, shop, `${BAZAAR}.catalog.${name}`)));
    return bazaarProducts(shop, products, listings, items, storefront);
  },
};

/** the providers plyr.fm supports */
export const RECEIPT_PROVIDERS: readonly ReceiptProvider[] = [bazaar];

export function receiptProvider(id: string, providers: readonly ReceiptProvider[] = RECEIPT_PROVIDERS): ReceiptProvider | undefined {
  return providers.find(provider => provider.id === id);
}

/** the store whose receipts are of this format */
export function formatProvider(format: string, providers: readonly ReceiptProvider[] = RECEIPT_PROVIDERS): ReceiptProvider | undefined {
  return providers.find(provider => provider.format === format);
}

export function providerName(id: string, providers: readonly ReceiptProvider[] = RECEIPT_PROVIDERS): string {
  return receiptProvider(id, providers)?.name ?? 'another store';
}

/** the providers the server says count for this artist, that this build knows */
export function openProviders(storeProviders: unknown, providers: readonly ReceiptProvider[] = RECEIPT_PROVIDERS): ReceiptProvider[] {
  const ids = Array.isArray(storeProviders) ? storeProviders.filter((id): id is string => typeof id === 'string') : [];
  return providers.filter(provider => ids.includes(provider.id));
}
