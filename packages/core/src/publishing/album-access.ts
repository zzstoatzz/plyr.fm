import type { Rule } from '../access/policy.ts';
import type { StoreProduct } from '../access/providers.ts';
import { singleInstead } from '../access/stores.ts';
import { limitLabel } from './pds-limit.ts';
import { MAX_AUDIO_BYTES } from './track-audio.ts';

// a closed album is one thing sold, so its tracks share one space and one set
// of ways in. a track the store also sells alone is its own thing: it keeps a
// space of its own, opened by buying either.

type Sold = Pick<StoreProduct, 'issuer' | 'good'>;
const opens = (rule: Rule, product: Sold) => rule.kind === 'receipt' && rule.issuer === product.issuer && rule.good === product.good;

/** the single to open a track with when the album was picked by a release that includes it */
function soldAlone(products: readonly StoreProduct[], rules: readonly Rule[], title: string) {
  return singleInstead(products, products.filter(product => rules.some(rule => opens(rule, product))), title);
}

/** what each track's upload carries: the album's space and ways in, or its own when it's also sold alone */
export function albumTrackAccess(rules: readonly Rule[], products: readonly StoreProduct[], albumKey: string, title: string): { waysIn?: Rule[]; spaceKey?: string } {
  if (!rules.length) return {};
  const found = soldAlone(products, rules, title);
  if (!found) return { waysIn: [...rules], spaceKey: albumKey };
  const { single, bundles } = found;
  // a single's rule also takes receipts for a release that includes it, so album buyers still get in
  return { waysIn: [...rules.filter(rule => !bundles.some(bundle => opens(rule, bundle))), { kind: 'receipt', format: single.format, issuer: single.issuer, good: single.good }] };
}

/** a closed track's file goes to the artist's PDS whole, so one too big for it stops the album before any track is sent */
export function closedAlbumProblem(files: readonly { name: string; size: number }[], limit = MAX_AUDIO_BYTES): string | undefined {
  const big = files.filter(file => file.size > limit).map(file => file.name);
  if (!big.length) return undefined;
  return `closed tracks can be up to ${limitLabel(limit)} for now. choose a smaller file for ${big.length > 3 ? `${big.slice(0, 3).join(', ')} and ${big.length - 3} more` : big.join(', ')}, or open the album to everyone.`;
}
