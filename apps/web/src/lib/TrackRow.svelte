<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { Track } from '@plyr/next-core/api';
	import { trackArtwork } from '@plyr/next-core/artwork';
	import { pressLabel, showsPause, tracksContext } from '@plyr/next-core/play-context';
	import { resolve } from '$app/paths';
	import { prefs } from './prefs.svelte';
	import { player } from './player.svelte';
	import { contextPress, contextState, pressContext } from './play-control.svelte';
	import { artistName, clock, trackHref } from './tracks';
	import Artwork from './ui/Artwork.svelte';
	import Icon from './ui/Icon.svelte';
	import ExplicitMark from './ui/ExplicitMark.svelte';
	import { isExplicit } from '@plyr/next-core/content-labels';
	import PlayingWave from './ui/PlayingWave.svelte';
	import LikeButton from './listening/LikeButton.svelte';
	import Likers from './listening/Likers.svelte';
	import TrackActions from './listening/TrackActions.svelte';
	import { pressMenu } from './listening/press-menu';
	import { blocks } from './blocks.svelte';
	import RowPlaybackProblem from './listening/RowPlaybackProblem.svelte';
	import { compactCount, postedAt } from './listening/format';
	import { warmOnSight } from './media/gated-warm';
	import { restOffScreen } from './rest-off-screen';

	let { track, collection, label, testid, number, editing }: {
		track: Track; collection?: Track[]; label?: string; testid?: string;
		/** an album's position, shown in place of the cover its tracks all share */
		number?: number;
		/** its list is being edited: these controls take the place of the row's own, and pressing the row plays nothing */
		editing?: Snippet;
	} = $props();
	const context = $derived(tracksContext([track]));
	const playState = $derived(contextState(context));
	const currentTrack = $derived(playState !== 'idle');
	const playing = $derived(showsPause(playState));
	const does = $derived(contextPress(context));
	const adds = $derived(does === 'add' || does === 'added');
	const title = $derived(track.metadata.title || 'untitled');
	let actions: ReturnType<typeof TrackActions> | undefined = $state();
	function toggle() {
		pressContext(context, () => prefs.playThrough ? player.play(track, collection, label) : player.play(track));
	}
</script>

