let open = false;

/** While iOS shows its share sheet, and a moment after: the tap that puts it away also lands on whatever is behind it. */
export const shareOpen = {
  get now() { return open; },
  async during<T>(share: () => Promise<T>): Promise<T> {
    open = true;
    try { return await share(); }
    finally { setTimeout(() => { open = false; }, 500); }
  }
};
