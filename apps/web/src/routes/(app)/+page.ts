import { discoveryFilter } from '@plyr/next-core/hidden-tags';
import { painting, settled } from '$lib/first-screen';
import { prefs } from '$lib/prefs.svelte';
import { homeKey, kept, reads } from '$lib/session-reads';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ url, depends }) => {
	depends('app:hidden-tags');
	const tags = url.searchParams.getAll('tag');
	const hidden = discoveryFilter(prefs.hiddenTags);
	const key = homeKey({ tags, hidden });
	const last = reads.latest.peek(key);
	// coming back to home draws the last copy; once it's old the page swaps a fresh one in, as a pull does
	const stale = last !== undefined && !reads.latest.fresh(key);
	// the painted page is kept for others, so it is drawn whole or not at all
	const or = <T, F>(read: Promise<T>, fallback: F): Promise<T | F> => painting ? read : read.catch(() => fallback);
	const data = {
		tags,
		hidden,
		stale,
		discovery: or(kept(reads.tags, ''), []),
		latest: stale ? Promise.resolve(last) : reads.latest.load(key),
		chart: tags.length ? Promise.resolve(null) : or(kept(reads.chart, 'month:10'), null),
		featured: tags.length ? Promise.resolve([]) : or(kept(reads.featured, ''), [])
	};
	return painting ? await settled(data) as unknown as typeof data : data;
};
