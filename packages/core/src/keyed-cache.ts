/**
 * Remembers answers by key for the session, so a page, sheet or panel that mounts again shows what it had
 * at once instead of asking again. One request per key at a time; a failure is not remembered.
 * `freshFor` is how long an answer is used without asking again; `revision` names what the answer was read
 * against (your own writes bump it), so an answer read before a change you made is never fresh.
 */
export function createKeyedCache<V>(fetch: (key: string) => Promise<V>, options: { max?: number; freshFor?: number; now?: () => number; revision?: (key: string) => unknown } = {}) {
  const max = options.max ?? 200;
  const freshFor = options.freshFor ?? Infinity;
  const now = options.now ?? Date.now;
  const revision = options.revision ?? (() => undefined);
  const values = new Map<string, { value: V; at: number; revision: unknown }>();
  const pending = new Map<string, { request: Promise<V>; revision: unknown }>();
  const fresh = (key: string) => {
    const entry = values.get(key);
    return entry && now() - entry.at <= freshFor && entry.revision === revision(key) ? entry : undefined;
  };
  return {
    /** The last answer, even a stale one: a page shows it while `load` checks again. */
    peek: (key: string) => values.get(key)?.value,
    /** Whether `load` would answer without asking. */
    fresh: (key: string) => !!fresh(key),
    load(key: string): Promise<V> {
      const entry = fresh(key);
      if (entry) return Promise.resolve(entry.value);
      const at = revision(key);
      const inflight = pending.get(key);
      if (inflight && inflight.revision === at) return inflight.request;
      const request: Promise<V> = fetch(key).then(value => {
        // an answer someone forgot, or one a newer request replaced, is handed back but not kept
        if (pending.get(key)?.request !== request) return value;
        values.delete(key);
        values.set(key, { value, at: now(), revision: at });
        if (values.size > max) values.delete(values.keys().next().value!);
        return value;
      }).finally(() => { if (pending.get(key)?.request === request) pending.delete(key); });
      pending.set(key, { request, revision: at });
      return request;
    },
    /** Puts in an answer that came another way (with the page's own HTML), read at `at`. */
    prime(key: string, value: V, at: number) { values.set(key, { value, at: Math.min(at, now()), revision: revision(key) }); },
    /** Drops one key, or everything (on sign-out). */
    forget(key?: string) {
      if (key === undefined) { values.clear(); pending.clear(); } else { values.delete(key); pending.delete(key); }
    }
  };
}

/** The same shape with no memory: for pages drawn on a server, where a kept answer would go to everyone and a shared request belongs to one visitor. */
export function createUnkeptCache<V>(fetch: (key: string) => Promise<V>): ReturnType<typeof createKeyedCache<V>> {
  return { peek: () => undefined, fresh: () => false, load: fetch, prime() {}, forget() {} };
}
