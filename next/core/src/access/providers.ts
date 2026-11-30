import type { Rule } from './policy.ts';

// storefronts an artist can sell through, so that buying there opens a closed
// track here. each one plyr.fm supports is reviewed and added by hand, here
// and as a verifier in next/backend/src/internal/space/providers.zig; a
// receipt rule naming any other provider opens nothing.

type ReceiptRule = Extract<Rule, { kind: 'receipt' }>;

export interface ReceiptProvider {
  /** the id receipt rules carry, e.g. 'bazaar' */
  id: string;
  /** how listeners and artists see it: "bought on {name}" */
  name: string;
  /** where a listener goes to buy what a rule names */
  checkoutUrl(rule: ReceiptRule): string | undefined;
}

/** the providers plyr.fm supports. empty until the first one is reviewed. */
export const RECEIPT_PROVIDERS: readonly ReceiptProvider[] = [];

export function receiptProvider(id: string, providers: readonly ReceiptProvider[] = RECEIPT_PROVIDERS): ReceiptProvider | undefined {
  return providers.find(provider => provider.id === id);
}

export function providerName(id: string, providers: readonly ReceiptProvider[] = RECEIPT_PROVIDERS): string {
  return receiptProvider(id, providers)?.name ?? 'another store';
}
