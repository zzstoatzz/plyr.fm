<script lang="ts" module>
	export type { IconName } from './icons';
</script>

<script lang="ts">
	import { ICONS, type IconName } from './icons';

	let { name, size = 22, stroke = 2, filled = false }: { name: IconName; size?: number; stroke?: number; filled?: boolean } = $props();
	const glyph = $derived(ICONS[name]);
	const outlined = $derived(glyph.kind === 'line');
</script>

<svg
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
	aria-hidden="true"
	focusable="false"><path d={filled ? glyph.filled ?? glyph.d : glyph.d} /></svg
>
