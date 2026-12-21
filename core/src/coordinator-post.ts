/**
 * POST to the jams coordinator. It admits two queue joins, jam joins or settings
 * requests at a time and answers 503 at once past that, so a second tab or an
 * account switch landing in the same instant bounces. that's a moment, not a
 * failure: wait a beat and ask again before anyone sees an error.
 */
export async function postCoordinator(
  url: string | URL,
  init: Omit<RequestInit, 'method'>,
  { attempts = 3, wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)) } = {}
): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { ...init, method: 'POST' });
    if (response.status !== 503 || attempt >= attempts || init.signal?.aborted) return response;
    await response.body?.cancel().catch(() => {});
    await wait(150 * attempt + Math.random() * 250);
  }
}
