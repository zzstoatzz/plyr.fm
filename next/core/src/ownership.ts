import type { Track } from './api.ts';
import type { TrackBuyers } from './track-buyers.ts';
import { formatProvider, receiptProvider } from './access/providers.ts';
import { yoursLine, type WaysInInput } from './access/ways-in.ts';

// whether the person looking already owns a track, from the attestations plyr.fm can see: the store-signed receipts
// in the public buyers list (checked server-side), or the artist's PDS granting them in through a purchase rule.
// every buy link, buy card and "who can listen" panel reads this, so a buyer is never asked to buy what they own.

export interface OwnershipEvidence {
  viewer?: string | null;
  /** the track's buyers, as the server checked their receipts */
  buyers?: TrackBuyers;
  /** the artist's PDS granted this viewer a credential for the track's space */
  granted?: boolean | null;
  /** the track's access rules, when read: a grant only means "bought" when a purchase is how in */
  rules?: WaysInInput['rules'];
}

/** 'artist': it's theirs. a line: they bought it, said as listeners see it. undefined: nothing says they own it */
export type Ownership = { kind: 'artist' } | { kind: 'bought'; line: string };

export function trackOwnership(track: Pick<Track, 'artist'>, evidence: OwnershipEvidence): Ownership | undefined {
  const { viewer, buyers, granted, rules } = evidence;
  if (!viewer) return undefined;
  if (viewer === track.artist.did) return { kind: 'artist' };
  if (buyers?.data.some(buyer => buyer.did === viewer)) return { kind: 'bought', line: boughtWhere(buyers) };
  const ruled = granted === true && rules ? yoursLine(rules) : undefined;
  return ruled ? { kind: 'bought', line: ruled } : undefined;
}

/** an album or release: bought when the viewer holds a receipt for that release itself (not just one of its tracks) */
export function releaseOwnership(release: { uri: string; artist: string }, evidence: Pick<OwnershipEvidence, 'viewer' | 'buyers'>): Ownership | undefined {
  const { viewer, buyers } = evidence;
  if (!viewer) return undefined;
  if (viewer === release.artist) return { kind: 'artist' };
  if (buyers?.data.some(buyer => buyer.did === viewer) && buyers.goods.some(good => good.good === release.uri)) return { kind: 'bought', line: boughtWhere(buyers) };
  return undefined;
}

/** true when nothing should offer to sell it to this viewer */
export function owns(ownership: Ownership | undefined): boolean {
  return !!ownership;
}

function boughtWhere(buyers: TrackBuyers): string {
  for (const good of buyers.goods) {
    const provider = formatProvider(good.format) ?? receiptProvider(good.format);
    if (provider) return `you bought this on ${provider.name}`;
  }
  return 'you bought this';
}
