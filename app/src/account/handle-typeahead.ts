export interface HandleMatch { did: string; handle: string; displayName?: string; avatar?: string }

const endpoint = 'https://typeahead.waow.tech/xrpc/app.bsky.actor.searchActorsTypeahead';

/** Accounts whose handle or name starts with what was typed, for the sign-in fields. */
export async function matchHandles(query: string, signal: AbortSignal): Promise<HandleMatch[]> {
  const response = await fetch(endpoint + '?' + new URLSearchParams({ q: query, limit: '8' }), { signal, headers: { 'X-Client': 'plyr.fm' } });
  if (!response.ok) return [];
  const result: { actors?: HandleMatch[] } = await response.json();
  return result.actors ?? [];
}
