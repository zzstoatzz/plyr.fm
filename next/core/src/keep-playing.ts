import type { createApi, Page, Track } from './api.ts';
import { DEFAULT_HIDDEN_TAGS, discoveryFilter, hiddenTags } from './hidden-tags.ts';
import { shuffled } from './queue-state.ts';
import { maxExclude, maxSeeds } from './queue-suggestions.ts';

type Api = Pick<ReturnType<typeof createApi>, 'actorLikes' | 'suggestions' | 'chart' | 'tracks'>;

export interface KeepPlayingOptions {
  /** the signed-in listener, if any: they hear tracks close to their likes first */
  did(): string | undefined;
  /** the listener's hidden tags as saved; anything unreadable means the defaults (ai hidden) */
  hiddenTags(): unknown;
  random?: () => number;
}

const latest = 'latest:';

/**
 * Where keep playing finds tracks once the queue runs out, one stage per page:
 * tracks close to your likes when signed in, then this week's top tracks, the all-time
 * top tracks, then everything newest first. Signed out starts at the top tracks, so
 * nothing about it depends on who is listening. Hidden tags hold at every stage.
 */
export function keepPlayingSource(api: Api, options: KeepPlayingOptions) {
  const random = options.random ?? Math.random;
  return async (cursor: string | undefined, signal?: AbortSignal): Promise<Page<Track>> => {
    const hidden = hiddenTags(options.hiddenTags()) ?? DEFAULT_HIDDEN_TAGS;
    const shown = (tracks: Track[]) => tracks.filter(track => !track.metadata.tags?.some(tag => hidden.includes(tag.toLowerCase())));
    const page = (data: Track[], next: string): Page<Track> => ({ object: 'list', data: shown(data), has_more: true, next_cursor: next });
    const did = options.did();
    const stage = cursor ?? (did ? 'for-you' : 'top:week');
    if (stage === 'for-you') {
      const likes = did ? (await api.actorLikes(did, { limit: 50 })).data : [];
      const seeds = likes.map(track => track.record.uri).slice(0, maxSeeds);
      const found = seeds.length ? (await api.suggestions(seeds, { exclude: likes.map(track => track.record.uri).slice(0, maxExclude), limit: 24, signal })).data : [];
      return page(found, 'top:week');
    }
    if (stage === 'top:week' || stage === 'top:all') {
      const chart = await api.chart(stage === 'top:week' ? 'week' : 'all_time', 50, signal);
      return page(shuffled(chart.data.map(entry => entry.track), undefined, random), stage === 'top:week' ? 'top:all' : latest);
    }
    // a cursor saved before these stages existed is a plain newest-first cursor
    const after = stage.startsWith(latest) ? stage.slice(latest.length) : stage;
    const result = await api.tracks({ limit: 10, cursor: after || undefined, hidden_tag: discoveryFilter(hidden) }, signal);
    return { ...result, data: shown(result.data), next_cursor: result.next_cursor ? latest + result.next_cursor : null };
  };
}
