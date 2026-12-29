<script lang="ts">
	import type { Track } from '@plyr/next-core/api';
	import { player } from '$lib/player.svelte';
	import { artistName } from '$lib/tracks';

	/** What the browser tab says: the song while this tab plays one, else the page's `name` (home has none). */
	let { name }: { name?: string } = $props();
	const playing = $derived(player.showsPause && !player.elsewhere ? player.current : undefined);
	// the quiet between two songs is not a pause: the last one keeps the tab for a moment
	let last = $state.raw<Track>();
	$effect(() => {
		if (playing) { last = playing; return; }
		const quiet = setTimeout(() => { last = undefined; }, 1000);
		return () => clearTimeout(quiet);
	});
	const song = $derived(playing ?? last);
	const says = $derived(song ? `${song.metadata.title} · ${artistName(song)}` : name);
</script>

<svelte:head><title>{says ? `${says} · plyr.fm` : 'plyr.fm'}</title></svelte:head>
