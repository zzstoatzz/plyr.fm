import type { PlaylistSuggestion, Track } from '../api.ts';
import type { Follow } from '../home-network.ts';
import { sayFailure } from '../plain-error.ts';

export type People = ReadonlyMap<string, Follow>;
export interface PlaylistPick {
  track: Track;
  /** why it's here, in a few words */
  why: string;
  /** drawn before the words: someone's picture, or a mark for how it was found */
  mark: { face: string | null } | 'wave' | 'heart' | 'tag';
}
/** What the picks go by: you, the name typed, or the tracks already in. */
export type PicksBasis = 'you' | 'name' | 'tracks';
export interface PlaylistPicksView { basis: PicksBasis; picks: readonly PlaylistPick[]; loading: boolean; error?: string; more: boolean }
export interface PicksQuery {
  /** everything in the playlist, oldest first */
  tracks: readonly Track[];
  name: string;
  onlyYou: boolean;
}

const SHOWN = 6;
const SEEDS = 20;
const EXCLUDED = 40;
const TYPING = 350;

type Item = PlaylistSuggestion | PlaylistPick;
const uriOf = (track: Track) => track.record.uri;
/** an only-you track's address never leaves the account */
const open = (uri: string) => !uri.includes('/space/');

export function suggestionPick({ track, reason, liked_by }: PlaylistSuggestion, people: People): PlaylistPick {
  const { kind, list, track: via, tag } = reason;
  if (kind === 'list' && list) {
    const by = list.owner.display_name?.trim() || list.owner.handle;
    return { track, mark: { face: list.owner.avatar_url }, why: via ? `with ${via.title} in ${list.name}` : `in ${list.name}, by ${by}` };
  }
  const friend = liked_by.map(did => people.get(did)).find(person => person?.name);
  if (friend) return { track, mark: { face: friend.avatar }, why: `${friend.name} likes this` };
  if (kind === 'sound' && via) return { track, mark: 'wave', why: `sounds like ${via.title}` };
  if (kind === 'liked' && via) return { track, mark: 'heart', why: `fans of ${via.title} like this` };
  return { track, mark: 'tag', why: kind === 'tag' && tag ? `tagged ${tag}` : 'the name matches' };
}

/** Before there is a name or a track to go by: your likes and the newest from people you follow, in turn, one per artist. */
export function startingPicks(likes: readonly Track[], followed: readonly Track[], popular: readonly Track[]): PlaylistPick[] {
  const mine = likes.map((track): PlaylistPick => ({ track, mark: 'heart', why: 'you liked this' }));
  const theirs = followed.map((track): PlaylistPick => ({ track, mark: { face: track.artist.profile.avatar_url }, why: 'you follow them' }));
  const inTurn = Array.from({ length: Math.max(mine.length, theirs.length) }, (_, at) => [mine[at], theirs[at]]).flat();
  const artists = new Set<string>();
  return [...inTurn, ...popular.map((track): PlaylistPick => ({ track, mark: 'heart', why: 'popular this month' }))].filter(pick => {
    if (!pick || artists.has(pick.track.artist.did)) return false;
    artists.add(pick.track.artist.did);
    return true;
  });
}

/**
 * The picks under a playlist being made. Adding one puts the next in its place and leaves the rest where they are, so
 * nothing moves under a finger; what comes after them is asked for again with the new track counted in.
 */
