import type { Track } from '../api.ts';
import { isPrivateTrack } from '../track-access.ts';
import { addWay, type AccessDraft, type WayKind } from '../publishing/upload-access.ts';
import { isOpen } from './policy.ts';

// who can listen, as the artist picks it: each choice is also where the track
// lives. everyone is the public repo; supporters & buyers is a public listing
// with its audio in a space plyr.fm manages; only you is the private space.

export type Audience = 'everyone' | 'supporters' | 'only-you';

export const AUDIENCES: readonly { value: Audience; title: string; detail: string; say: string }[] = [
  { value: 'everyone', title: 'everyone', detail: 'free to play', say: 'anyone with the link can play it, signed in or not.' },
  { value: 'supporters', title: 'supporters & buyers', detail: 'anyone sees it, they play it', say: 'anyone can find it and see how to get in. these people can play it:' },
  { value: 'only-you', title: 'only you', detail: 'hidden from everyone else', say: 'only you can see it or play it. it’s off your profile, feeds and search.' },
];

/** the ways in offered under supporters & buyers */
export const OFFERED_WAYS: readonly WayKind[] = ['supporter', 'purchase', 'signedIn'];

export function audienceOf(access: AccessDraft): Audience {
  return !access.closed ? 'everyone' : access.ways.length ? 'supporters' : 'only-you';
}

/** the draft with `audience` picked; supporters keeps the ways already there, or starts with supporters */
export function withAudience(access: AccessDraft, audience: Audience): AccessDraft {
  if (audience === 'everyone') return { closed: false, ways: [] };
  if (audience === 'only-you') return { closed: true, ways: [] };
  return { closed: true, ways: access.closed && access.ways.length ? access.ways : addWay([], 'supporter') };
}

/** where a published track lives now */
export function trackAudience(track: Track): Audience {
  if (isPrivateTrack(track)) return 'only-you';
  return isOpen(track) ? 'everyone' : 'supporters';
}

export function audienceTitle(audience: Audience): string {
  return AUDIENCES.find(item => item.value === audience)!.title;
}
