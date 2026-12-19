/**
 * Runs an album upload's finishing step whenever the upload queue changes, one run per account at a time.
 * A change that lands while a run is in flight runs it once more afterwards, so the change that finishes
 * the last track is never dropped because an earlier run was still reading the tracks before it.
 * A run that fails tries again after `retryMs`, up to `attempts` times, since no later change may come.
 */
export function albumUploadFinisher<Owner extends string>({ run, retryMs = 15_000, attempts = 3, schedule = setTimeout }: {
  run: (owner: Owner) => Promise<unknown>;
  retryMs?: number;
  attempts?: number;
  schedule?: (callback: () => void, ms: number) => unknown;
}) {
  const running = new Map<Owner, Promise<void>>();
  const again = new Set<Owner>();
  const failures = new Map<Owner, number>();

  function request(owner: Owner): Promise<void> {
    const current = running.get(owner);
    if (current) { again.add(owner); return current; }
    const turn = (async () => {
      try {
        do {
          again.delete(owner);
          try {
            await run(owner);
            failures.delete(owner);
          } catch {
            const failed = (failures.get(owner) ?? 0) + 1;
            failures.set(owner, failed);
            if (failed < attempts) schedule(() => { void request(owner); }, retryMs);
            else failures.delete(owner);
          }
        } while (again.has(owner));
      } finally {
        running.delete(owner);
      }
    })();
    running.set(owner, turn);
    return turn;
  }

  return { request };
}