export function createPlaylistPicks({ suggest, start, people, viewer }: {
  suggest: (query: { seeds: string[]; name?: string; exclude: string[]; viewer?: string }, signal: AbortSignal) => Promise<PlaylistSuggestion[]>;
  start: () => Promise<PlaylistPick[]>;
  people: () => Promise<People>;
  viewer: string;
}) {
  let view: PlaylistPicksView = { basis: 'you', picks: [], loading: true, more: false };
  let shown: Item[] = [];
  let spare: Item[] = [];
  let known: People = new Map();
  let query: PicksQuery | undefined;
  let asked = '';
  let request: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const passed = new Set<string>();
  const listeners = new Set<() => void>();

  function publish(change: Partial<PlaylistPicksView> = {}) {
    view = { ...view, ...change, more: shown.length === SHOWN, picks: shown.map(item => 'reason' in item ? suggestionPick(item, known) : item) };
    for (const listener of listeners) listener();
  }
  function fill(items: Item[], from: Item[]) {
    const held = new Set((query?.tracks ?? []).map(uriOf));
    const seen = new Set<string>();
    const fresh = (item: Item) => { const uri = uriOf(item.track); return !held.has(uri) && !seen.has(uri) && !!seen.add(uri); };
    const kept = items.map(item => fresh(item) ? item : undefined);
    const rest = from.filter(fresh);
    shown = [...kept.map(item => item ?? rest.shift()), ...Array.from({ length: Math.max(0, SHOWN - kept.length) }, () => rest.shift())].filter(item => !!item);
    spare = rest;
  }

  async function ask(basis: PicksBasis, replace: boolean) {
    request?.abort();
    const mine = request = new AbortController();
    const { tracks, name, onlyYou } = query!;
    const keep = basis === 'tracks' && view.basis === 'tracks' && !replace;
    publish({ loading: true, error: undefined });
    try {
      let items: Item[] = [], found = basis;
      if (basis !== 'you') {
        const uris = tracks.map(uriOf).filter(open);
        const seeds = uris.slice(-SEEDS);
        const exclude = [...uris.slice(0, -SEEDS), ...passed, ...(keep ? shown.map(item => uriOf(item.track)) : [])].slice(-EXCLUDED);
        items = await suggest({ seeds, exclude, ...(onlyYou ? {} : { name: name.trim() || undefined, viewer }) }, mine.signal);
      }
      // a name that leads nowhere still leaves something to start from
      if (!items.length && basis === 'name') found = 'you';
      if (found === 'you') items = await start();
      if (mine.signal.aborted) return;
      // out of others: the ones put aside may come round again
      if (!items.length && replace) passed.clear();
      else fill(keep ? shown : [], items);
      publish({ basis: found, loading: false });
    } catch (failure) {
      if (!mine.signal.aborted) publish({ loading: false, error: shown.length ? undefined : sayFailure(failure, 'could not load suggestions.') });
    }
  }

  function basisOf({ tracks, name, onlyYou }: PicksQuery): PicksBasis {
    if (tracks.some(track => open(uriOf(track)))) return 'tracks';
    // an only-you playlist's name stays with its owner
    return !onlyYou && Array.from(name.trim()).length > 2 ? 'name' : 'you';
  }

  void people().then(found => { known = found; publish(); }, () => {});

  return {
    snapshot: () => view,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    update(next: PicksQuery) {
      const basis = basisOf(next);
      const key = basis === 'tracks' ? next.tracks.map(uriOf).join() : basis === 'name' ? next.name.trim().toLowerCase() : '';
      const held = query?.tracks.length ?? 0;
      query = next;
      if (next.tracks.length !== held) { fill(shown, spare); publish(); }
      if (asked === basis + key) return;
      asked = basis + key;
      if (basis !== 'tracks') passed.clear();
      clearTimeout(timer);
      if (basis === 'name') timer = setTimeout(() => { void ask(basis, false); }, TYPING);
      else void ask(basis, false);
    },
    /** Puts these aside for others. */
    others() {
      if (!query) return;
      for (const item of shown) passed.add(uriOf(item.track));
      if (view.basis === 'tracks') { void ask('tracks', true); return; }
      fill([], [...spare, ...shown]);
      publish();
    },
    retry() { if (query) void ask(basisOf(query), true); },
    stop() { request?.abort(); clearTimeout(timer); }
  };
}

export type PlaylistPicks = ReturnType<typeof createPlaylistPicks>;
