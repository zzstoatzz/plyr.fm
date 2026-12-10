<script lang="ts">
	import type { Track } from '@plyr/next-core/api';
	import { player } from '$lib/player.svelte';
	import PlaybackProblem from './PlaybackProblem.svelte';

	// a play that fails says why on the row you pressed, not only in the player
	let { track, held }: { track: Track; held: boolean } = $props();
</script>

{#if held && player.error}<p class="row-problem" role="status"><PlaybackProblem message={player.error} {track} /></p>{/if}

<style>
	.row-problem { position: relative; z-index: 2; margin: 0.15rem 0 0; color: var(--muted); font-size: var(--t-13-6); line-height: 1.35; }
</style>
