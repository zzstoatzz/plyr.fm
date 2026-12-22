import type { Track } from '../api.ts';
import { isPrivateTrack } from '../track-access.ts';
import { addWay, buying, onlyYou, type AccessDraft } from '../publishing/upload-access.ts';
import { isOpen } from './policy.ts';

// who can listen, as the artist picks it: each choice is also where the track
// lives. everyone is the public repo; people you choose is a public listing
// with its audio in a space plyr.fm manages; only you is the private space.

export type Audience = 'everyone' | 'supporters' | 'only-you';

export const AUDIENCES: readonly { value: Audience; title: string; detail: string; say: string }[] = [
  { value: 'everyone', title: 'everyone', detail: 'free to play', say: 'anyone with the link can play it, signed in or not.' },
  { value: 'supporters', title: 'people you choose', detail: 'everyone can see it. only they can play it.', say: 'tick who can play it. everyone else sees how to get in.' },
  { value: 'only-you', title: 'only you', detail: 'hidden from everyone else', say: 'only you can see it or play it. it’s off your profile, feeds and search.' },
];

/** an album's tracks are public listings, so it can't be only you */
export const ALBUM_AUDIENCES = AUDIENCES.filter(item => item.value !== 'only-you');

/** the ticks inside "people you choose", in order, in the same words on every client */
export type Choice = 'bought' | 'supporter' | 'signedIn' | 'members';
export const CHOICES: readonly { value: Choice; title: string; detail: string }[] = [
  { value: 'bought', title: 'people who bought it', detail: 'pick where they buy it' },
  { value: 'supporter', title: 'people who support you', detail: 'any payment to you, any amount' },
  { value: 'signedIn', title: 'anyone signed in', detail: 'any account, on plyr.fm or another app' },
  { value: 'members', title: 'people you name', detail: 'they sign in to listen. the list is public.' },
];

export function chosen(access: AccessDraft, choice: Choice): boolean {
  return choice === 'bought' ? buying(access) : access.ways.some(way => way.kind === choice);
}

/** the one tick left can't be taken away: untick it by picking only you instead */
export function lastChoice(access: AccessDraft, choice: Choice): boolean {
  return chosen(access, choice) && CHOICES.filter(item => chosen(access, item.value)).length === 1;
}

export function audienceOf(access: AccessDraft): Audience {
  return !access.closed ? 'everyone' : onlyYou(access) ? 'only-you' : 'supporters';
}

/** the draft with `audience` picked; supporters keeps the ways already there, or starts with supporters */
export function withAudience(access: AccessDraft, audience: Audience): AccessDraft {
  if (audience === 'everyone') return { closed: false, ways: [] };
  if (audience === 'only-you') return { closed: true, ways: [] };
  return access.closed && !onlyYou(access) ? access : { closed: true, ways: addWay([], 'supporter') };
}

/** where a published track lives now */
export function trackAudience(track: Track): Audience {
  if (isPrivateTrack(track)) return 'only-you';
  return isOpen(track) ? 'everyone' : 'supporters';
}

export function audienceTitle(audience: Audience): string {
  return AUDIENCES.find(item => item.value === audience)!.title;
}
