const listeners = new Set<() => void>();

/** Holding the you tab opens the account sheet; the sheet lives in the shell, above the tabs. */
export function onAccountHold(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function holdAccount() {
  for (const listener of listeners) listener();
}
