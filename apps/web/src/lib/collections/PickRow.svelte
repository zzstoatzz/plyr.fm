<script lang="ts">
	import type { Track } from '@plyr/next-core/api';
	import { trackArtwork } from '@plyr/next-core/artwork';
	import type { PlaylistPick } from '@plyr/next-core/collections/playlist-picks';
	import { pressLabel, tracksContext } from '@plyr/next-core/play-context';
	import { contextPress, contextState, pressContext } from '$lib/play-control.svelte';
	import { player } from '$lib/player.svelte';
	import { artistName, trackHref } from '$lib/tracks';
	import Artwork from '$lib/ui/Artwork.svelte';
	import Icon from '$lib/ui/Icon.svelte';
	import PressMark from '$lib/ui/PressMark.svelte';

	let { track, pick, added = false, disabled = false, place = 'playlist', add }: { track: Track; pick?: PlaylistPick; added?: boolean; disabled?: boolean; /** what the + adds to */ place?: 'playlist' | 'album'; add: () => void } = $props();
	const context = $derived(tracksContext([track]));
	const state = $derived(contextState(context));
	const does = $derived(contextPress(context));
	const title = $derived(track.metadata.title || 'untitled');
</script>

<li class:on={state !== 'idle'}>
	<button type="button" class="art" aria-label={pressLabel(does, title)} onclick={() => pressContext(context, () => player.play(track))}>
		<Artwork src={trackArtwork(track)} />
		<!-- its + is the playlist's, so the jam's is the queue --><span class="play" class:playing={does === 'pause'} class:adds={does === 'add' || does === 'added'}><PressMark {does} size={20} add="add_to_queue" /></span>
	</button>
	<div class="text">
		<a class="truncate title" href={trackHref(track)}>{title}</a>
		<span class="truncate artist">{artistName(track)}</span>
		{#if pick}
			<span class="why">
				{#if typeof pick.mark === 'object'}<span class="face"><Artwork src={pick.mark.face ?? undefined} fallbackIcon="user" /></span>
				{:else}<Icon name={pick.mark === 'heart' ? 'liked' : pick.mark} size={pick.mark === 'heart' ? 11 : 13} />{/if}
				<span class="truncate">{pick.why}</span>
			</span>
		{/if}
	</div>
	<button type="button" class="plus" class:added aria-label={added ? `${title} is in this ${place}` : `Add ${title}`} disabled={added || disabled} onclick={add}><Icon name={added ? 'done' : 'add'} size={18} /></button>
</li>

<style>
	li { display: grid; grid-template-columns: 3.25rem minmax(0, 1fr) 2.75rem; gap: 0.75rem; align-items: center; min-height: 4.65rem; margin-inline: -0.5rem; padding-inline: 0.5rem; border-radius: 0.6rem; }
	@media (hover: hover) { li:hover { background: var(--hover); } }
	.art { position: relative; padding: 0; border: 0; border-radius: 0.42rem; background: none; overflow: hidden; }
	.play { position: absolute; inset: 0; display: grid; place-items: center; background: rgb(0 0 0 / 0.5); color: white; opacity: 0; }
	.play.playing, .play.adds, li:hover .play, .art:focus-visible .play { opacity: 1; }
	.play.adds { background: none; }
	.text { display: grid; min-width: 0; }
	.title { font-weight: 650; }
	.on .title { color: var(--accent); }
	.artist { color: var(--muted); font-size: var(--t-14); }
	.why { display: flex; align-items: center; gap: 0.35rem; min-width: 0; color: var(--faint); font-size: var(--t-12-8); }
	.why :global(svg) { flex: none; }
	.face { flex: none; width: 1rem; height: 1rem; border-radius: 50%; overflow: hidden; }
	.plus { display: grid; place-items: center; width: 2.75rem; height: 2.75rem; border: 1.5px solid var(--line); border-radius: 50%; background: none; color: var(--text); }
	@media (hover: hover) { .plus:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); } }
	.plus.added { border-color: transparent; color: var(--accent); }
</style>
