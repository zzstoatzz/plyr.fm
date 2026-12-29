<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import type { Artist, StatsRange } from '@plyr/next-core/api';
	import ArtistStats from '$lib/stats/ArtistStats.svelte';
	import Overview from '$lib/stats/Overview.svelte';
	import ScopePicker from '$lib/stats/ScopePicker.svelte';
	import { parseRange, ranges } from '$lib/stats/ranges';
	import PageTitle from '$lib/ui/PageTitle.svelte';

	const actor = $derived(page.url.searchParams.get('artist')?.trim().replace(/^@/, '') || undefined);
	const range = $derived(parseRange(page.url.searchParams.get('range')));
	let artist = $state.raw<Artist>();
	/** the range keeps the artist, and the artist keeps the range */
	function rangeHref(value: StatsRange) {
		const params = new URLSearchParams();
		if (actor) params.set('artist', actor);
		if (value !== 'month') params.set('range', value);
		const query = params.toString();
		return resolve(query ? `/stats?${query}` : '/stats');
	}
	const title = $derived(actor ? `${artist ? artist.display_name || artist.handle : actor} · stats` : 'stats');
</script>

<PageTitle name={title} />

<article class="page-content stats immersive">
	<header>
		<ScopePicker artist={actor ? artist : undefined} />
		<nav class="ranges" aria-label="time range">
			{#each ranges as option (option.value)}
				<a href={rangeHref(option.value)} class:on={option.value === range}
					aria-current={option.value === range ? 'page' : undefined} data-sveltekit-noscroll data-sveltekit-replacestate>{option.label}</a>
			{/each}
		</nav>
	</header>
	{#if actor}
		{#key actor}<ArtistStats {actor} {range} onartist={value => { artist = value; }} />{/key}
	{:else}
		<Overview {range} />
	{/if}
</article>

<style>
	.stats { position: relative; isolation: isolate; max-width: none; --add: light-dark(#c2551f, #ef8a54); }
	header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 1rem 1.5rem; margin-bottom: 2.25rem; }
	.ranges { display: flex; flex-wrap: wrap; gap: 0 1.4rem; padding-bottom: 0.35rem; }
	.ranges a { color: var(--faint); font-size: var(--t-16); white-space: nowrap; padding-block: 0.3rem; text-underline-offset: 0.45rem; text-decoration-thickness: 2px; }
	.ranges a:hover { color: var(--text); }
	.ranges a.on { color: var(--text); font-weight: 700; text-decoration-line: underline; text-decoration-color: var(--accent); }
	@media (max-width: 720px) {
		header { margin-bottom: 1.75rem; }
		.ranges { flex: 1; justify-content: space-between; }
	}
</style>
