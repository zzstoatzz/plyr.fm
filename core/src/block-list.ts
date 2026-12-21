import { BLOCK_LIMIT, blockedAccounts, readBlocked, writeBlocked } from './blocked-accounts.ts';
import type { PreferenceRecord } from './feed-preferences.ts';
import { PlainError } from './plain-error.ts';

type Account = { did: PreferenceRecord['did'] | null; rpc: PreferenceRecord['rpc'] | null; feedPreferences: boolean };

/**
 * The accounts the signed-in listener blocked, for every client. They live in the listener's own
 * preferences record so any app can honor them; the device keeps a copy so lists are filtered from
 * the first paint, before the account answers.
 */
export function createBlockList(options: {
  getAuth: () => Account;
  subscribeAuth: (listener: () => void) => unknown;
  collection: PreferenceRecord['collection'];
  storage: { read(key: string): string | null; write(key: string, value: string): void };
  /** ask for the preferences grant when the session lacks it; may leave the page (web) */
  authorize: () => Promise<void>;
}) {
  const KEY = 'plyr-next:blocked';
  const EMPTY: ReadonlySet<string> = new Set();
  let owner: string | null = null;
  let readFor: string | null = null;
  let blocked = EMPTY;
  let unblocks = 0;
  const listeners = new Set<() => void>();

  function publish(did: string, dids: string[]) {
    if (owner !== did) return;
    const next = new Set(dids);
    if ([...blocked].some(item => !next.has(item))) unblocks++;
    blocked = next;
    try { options.storage.write(`${KEY}:${did}`, JSON.stringify(dids)); } catch {}
    for (const listener of listeners) listener();
  }
  function cached(did: string): string[] {
    try { return blockedAccounts(JSON.parse(options.storage.read(`${KEY}:${did}`) ?? '[]')) ?? []; } catch { return []; }
  }
  function record(): PreferenceRecord | null {
    const { did, rpc } = options.getAuth();
    return did && rpc ? { rpc, did, collection: options.collection } : null;
  }
  function follow() {
    const { did, feedPreferences } = options.getAuth();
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
  options.subscribeAuth(follow);
  follow();

  return {
    blocked: (): ReadonlySet<string> => blocked,
    /** counts unblocks: lists loaded during a block lack what an unblock brings back */
    unblocks: () => unblocks,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** blocks or unblocks an account; the list on this device changes first, and goes back if saving fails */
    async set(target: string, block: boolean): Promise<void> {
      const { did } = options.getAuth();
      if (!did) throw new PlainError('sign in to block accounts');
      if (target === did) throw new PlainError('you can’t block yourself');
      const before = [...blocked];
      const after = block ? [...new Set([...before, target])] : before.filter(item => item !== target);
      if (after.length > BLOCK_LIMIT) throw new PlainError(`you can block up to ${BLOCK_LIMIT} accounts`);
      publish(did, after);
      try {
        if (!options.getAuth().feedPreferences) await options.authorize();
        const where = record();
        if (!where || options.getAuth().did !== did) throw new PlainError('account changed');
        // read first so a block saved from another device isn't lost
        const saved = await readBlocked(where);
        const merged = block ? [...new Set([...saved, target])] : saved.filter(item => item !== target);
        await writeBlocked(where, merged);
        publish(did, merged);
      } catch (failure) {
        publish(did, before);
        throw failure;
      }
    },
  };
}
