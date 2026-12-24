<script lang="ts">
	import { resolve } from '$app/paths';
	import { ICON_FACE, ICON_SLOTS } from '@plyr/next-core/icon-packs';
	import type { SwappableIcon } from '@plyr/next-core/icons';
	import Icon from '$lib/ui/Icon.svelte';
	import Drawing from './Drawing.svelte';
	import type { Picture } from './paint';

	/** the whole card puts the pack on; the one you're wearing offers to change it */
	let { name, note, icons, on, href, onwear }: { name: string; note: string; icons: Partial<Record<SwappableIcon, Picture>>; on: boolean; href?: string; onwear: () => void } = $props();
	// a pack with a few icons leads with those
	const face = $derived([...ICON_FACE.filter(slot => icons[slot]), ...ICON_SLOTS.filter(slot => icons[slot] && !ICON_FACE.includes(slot)), ...ICON_FACE.filter(slot => !icons[slot])].slice(0, 15));
</script>

<li class:on data-testid="icon-pack">
	<button type="button" class="wear" aria-pressed={on} aria-label={`wear ${name}`} onclick={onwear}></button>
	<div class="face" aria-hidden="true">
		{#each face as slot (slot)}
			{@const picture = icons[slot]}
			{#if picture}<Drawing {picture} {slot} size={38} />{:else}<span class="ours"><Icon name={slot} size={30} own /></span>{/if}
		{/each}
	</div>
	<div class="foot">
		<span class="text">{#if href}<a class="truncate" {href}>{name}</a>{:else}<strong class="truncate">{name}</strong>{/if}<span class="subtle truncate">{note}</span></span>
		{#if on}<a class="hero-pill" href={resolve('/(app)/icon-packs/edit')}>change icons</a>{/if}
	</div>
</li>

<style>
	li { position: relative; display: grid; min-width: 0; background: var(--surface); border: 1px solid var(--line); border-radius: 1rem; overflow: hidden; transition: border-color 0.15s, transform 0.15s; }
	li:has(.wear:active) { transform: scale(0.985); }
	li.on { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
	.wear { position: absolute; inset: 0; border: 0; border-radius: inherit; background: none; }
	.wear:focus-visible { outline: 2px solid var(--accent); outline-offset: -4px; }
	.face { display: grid; grid-template-columns: repeat(5, 1fr); place-items: center; gap: 1.25rem 0.4rem; padding: 1.6rem 1.1rem; background: var(--raised); pointer-events: none; }
	.ours { display: grid; place-items: center; width: 2.375rem; height: 2.375rem; color: var(--faint); }
	.foot { display: flex; align-items: center; gap: 0.75rem; min-height: 4.25rem; padding: 0.7rem 0.8rem 0.7rem 1.1rem; pointer-events: none; }
	.foot a { position: relative; pointer-events: auto; }
	.text { display: grid; flex: 1; justify-items: start; min-width: 0; }
	.text > * { max-width: 100%; }
	.text a, .text strong { font-size: var(--t-17-6); font-weight: 600; }
	.subtle { color: var(--faint); font-size: var(--t-14); }
	.hero-pill { flex: none; }
	@media (hover: hover) { li:has(.wear:hover) { border-color: var(--accent); } .text a:hover { text-decoration: underline; } }
</style>
