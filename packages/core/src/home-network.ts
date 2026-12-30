import { PlainError } from './plain-error.ts';
export interface Follow {
  did: string;
  avatar: string | null;
  name?: string;
}

function parseFollows(value: unknown): { follows: Follow[]; cursor?: string } {
  if (!value || typeof value !== 'object' || !('follows' in value) || !Array.isArray(value.follows)) {
    throw new PlainError('could not read your follows.');
  }
  const follows = value.follows.map((profile: unknown): Follow => {
    if (!profile || typeof profile !== 'object' || !('did' in profile) || typeof profile.did !== 'string' || !profile.did.startsWith('did:')) {
      throw new PlainError('could not read your follows.');
    }
    const { did, avatar, displayName, handle } = profile as Record<string, unknown> & { did: string };
    const name = [displayName, handle].find((value): value is string => typeof value === 'string' && !!value.trim())?.trim();
    return { did, avatar: typeof avatar === 'string' ? avatar : null, ...(name ? { name } : {}) };
  });
  if ('cursor' in value && value.cursor !== undefined && typeof value.cursor !== 'string') throw new Error('invalid follows cursor.');
  return { follows, cursor: 'cursor' in value && typeof value.cursor === 'string' ? value.cursor : undefined };
}

/** Bluesky answers 400 for an account it has never seen, which is a normal account here: it follows nobody. The error code is the general one, so only the message tells. */
async function unknownToBluesky(response: Response): Promise<boolean> {
  if (response.status !== 400) return false;
  const body = await response.json().catch(() => null) as { message?: unknown } | null;
  return typeof body?.message === 'string' && body.message.startsWith('Actor not found');
}

export async function readFollows(actor: string, signal: AbortSignal, request: typeof fetch = fetch, onPage?: (page: Follow[]) => void): Promise<Follow[]> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) controller.abort();
  const timer = setTimeout(abort, 30_000);
  const follows = new Map<string, Follow>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  try {
    for (let page = 0; page < 100; page += 1) {
      const url = new URL('https://public.api.bsky.app/xrpc/app.bsky.graph.getFollows');
      url.searchParams.set('actor', actor);
      url.searchParams.set('limit', '100');
      if (cursor) url.searchParams.set('cursor', cursor);
      const response = await request(url, { signal: controller.signal });
      if (!cursor && await unknownToBluesky(response)) return [];
      if (!response.ok) throw new PlainError('could not load artists you know.');
      const result = parseFollows(await response.json());
      for (const follow of result.follows) follows.set(follow.did, follow);
      onPage?.(result.follows);
      cursor = result.cursor;
      if (!cursor) return [...follows.values()].reverse();
      if (cursors.has(cursor)) throw new Error('follows pagination did not advance.');
      cursors.add(cursor);
    }
    throw new PlainError('your follow list is too large to load here.');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

export async function resolveFollowArtists<T extends { did: string; avatar_url: string | null }>(
  follows: Follow[], resolve: (dids: string[], signal: AbortSignal) => Promise<T[]>, signal: AbortSignal,
): Promise<T[]> {
  const artists = new Map<string, T>();
  const encoder = new TextEncoder();
  let next = 0;
  async function worker() {
    while (next < follows.length) {
      if (signal.aborted) throw new Error('Cancelled');
      const batch: string[] = [];
      let bytes = 11;
      while (next < follows.length && batch.length < 500) {
        const did = follows[next].did;
        const length = encoder.encode(JSON.stringify(did)).length + 1;
        if (length > 60_000) throw new PlainError('could not read your follows');
        if (bytes + length > 60_000) break;
        batch.push(did);
        bytes += length;
        next += 1;
      }
      const found = await resolve(batch, signal);
      for (const artist of found) artists.set(artist.did, artist);
    }
  }
  await Promise.all([worker(), worker()]);
  return follows.flatMap((follow) => {
    const artist = artists.get(follow.did);
    return artist ? [{ ...artist, avatar_url: follow.avatar ?? artist.avatar_url }] : [];
  });
}

/**
 * The plyr.fm artists among the accounts `actor` follows, in follow order (oldest first).
 * Each page of the graph is looked up while the next page loads, so the lookups add
 * one round trip instead of one after the whole graph.
 */
export async function readFollowArtists<T extends { did: string; avatar_url: string | null }>(
  actor: string, resolve: (dids: string[], signal: AbortSignal) => Promise<T[]>, signal: AbortSignal, request: typeof fetch = fetch,
): Promise<T[]> {
  const lookups: Promise<T[]>[] = [];
  const follows = await readFollows(actor, signal, request, (page) => {
    const lookup = resolveFollowArtists(page, resolve, signal);
    lookup.catch(() => undefined);
    lookups.push(lookup);
  }).catch(async (error: unknown) => {
    await Promise.allSettled(lookups);
    throw error;
  });
  const artists = new Map<string, T>();
  for (const found of await Promise.all(lookups)) for (const artist of found) artists.set(artist.did, artist);
  return follows.flatMap((follow) => {
    const artist = artists.get(follow.did);
    return artist ? [artist] : [];
  });
}
