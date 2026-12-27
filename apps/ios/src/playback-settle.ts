// The player reports its position four times a second. Only the clock carries that tick; the rest of
// the playback state keeps its identity until something in it really changes, so screens under the
// provider don't re-render on every status update.

/** Plain data compares by content; functions compare equal, because callers reach them through stable wrappers. */
export function sameData(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === 'function' && typeof b === 'function') return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || depth > 8) return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, index) => sameData(item, b[index], depth + 1));
  if (Array.isArray(b) || Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every(key => Object.hasOwn(b, key) && sameData((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], depth + 1));
}

/** Holds the last value handed in and returns it again while the next one carries the same data. */
export function createSettler<T>() {
  let held: T | undefined;
  let primed = false;
  return (next: T): T => {
    if (!primed || !sameData(held, next)) { held = next; primed = true; }
    return held as T;
  };
}

/** A tiny store: a component hears a change only when what it reads from it is different. */
export function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      if (Object.is(value, next)) return;
      value = next;
      listeners.forEach(listener => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type Store<T> = ReturnType<typeof createStore<T>>;

/** Wrappers that always call the newest function of that name, so actions keep one identity for the provider's life.
 * An optional action that has since gone away does nothing. */
export function createStableActions<T extends object>(latest: () => T) {
  const wrappers = new Map<string, (...args: unknown[]) => unknown>();
  return (key: string) => {
    let wrapper = wrappers.get(key);
    if (!wrapper) {
      wrapper = (...args: unknown[]) => (latest() as Record<string, ((...args: unknown[]) => unknown) | undefined>)[key]?.(...args);
      wrappers.set(key, wrapper);
    }
    return wrapper;
  };
}
