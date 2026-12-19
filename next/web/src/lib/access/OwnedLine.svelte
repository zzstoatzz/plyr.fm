<script lang="ts">
	import type { Ownership } from '@plyr/next-core/ownership';
	import Icon from '$lib/ui/Icon.svelte';

	// "you bought this on bazaar", where a buy link would otherwise be; nothing for the artist's own track
	let { owned }: { owned: Ownership | undefined } = $props();
</script>

{#if owned?.kind === 'bought'}<span class="owned" data-testid="owned-line"><Icon name="check" size={16} /> {owned.line}</span>{/if}

<style>
	.owned { display: inline-flex; align-items: center; gap: 0.4rem; min-height: 2.75rem; color: var(--muted); font-size: var(--t-14-4); }
</style>
