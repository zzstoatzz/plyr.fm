import type { Track } from '../api.ts';
import { isPrivateTrack } from '../track-access.ts';
import { buying, onlyYou, setBuying, setReceipt, setWay, type AccessDraft, type WayDraft } from '../publishing/upload-access.ts';
import { isOpen } from './policy.ts';
import type { StoreProduct } from './providers.ts';
import { titleKey } from './stores.ts';

// who can listen, as the artist picks it: everyone or only you on their own,
// or any mix of the people between them. each is also where the track lives:
// everyone is the public repo; a mix is a public listing with its audio in a
// space plyr.fm manages; only you is the private space.

export type Audience = 'everyone' | 'supporters' | 'only-you';

/** the people a track can be opened to, in order, in the same words on every client */
export type Choice = 'bought' | 'supporter' | 'signedIn' | 'members';
export const CHOICES: readonly { value: Choice; title: string }[] = [
  { value: 'bought', title: 'people who bought it' },
  { value: 'supporter', title: 'people who support you' },
  { value: 'signedIn', title: 'anyone signed in' },
  { value: 'members', title: 'people you name' },
];

export function chosen(access: AccessDraft, choice: Choice): boolean {
  return choice === 'bought' ? buying(access) : access.ways.some(way => way.kind === choice);
}

/** the last one left can't be unpicked: that would silently hide the track. pick only you or everyone instead */
export function lastChoice(access: AccessDraft, choice: Choice): boolean {
  return chosen(access, choice) && CHOICES.filter(item => chosen(access, item.value)).length === 1;
}

export function audienceOf(access: AccessDraft): Audience {
  return !access.closed ? 'everyone' : onlyYou(access) ? 'only-you' : 'supporters';
}

export function pickAlone(audience: 'everyone' | 'only-you'): AccessDraft {
  return { closed: audience === 'only-you', ways: [] };
}

const isFor = (choice: Choice) => (way: WayDraft) => choice === 'bought' ? way.kind === 'receipt' || way.kind === 'purchase' : way.kind === choice;

/** what was picked or typed under each choice, newest first, so leaving one and coming back doesn't lose it */
export function keepWays(kept: readonly WayDraft[], access: AccessDraft): WayDraft[] {
  return [...access.ways, ...kept.filter(way => !access.ways.some(now => now.kind === way.kind))];
}

/**
 * the draft with `choice` added to the mix or taken out of it. adding it brings back what was `kept`
 * under it; "people who bought it" with nothing kept starts with what's `offered` under the same title.
 */
export function pickChoice(access: AccessDraft, choice: Choice, on: boolean, { kept, offered, title }: { kept: readonly WayDraft[]; offered: readonly StoreProduct[]; title: string }): AccessDraft {
  const before = on ? kept.filter(isFor(choice)) : [];
  const from: AccessDraft = { ...access, closed: true, ways: [...access.ways.filter(way => !on || !isFor(choice)(way)), ...before] };
  if (choice !== 'bought') return setWay(from, choice, on);
  const next = setBuying(from, on);
  const same = on && !before.length ? offered.find(product => product.forSale && titleKey(product.title) === titleKey(title)) : undefined;
  return same ? setReceipt(next, same, true) : next;
}

/** where a published track lives now */
export function trackAudience(track: Track): Audience {
  if (isPrivateTrack(track)) return 'only-you';
  return isOpen(track) ? 'everyone' : 'supporters';
}

export function audienceTitle(audience: Audience): string {
  return audience === 'everyone' ? 'everyone' : audience === 'only-you' ? 'only you' : 'people you choose';
}
