import { isOpen } from './access/policy.ts';
import type { createApi, Page, Track } from './api.ts';
import { madeByBlocked } from './blocked-accounts.ts';
import { DEFAULT_HIDDEN_TAGS, discoveryFilter, hiddenTags } from './hidden-tags.ts';
import { shuffled } from './queue-state.ts';
import { maxExclude, maxSeeds } from './queue-suggestions.ts';

type Api = Pick<ReturnType<typeof createApi>, 'actorLikes' | 'suggestions' | 'chart' | 'tracks'>;

export interface KeepPlayingOptions {
  /** the signed-in listener, if any: they hear tracks close to their likes first */
  did(): string | undefined;
  /** the listener's hidden tags as saved; anything unreadable means the defaults (ai hidden) */
  hiddenTags(): unknown;
  /** accounts the listener blocked: nothing of theirs is queued */
  blocked?(): ReadonlySet<string>;
  random?: () => number;
}

const latest = 'latest:';

function normalized(tag: string) {
  return tag.toLowerCase().replace(/[\t\n\r\v\f ]+/g, ' ').replace(/^[ -]+|[ -]+$/g, '');
}

/**
 * Where keep playing finds tracks once the queue runs out, one stage per page:
 * tracks close to your likes when signed in, then this week's top tracks, the all-time
 * top tracks, then everything newest first. Signed out starts at the top tracks, so
 * nothing about it depends on who is listening. Hidden tags and blocks hold at every stage,
 * and a track not everyone can play stays out: nobody chose it, so it would only stop the queue.
 */
export function keepPlayingSource(api: Api, options: KeepPlayingOptions) {
  const random = options.random ?? Math.random;
  return async (cursor: string | undefined, signal?: AbortSignal): Promise<Page<Track>> => {
    const hidden = hiddenTags(options.hiddenTags()) ?? DEFAULT_HIDDEN_TAGS;
    const blocked = options.blocked?.() ?? new Set<string>();
    const shown = (tracks: Track[]) => tracks.filter(track => isOpen(track) && !madeByBlocked(track, blocked) && !track.metadata.tags?.some(tag => hidden.includes(normalized(tag))));
    // a stage that fails hands over to the next one rather than holding keep playing at it
    const page = async (load: () => Promise<Track[]>, next: string): Promise<Page<Track>> => {
      let data: Track[] = [];
      try { data = await load(); } catch (error) { if (signal?.aborted) throw error; }
      return { object: 'list', data: shown(data), has_more: true, next_cursor: next };
    };
    const did = options.did();
    const stage = cursor ?? (did ? 'for-you' : 'top:week');
    if (stage === 'for-you') return page(async () => {
      const likes = did ? (await api.actorLikes(did, { limit: 50 })).data : [];
      const seeds = likes.map(track => track.record.uri).slice(0, maxSeeds);
      return seeds.length ? (await api.suggestions(seeds, { exclude: likes.map(track => track.record.uri).slice(0, maxExclude), limit: 24, signal })).data : [];
    }, 'top:week');
    if (stage === 'top:week' || stage === 'top:all') return page(async () => {
      const chart = await api.chart(stage === 'top:week' ? 'week' : 'all_time', 50, signal, { excludeAiArtists: hidden.includes('ai') });
      return shuffled(chart.data.map(entry => entry.track), undefined, random);
    }, stage === 'top:week' ? 'top:all' : latest);
    // a cursor saved before these stages existed is a plain newest-first cursor
    const after = stage.startsWith(latest) ? stage.slice(latest.length) : stage;
    const result = await api.tracks({ limit: 10, cursor: after || undefined, hidden_tag: discoveryFilter(hidden) }, signal);
    return { ...result, data: shown(result.data), next_cursor: result.next_cursor ? latest + result.next_cursor : null };
  };
}

/** set on a device once its listener flips the keep playing switch themselves */
export const KEEP_PLAYING_CHOSEN = 'plyr-next:keep-playing-chosen';

/**
 * The keep playing switch a device saved, if it still counts. Off was the default until
 * keep playing came on for everyone, and every device saved it with the rest of its
 * settings, so a saved off only counts when the listener chose it.
 */
export function savedKeepPlaying(value: unknown, chosen: boolean): boolean | undefined {
  return typeof value === 'boolean' && (value || chosen) ? value : undefined;
}
