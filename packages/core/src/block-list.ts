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
  /** as last read from the account, or kept on this device */
  let saved: readonly string[] = [];
  /** changes made here that the account has yet to take; any answer on its way is from before them */
  const changes = new Map<string, { block: boolean }>();
  /** one at a time: each save rewrites the whole list, and a read from before it would undo it */
  let turn: Promise<unknown> = Promise.resolve();
  function inTurn<T>(work: () => Promise<T>) {
    const next = turn.then(work, work);
    turn = next;
    return next;
  }
  let unblocks = 0;
  const listeners = new Set<() => void>();

  /** Listeners ask for their lists again, so they hear only about a set that changed. */
  function show(next: ReadonlySet<string>, unblocked = true) {
    const lost = [...blocked].some(item => !next.has(item));
    if (!lost && next.size === blocked.size) return;
    if (lost && unblocked) unblocks++;
    blocked = next;
    for (const listener of listeners) listener();
  }
  function publish(did: string, account: readonly string[] = saved) {
    if (owner !== did) return;
    saved = account;
    const dids = [...account.filter(item => changes.get(item)?.block !== false), ...[...changes].flatMap(([item, { block }]) => block && !account.includes(item) ? item : [])];
    try { options.storage.write(`${KEY}:${did}`, JSON.stringify(dids)); } catch {}
    show(new Set(dids));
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
      changes.clear();
      saved = did ? cached(did) : [];
      show(did ? new Set(saved) : EMPTY, false);
    }
    const where = record();
    if (!did || !where || !feedPreferences || readFor === did) return;
    readFor = did;
    inTurn(() => readBlocked(where)).then(dids => publish(did, dids), () => { readFor = null; });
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
      if (block && !blocked.has(target) && blocked.size >= BLOCK_LIMIT) throw new PlainError(`you can block up to ${BLOCK_LIMIT} accounts`);
      const change = { block };
      changes.set(target, change);
      publish(did);
      let account: string[] | undefined;
      try {
        account = await inTurn(async () => {
          if (!options.getAuth().feedPreferences) await options.authorize();
          const where = record();
          if (!where || options.getAuth().did !== did) throw new PlainError('account changed');
          // read first so a block saved from another device isn't lost
          const current = await readBlocked(where);
          const merged = block ? [...new Set([...current, target])] : current.filter(item => item !== target);
          await writeBlocked(where, merged);
          return merged;
        });
      } finally {
        if (changes.get(target) === change) changes.delete(target);
        publish(did, account);
      }
    },
  };
}
