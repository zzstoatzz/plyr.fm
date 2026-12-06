import { useSyncExternalStore } from 'react';
import { blockedAccounts, readBlocked, writeBlocked, BLOCK_LIMIT } from '@plyr/next-core/blocked-accounts';
import { authorizeFeedPreferences } from '../auth';
import { NSID } from '../auth-config';
import { getAuth, subscribeAuth } from '../auth-state';
import { readLocal, writeLocal } from '../storage';

/**
 * The accounts the signed-in listener blocked. They live in the listener's own preferences
 * record so any app can honor them; this device keeps a copy so lists are filtered from the
 * first paint, before the account answers.
 */
const KEY = 'plyr-next:blocked';
const EMPTY: ReadonlySet<string> = new Set();
let owner: string | null = null;
let readFor: string | null = null;
let blocked = EMPTY;
const listeners = new Set<() => void>();

function publish(did: string, dids: string[]) {
  if (owner !== did) return;
  blocked = new Set(dids);
  writeLocal(`${KEY}:${did}`, JSON.stringify(dids));
  for (const listener of listeners) listener();
}

function cached(did: string): string[] {
  try { return blockedAccounts(JSON.parse(readLocal(`${KEY}:${did}`) ?? '[]')) ?? []; } catch { return []; }
}

function record() {
  const { did, rpc } = getAuth();
  return did && rpc ? { rpc, did, collection: NSID.preferences } : null;
}

function follow() {
  const { did, feedPreferences } = getAuth();
  if (did !== owner) {
    owner = did;
    readFor = null;
    blocked = did ? new Set(cached(did)) : EMPTY;
    for (const listener of listeners) listener();
  }
  const where = record();
  if (!did || !where || !feedPreferences || readFor === did) return;
  readFor = did;
  readBlocked(where).then(dids => publish(did, dids), () => { readFor = null; });
}
subscribeAuth(follow);
follow();

export function blockedSet(): ReadonlySet<string> { return blocked; }

export function subscribeBlocked(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useBlocked(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeBlocked, blockedSet, blockedSet);
}

/** blocks or unblocks an account; the list on this device changes first, and goes back if saving fails */
export async function setBlocked(target: string, block: boolean): Promise<void> {
  const { did } = getAuth();
  if (!did) throw new Error('sign in to block accounts');
  if (target === did) throw new Error('you can’t block yourself');
  const before = [...blocked];
  const after = block ? [...new Set([...before, target])] : before.filter(item => item !== target);
  if (after.length > BLOCK_LIMIT) throw new Error(`you can block up to ${BLOCK_LIMIT} accounts`);
  publish(did, after);
  try {
    if (!getAuth().feedPreferences) await authorizeFeedPreferences();
    const where = record();
    if (!where || getAuth().did !== did) throw new Error('account changed');
    // read first so a block saved from another device isn't lost
    const saved = await readBlocked(where);
    const merged = block ? [...new Set([...saved, target])] : saved.filter(item => item !== target);
    await writeBlocked(where, merged);
    publish(did, merged);
  } catch (failure) {
    publish(did, before);
    throw failure;
  }
}
