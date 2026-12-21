import { preferenceTransport } from '@plyr/next-core/preference-transport';
import { myStores as load, NO_STORES, type MyStores } from '@plyr/next-core/access/stores';
import { api } from '$lib/api';
import { auth } from '$lib/auth';
import { authConfig } from '$lib/auth-config';

export { NO_STORES };

/** the signed-in artist's connected stores and what's for sale in them */
export async function myStores(signal: AbortSignal): Promise<MyStores> {
  const { did, agent, accountSync } = auth.getAuth();
  if (!did || !agent || !accountSync) return NO_STORES;
  const artist = await api.artist(did, signal).catch(() => undefined);
  return load(artist?.store_providers, preferenceTransport(agent, authConfig, signal), signal);
}
