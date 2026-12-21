import type { ListDetail, ListSummary, Page, SearchHit } from '../api.ts';
import { coverUrl } from '../artwork.ts';

/** Everyone's public playlists, as the library tile and the playlists page show them. */

/** a playlist with no tracks has nothing to show or play */
export function withTracks(lists: readonly ListSummary[]): ListSummary[] {
	return lists.filter(list => list.metrics.member_count > 0);
}

/** the playlist's own cover, else its first track's; never the owner's avatar */
export function playlistCover(list: ListSummary): string | undefined {
	if (list.metadata.cover_blob_cid) return coverUrl(list.owner.did, list.metadata.cover_blob_cid);
	return list.media?.artwork?.url || undefined;
}

/** what the library tile draws: distinct covers newest first, and the newest names */
export function everyonesPreview(lists: readonly ListSummary[], covers = 4, names = 2) {
	const filled = withTracks(lists);
	return {
		covers: [...new Set(filled.flatMap(list => playlistCover(list) ?? []))].slice(0, covers),
		newest: filled.slice(0, names).map(list => list.metadata.name || 'untitled playlist'),
	};
}

export function ownerName(list: ListSummary): string {
	return list.owner.profile?.display_name || list.owner.profile?.handle || 'someone';
}

type PlaylistReads = {
	search: (q: string, options: { limit?: number; types?: SearchHit['type']; signal?: AbortSignal }) => Promise<Page<SearchHit>>;
	playlist: (id: string) => Promise<ListDetail>;
};

/** playlists whose names match, read whole: a search hit has neither cover nor track count */
export async function findPlaylists(read: PlaylistReads, term: string, signal?: AbortSignal): Promise<ListSummary[]> {
	const hits = await read.search(term, { limit: 12, types: 'playlist', signal });
	const lists = await Promise.all(hits.data.map(hit => read.playlist(hit.id).catch(() => null)));
	return withTracks(lists.filter((list): list is ListDetail => list !== null));
}