{#if editing || !blocks.has(track.artist.did)}
<div class="track" class:editing={!!editing} class:numbered={number !== undefined} class:current={currentTrack} data-testid={testid} data-track-id={track.id} use:warmOnSight={track} use:restOffScreen use:pressMenu={editing ? undefined : (x, y) => actions?.openAt(x, y)}>
	<button class="playback" type="button" inert={!!editing} data-testid="track-play-control" aria-label={pressLabel(does, title)} onclick={toggle}>
		<span class="cover">
			{#if number === undefined}<Artwork src={trackArtwork(track)} />{:else}<span class="number">{number}</span>{/if}
			<span class="play" class:playing class:adds class:added={does === 'added'}>{#if playing}<PlayingWave />{:else}<Icon name={adds ? does === 'added' ? 'done' : 'add' : 'play'} size={20} />{/if}</span>
		</span>
	</button>
	<div class="name" inert={!!editing}>
		<span class="title-line"><a class="truncate title" href={trackHref(track)}>{title}</a>{#if isExplicit(track)}<ExplicitMark />{/if}</span>
		<a class="truncate artist" href={resolve('/(app)/u/[actor]', { actor: track.artist.did })}>{artistName(track)}</a>
		<RowPlaybackProblem held={currentTrack} />
	</div>
	{#if editing}<div class="row-edit">{@render editing()}</div>{:else}<div class="row-actions">
	{#if adds}<span class="to-jam" class:added={does === 'added'}><Icon name={does === 'added' ? 'done' : 'add'} size={20} /></span>
	{:else if !player.jam}<button class="icon-button add" type="button" aria-label={`Add ${title} to queue`} disabled={!player.canEditPublicQueue} title={!player.canEditPublicQueue ? "play a public track to change queues" : undefined} onclick={() => player.enqueue(track)}><Icon name="add_to_queue" size={20} /></button>{/if}
	<TrackActions bind:this={actions} {track} />
	</div>{/if}
	<div class="metrics" inert={!!editing}><span aria-label={`${track.metrics.play_count} ${track.metrics.play_count === 1 ? 'play' : 'plays'}`}><Icon name="play" size={10} />{compactCount(track.metrics.play_count)}</span><span class="like"><LikeButton {track} named size={12} /><Likers {track} /></span><time datetime={track.metadata.created_at}>{postedAt(track.metadata.created_at)}</time></div>
	<span class="duration">{clock(track.metadata.duration_seconds)}</span>
</div>
{/if}

<style>
	/* two lines (title, artist) with the stats under them; the actions and length on the right */
	.track { position: relative; display: grid; grid-template-columns: 3.25rem minmax(0, 1fr) auto 3rem; grid-template-areas: "cover name actions duration" "cover metrics actions duration"; align-items: center; align-content: center; column-gap: 0.75rem; min-height: 4.65rem; padding-inline: 0.75rem; margin-inline: -0.75rem; border-radius: 0.6rem; }
	.playback { grid-area: cover; display: block; border: 0; border-radius: 0.42rem; padding: 0; background: transparent; }
	.playback::after { content: ''; position: absolute; inset: 0; z-index: 1; }
	.cover { position: relative; display: block; border-radius: inherit; overflow: hidden; }
	.play { position: absolute; inset: 0; display: grid; place-items: center; background: rgb(0 0 0 / 0.5); color: white; opacity: 0; }
	.play.playing, .track:not(.editing):hover .play, .playback:focus-visible .play { opacity: 1; }
	.numbered { grid-template-columns: 2.25rem minmax(0, 1fr) auto 3rem; min-height: 3.5rem; }
	.number { display: grid; place-items: center; height: 2.25rem; color: var(--faint); font-variant-numeric: tabular-nums; }
	.numbered .play { background: var(--hover); color: var(--text); }
	/* the number's slot shows one thing at a time: the number, or the play/playing control that replaces it */
	.numbered .cover:has(.play.playing) .number, .numbered:not(.editing):hover .number, .numbered .playback:focus-visible .number { visibility: hidden; }
	.numbered.current .number, .numbered.current .title { color: var(--accent); }
	.numbered .artist { display: none; }
	.name { grid-area: name; align-self: end; display: grid; justify-items: start; min-width: 0; }
	.name a { position: relative; z-index: 2; max-width: 100%; }
	.title-line { display: flex; align-items: center; max-width: 100%; min-width: 0; }
	.title { font-weight: 650; }
	.artist, .duration { color: var(--muted); font-size: var(--t-14); }
	.metrics { grid-area: metrics; align-self: start; position: relative; z-index: 2; display: flex; align-items: center; gap: 0.8rem; color: var(--faint); font-size: var(--t-12); min-height: 1.4rem; }
	.metrics time { white-space: nowrap; }
	.metrics > span { display: flex; align-items: center; gap: 0.3rem; }
	/* the stats heart is the like itself; the count beside it opens liked by */
	.metrics .like { gap: 0.3rem; }
	.metrics .like :global(.icon-button) { position: relative; min-width: 0; min-height: 1.4rem; padding: 0; border-radius: 0.3rem; color: inherit; background: none; }
	/* for a finger: 44px, reaching up, down and left over the play count, never over the like count beside it */
	@media (pointer: coarse) { .metrics .like :global(.icon-button)::after { content: ''; position: absolute; inset: -0.75rem 0 -0.75rem -2rem; } }
	.metrics .like :global(.icon-button.liked) { color: var(--accent); }
	.metrics .like :global(.icon-button:hover) { color: var(--text); background: none; }
	.row-actions { grid-area: actions; position: relative; z-index: 2; display: flex; justify-content: flex-end; align-items: center; }
	.row-edit { grid-area: actions; display: flex; align-items: center; }
	.track:hover, .track:focus-within { background: var(--hover); }
	.duration { grid-area: duration; text-align: end; font-variant-numeric: tabular-nums; }
	/* in a jam the whole row adds: this says so, and the press goes through to the row */
	.to-jam { display: grid; place-items: center; width: 2.75rem; height: 2.75rem; pointer-events: none; }
	.to-jam.added { color: var(--accent); }
	.add { position: relative; z-index: 2; color: var(--muted); }
	@media (hover: hover) { .track:not(:hover, :focus-within) .row-actions > :global(:not(.to-jam)) { opacity: 0; } }
	/* where a list opts in (.one-line-rows) and has the room itself: one line, the stats in columns beside the length */
	:global(.one-line-rows) { container: rows / inline-size; }
	@container rows (min-width: 38rem) {
		:global(.one-line-rows) .track { min-height: 4rem; grid-template-columns: 3.25rem minmax(0, 1fr) auto auto 3rem; grid-template-areas: "cover name actions metrics duration"; }
		:global(.one-line-rows) .numbered { grid-template-columns: 2.25rem minmax(0, 1fr) auto auto 3rem; }
		:global(.one-line-rows) .name, :global(.one-line-rows) .metrics { align-self: center; }
		:global(.one-line-rows) .metrics { display: grid; grid-template-columns: 3.25rem 3.25rem 4.5rem; gap: 0.5rem; font-size: var(--t-12-8); }
	}
	@media (max-width: 520px) { .track { grid-template-columns: 3.25rem minmax(0, 1fr) auto; grid-template-areas: "cover name actions" "cover metrics actions"; padding-inline: 0.5rem; margin-inline: -0.5rem; } .numbered { grid-template-columns: 2.25rem minmax(0, 1fr) auto 2.75rem; grid-template-areas: "cover name actions duration" "cover metrics actions duration"; } .numbered .name { grid-row: 1 / -1; align-self: center; } .numbered .metrics, .numbered .row-actions > :global(:nth-child(1)) { display: none; } .numbered:not(.editing) .duration { display: block; } .numbered.editing { grid-template-columns: 2.25rem minmax(0, 1fr) auto; grid-template-areas: "cover name actions"; } .duration, .metrics time { display: none; } }
	/* a small phone at the largest text: the title keeps its room, and adding to the queue is in the ⋯ menu */
	@container rows (max-width: 17rem) { .row-actions > .add { display: none; } }
</style>
