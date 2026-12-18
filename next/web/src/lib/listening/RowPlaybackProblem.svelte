<script lang="ts">
	import { player } from '$lib/player.svelte';

	// a play that fails nudges the row you pressed; the reason and what to do about it are in the toast
	let { held }: { held: boolean } = $props();
	let mark: HTMLSpanElement;
	const failed = $derived(held && !!player.error);

	$effect(() => {
		if (!failed) return;
		const row = mark.closest<HTMLElement>('[data-track-id], li');
		if (!row || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		const nudge = row.animate([
			{ transform: 'translateX(0)' }, { transform: 'translateX(-5px)' }, { transform: 'translateX(4px)' },
			{ transform: 'translateX(-3px)' }, { transform: 'translateX(2px)' }, { transform: 'translateX(0)' }
		], { duration: 380, easing: 'ease-out' });
		return () => nudge.cancel();
	});
</script>

<span class="mark" bind:this={mark} aria-hidden="true"></span>

<style>
	.mark { display: none; }
</style>
