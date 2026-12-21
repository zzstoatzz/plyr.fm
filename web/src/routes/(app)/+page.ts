import { discoveryFilter } from '@plyr/next-core/hidden-tags';
import { prefs } from '$lib/prefs.svelte';
import { homeKey, kept, reads } from '$lib/session-reads';
import type { PageLoad } from './$types';

export const load: PageLoad = ({ url, depends }) => {
	depends('app:hidden-tags');
	const tags = url.searchParams.getAll('tag');
	const hidden = discoveryFilter(prefs.hiddenTags);
	const key = homeKey({ tags, hidden });
	const last = reads.latest.peek(key);
	// coming back to home draws the last copy; once it's old the page swaps a fresh one in, as a pull does
	const stale = last !== undefined && !reads.latest.fresh(key);
	return {
		tags,
		hidden,
		stale,
		discovery: kept(reads.tags, '').catch(() => []),
		latest: stale ? Promise.resolve(last) : reads.latest.load(key),
		chart: tags.length ? Promise.resolve(null) : kept(reads.chart, 'month:10').catch(() => null),
		featured: tags.length ? Promise.resolve([]) : kept(reads.featured, '').catch(() => [])
	};
};
