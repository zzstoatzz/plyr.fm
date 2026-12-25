<script module lang="ts">
	// One observer tells every cover its width after the page is laid out. bind:clientWidth asks as each cover
	// mounts, and each ask lays the whole page out again, so a long list got slower with every page of tracks.
	const listeners = new WeakMap<Element, (width: number) => void>();
	const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(entries => {
		for (const entry of entries) listeners.get(entry.target)?.(Math.round(entry.contentRect.width));
	});
	function width(node: HTMLElement, listener: (width: number) => void) {
		listeners.set(node, listener);
		observer?.observe(node);
		return { destroy() { observer?.unobserve(node); listeners.delete(node); } };
	}
</script>

<script lang="ts">
	import { untrack } from 'svelte';
	import { ARTWORK_WIDTHS, artworkSources } from '@plyr/next-core/artwork';
	import { painting } from '$lib/first-screen';
	import Icon, { type IconName } from './Icon.svelte';

	let { src, fallback, eager = false, fallbackIcon = 'music' }: { src?: string; fallback?: string; eager?: boolean; fallbackIcon?: IconName } = $props();
	let failed = $state(0);
	// the width actually drawn, so the request matches the box whatever `size` guessed. Until an
	// image is on screen it follows the box both ways, so a box that's briefly wide while the page
	// lays out doesn't pin a large copy; after that it only grows, so a resize never swaps in a
	// smaller copy of an image already on screen
	let measured = $state(0);
	let drawn = $state(0);
	let shown = $state(false);
	$effect(() => { if (measured && (shown ? measured > drawn : measured !== drawn)) drawn = measured; });
	// drawn on the server, where the box has no width yet: every size, for the browser to pick the one the app would (edge/first-screen-browser.js)
	const choices = $derived(painting && (src || fallback) ? ARTWORK_WIDTHS.map(size => [size, artworkSources((src || fallback)!, size, 1)[0]]) : []);
	const density = typeof window === 'undefined' ? 1 : window.devicePixelRatio;
	const candidates = $derived(drawn ? [...new Set([
    ...(src ? artworkSources(src, drawn, density) : []),
    ...(fallback ? artworkSources(fallback, drawn, density) : [])])] : []);
  const image = $derived(candidates[failed]);
  $effect(() => { if (candidates.length) failed = 0; });
</script>

<span class="artwork" use:width={value => { measured = value; }}>
	{#if choices.length}
		<img data-covers={JSON.stringify(choices)} alt="" loading="lazy" decoding="async" />
	{:else if image}
		<img src={image} alt="" loading={eager ? 'eager' : 'lazy'} decoding="async" onload={() => { shown = true; }} onerror={() => { failed = untrack(() => failed) + 1; }} />
	{:else if drawn}
		<span class="fallback"><Icon name={fallbackIcon} size={24} /></span>
	{/if}
</span>

<style>
	.artwork { display: block; overflow: hidden; border-radius: inherit; width: 100%; aspect-ratio: 1; background: var(--raised); }
	img { width: 100%; height: 100%; object-fit: cover; }
	.fallback { display: grid; height: 100%; place-items: center; color: var(--faint); }
</style>
