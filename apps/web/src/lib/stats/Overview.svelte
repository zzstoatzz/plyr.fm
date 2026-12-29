<script lang="ts">
	/** Stats for everyone: the same page whoever is looking, signed in or not. The range drives who liked and added
	 *  what, with plays as a quiet line; sounds and tags below are all time. */
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import type { StatsOverview, StatsPeople, StatsRange } from '@plyr/next-core/api';
	import { kept, reads } from '$lib/session-reads';
	import { lastAtlas, loadAtlas } from '$lib/atlas/catalog';
	import type { AtlasData } from '@plyr/next-core/atlas/types';
	import LoadFailed from '$lib/ui/LoadFailed.svelte';
	import Loading from '$lib/ui/Loading.svelte';
	import PeopleView from './PeopleView.svelte';
	import AppShare, { type Share } from './AppShare.svelte';
	import SoundTable from './SoundTable.svelte';
	import { sounds as toSounds, typicalPlays } from './sounds';
	import { foldPlays } from '@plyr/next-core/stats-people';
	import { rangeSpan } from './ranges';

	let { range }: { range: StatsRange } = $props();

	/** plays before this don't say which app they came from */
	const APPS_COUNTED_FROM = '2026-12-27';

	type Tags = { name: string; track_count: number; total_plays: number }[];
	const byPlays = (tags?: Tags) => tags && [...tags].sort((a, b) => b.total_plays - a.total_plays);
	// coming back draws all of it at once, so the page keeps its place
	let people = $state.raw<StatsPeople | undefined>(untrack(() => reads.statsPeople.peek(range)));
	let overview = $state.raw<StatsOverview | undefined>(untrack(() => reads.statsOverview.peek(range)));
	// the last overview that came, so the bottom of the page holds still while another range loads
	let drawn = $state.raw(untrack(() => overview));
	let tags = $state.raw(byPlays(reads.tags.peek('12')));
	let atlas = $state.raw<AtlasData | undefined>(lastAtlas());
	let failed = $state(false);
	let retry = $state(0);

	// all-time pieces load once
	$effect(() => {
		retry;
		let live = true;
		const show = (value: Tags) => { if (live) tags = byPlays(value); };
		void kept(reads.tags, '12', show).then(show, () => {});
		void loadAtlas().then(value => { if (live) atlas = value; }, () => {});
		return () => { live = false; };
	});

	// the range drives the rest; plays are the quiet part, so the page doesn't wait on them
	$effect(() => {
		retry;
		const chosen = range;
		let live = true;
		failed = false;
		overview = reads.statsOverview.peek(chosen);
		const showPeople = (value: StatsPeople) => { if (live) people = value; };
		const showOverview = (value: StatsOverview) => { if (live) overview = drawn = value; };
		void kept(reads.statsPeople, chosen, showPeople).then(showPeople, () => { if (live) failed = true; });
		void kept(reads.statsOverview, chosen, showOverview).then(showOverview, () => {});
		return () => { live = false; };
	});

	const plays = $derived(people && overview?.range === people.range ? foldPlays(overview, people) : undefined);
	const soundList = $derived(atlas ? toSounds(atlas) : undefined);
	const typical = $derived(atlas ? typicalPlays(atlas) : 0);
	const apps = $derived((drawn as { apps?: Share[] } | undefined)?.apps);
	const appsSpan = $derived(!drawn ? '' : Date.parse(drawn.start) < Date.parse(APPS_COUNTED_FROM) ? 'since Dec 2026' : rangeSpan(drawn.range).short);
	const change = $derived(overview?.previous_plays ? overview.plays / overview.previous_plays : undefined);
</script>

{#if failed && !people}
	<LoadFailed what="stats" retry={() => { retry += 1; }} />
{:else if !people}
	<Loading inline label="loading stats" />
{:else}
	{#if failed}
		<LoadFailed what={rangeSpan(range).short} retry={() => { retry += 1; }} />
	{/if}
	{#key people.range}<PeopleView {people} {plays} span={rangeSpan(people.range)} busy={people.range !== range}>
		{#snippet quiet()}
			{#if overview && overview.range === people?.range}
				<span><b>{overview.plays.toLocaleString()}</b> plays{#if change !== undefined}, {#if change >= 1.05}{change.toFixed(1)}× {rangeSpan(overview.range).before}{:else if change > 0.95}about the same as {rangeSpan(overview.range).before}{:else}{Math.round((1 - change) * 100)}% fewer than {rangeSpan(overview.range).before}{/if}{:else if overview.range !== 'all'}{` ${rangeSpan(overview.range).phrase}`}{/if}</span>
				<span><b>{overview.uploads.toLocaleString()}</b> new {overview.uploads === 1 ? 'track' : 'tracks'}</span>
			{:else}&nbsp;{/if}
		{/snippet}
	</PeopleView>{/key}

	{#if soundList?.length}
		<section class="block" aria-labelledby="sounds-title">
			<div class="section-head"><h2 id="sounds-title">sounds on plyr.fm</h2><span>every track lands in one sound, by how it sounds · all time · <a href={resolve('/(app)/atlas')}>sound map</a></span></div>
			<SoundTable sounds={soundList} {typical} />
		</section>
	{/if}

	{#if tags?.length}
		<section class="block" aria-labelledby="tags-title">
			<div class="section-head"><h2 id="tags-title">tags</h2><span>by plays · all time</span></div>
			<ol class="tags">
				{#each tags as tag (tag.name)}
					<li><a class="tag" href={resolve('/(app)/tag/[name]', { name: tag.name })}>
						<b class="truncate">#{tag.name}</b><small>{tag.track_count.toLocaleString()} tracks</small><span class="count">{tag.total_plays.toLocaleString()}</span>
					</a></li>
				{/each}
			</ol>
		</section>
	{/if}

	{#if apps?.length}
		<section class="block" aria-labelledby="apps-title">
			<div class="section-head"><h2 id="apps-title">apps</h2><span>for the nerds: what people listen on · {appsSpan}</span></div>
			<AppShare shares={apps} />
		</section>
	{/if}
{/if}

<style>
	.block { margin-top: 3.5rem; }
	.section-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 0.25rem 1rem; padding-bottom: 0.6rem; border-bottom: 2px solid var(--text); }
	.section-head h2 { font-size: 1.45rem; letter-spacing: -0.02em; }
	.section-head span { color: var(--faint); font-size: var(--t-13-6); }
	.section-head a { color: var(--accent); }
	.tags { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); column-gap: 2.75rem; }
	.tags li { border-bottom: 1px solid var(--line); min-width: 0; }
	.tag { display: flex; align-items: baseline; gap: 0.5rem; padding: 0.55rem 0; color: var(--text); min-width: 0; }
	.tag b { font-size: var(--t-15); }
	.tag small { color: var(--faint); font-size: var(--t-12-8); white-space: nowrap; }
	.tag .count { margin-left: auto; font-weight: 700; font-size: var(--t-15); font-variant-numeric: tabular-nums; }
	.tag:hover b { color: var(--accent); }
	@media (max-width: 1100px) { .tags { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
	@media (max-width: 720px) {
		.block { margin-top: 2.5rem; }
		.tags { grid-template-columns: minmax(0, 1fr); }
	}
</style>
