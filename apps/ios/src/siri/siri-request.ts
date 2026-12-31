import type { Page, Track, createApi } from '@plyr/next-core/api';

/** What Siri asked to play: the result it picked from our search, or nothing in particular ("play plyr.fm"). */
export interface SiriRequest {
  id: string;
  kind: 'track' | 'album' | 'playlist' | 'artist' | 'keep-playing';
  /** a track, album or playlist id, or an artist's did */
  target?: string;
  title?: string;
}

export type SiriPlay = { track: Track; queue: Track[]; label?: string } | { resume: true };

type Api = Pick<ReturnType<typeof createApi>, 'track' | 'album' | 'playlist' | 'tracks'>;

/** A failure Siri reads out, so it says what happened in a listener's words. */
export class SiriRefusal extends Error {}

export function siriRequest(value: unknown): SiriRequest | undefined {
  if (!value || typeof value !== 'object') return;
  const { id, kind, target, title } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !['track', 'album', 'playlist', 'artist', 'keep-playing'].includes(kind as string)) return;
  if (kind !== 'keep-playing' && (typeof target !== 'string' || !target)) return;
  return { id, kind: kind as SiriRequest['kind'], target: typeof target === 'string' ? target : undefined, title: typeof title === 'string' ? title : undefined };
}

/**
 * What to start for a Siri request: the same thing pressing play on that search result's page starts.
 * Nothing in particular carries on with what's loaded, or starts keep playing, which holds hidden tags and blocks.
 */
export async function siriPlay(api: Api, request: SiriRequest, options: {
  /** something is loaded to carry on with, playing or paused */
  loaded: boolean;
  keepPlaying(): Promise<Page<Track>>;
}): Promise<SiriPlay> {
  if (request.kind === 'keep-playing') {
    if (options.loaded) return { resume: true };
    const queue = (await options.keepPlaying()).data;
    if (!queue.length) throw new SiriRefusal('plyr.fm has nothing to play right now');
    return { track: queue[0], queue, label: 'your suggestions' };
  }
  const target = request.target!;
  if (request.kind === 'track') {
    const track = await api.track(target);
    return { track, queue: [track] };
  }
  if (request.kind === 'artist') {
    const queue = (await api.tracks({ artist_did: target, limit: 50 })).data;
    if (!queue.length) throw new SiriRefusal(`${request.title ?? 'that artist'} has nothing to play on plyr.fm`);
    return { track: queue[0], queue, label: request.title };
  }
  const list = request.kind === 'album' ? await api.album(target) : await api.playlist(target);
  const queue = list.members.flatMap(member => member.track ? [member.track] : []);
  const label = list.metadata.name ?? request.title;
  if (!queue.length) throw new SiriRefusal(`nothing in ${label ?? `that ${request.kind}`} can be played right now`);
  return { track: queue[0], queue, label };
}
