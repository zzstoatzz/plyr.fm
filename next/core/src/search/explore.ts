import type { Track } from '../api.ts';

/** Where both apps keep recent searches on the device. */
export const RECENT_SEARCHES_KEY = 'plyr:recent-searches';
const KEPT = 6;

/** Recent searches as saved, cleaned: strings of 2–100 characters, newest first, at most six. */
export function readRecentSearches(saved: string | null): string[] {
  try {
    const value: unknown = JSON.parse(saved ?? '[]');
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length >= 2 && item.length <= 100).slice(0, KEPT) : [];
  } catch { return []; }
}

/** A search someone acted on goes first; the same words in another case are not kept twice. */
export function rememberSearch(recent: readonly string[], query: string): string[] {
  const term = query.trim();
  if (Array.from(term).length < 2) return [...recent];
  return [term, ...recent.filter(value => value.toLowerCase() !== term.toLowerCase())].slice(0, KEPT);
}

/** Tags whose name holds what was typed, for the tag pills above search results. */
export function matchingTags<T extends { name: string }>(tags: readonly T[], term: string, limit = 8): T[] {
  const wanted = term.trim().toLocaleLowerCase();
  if (Array.from(wanted).length < 2) return [];
  return tags.filter(tag => tag.name.toLocaleLowerCase().includes(wanted)).slice(0, limit);
}

/** Artists to explore: the chart's artists, once each, in chart order. */
export function chartArtists(tracks: readonly Track[], limit = 10): Track[] {
  return [...new Map(tracks.map(track => [track.artist.did, track])).values()].slice(0, limit);
}
