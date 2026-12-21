import { useMemo, useSyncExternalStore } from 'react';
import { madeByBlocked, withoutBlocked } from '@plyr/next-core/blocked-accounts';
import { createBlockList } from '@plyr/next-core/block-list';
import { authorizeFeedPreferences } from '../auth';
import { NSID } from '../auth-config';
import { getAuth, subscribeAuth } from '../auth-state';
import { readLocal, writeLocal } from '../storage';

const list = createBlockList({
  getAuth, subscribeAuth, collection: NSID.preferences,
  storage: { read: readLocal, write: writeLocal },
  authorize: authorizeFeedPreferences,
});

export const blockedSet = list.blocked;
export const subscribeBlocked = list.subscribe;

export function useBlocked(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeBlocked, blockedSet, blockedSet);
}

/**
 * Counts unblocks. Lists are loaded without blocked accounts, so a list loaded during a block lacks
 * what an unblock brings back: the shared loaders fetch again when this changes.
 */
export function useUnblocks(): number {
  return useSyncExternalStore(subscribeBlocked, list.unblocks, list.unblocks);
}

/**
 * Loaded data seen through the block list: what a block made on this screen takes away at once.
 * Fresh loads already come without blocked accounts (api-client); this covers what was loaded before.
 */
export function useUnblocked<T>(items: T[]): T[] {
  const blocked = useBlocked();
  return useMemo(() => blocked.size ? items.filter(item => !madeByBlocked(item, blocked)) : items, [items, blocked]);
}

/** the same for a whole answer: a page, an album's members; a single record stays as it is */
export function useWithoutBlocked<T>(value: T): T {
  const blocked = useBlocked();
  return useMemo(() => Array.isArray(value) || value && typeof value === 'object' && Array.isArray((value as { data?: unknown }).data) ? withoutBlocked(value, blocked) : value, [value, blocked]);
}

/** blocks or unblocks an account; the list on this device changes first, and goes back if saving fails */
export const setBlocked = list.set;
