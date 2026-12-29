let listener: (() => void) | undefined;

/** Tapping the search tab while its page is open starts a search; the tabs live in the shell, above the page. */
export function onSearchAgain(start: () => void): () => void {
  listener = start;
  return () => { if (listener === start) listener = undefined; };
}

export function searchAgain() { listener?.(); }
