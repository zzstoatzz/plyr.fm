let open = false, settling = false;
const listeners = new Set<() => void>();
function set(nextOpen: boolean, nextSettling: boolean) {
  open = nextOpen;
  settling = nextSettling;
  for (const listener of [...listeners]) listener();
}

/** While iOS shows its share sheet, and a moment after: it is still sliding away, and the tap that puts it away also lands on whatever is behind it. */
export const shareOpen = {
  get now() { return open || settling; },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  /** Settles once no share sheet is on screen. */
  over(): Promise<void> {
    if (!shareOpen.now) return Promise.resolve();
    return new Promise(resolve => {
      const stop = shareOpen.subscribe(() => { if (!shareOpen.now) { stop(); resolve(); } });
    });
  },
  async during<T>(share: () => Promise<T>): Promise<T> {
    set(true, false);
    try { return await share(); }
    finally {
      set(false, true);
      setTimeout(() => { if (!open) set(false, false); }, 500);
    }
  }
};
