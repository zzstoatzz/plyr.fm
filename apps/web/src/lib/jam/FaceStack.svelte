<script lang="ts">
	import { faceTint } from '@plyr/next-core/jam-faces';
	import { faces, lookUp } from '$lib/account/faces.svelte';
	import Artwork from '$lib/ui/Artwork.svelte';

	// a few people as small overlapping round pictures; `size` in rem
	let { people, away = [], size = 1.25, most = 3 }: { people: string[]; away?: string[]; size?: number; most?: number } = $props();
	const shown = $derived(people.slice(0, most));
	$effect(() => { for (const did of shown) lookUp(did); });
</script>

<span class="stack" style:--size="{size}rem" aria-hidden="true">
	{#each shown as did (did)}
		<span class="face" class:big={size > 1.6} class:away={away.includes(did)} style:--tint={faceTint(did).join(' ')}>
			{#if faces[did]?.avatar}<Artwork src={faces[did].avatar} fallbackIcon="user" eager />{:else}{[...(faces[did]?.name ?? '').replace(/^@/, '')][0] ?? ''}{/if}
		</span>
	{/each}
</span>

<style>
	.stack { display: inline-flex; flex: none; }
	.face { position: relative; width: var(--size); height: var(--size); flex: none; display: grid; place-items: center; overflow: hidden; border-radius: 50%; background: rgb(var(--tint)); color: #fff; font-size: var(--t-10-5); font-weight: 700; line-height: 1; box-shadow: 0 0 0 1.5px var(--ring, var(--surface)); }
	.big { font-size: var(--t-16); }
	.face + .face { margin-inline-start: calc(var(--size) * -0.28); }
	/* faded under a veil, not see-through: the face it overlaps would show inside it */
	.away { filter: saturate(0.25); }
	.away::after { content: ''; position: absolute; inset: 0; background: var(--ring, var(--surface)); opacity: 0.45; }
</style>
