<script lang="ts">
	/** Copies a link and says so on the button itself, where you're already looking. */
	import { copyText } from '$lib/share';
	import Icon from './Icon.svelte';

	// `again`: it's copied already, which is said right above
	let { url, primary = false, again = false, onresult }: { url: string; primary?: boolean; again?: boolean; onresult?: (copied: boolean) => void } = $props();
	let pressed = $state(0);
	$effect(() => {
		if (!pressed) return;
		const timer = setTimeout(() => { pressed = 0; }, 2_500);
		return () => clearTimeout(timer);
	});
	async function copy() {
		const worked = await copyText(url);
		if (worked) pressed++;
		onresult?.(worked);
	}
</script>

<button class="hero-pill" class:primary type="button" onclick={copy}><Icon name={pressed ? 'done' : 'link'} size={18} /><span aria-live="polite">{pressed ? 'copied' : again ? 'copy again' : 'copy link'}</span></button>

<style>
	button { min-width: 8.5rem; }
</style>
