import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { storefrontCountry } from '../../modules/storefront';
import { readLocal, writeLocal } from '../storage';

/**
 * Whether this app may show buttons that send people to buy elsewhere. Apple allows that
 * on the United States App Store only (App Review Guidelines 3.1.1(a), 3.1.3(a)); everywhere
 * else the app shows what people bought, never where to buy. Unknown counts as not allowed.
 */
const KEY = 'plyr-next:storefront';
let country = readLocal(KEY);
const listeners = new Set<() => void>();

if (Platform.OS === 'ios') void storefrontCountry().then(found => {
  if (!found || found === country) return;
  country = found;
  writeLocal(KEY, found);
  for (const listener of listeners) listener();
});

export function buyLinksAllowed(platform = Platform.OS, store = country, dev = __DEV__): boolean {
  return platform !== 'ios' || dev || store === 'USA';
}

export function useBuyLinks(): boolean {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => buyLinksAllowed());
}
