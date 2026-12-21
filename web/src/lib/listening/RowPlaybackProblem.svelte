<script lang="ts">
	import { reducedMotion } from '$lib/motion';
	import { untrack } from 'svelte';
	import { player } from '$lib/player.svelte';

	// a play that fails nudges the row you pressed; the reason and what to do about it are in the toast
	let { held }: { held: boolean } = $props();
	let mark: HTMLSpanElement;
	const failed = $derived(held && !!player.error);
	// only a failure that happens while the row is on screen: a row drawn later for the same refused track stays still
	let was = untrack(() => failed);

	$effect(() => {
		const now = failed;
		const started = now && !was;
		was = now;
		if (!started) return;
		const row = mark.closest<HTMLElement>('[data-track-id], li');
		if (!row || reducedMotion()) return;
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
