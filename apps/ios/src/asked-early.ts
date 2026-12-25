/**
 * Requests sent before the screen that needs them exists. Each answer is used once, by the first load
 * that asks for the same thing: its failure too, since the request has already tried again by itself.
 */
const asked = new Map<string, Promise<unknown>>();

export function askEarly(key: string, request: Promise<unknown>) {
  request.catch(() => undefined);
  asked.set(key, request);
}

export function askOnce<T>(key: string, load: () => Promise<T>): Promise<T> {
  const early = asked.get(key) as Promise<T> | undefined;
  asked.delete(key);
  return early ?? load();
}
