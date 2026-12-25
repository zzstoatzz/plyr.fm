<script lang="ts">
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { createCatalogPages } from '@plyr/next-core/catalog/pages';
	import { mentionRows, type MentionRow } from '@plyr/next-core/track-mention-list';
	import type { MentionPart } from '@plyr/next-core/track-mentions';
	import { api } from '$lib/api';
	import Artwork from '$lib/ui/Artwork.svelte';
	import LoadMore from '$lib/ui/LoadMore.svelte';
	import Loading from '$lib/ui/Loading.svelte';

	/** `minHeight`: the app list this took over from, so the sheet doesn't drop and grow again while it loads. */
	let { id, part, minHeight = 0 }: { id: string; part: MentionPart; minHeight?: number } = $props();
	const pager = createCatalogPages<MentionRow>(cursor => mentionRows(part, (...read) => api.trackMentionRecords(id, ...read), cursor), () => 0);
	let view = $state.raw(pager.snapshot());

	$effect(() => {
		const stop = pager.subscribe(() => { view = pager.snapshot(); });
		pager.connect();
		untrack(() => void pager.refresh());
		return () => { stop(); pager.disconnect(); };
	});
</script>

{#snippet row(item: MentionRow)}
	<span class="face"><Artwork src={item.avatar} fallbackIcon="user" /></span>
	<span class="words"><span class="top"><b>{item.name}</b>{#if item.date}<time>{item.date}</time>{/if}</span>{#if item.detail}<span class="detail">{item.detail}</span>{/if}</span>
{/snippet}

<div class="list" data-testid="mention-list" style:min-height={minHeight ? `${minHeight}px` : undefined}>
	{#each view.data as item (item.key)}
		{#if item.href}<a href={item.href} target="_blank" rel="noopener noreferrer">{@render row(item)}</a>
		{:else}<a href={resolve('/(app)/u/[actor]', { actor: item.handle ?? item.did })}>{@render row(item)}</a>{/if}
	{:else}
		{#if view.loading}<Loading label={`loading ${part.label}`} inline />
		{:else if !view.error && !view.cursor}<p>nothing here anymore.</p>{/if}
	{/each}
	{#if view.data.length || !view.loading}
		<LoadMore cursor={view.cursor} loading={view.loading} error={view.error ? 'could not load these.' : ''} label="mentions" load={() => pager.more()} retry={() => pager.retry()} />
	{/if}
</div>

<style>
	.list { display: flex; flex-direction: column; min-height: 6rem; padding: 0 0.6rem; overflow-y: auto; overscroll-behavior: contain; }
	a { display: flex; align-items: flex-start; gap: 0.75rem; flex: none; padding: 0.6rem 0.65rem; border-radius: 0.7rem; }
	a:hover { background: color-mix(in srgb, var(--text) 6%, transparent); text-decoration: none; }
	.face { flex: none; width: 2.5rem; height: 2.5rem; border-radius: 50%; overflow: hidden; }
	.words { flex: 1; min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.1rem; line-height: 1.35; }
	.top { display: flex; align-items: baseline; gap: 0.75rem; }
	b { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; font-size: var(--t-15); }
	time { flex: none; color: var(--faint); font-size: var(--t-12-8); font-variant-numeric: tabular-nums; }
	.detail { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; color: var(--muted); font-size: var(--t-13-6); font-variant-numeric: tabular-nums; }
	p { margin: 0; padding: 0.6rem 0.65rem; color: var(--muted); }
</style>
