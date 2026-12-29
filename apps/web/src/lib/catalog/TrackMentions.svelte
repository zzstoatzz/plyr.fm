<script lang="ts">
	import { mentionParts, mentionTotal, type MentionPart, type TrackMention } from '@plyr/next-core/track-mentions';
	import { trackMentions } from '$lib/track-extras';
	import Icon from '$lib/ui/Icon.svelte';
	import Sheet from '$lib/ui/Sheet.svelte';
	import AppIcon from './AppIcon.svelte';
	import MentionList from './MentionList.svelte';

	let { id }: { id: string } = $props();
	let parts = $state.raw<MentionPart[]>([]);
	let total = $state('');
	let listed = $state.raw<MentionPart>();
	let sheet = $state<Sheet>();
	let appsHeight = $state(0);

	$effect(() => {
		let live = true;
		const show = (found: TrackMention[]) => {
			const next = mentionParts(found);
			parts = next;
			total = mentionTotal(found);
			// a kilobyte or two each, here before the press so the list opens with them drawn
			for (const { icon } of next) new Image().src = icon;
		};
		// the last answer at once, while a newer one loads
		show(trackMentions.peek(id) ?? []);
		listed = undefined;
		trackMentions.load(id).then(found => { if (live) show(found); }, () => {});
		return () => { live = false; };
	});

	function open() {
		// one app: straight to who; more: which app first
		appsHeight = 0;
		listed = parts.length === 1 && !parts[0].href ? parts[0] : undefined;
		sheet?.show();
	}
</script>

{#snippet app(part: MentionPart)}
	<AppIcon app={part} /><span class="words"><b>{part.domain}</b><span>{part.label}</span></span><Icon name={part.href ? 'external' : 'chevron'} size={16} />
{/snippet}

{#if parts.length}
	<button class="atmosphere" data-testid="in-the-atmosphere" type="button" aria-haspopup="dialog" onclick={open}><Icon name="at" size={18} /><span><b>{total}</b> in the atmosphere</span></button>
	<Sheet bind:this={sheet} title={listed ? `${listed.label} on ${listed.domain}` : 'in the atmosphere'} subtitle={listed ? undefined : 'where this track turns up in other apps'} onclose={() => { listed = undefined; }}>
		{#if listed}<MentionList {id} part={listed} minHeight={appsHeight} />
		{:else}
			<div class="apps" data-testid="mention-apps">
				{#each parts as part (part.domain + part.noun)}
					{#if part.href}<a href={part.href} rel="noopener noreferrer" target="_blank">{@render app(part)}</a>
					{:else}<button type="button" onclick={event => { appsHeight = event.currentTarget.parentElement!.offsetHeight; listed = part; }}>{@render app(part)}</button>{/if}
				{/each}
			</div>
		{/if}
	</Sheet>
{/if}

<style>
	.atmosphere { display: inline-flex; align-items: center; gap: 0.5rem; min-height: 2.75rem; padding: 0 1.05rem 0 0.9rem; border: 1px solid var(--line); border-radius: 999px; background: none; color: var(--muted); font-size: var(--t-14-4); font-variant-numeric: tabular-nums; }
	.atmosphere b { color: var(--text); font-weight: 650; }
	.apps { display: flex; flex-direction: column; padding: 0 0.6rem; overflow-y: auto; overscroll-behavior: contain; }
	.apps button, .apps a { display: flex; align-items: center; gap: 0.75rem; flex: none; min-height: 3.5rem; padding: 0.4rem 0.65rem; border: 0; border-radius: 0.7rem; background: none; color: var(--faint); font: inherit; text-align: start; }
	.words { flex: 1; min-width: 0; display: grid; line-height: 1.35; overflow-wrap: anywhere; }
	.words b { color: var(--text); font-size: var(--t-15); font-weight: 600; }
	.words span { color: var(--muted); font-size: var(--t-13-6); font-variant-numeric: tabular-nums; }
	@media (hover: hover) {
		.atmosphere:hover { background: color-mix(in srgb, var(--text) 6%, transparent); }
		.apps button:hover, .apps a:hover { background: color-mix(in srgb, var(--text) 6%, transparent); text-decoration: none; }
	}
</style>
