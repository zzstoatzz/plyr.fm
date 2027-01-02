<script lang="ts">
	import { isBroadcast, radioStationPath } from '@plyr/next-core/radio';
	import { player } from './player.svelte';
	import { artistName, clock, trackHref } from './tracks';
	import { trackArtwork } from '@plyr/next-core/artwork';
	import { shortDate } from '@plyr/next-core/dates';
	import { parseChapters, currentChapter } from '@plyr/next-core/chapters';
	import { oneTimeHint } from './hints.svelte';
	import Coachmark from './Coachmark.svelte';
	import { resolve } from '$app/paths';
	import Artwork from './ui/Artwork.svelte';
	import TrackCollections from './collections/TrackCollections.svelte';
	import Icon from './ui/Icon.svelte';
	import Marquee from './ui/Marquee.svelte';
	import Scrub from './Scrub.svelte';
	import Transport from './Transport.svelte';
	import LiveProgress from './radio/LiveProgress.svelte';
	import { playerSheet } from './player-sheet';
	import type { DockPull } from './dock-pull';
	import CommentComposer from './listening/CommentComposer.svelte';
	import CoverComments from './listening/CoverComments.svelte';
	import Tracklist from './listening/Tracklist.svelte';
	import CommentsView from './listening/CommentsView.svelte';
	import { comments } from './listening/comments';
	import AccessSummary from '$lib/access/AccessSummary.svelte';
	import TrackBuy from './selling/TrackBuy.svelte';
	import TrackActions from './listening/TrackActions.svelte';
	import { trackAlbum } from './catalog/track-album.svelte';
	import { compactCount } from './listening/format';
	import PlaybackProblem from './listening/PlaybackProblem.svelte';
	import TrackWaysIn from '$lib/access/TrackWaysIn.svelte';
	import { listenBlock } from '@plyr/next-core/listen-blocked';
	import { likes } from './listening/likes';
	import { freshTracks } from './listening/fresh-tracks';
	import { onMount } from 'svelte';
	import ExplicitMark from './ui/ExplicitMark.svelte';
	import LinkedText from './ui/LinkedText.svelte';
	import { isExplicit } from '@plyr/next-core/content-labels';
	import { shareLink } from '$lib/share';
	import JamButton from './jam/JamButton.svelte';

	let { close, pull }: { close?: () => void; pull?: DockPull } = $props();
	// the queue holds the track as it was when queued, so now playing shows it as the appview has it now
	let freshSeen = $state(0);
	onMount(() => freshTracks.subscribe(() => { freshSeen++; }));
	const current = $derived.by(() => { void freshSeen; return player.current && !player.liveStation ? freshTracks.fresh(player.current) : player.current; });
	let motion: ReturnType<typeof playerSheet>;
	let condensed = $state(false);
	const moreBelow = oneTimeHint('now-playing.more-below');
	// like iOS: the controls take back the hint's room once it's seen and the page is at the top, never mid-scroll
	let hintRoom = $state(false);
	let atTop = $state(true);
	$effect(() => {
		if (!moreBelow.seen) hintRoom = true;
		else if (atTop) hintRoom = false;
	});
	const album = trackAlbum(() => player.liveStation || player.privateMode ? undefined : current);
	const chapters = $derived(parseChapters(current?.metadata.description, current?.metadata.duration_seconds ?? undefined));
	const chapter = $derived(currentChapter(chapters.chapters, player.position));
	const tags = $derived(current?.metadata.tags ?? []); // lists carry none; the fresh read below does
	const playing = $derived(player.liveStation ? player.liveListening : player.playingAnywhere);
	const commentable = $derived(!!player.current && !player.privateMode && !player.liveStation);
	let commentState = $state.raw(comments.snapshot());
	let commentsOpen = $state(false);
	$effect(() => {
		const id = commentable ? player.current?.id : undefined;
		commentsOpen = false;
		if (!id) { commentState = comments.snapshot(); return; }
		const update = () => { commentState = comments.snapshot(id); };
		const stop = comments.subscribe(id, update);
		update();
		if (!comments.hasLoaded(id)) comments.loadComments(id);
		return stop;
	});
	const showComments = $derived(commentable && commentState.enabled);
	$effect(() => {
		if (!commentable || !player.current) return;
		freshTracks.load(player.current).catch(() => {});
		void likes.loadLikers(player.current);
	});

	export function dismiss() {
		if (motion) motion.dismiss();
		else close?.();
	}

	function attachMotion(node: HTMLElement) {
		if (!close) return;
		const controller = playerSheet(node, close, pull);
		motion = controller;
		const dialog = node.closest('dialog');
		const title = node.querySelector('[data-testid="now-playing-title"]');
		const header = node.querySelector('[data-player-header]');
		const details = node.querySelector('[data-testid="now-playing-details"]');
		function scroll() {
			if (!dialog?.open) return;
			atTop = dialog.scrollTop <= 0;
			if (!moreBelow.seen && details && details.getBoundingClientRect().top < dialog.getBoundingClientRect().bottom - 24) moreBelow.dismiss();
		}
		// The compact header follows where the title is, not scroll events: Safari can open or settle the sheet at a new scroll without one.
		let titleShown: IntersectionObserver | undefined;
		const watchTitle = () => {
			titleShown?.disconnect();
			if (!dialog || !title || !(header instanceof HTMLElement)) return;
			// The observer only says when to look. Its own rects disagree while the sheet slides in (rootBounds ignores the
			// transform the title moves with), which left the compact header stuck on at rest, so measure both live.
			titleShown = new IntersectionObserver(() => {
				// on its way up from the player bar, the title is above its place on a sheet nobody scrolled
				condensed = dialog.scrollTop > 0 && title.getBoundingClientRect().bottom <= dialog.getBoundingClientRect().top + header.offsetHeight;
			}, { root: dialog, rootMargin: `-${header.offsetHeight}px 0px 0px 0px` });
			titleShown.observe(title);
		};
		const headerSize = new ResizeObserver(watchTitle);
		if (header) headerSize.observe(header);
		dialog?.addEventListener('scroll', scroll, { passive: true });
		scroll();
		return () => {
			headerSize.disconnect();
			titleShown?.disconnect();
			dialog?.removeEventListener('scroll', scroll);
			controller?.destroy();
			motion = undefined;
		};
	}

	function shareTrack() {
		if (!player.current) return;
		// on the radio the station is what's shared: the song changes, the station keeps playing
		const station = player.liveStation;
		void (station ? shareLink(`${station.label} radio`, radioStationPath(station)) : shareLink(player.current.metadata.title, trackHref(player.current)));
	}
