import { myStores as load, NO_STORES, type MyStores } from '@plyr/next-core/access/stores';
import { api } from '../api-client';
import { getAuth } from '../auth-state';
import { accountSettings } from '../preference-sync';

/** the signed-in artist's connected stores and what's for sale in them */
export async function myStores(signal: AbortSignal): Promise<MyStores> {
  const { did, agent, accountSync } = getAuth();
  if (!did || !agent || !accountSync) return NO_STORES;
  const artist = await api.artist(did, signal).catch(() => undefined);
  return load(artist?.store_providers, accountSettings(agent, signal), signal);
}
