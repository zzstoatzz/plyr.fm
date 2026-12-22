import type { ListSummary } from '../api.ts';

/** One of the artist's albums, as an upload offers it to join: tracks added with `addTo` go on its end. */
export type AlbumPick = { uri: string; name: string; cover?: string; count: number };

export function albumPicks(lists: readonly ListSummary[]): AlbumPick[] {
  return lists.filter(list => list.object === 'album').map(list => ({
    uri: list.record.uri, name: list.metadata.name ?? 'untitled album', cover: list.media?.artwork?.url ?? undefined, count: list.metrics.member_count
  }));
}
