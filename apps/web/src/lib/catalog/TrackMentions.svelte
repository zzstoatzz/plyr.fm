<script lang="ts">
	import { artworkSources } from '@plyr/next-core/artwork';
	import { compactCount, type TrackMentions } from '@plyr/next-core/track-mentions';
	import { trackMentions } from '$lib/track-extras';
	import Icon from '$lib/ui/Icon.svelte';
	import Sheet from '$lib/ui/Sheet.svelte';
	import MentionList, { FACE } from './MentionList.svelte';

	let { id }: { id: string } = $props();
	let mentions = $state.raw<TrackMentions>();
	let sheet = $state<Sheet>();

	$effect(() => {
		let live = true;
		const show = (found?: TrackMentions) => {
			mentions = found;
			// small, and here before the press, so the list opens with the faces it starts with drawn
			for (const { icon, avatar } of found?.data.slice(0, 8) ?? []) {
				new Image().src = icon;
				if (avatar) new Image().src = artworkSources(avatar, FACE, devicePixelRatio)[0];
			}
		};
		// the last answer at once, while a newer one loads
		show(trackMentions.peek(id));
		trackMentions.load(id).then(found => { if (live) show(found); }, () => {});
		return () => { live = false; };
	});
</script>

{#if mentions?.data.length}
	<button class="atmosphere" data-testid="in-the-atmosphere" type="button" aria-haspopup="dialog" onclick={() => sheet?.show()}><Icon name="at" size={18} /><span><b>{compactCount(mentions.total)}</b> in the atmosphere</span></button>
	<Sheet bind:this={sheet} title="in the atmosphere" subtitle="where this track turns up in other apps">
		<MentionList {id} first={mentions} />
	</Sheet>
{/if}

<style>
	.atmosphere { display: inline-flex; align-items: center; gap: 0.5rem; min-height: 2.75rem; padding: 0 1.05rem 0 0.9rem; border: 1px solid var(--line); border-radius: 999px; background: none; color: var(--muted); font-size: var(--t-14-4); font-variant-numeric: tabular-nums; }
	.atmosphere b { color: var(--text); font-weight: 650; }
	@media (hover: hover) {
		.atmosphere:hover { background: color-mix(in srgb, var(--text) 6%, transparent); }
	}
</style>
