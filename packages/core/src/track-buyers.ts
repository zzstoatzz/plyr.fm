import type { LikeActor } from './api.ts';
import { formatProvider, receiptProvider, type ReceiptProvider } from './access/providers.ts';

// who bought a track: accounts whose store-signed receipts cover what the
// artist's receipt rule on the track names. the server checks each receipt's
// signature (backend space/buyers.zig); the client only shows the answer.

/** one thing whose purchase counts, as the artist's receipt rule names it */
export interface StoreGood { format: string; issuer: string; good: string }

export interface TrackBuyers { data: LikeActor[]; goods: StoreGood[] }

export const NO_BUYERS: TrackBuyers = { data: [], goods: [] };

/** the store page where a listener can buy what the first rule names, when its store has one */
export function storeCheckout(goods: StoreGood[], providers?: readonly ReceiptProvider[]): { url: string; store: string } | undefined {
  for (const good of goods) {
    // a rule written before 2026-12-10 names its store's id where the format goes
    const provider = formatProvider(good.format, providers) ?? receiptProvider(good.format, providers);
    const url = provider?.checkoutUrl({ kind: 'receipt', ...good });
    if (provider && url) return { url, store: provider.name };
  }
  return undefined;
}

/** how many, as shown: the server lists at most 100 */
export function boughtCount(count: number): string {
  return count >= 100 ? '100+' : String(count);
}

/** "6 bought this" */
export function boughtLine(count: number): string {
  return `${boughtCount(count)} bought this`;
}

/** a buyer's name as listeners see it: their display name, else their handle */
export function buyerName(actor: LikeActor): string {
  return actor.profile?.display_name || actor.profile?.handle || 'a listener';
}
