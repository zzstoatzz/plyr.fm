<script lang="ts">
		import type { SwappableIcon } from '@plyr/next-core/icons';
	import { prefs } from '$lib/prefs.svelte';
	import Doodle from '$lib/ui/Doodle.svelte';
	import type { Picture } from '@plyr/next-core/icon-pack-wearing';
	import { paint } from './paint';

	/** a doodl drawing the way you'd wear it: in your accent color, or as drawn */
	let { picture, slot, size = 34 }: { picture: Picture; slot?: SwappableIcon; size?: number } = $props();
	const colors = $derived({ iconColors: prefs.iconColors, accent: prefs.accent });
	const painting = $derived(paint(picture, slot, colors).catch(() => null));
	const box = $derived(`${size / 16}rem`);
</script>

{#await painting}<span class="blank" style:width={box} style:height={box}></span>{:then icon}{#if icon}<Doodle {icon} {size} />{:else}<span class="blank" style:width={box} style:height={box}></span>{/if}{/await}

<style>
	.blank { display: inline-block; flex: none; }
</style>