</script>

{#snippet trackActions()}
	{#if showComments}<button class="icon-button comment-toggle" type="button" data-testid="comments-toggle" aria-pressed={commentsOpen} aria-label={commentsOpen ? 'Show the cover' : `Show comments (${commentState.comments.length})`} onclick={() => { commentsOpen = !commentsOpen; }}><Icon name="comment" />{#if commentState.comments.length}<span>{commentState.comments.length}</span>{/if}</button>{/if}
	<button class="icon-button" type="button" aria-label="Share track" onclick={shareTrack}><Icon name="share" /></button>
	<a href={resolve('/(app)/queue')} class="icon-button" aria-label="Open queue"><Icon name="queue" /></a>
{/snippet}

{#if current}
	<div class="now" class:sheet={!!close} data-testid="now-playing-dismiss-region" {@attach attachMotion}>
		<header data-player-header data-testid="now-playing-header">
			{#if close}<button class="icon-button dismiss" type="button" aria-label="Close" onclick={dismiss}><span class="phone-close"><Icon name="down" /></span><span class="desktop-close"><Icon name="close" /></span></button>{/if}
			{#if close && condensed}
				<div class="condensed" data-testid="now-playing-condensed">
					<div class="mini"><Artwork src={trackArtwork(current)} /></div>
					<div class="mini-copy"><strong class="truncate">{current.metadata.title}</strong><span class="truncate">{artistName(current)}</span></div>
					<button type="button" class="icon-button" aria-label={player.showsPause ? 'Pause' : player.liveStation ? 'Listen live' : 'Play'} onclick={() => player.toggle()}><Icon name={player.showsPause ? 'pause' : 'play'} size={18} /></button>
				</div>
			{:else}<span>{player.liveStation ? `live · ${player.liveStation.label} radio` : 'now playing'}</span>{/if}
			<span class="end-controls">
				{#if player.liveStation}
				<!-- a private listen has no row of track actions, so its queue is here -->
				{:else if player.privateMode}<a href={resolve('/(app)/queue')} class="icon-button" aria-label="Open queue"><Icon name="queue" /></a>
				{:else if player.jam || player.canEditPublicQueue}<JamButton />{/if}
				<!-- like iOS, the menu has the corner, and a condensed header gives its room to the pause button -->
				{#if !player.liveStation && !player.privateMode && !(close && condensed)}{#key current.id}<span data-testid="now-playing-menu"><TrackActions track={current} /></span>{/key}{/if}
			</span>
		</header>
		<div class="hero" data-testid="now-playing-hero">
			<div class="artwork-frame">
				<div class="cover" data-testid="now-playing-artwork"><Artwork src={trackArtwork(current)} eager />
					{#if showComments && commentsOpen}
						<CommentsView track={current} items={commentState.comments} cover={trackArtwork(current)} position={player.position} seek={player.canSeek ? seconds => player.seek(seconds) : undefined}
							close={() => { commentsOpen = false; }} />
					{:else if showComments && playing}
						<CoverComments items={commentState.comments} position={player.position} open={() => { commentsOpen = true; }} />
					{/if}
				</div>
			</div>
			<div class="copy">
				<h1 data-testid="now-playing-title"><Marquee text={current.metadata.title} />{#if isExplicit(current)}<ExplicitMark large />{/if}</h1>
				{#if isBroadcast(current)}<p class="subtle"><Marquee text={artistName(current)} /></p>
				{:else}<a class="subtle" href={resolve('/(app)/u/[actor]', { actor: current.artist.profile.handle || current.artist.did })}><Marquee text={artistName(current)} /></a>{/if}
				{#if current.metadata.album}{#if album.current}<a class="subtle" data-testid="now-playing-album" href={resolve('/(app)/album/[id]', { id: album.current.id })}><Marquee text={current.metadata.album} /></a>{:else}<p class="subtle"><Marquee text={current.metadata.album} /></p>{/if}{/if}
				{#if !player.privateMode && !player.liveStation}<p class="meta" data-testid="now-playing-meta">{compactCount(current.metrics.play_count)} {current.metrics.play_count === 1 ? 'play' : 'plays'} · added {shortDate(current.metadata.created_at)}</p>{/if}
				<div class="position">{#if player.liveStation}<LiveProgress />{:else}<Scrub stacked chapters={chapters.chapters} {chapter} />{/if}</div>
				<div class="commands" class:live={!!player.liveStation}>
					{#if !player.liveStation}<button class="icon-button flank" type="button" aria-label="Shuffle queue" disabled={!player.canShuffle} onclick={() => player.shuffle()}><Icon name="shuffle" size={20} /></button>{/if}
					<Transport />
					{#if !player.liveStation}<button class="icon-button flank" type="button" aria-label={`Repeat ${player.repeat}`} aria-pressed={player.repeat !== 'off'} onclick={() => player.cycleRepeat()}><Icon name="repeat" size={20} /></button>{/if}
				</div>
				<div class="utilities">
				{#if !player.liveStation && !player.privateMode}
					{#key current.id}<TrackCollections track={current} transport={trackActions} compact />{/key}
				{/if}
				{#if !player.liveStation}
					<label class="volume">
						<Icon name={player.volume ? 'volume' : 'muted'} size={18} />
						<input type="range" aria-label="Volume" min="0" max="1" step="0.01" value={player.volume} style:--fill={`${player.volume * 100}%`} oninput={event => player.setVolume(event.currentTarget.valueAsNumber)} />
					</label>
				{/if}
				</div>
				{#if player.error && current && listenBlock(player.error) === 'no-access'}<div class="ways">{#key current.id}<TrackWaysIn track={current} message={player.error} />{/key}</div>
				{:else if player.error}<p class="state" role="status">{#if current}<PlaybackProblem message={player.error} track={current} />{:else}{player.error}{/if}</p>{:else if player.preparing}<p class="state" role="status">preparing…</p>{/if}
				{#if player.liveStation}
					<div class="radio-actions">
						<button class="hero-pill" type="button" onclick={shareTrack}><Icon name="share" size={18} />share station</button>
						<button class="hero-pill" type="button" onclick={() => { player.stopRadio(); close?.(); }}>leave radio</button>
					</div>
				{/if}
			</div>
			{#if close && !player.liveStation && !player.privateMode}
				<div class="hint-slot" class:seen={moreBelow.seen} class:given={!hintRoom} inert={moreBelow.seen}>
					<Coachmark dismiss={moreBelow.dismiss} testid={moreBelow.seen ? undefined : 'coachmark'}>scroll down for the artist and track details</Coachmark>
				</div>
			{/if}
		</div>
		<div class="details" data-testid="now-playing-details">
				{#if !player.liveStation && !player.privateMode && !commentsOpen}
					{#key current.id}<div class="composer"><CommentComposer track={current} /></div>{/key}
				{/if}

			{#if !player.privateMode && !player.liveStation}
				<div class="facts" data-testid="now-playing-facts"><div><small>plays</small><strong>{compactCount(current.metrics.play_count)}</strong></div><div><small>added</small><strong>{shortDate(current.metadata.created_at)}</strong></div><div><small>length</small><strong>{clock(current.metadata.duration_seconds ?? 0)}</strong></div></div>
			{/if}
			{#if !player.liveStation}
				<div class="options">
					<button class="icon-button" type="button" aria-label="Shuffle queue" disabled={!player.canShuffle} onclick={() => player.shuffle()}><Icon name="shuffle" size={20} /></button>
					<button class="icon-button" type="button" aria-label={`Repeat ${player.repeat}`} aria-pressed={player.repeat !== 'off'} onclick={() => player.cycleRepeat()}><Icon name="repeat" size={20} /></button>
				</div>
			{/if}
			{#if player.privateMode}<a class="track-link" href={trackHref(current)}>about this track <span aria-hidden="true">→</span></a>
			{:else if !player.liveStation || current.id.startsWith('trk_')}
				{#if !player.liveStation}<a class="artist-card" data-testid="now-playing-artist" href={resolve('/(app)/u/[actor]', { actor: current.artist.profile.handle || current.artist.did })}>
					<div class="avatar"><Artwork src={current.artist.profile.avatar_url ?? undefined} fallbackIcon="user" /></div>
					<span><strong>{artistName(current)}</strong><small>@{current.artist.profile.handle}</small></span><Icon name="chevron" size={19} />
				</a>
				{#if current.artist.profile.bio}<p class="artist-bio" data-testid="now-playing-artist-bio"><LinkedText text={current.artist.profile.bio} /></p>{/if}{/if}
				{#if !player.liveStation}
					{#if tags.length}
						<nav class="tags" aria-label="Tags" data-testid="now-playing-tags">
							{#each tags as tag (tag)}<a class="tag-pill" href={resolve(`/?${new URLSearchParams({ tag })}`)}>{tag}</a>{/each}
						</nav>
					{/if}
					{#key current.id}<TrackBuy track={current} />{/key}
				{/if}
			{/if}
			{#if chapters.prose}<p class="description"><LinkedText text={chapters.prose} /></p>{/if}
			{#if !player.liveStation}{#key current.id}<AccessSummary track={current} />{/key}{/if}
		</div>
		{#if !player.liveStation && chapters.chapters.length}
			{#key current.id}<Tracklist chapters={chapters.chapters} current={chapter} {playing} seek={seconds => player.seek(seconds)} />{/key}
		{/if}
	</div>
{:else}
	<div class="page-content"><h1>now playing</h1><p class="state">play a track to see it here.</p><a href={resolve('/(app)')}>browse tracks</a></div>
{/if}

<style>
	.ways { display: flex; justify-content: center; width: 100%; margin-top: 0.75rem; }
	.now { max-width: 33rem; margin: auto; padding: 0 1rem 2rem; background: var(--bg); }
	header { position: sticky; top: 0; z-index: 3; display: flex; align-items: center; justify-content: space-between; height: 3.5rem; color: var(--muted); font-size: var(--t-14); background: var(--bg); }
	.cover { position: relative; border-radius: 0.95rem; width: 100%; transform-origin: top left; }
	.comment-toggle { display: inline-flex; gap: 0.3rem; width: auto; padding-inline: 0.5rem; font-size: var(--t-13-6); font-variant-numeric: tabular-nums; }
	.comment-toggle[aria-pressed='true'] { color: var(--accent); }
	.copy { padding-top: 1.25rem; min-width: 0; }
	h1 { font-size: clamp(1.35rem, 4vw, 2rem); line-height: 1.18; margin-bottom: 0.35rem; display: flex; align-items: center; min-width: 0; transform-origin: top left; }
	h1 > :global(.marquee) { min-width: 0; }
	.copy > .subtle { display: block; width: fit-content; max-width: 100%; }
	.phone-close { display: none; }
	.desktop-close { display: flex; }
	.end-controls { display: flex; align-items: center; }
	.condensed { display: grid; grid-template-columns: 2rem minmax(0, 1fr) auto; align-items: center; flex: 1; gap: 0.5rem; min-width: 0; }
	.mini { border-radius: 0.35rem; overflow: hidden; }
	.mini-copy { display: grid; min-width: 0; }
	.mini-copy strong { color: var(--text); }
	.hint-slot, .volume, .meta, .flank { display: none; }
	.meta { color: var(--faint); font-size: var(--t-13-6); margin-top: 0.15rem; font-variant-numeric: tabular-nums; }
	.flank { color: var(--muted); }
	.flank[aria-pressed='true'] { color: var(--accent); }
	.position { position: relative; z-index: 2; margin-top: 1.65rem; }
	.commands, .options { display: flex; justify-content: space-between; gap: 0.4rem; align-items: center; margin-block: 0.85rem; }
	.commands :global(.transport) { width: 100%; justify-content: space-evenly; }
	.commands :global(.toggle) { width: 4.5rem; height: 4.5rem; box-shadow: 0 0.45rem 1.4rem color-mix(in srgb, var(--accent) 24%, transparent); }
	.commands.live { justify-content: center; }
	/* one even row: equal columns, so a like or comment count never shifts its neighbors */
	.utilities :global(.actions.compact) { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); justify-items: center; }
	.radio-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.6rem; }
	.options { justify-content: center; }
	.composer { margin-block: 0.75rem; }
	.composer:not(:has(*)) { display: none; }
	.facts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.5rem; padding-block: 1rem; border-block: 1px solid var(--line); font-size: var(--t-14); }
	.facts strong { font-weight: 650; }
	.facts small { font-size: var(--t-11-2); color: var(--faint); }
	.details { padding-block: 0.5rem 1rem; }
	.artist-card { display: grid; grid-template-columns: 3.5rem minmax(0, 1fr) auto; align-items: center; gap: 0.7rem; padding: 0.65rem; border: 1px solid var(--line); border-radius: 0.85rem; background: var(--surface); overflow-wrap: anywhere; }
	.avatar { border-radius: 50%; overflow: hidden; }
	small { display: block; color: var(--muted); }
	.track-link { display: flex; justify-content: space-between; padding-block: 0.65rem; border-bottom: 1px solid var(--line); }
	.tags { display: flex; flex-wrap: wrap; gap: 0.4rem; margin-block: 0.85rem 0.5rem; }
	.tags a { display: grid; align-items: center; min-height: 2.75rem; padding-inline: 0.75rem; max-width: 100%; overflow-wrap: anywhere; border-radius: 0.6rem; color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, var(--surface)); font-size: var(--t-13-6); font-weight: 650; }
	@media (hover: hover) { .tags a:hover { background: color-mix(in srgb, var(--accent) 20%, var(--surface)); } }
	.artist-bio { margin: 0.6rem 0 0; color: var(--muted); white-space: pre-wrap; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 4; line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; user-select: text; }
	.description { white-space: pre-wrap; overflow-wrap: anywhere; color: var(--muted); margin-top: 1rem; }
	@media (min-width: 800px) {
		/* the controls sit mid-window between two equal spaces; a tracklist lives in the lower one, so it never moves them */
		.sheet { --cover: max(10rem, min(41.25rem, calc(48vw - 3.5rem), calc(100dvh - 9rem))); max-width: 90rem; height: 100dvh; padding: 5.625rem 2.5rem 0; display: grid; grid-template-columns: var(--cover) minmax(0, 27.5rem); grid-template-rows: minmax(0, 1fr) auto auto 1fr 2.5rem; column-gap: 3.5rem; justify-content: center; }
		/* room under a column taller than the window */
		.sheet::after { content: ''; grid-area: 5 / 2; }
		.sheet header { position: fixed; inset: 0 1.25rem auto; height: 3.125rem; }
		.sheet .dismiss { order: 1; }
		.sheet .end-controls { margin-left: auto; }
		.sheet .hero { display: contents; }
		.sheet .artwork-frame { grid-area: 1 / 1 / 4; align-self: start; margin-top: max(0rem, calc((100dvh - 8.125rem - var(--cover)) / 2)); }
		.sheet .cover { box-shadow: 0 0.25rem 0.625rem rgb(0 0 0 / 0.12); }
		.sheet .copy { grid-area: 2 / 2; min-width: 0; padding-top: 0; }
		.sheet h1 { font-size: 1.5625rem; line-height: 1.2; letter-spacing: -0.4px; font-weight: 800; }
		.sheet .artist-card, .sheet .artist-bio { display: none; }
		.sheet .commands :global(.transport) { justify-content: center; gap: clamp(0.5rem, 3vw, 2.25rem); }
		.sheet .commands :global(.toggle) { width: 4.5rem; height: 4.5rem; }
		.sheet .details { grid-area: 3 / 2; padding-bottom: 0; }
		.sheet > :global(.chapters) { grid-area: 4 / 2; }
		/* one quiet stack: shuffle/repeat beside the transport, plays + date under the artist, length lives on the scrubber */
		.sheet .meta { display: block; }
		.sheet .flank { display: inline-flex; }
		.sheet .commands :global(.transport) { width: auto; }
		.sheet .commands { justify-content: center; gap: clamp(0.5rem, 2vw, 1.5rem); }
		.sheet .facts, .sheet .options { display: none; }
		.sheet .composer { margin-block: 0.25rem 0.75rem; }
		.sheet .utilities { display: flex; gap: 0.5rem; align-items: center; margin-left: -0.7rem; }
		.utilities :global(.actions) { flex: 1; justify-content: flex-start; }
		.sheet .utilities :global(.actions.compact) { display: flex; gap: 0.35rem; }
		.sheet .volume { display: flex; gap: 0.5rem; justify-content: center; align-items: center; color: var(--muted); margin-left: auto; }
		.volume input { width: 6.5rem; }
	}
	@media (max-width: 799px) {
		/* counts hang off their icons, so the icons themselves stay evenly spaced */
		.utilities :global(.like) { position: relative; }
		.utilities :global(.like .likers) { position: absolute; left: 100%; padding-inline: 0 0.75rem; }
		.utilities .comment-toggle { position: relative; width: 2.75rem; padding-inline: 0; }
		.utilities .comment-toggle span { position: absolute; left: 100%; }
	}
	@media (max-width: 720px) {
		.sheet { min-height: 100dvh; }
		.sheet header { touch-action: none; }
		/* the words in the middle, whatever sits either side */
		.sheet header:not(:has(.condensed)) { display: grid; grid-template-columns: 1fr auto 1fr; justify-items: start; }
		.sheet .end-controls { justify-self: end; }
		.sheet .hero { height: calc(100dvh - 3.5rem); min-height: min-content; display: grid; grid-template-rows: minmax(64px, calc(min(100vw, 33rem) - 2rem)) minmax(min-content, 1fr) auto; }
		.sheet .artwork-frame { container-type: size; display: grid; place-items: center; }
		.sheet .cover { width: 100cqmin; }
		/* the cover comes first; height to spare goes between the title, the scrubber, play and the buttons under it */
		.sheet .copy { --spare: minmax(0, 1fr); padding-top: 1rem; display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: repeat(4, auto) var(--spare) auto var(--spare) auto var(--spare) repeat(3, auto); }
		.sheet .position { grid-row: 6; margin-top: 1rem; }
		.sheet .commands { grid-row: 8; }
		.sheet .utilities { grid-row: 10; }
		.sheet .ways, .sheet .state { grid-row: 11; }
		.sheet .radio-actions { grid-row: 12; }
		.sheet .commands { margin-block: 0.65rem; }
		.hint-slot { position: relative; display: grid; min-height: 3.5rem; padding-block: 0.25rem; }
		.hint-slot.seen { visibility: hidden; transition: min-height 0.25s ease; }
		.hint-slot.given { min-height: max(0.75rem, env(safe-area-inset-bottom)); padding-block: 0; }
		.hint-slot.given > :global(*) { position: absolute; }
		.phone-close { display: flex; }
		.desktop-close { display: none; }
	}
	@media (max-width: 720px) and (min-height: 900px) {
		/* past this much, more air only pulls the controls apart */
		.sheet .hero { grid-template-rows: minmax(64px, 1fr) auto auto; }
		.sheet .copy { --spare: 2.5rem; }
	}
	@media (prefers-reduced-motion: reduce) { .hint-slot.seen { transition: none; } }
	@media (max-width: 720px) and (max-height: 820px) {
		.sheet .position { margin-top: 0.5rem; }
		.sheet .commands { margin-block: 0.4rem; }
		.sheet .copy { padding-top: 0.5rem; }
	}
</style>
