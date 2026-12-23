<script lang="ts" module>
	export type { IconName } from './icons';
</script>

<script lang="ts">
	import { wornIcon } from '$lib/icon-packs/worn.svelte';
	import Doodle from './Doodle.svelte';
	import { ICONS, type IconName } from './icons';

	/** `own` keeps plyr.fm's icon whatever pack is worn; so does anything too small to read a drawing at */
	let { name, size = 22, stroke = 2, filled = false, own = false }: { name: IconName; size?: number; stroke?: number; filled?: boolean; own?: boolean } = $props();
	const drawing = $derived(own || size < 17 ? undefined : wornIcon(name));
	const glyph = $derived(ICONS[name]);
	const outlined = $derived(glyph.kind === 'line');
</script>

{#if drawing}<Doodle icon={drawing} {size} {name} />{:else}<svg
	width={size}
	height={size}
	style:width="{size / 16}rem"
	style:height="{size / 16}rem"
	viewBox={glyph.kind === 'phosphor' ? '0 0 256 256' : '0 0 24 24'}
	fill={outlined ? 'none' : 'currentColor'}
	stroke={outlined ? 'currentColor' : 'none'}
	stroke-width={stroke}
	stroke-linecap="round"
	stroke-linejoin="round"
	data-icon={own ? undefined : name}
	aria-hidden="true"
	focusable="false"><path d={filled ? glyph.filled ?? glyph.d : glyph.d} /></svg
>{/if}
