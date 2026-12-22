<script lang="ts">
	import { linkParts } from '@plyr/next-core/linked-text';

	let { text }: { text: string } = $props();
	const parts = $derived(linkParts(text));
</script>

{#each parts as part, index (index)}{#if part.href}<a class="linked" href={part.href} target="_blank" rel="noopener noreferrer ugc">{part.text}</a>{:else}{part.text}{/if}{/each}

<style>
	.linked { color: var(--accent); text-decoration: underline; text-underline-offset: 0.2em; overflow-wrap: anywhere; }
</style>
