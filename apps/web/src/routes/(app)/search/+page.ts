import { reads, searchKey } from '$lib/session-reads';
import type { PageLoad } from './$types';

const resultTypes = ['track', 'artist', 'album', 'playlist'] as const;

export const load: PageLoad = ({ url, depends }) => {
	depends('plyr:catalog-search');
	const query = url.searchParams.get('q')?.trim() ?? '';
	const requested = url.searchParams.get('type');
	const type = resultTypes.find(value => value === requested);
	if ([...query].length < 2) return { query, type, results: [], stale: false };
	// coming back to a search draws its last results at once, so the page keeps its place
	const key = searchKey(query, type);
	return { query, type, results: reads.search.peek(key) ?? reads.search.load(key), stale: !reads.search.fresh(key) };
};
