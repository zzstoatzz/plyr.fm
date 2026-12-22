import { createKeyedCache } from '@plyr/next-core/keyed-cache';
import { catalogRevision, type CatalogScope } from '@plyr/next-core/catalog/changes';
import { loadAll } from '@plyr/next-core/catalog/owned';
import { api } from './api-client';
import { getAuth, subscribeAuth } from './auth-state';

/**
 * The library tab's whole collections, kept for the session: coming back to the tab shows them and only
 * reads again once they're a minute old or a write made here changed them. Same rule as the web tabs.
 */
const FRESH = 60_000;
const own = (scope: CatalogScope) => (did: string) => catalogRevision(did, scope);

export const reads = {
  likes: createKeyedCache(did => loadAll(cursor => api.actorLikes(did, { limit: 100, cursor })), { freshFor: FRESH, max: 4, revision: own('likes') }),
  uploads: createKeyedCache(did => loadAll(cursor => api.tracks({ artist_did: did, limit: 100, cursor })), { freshFor: FRESH, max: 4, revision: own('tracks') }),
  playlists: createKeyedCache(did => loadAll(cursor => api.playlists({ owner_did: did, limit: 100, cursor })), { freshFor: FRESH, max: 4, revision: own('collections') }),
  profile: createKeyedCache(did => api.artist(did), { freshFor: FRESH, max: 4, revision: own('profile') })
};

let signedIn = getAuth().did;
subscribeAuth(() => {
  const { did } = getAuth();
  if (did === signedIn) return;
  signedIn = did;
  for (const cache of Object.values(reads)) cache.forget();
});
