import type { Artist, ListSummary, Track } from '@plyr/next-core/api';
import type { OwnedFilter } from '@plyr/next-core/catalog/owned';
import { loadPrivateTracks as readPrivateTracks } from '@plyr/next-core/publishing/private-music';
import { auth } from '$lib/auth';
import { privateMusic } from '$lib/private-library';
import { reads } from '$lib/session-reads';

type Account = ReturnType<typeof auth.getAuth>;

export interface Portal {
  profile?: Artist | null;
  tracks?: Track[];
  privateTracks: Track[];
  albums?: ListSummary[];
  tab: 'tracks' | 'albums';
  filter: OwnedFilter;
}

/** The whole catalog plus what you last searched, kept for the session so coming back is instant. */
let current: { rpc: Account['rpc']; portal: Portal } | undefined;

auth.subscribe(() => {
  if (current && auth.getAuth().rpc !== current.rpc) current = undefined;
});

export function portalFor(account: Account): Portal {
  if (current && current.rpc === account.rpc) return current.portal;
  const portal: Portal = { privateTracks: [], tab: 'tracks', filter: { query: '', sort: 'recent' } };
  current = { rpc: account.rpc, portal };
  return portal;
}

/** Each catalog read answers from the session's copy for a minute and until a write here changes it. */
export const loadProfile = (did: string) => reads.profile.load(did);
export const loadTracks = (did: string) => reads.uploads.load(did);
export const loadAlbums = (did: string) => reads.albums.load(did);

/** Tracks that live only on your own PDS (private or space uploads), which the catalog can't list. Read on
 * every visit, behind what the page already shows: writes to them don't all pass through the catalog's revision. */
export function loadPrivateTracks(account: Account, onCovers: (some: Track[]) => void) {
  if (!account.privatePublishing && !account.privateDeleting) return Promise.resolve({ tracks: [] as Track[], covered: Promise.resolve([] as Track[]) });
  const library = privateMusic(account);
  return readPrivateTracks(cursor => library.list(cursor, onCovers));
}
