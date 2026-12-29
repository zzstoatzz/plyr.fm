<script module lang="ts">
	/** how wide a face is drawn */
	export const FACE = 40;
</script>

<script lang="ts">
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { mentionPages, mentionRows, type MentionRow, type TrackMentions } from '@plyr/next-core/track-mentions';
	import { api } from '$lib/api';
	import Artwork from '$lib/ui/Artwork.svelte';
	import Icon from '$lib/ui/Icon.svelte';
	import LoadMore from '$lib/ui/LoadMore.svelte';
	import AppIcon from './AppIcon.svelte';

	/** `first`: the rows the button counted. */
	let { id, first }: { id: string; first: TrackMentions } = $props();
	const pager = untrack(() => mentionPages(first, async cursor => mentionRows(await api.trackMentions(id, cursor))));
	let view = $state.raw(pager.snapshot());
	let opened = $state('');

	$effect(() => {
		const stop = pager.subscribe(() => { view = pager.snapshot(); });
		pager.connect();
		return () => { stop(); pager.disconnect(); };
	});
</script>

{#snippet row(item: MentionRow, open = false)}
	<span class="who"><span class="face"><Artwork src={item.avatar} fallbackIcon="user" /></span><AppIcon app={item} /></span>
	<span class="words">
		<span class="top"><b>{item.name}</b>{#if item.date}<time>{item.date}</time>{/if}</span>
		<span class="top did"><span>{item.domain} · {item.summary}</span>{#if item.links.length > 1}<span class="turn" class:open><Icon name="chevron" size={14} /></span>{/if}</span>
		{#if item.links[0]?.text && !open}<span class="text">{item.links[0].text}</span>{/if}
	</span>
{/snippet}

<div class="list" data-testid="mention-list">
	{#each view.data as item (item.key)}
		{#if item.links.length > 1}
			{@const open = opened === item.key}
			<button type="button" aria-expanded={open} onclick={() => { opened = open ? '' : item.key; }}>{@render row(item, open)}</button>
			{#if open}
				<div class="each">
					{#each item.links as link (link.uri)}<a href={link.href} target="_blank" rel="noopener noreferrer"><span class="text">{link.text || item.domain}</span><time>{link.date}</time></a>{/each}
				</div>
			{/if}
		{:else if item.links.length}<a href={item.links[0].href} target="_blank" rel="noopener noreferrer">{@render row(item)}</a>
		{:else}<a href={resolve('/(app)/u/[actor]', { actor: item.handle ?? item.did })}>{@render row(item)}</a>{/if}
	{/each}
	<LoadMore cursor={view.cursor} loading={view.loading} error={view.error ? 'could not load these.' : ''} label="mentions" load={() => pager.more()} retry={() => pager.retry()} />
</div>

<style>
	.list { display: flex; flex-direction: column; padding: 0 0.6rem; overflow-y: auto; overscroll-behavior: contain; }
	a, button { display: flex; align-items: flex-start; gap: 0.75rem; flex: none; padding: 0.6rem 0.65rem; border: 0; border-radius: 0.7rem; background: none; color: inherit; font: inherit; text-align: start; }
	.who { position: relative; flex: none; width: 2.5rem; height: 2.5rem; }
	.face { display: block; width: 100%; height: 100%; border-radius: 50%; overflow: hidden; }
	.words { flex: 1; min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.1rem; line-height: 1.35; }
	.top { display: flex; align-items: baseline; gap: 0.75rem; }
	b { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; font-size: var(--t-15); }
	time { flex: none; color: var(--faint); font-size: var(--t-12-8); font-variant-numeric: tabular-nums; }
	.did { align-items: center; justify-content: space-between; color: var(--muted); font-size: var(--t-13-6); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
	.text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; color: var(--text); font-size: var(--t-13-6); line-height: 1.35; }
	.turn { flex: none; display: grid; color: var(--faint); transition: rotate 0.15s; }
	.turn.open { rotate: 90deg; }
	.each { display: flex; flex-direction: column; padding-inline-start: 3.25rem; }
	.each a { align-items: baseline; justify-content: space-between; min-height: 2.75rem; }
	a:hover { text-decoration: none; }
	@media (hover: hover) {
		a:hover, button:hover { background: color-mix(in srgb, var(--text) 6%, transparent); }
	}
	@media (prefers-reduced-motion: reduce) { .turn { transition: none; } }
</style>
