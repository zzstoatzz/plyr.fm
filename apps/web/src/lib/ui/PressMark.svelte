<script lang="ts">
	/** What pressing a cover does, drawn over it: play in the middle, or in a jam a + in the corner that leaves the cover to be seen. */
	import type { PressDoes } from '@plyr/next-core/play-context';
	import Icon from './Icon.svelte';
	import PlayingWave from './PlayingWave.svelte';

	let { does, size, add = 'add' }: { does: PressDoes; size: number; add?: 'add' | 'add_to_queue' } = $props();
</script>

{#if does === 'pause'}<PlayingWave />
{:else if does === 'play'}<Icon name="play" {size} />
{:else}<span class="corner" class:added={does === 'added'}><Icon name={does === 'added' ? 'done' : add} size={14} /></span>{/if}

<style>
	.corner { position: absolute; right: 0.2rem; bottom: 0.2rem; display: grid; place-items: center; width: 1.3rem; height: 1.3rem; border-radius: 50%; background: rgb(0 0 0 / 0.72); color: white; }
	.added { background: var(--accent); color: var(--on-accent); }
</style>
