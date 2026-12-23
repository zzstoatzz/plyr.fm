<script lang="ts">
	import { mentionParts, type MentionPart } from '@plyr/next-core/track-mentions';
	import { trackMentions } from '$lib/track-extras';

	let { id }: { id: string } = $props();
	let parts = $state.raw<MentionPart[]>([]);

	$effect(() => {
		const current = id;
		let live = true;
		parts = [];
		trackMentions.load(current).then(mentionParts).then(next => { if (live) parts = next; }, () => {});
		return () => { live = false; };
	});
</script>

{#if parts.length}
	<p class="mentions">
		{#each parts as part, i (part.domain + part.label)}
			{#if i}<span aria-hidden="true">·</span>{/if}{#if part.direct}<a class="direct" href={part.href} rel="noopener noreferrer" target="_blank">{part.label} on <b>{part.domain}</b></a>
			{:else}<span>{part.label} on <a href={part.href} rel="noopener noreferrer" target="_blank">{part.domain}</a></span>{/if}
		{/each}
	</p>
{/if}

<style>
	.mentions { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.4rem; margin: -0.35rem 0 0; color: var(--faint); font-size: var(--t-12-8); font-variant-numeric: tabular-nums; }
	.mentions a { color: var(--muted); }
	.mentions .direct { color: inherit; }
	.mentions b { color: var(--muted); font-weight: inherit; }
</style>
