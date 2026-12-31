<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import type { Track } from '@plyr/next-core/api';
	import { sayFailure } from '@plyr/next-core/plain-error';
	import { api } from '$lib/api';
	import Icon from '$lib/ui/Icon.svelte';
	import LoadFailed from '$lib/ui/LoadFailed.svelte';
	import Loading from '$lib/ui/Loading.svelte';
	import PickRow from './PickRow.svelte';
	import { live, playlistPicks } from './playlist-making';

	let { did, tracks, name, onlyYou, id = 'new', disabled = false, add }: {
		did: string;
		/** everything in the playlist, oldest first */
		tracks: Track[];
		name: string; onlyYou: boolean; id?: string; disabled?: boolean;
		add: (track: Track) => void;
	} = $props();

	const picks = untrack(() => playlistPicks(did));
	const view = live(picks);
	onMount(() => picks.stop);
	$effect(() => { picks.update({ tracks, name, onlyYou }); });

	let search = $state('');
	const term = $derived(search.trim());
	let found = $state.raw<{ term: string; tracks?: Track[]; error?: string }>();
	let again = $state(0);
	$effect(() => {
		const q = term;
		again;
		if (Array.from(q).length < 2) { found = undefined; return; }
		const request = new AbortController();
		const timer = setTimeout(() => {
			api.findTracks(q, 8, request.signal).then(
				page => { if (!request.signal.aborted) found = { term: q, tracks: page.data }; },
				failure => { if (!request.signal.aborted) found = { term: q, error: sayFailure(failure, 'could not search.') }; });
		}, 180);
		return () => { clearTimeout(timer); request.abort(); };
	});

	const held = $derived(new Set(tracks.map(track => track.record.uri)));
	const heading = $derived(view.current.basis === 'tracks' ? 'goes with these' : view.current.basis === 'name' ? 'goes with that name' : 'start with one of these');

	let section: HTMLElement;
	/** The list above grows by a row: the page moves with it, so the next tap lands where it was aimed. The first track may move things. */
	async function put(track: Track) {
		const before = tracks.length ? section.getBoundingClientRect().top : undefined;
		add(track);
		await tick();
		if (before !== undefined) window.scrollBy({ top: section.getBoundingClientRect().top - before, behavior: 'instant' });
	}
</script>

<section class="adding" aria-label="add tracks" bind:this={section}>
	<label class="find">
		<Icon name="search" size={18} />
		<input type="search" bind:value={search} placeholder={tracks.length ? 'add a track' : 'find a track'} aria-label="find a track to add" autocomplete="off" maxlength="100" />
		{#if search}<button type="button" class="icon-button" aria-label="clear" onclick={() => { search = ''; }}><Icon name="remove" size={16} /></button>{/if}
	</label>
	{#if Array.from(term).length >= 2}
		{#if found?.error}<LoadFailed message={found.error} retry={() => { found = undefined; again++; }} />
		{:else if !found}<Loading label="searching" inline />
		{:else if !found.tracks?.length}<p class="state" role="status">no tracks for “{found.term}”.</p>
		{:else}
			<ul aria-label="tracks found">{#each found.tracks as track (track.id)}<PickRow {track} {disabled} added={held.has(track.record.uri)} add={() => put(track)} />{/each}</ul>
		{/if}
	{:else}
		<div class="head">
			<h2>{heading}</h2>
			<a class="atlas" href={'/atlas?' + new URLSearchParams({ to: id })}><Icon name="atlas" size={16} /> atlas <Icon name="chevron" size={13} /></a>
		</div>
		{#if view.current.picks.length}
			<ul aria-label={heading}>{#each view.current.picks as pick (pick.track.id)}<PickRow track={pick.track} {pick} {disabled} add={() => put(pick.track)} />{/each}</ul>
			{#if view.current.more}<button type="button" class="text-button others" disabled={view.current.loading} onclick={picks.others}><Icon name="refresh" size={16} /> show others</button>{/if}
		{:else if view.current.loading}<Loading label="finding tracks" inline />
		{:else if view.current.error}
			<LoadFailed message={view.current.error} retry={picks.retry} />
		{:else}<p class="state">nothing to suggest yet. search, or pick from the atlas.</p>{/if}
	{/if}
</section>

<style>
	.adding { overflow-anchor: none; }
	.find { display: flex; align-items: center; gap: 0.7rem; height: 3rem; margin-block: 0.9rem 1.1rem; padding-inline: 1rem; border-radius: 999px; background: var(--raised); color: var(--faint); }
	.find:focus-within { outline: 2px solid var(--accent); }
	.find input { flex: 1; min-width: 0; border: 0; outline: 0; background: none; color: var(--text); font: inherit; font-size: var(--t-16); }
	.find input::placeholder { color: var(--muted); }
	.find input::-webkit-search-cancel-button { display: none; }
	.head { display: flex; align-items: center; justify-content: space-between; margin: 0.4rem 0 0.35rem; }
	h2 { margin: 0; font-size: var(--t-17-6); }
	.atlas { display: inline-flex; align-items: center; gap: 0.35rem; min-height: 2.75rem; color: var(--muted); font-size: var(--t-14); font-weight: 650; }
	ul { list-style: none; margin: 0; padding: 0; }
	.others { display: inline-flex; align-items: center; gap: 0.4rem; margin-top: 0.4rem; color: var(--muted); }
	@media (min-width: 1100px) { ul { display: grid; grid-template-columns: 1fr 1fr; column-gap: 2.5rem; } }
</style>
