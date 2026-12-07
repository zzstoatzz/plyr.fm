<script lang="ts">
	import { untrack } from 'svelte';
	import { artworkSources } from '@plyr/next-core/artwork';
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
	const density = typeof window === 'undefined' ? 1 : window.devicePixelRatio;
	const candidates = $derived(drawn ? [...new Set([
    ...(src ? artworkSources(src, drawn, density) : []),
    ...(fallback ? artworkSources(fallback, drawn, density) : [])])] : []);
  const image = $derived(candidates[failed]);
  $effect(() => { if (candidates.length) failed = 0; });
</script>

<span class="artwork" bind:clientWidth={measured}>
	{#if image}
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
