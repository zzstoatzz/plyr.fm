import type { Artist, Track } from '../api.ts';
import { listenBlock } from '../listen-blocked.ts';
import { offerFor, supportLink } from '../selling.ts';
import { implicitRule, type Policy } from './policy.ts';
import { waysIn, type WayIn } from './ways-in.ts';

export type PlayRefusalAction =
  | { kind: 'buy'; label: string; url: string }
  | { kind: 'sign-in'; label: string }
  | { kind: 'ways-in'; label: string };

export interface PlayRefusal {
  message: string;
  /** a refusal the listener can do something about reads as a note, not a failure */
  type: 'info' | 'error';
  action?: PlayRefusalAction;
}

/**
 * the buy a refused play offers: only a store whose receipt opens the track here. a plain buy link never unlocks it
 * (decisions.md, selling), so that one waits on the track page beside the note that says so.
 */
export function buyWay(ways: WayIn[]): WayIn | undefined {
  return ways.find(way => way.kind === 'receipt' && way.url);
}

/**
 * What a play that failed says in a toast, the same on every play button: why, and the one thing to do about it.
 * `ways` are the track's ways in once known; without a buy among them the action leads to all of them.
 */
export function playRefusal(error: string, artist: string, ways?: WayIn[]): PlayRefusal {
  const block = listenBlock(error);
  const buy = ways && buyWay(ways);
  // signing in alone wouldn't open it, so a listener who hasn't is told it's sold, not only that it wants an account
  if (block === 'sign-in' && buy?.url) return { message: `${artist} sells this one. sign in if you own it`, type: 'info', action: { kind: 'buy', label: 'buy it', url: buy.url } };
  if (block === 'sign-in') return { message: 'this track requires an account', type: 'info', action: { kind: 'sign-in', label: 'sign in' } };
  if (block === 'reconnect') return { message: 'your sign-in is out of date', type: 'info', action: { kind: 'sign-in', label: 'sign in again' } };
  if (block === 'unsupported-host') return { message: 'your hosting provider can’t open private tracks yet', type: 'info' };
  if (block === 'damaged') return { message: 'this track’s file is damaged', type: 'error' };
  if (block === 'no-access') {
    return {
      message: `${artist} shares this one with some people`,
      type: 'info',
      action: buy?.url ? { kind: 'buy', label: 'buy it', url: buy.url } : { kind: 'ways-in', label: 'how to listen' }
    };
  }
  return { message: error, type: 'error' };
}

export interface RefusalSources {
  /** the track's closed space, when it has one */
  space: string | undefined;
  artist: (did: string) => Promise<Pick<Artist, 'offers' | 'support_url'> | undefined>;
  album: (track: Track) => Promise<{ uri: string } | null | undefined>;
  policies: (author: string, space: string) => Promise<Policy[]>;
  viewer: string | undefined;
  artistName: string;
}

/** the ways in a refused play's toast picks from, read the way the ways-in panel reads them; quiet on failure */
export async function refusalWays(track: Track, sources: RefusalSources): Promise<WayIn[]> {
  const { space } = sources;
  if (!space) return [];
  const [artist, album, policies] = await Promise.all([
    sources.artist(track.artist.did).catch(() => undefined),
    sources.album(track).catch(() => null),
    sources.policies(track.artist.did, space).catch((): Policy[] => [])
  ]);
  const fallback = implicitRule(space);
  const rules = policies.length ? policies : fallback ? [{ rule: fallback }] : [];
  const offer = offerFor(artist, [track.record.uri, album?.uri]);
  return waysIn({ artist: sources.artistName, rules, offer, support: supportLink(artist), viewer: sources.viewer }).ways;
}
