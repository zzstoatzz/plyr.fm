<script lang="ts">
	import { tick } from 'svelte';
	import { mentionParts, type MentionPart } from '@plyr/next-core/track-mentions';
	import { trackMentions } from '$lib/track-extras';
	import Sheet from '$lib/ui/Sheet.svelte';
	import MentionList from './MentionList.svelte';

	let { id }: { id: string } = $props();
	let parts = $state.raw<MentionPart[]>([]);
	let listed = $state.raw<MentionPart>();
	let sheet = $state<Sheet>();

	$effect(() => {
		const current = id;
		let live = true;
		parts = [];
		listed = undefined;
		trackMentions.load(current).then(mentionParts).then(next => { if (live) parts = next; }, () => {});
		return () => { live = false; };
	});

	async function list(part: MentionPart) {
		listed = part;
		await tick();
		sheet?.show();
	}
</script>

{#snippet words(part: MentionPart)}{part.label} on <b>{part.domain}</b>{/snippet}

{#if parts.length}
	<p class="mentions">
		{#each parts as part, i (part.domain + part.label)}
			{#if i}<span aria-hidden="true">·</span>{/if}
			{#if part.href}<a href={part.href} rel="noopener noreferrer" target="_blank">{@render words(part)}</a>
			{:else}<button type="button" aria-haspopup="dialog" onclick={() => list(part)}>{@render words(part)}</button>{/if}
		{/each}
	</p>
{/if}
{#if listed}
	<Sheet bind:this={sheet} title={`${listed.label} on ${listed.domain}`} onclose={() => { listed = undefined; }}><MentionList {id} part={listed} /></Sheet>
{/if}

<style>
	.mentions { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.4rem; margin: -0.35rem 0 0; color: var(--faint); font-size: var(--t-12-8); font-variant-numeric: tabular-nums; }
	button { padding: 0; border: 0; background: none; color: inherit; font: inherit; }
	a:hover, button:hover, a:hover b, button:hover b { color: var(--text); }
	b { color: var(--muted); font-weight: inherit; }
</style>
