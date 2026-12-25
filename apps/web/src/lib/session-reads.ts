import { ApiError, type SearchHit, type StatsRange } from '@plyr/next-core/api';
import { createKeyedCache as createCache, createUnkeptCache } from '@plyr/next-core/keyed-cache';
import { catalogRevision, catalogSequence, type CatalogScope } from '@plyr/next-core/catalog/changes';
import { loadAll } from '@plyr/next-core/catalog/owned';
import { api } from '$lib/api';
import { auth } from '$lib/auth';
import { firstAnswers, painting } from '$lib/first-screen';
import { subscribeBlocked } from '$lib/blocked-accounts';

/**
 * What the tab pages (home, library, you, search) read, kept for the session so switching between them
 * shows what was there instead of loading it all again. An answer is used as is for a minute and until a
 * write made here or a block changes it; after that the page shows the last copy and swaps the new one in.
 */
const createKeyedCache: typeof createCache = painting ? createUnkeptCache : createCache;
const FRESH = 60_000;
let blocks = 0;
subscribeBlocked(() => { blocks++; });
const everyone = () => `${catalogSequence()}:${blocks}`;
const own = (scope: CatalogScope) => (did: string) => `${catalogRevision(did, scope)}:${blocks}`;

type TrackQuery = { tags: string[]; hidden?: string[] };
export const homeKey = (query: TrackQuery) => JSON.stringify(query);
type SearchQuery = { query: string; type?: SearchHit['type'] };
export const searchKey = (query: string, type?: SearchHit['type']) => JSON.stringify({ query, type } satisfies SearchQuery);

export const reads = {
  /** keyed by limit, '' for the api's default */
  tags: createKeyedCache(limit => api.tags(limit ? Number(limit) : undefined).then(result => result.data), { freshFor: FRESH, revision: everyone }),
  latest: createKeyedCache(key => {
    const { tags, hidden } = JSON.parse(key) as TrackQuery;
    return api.tracks({ limit: 24, tag: tags, hidden_tag: hidden });
  }, { freshFor: FRESH, max: 20, revision: everyone }),
  /** keyed `period:limit` */
  chart: createKeyedCache(key => {
    const [period, limit] = key.split(':');
    return api.chart(period as 'month', Number(limit)).then(result => result.data);
  }, { freshFor: FRESH, revision: everyone }),
  featured: createKeyedCache(() => api.chart('all_time', 24, undefined, { excludeAiArtists: true }).then(value => value.data.map(item => item.track)), { freshFor: FRESH, revision: everyone }),
  explorePlaylists: createKeyedCache(() => api.playlists({ limit: 8 }).then(page => page.data), { freshFor: FRESH, revision: everyone }),
  /** keyed by `searchKey` */
  search: createKeyedCache(key => {
    const { query, type } = JSON.parse(key) as SearchQuery;
    return api.search(query, { limit: 40, types: type }).then(result => result.data);
  }, { freshFor: FRESH, max: 20, revision: everyone }),
  statsPeople: createKeyedCache(range => api.statsPeople(range as StatsRange), { freshFor: FRESH }),
  statsOverview: createKeyedCache(range => api.statsOverview(range as StatsRange), { freshFor: FRESH }),
  likes: createKeyedCache(did => loadAll(cursor => api.actorLikes(did, { limit: 100, cursor })), { freshFor: FRESH, max: 4, revision: own('likes') }),
  uploads: createKeyedCache(did => loadAll(cursor => api.tracks({ artist_did: did, limit: 100, cursor })), { freshFor: FRESH, max: 4, revision: own('tracks') }),
  playlists: createKeyedCache(did => loadAll(cursor => api.playlists({ owner_did: did, limit: 100, cursor })), { freshFor: FRESH, max: 4, revision: own('collections') }),
  profile: createKeyedCache(did => api.artist(did).catch(failure => {
    if (failure instanceof ApiError && failure.status === 404) return null;
    throw failure;
  }), { freshFor: FRESH, max: 4, revision: own('profile') }),
  albums: createKeyedCache(did => loadAll(cursor => api.albums(did, { limit: 100, cursor })), { freshFor: FRESH, max: 4, revision: own('collections') })
};

/** The last copy at once when there is one (asking again behind it once it's old, and handing the new
 * answer to `update`), else the request. */
export function kept<V>(cache: { peek: (key: string) => V | undefined; fresh: (key: string) => boolean; load: (key: string) => Promise<V> }, key: string, update?: (value: V) => void): Promise<V> {
  const last = cache.peek(key);
  if (last === undefined) return cache.load(key);
  if (!cache.fresh(key)) void cache.load(key).then(value => update?.(value), () => {});
  return Promise.resolve(last);
}

for (const { name, key, value } of firstAnswers()?.reads ?? [])
  if (name in reads) (reads[name as keyof typeof reads] as { prime(key: string, value: unknown, at: number): void }).prime(key, value, firstAnswers()!.at);

let signedIn = auth.getAuth().did;
auth.subscribe(() => {
  const { did } = auth.getAuth();
  if (did === signedIn) return;
  signedIn = did;
  // what everyone sees is the same whoever is looking, less the accounts they blocked, which are counted above
  for (const cache of [reads.likes, reads.uploads, reads.playlists, reads.profile, reads.albums]) cache.forget();
});
