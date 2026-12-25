<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import TrackCollections from '$lib/collections/TrackCollections.svelte';
	import type { Track } from '@plyr/next-core/api';
	import { listenBlock } from '@plyr/next-core/listen-blocked';
	import type { Snippet } from 'svelte';
	import { accessLabel } from '@plyr/next-core/access/label';
	import { authConfig } from '$lib/auth-config';
	import { isPrivateTrack } from '@plyr/next-core/track-access';
	import { showsPause, tracksContext } from '@plyr/next-core/play-context';
	import { trackArtwork } from '@plyr/next-core/artwork';
	import { sellers } from '$lib/track-extras';
	import { trackAlbum } from './track-album.svelte';
	import { comments as trackComments } from '$lib/listening/comments';
	import { parseChapters, clock } from '@plyr/next-core/chapters';
	import { player } from '$lib/player.svelte';
	import { contextState, pressContext } from '$lib/play-control.svelte';
	import { artistName, trackHref } from '$lib/tracks';
	import Artwork from '$lib/ui/Artwork.svelte';
	import Icon from '$lib/ui/Icon.svelte';
	import Loading from '$lib/ui/Loading.svelte';
	import TrackRow from '$lib/TrackRow.svelte';
	import TrackMentions from './TrackMentions.svelte';
	import { api } from '$lib/api';
	import { likes } from '$lib/listening/likes';
	import { compactCount, postedAt } from '$lib/listening/format';
	import WaysIn from '$lib/access/WaysIn.svelte';
	import ReportSheet from '$lib/moderation/ReportSheet.svelte';
	import { auth } from '$lib/auth';
	import { onMount, tick, untrack } from 'svelte';
	import { isOpen } from '@plyr/next-core/access/policy';
	import { offerFor, offerLabel, supportLink } from '@plyr/next-core/selling';
	import type { Artist } from '@plyr/next-core/api';
	import PlaybackProblem from '$lib/listening/PlaybackProblem.svelte';
	import ExplicitMark from '$lib/ui/ExplicitMark.svelte';
	import { isExplicit } from '@plyr/next-core/content-labels';
	import LinkedText from '$lib/ui/LinkedText.svelte';
	import { readyTrack } from '$lib/media/gated-warm';
	import { ownership } from '$lib/ownership.svelte';
	import type { OwnershipEvidence } from '@plyr/next-core/ownership';
	import OwnedLine from '$lib/access/OwnedLine.svelte';
	import { shareLink } from '$lib/share';
	let { track, ownerActions, playTrack = player.play.bind(player) }: { track: Track; ownerActions?: Snippet; playTrack?: (track: Track) => void } = $props();
	const context = $derived(tracksContext([track]));
	const playState = $derived(contextState(context));
	const active = $derived(playState !== 'idle');
	const pause = $derived(showsPause(playState));
	const canDiscuss = $derived(!isPrivateTrack(track));
	let sharedTrack = $state<string>();
	let account = $state.raw(auth.getAuth());
	onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
	// an open gated track page readies its press (credential, record, first bytes) for whoever may play it
	$effect(() => { if (account.agent) void readyTrack(track); });
	const reportable = $derived(!!account.agent && account.did !== track.artist.did);
	let reporting = $state(false);
	let reporter = $state<ReportSheet>();
	let reportButton = $state<HTMLButtonElement>();
	let commentsEnabled = $state(false);
	let commentCount = $state(0);
	// Only artists who turned comments on get a comments button. A failed read keeps it, so the panel can retry.
	$effect(() => {
		if (!canDiscuss) return;
		const id = track.id;
		commentsEnabled = false;
		// a read in flight answers neither way: the panel stays as it is, or a failed read would open and close it forever
		const update = () => { const { enabled, error, loading, comments } = trackComments.snapshot(id); if (!loading) commentsEnabled = enabled || error; commentCount = comments.length; };
		const unsubscribe = trackComments.subscribe(id, update);
		update();
		if (!trackComments.hasLoaded(id)) trackComments.loadComments(id);
		return unsubscribe;
	});
	// the rest of the page: who liked it, more from the artist, and what sounds like it
	let related = $state.raw<{ id: string; more: Track[]; similar: Track[] }>();
	// who liked it comes from the shared like state, so liking here shows up at once
	let likedBy = $state.raw(untrack(() => likes.likers(track)));
	let likeCount = $state(untrack(() => likes.snapshot(track).count));
	$effect(() => {
		if (!canDiscuss) return;
		const current = track;
		const read = () => { likedBy = likes.likers(current); likeCount = likes.snapshot(current).count; };
		read();
		void likes.loadLikers(current);
		return likes.subscribe(read);
	});
	$effect(() => {
		if (!canDiscuss) return;
		const { id, artist, record } = track;
		const request = new AbortController();
		let live = true;
		const settle = <T,>(work: Promise<T>, fallback: T) => work.catch(() => fallback);
		void Promise.all([
			settle(api.tracks({ artist_did: artist.did, limit: 7 }, request.signal).then(page => page.data.filter(other => other.id !== id).slice(0, 5)), []),
			settle(api.suggestions([record.uri], { limit: 10, signal: request.signal }).then(page => page.data), [])
		]).then(([more, similar]) => {
			// "sounds like this" skips what "more from" already shows
			const shownAbove = new Set(more.map(other => other.id));
			if (live) related = { id, more, similar: similar.filter(other => other.id !== id && !shownAbove.has(other.id)).slice(0, 5) };
		});
		return () => { live = false; request.abort(); };
	});
	const shown = $derived(related?.id === track.id ? related : undefined);
	let openedAt: string | undefined;
	const album = trackAlbum(() => canDiscuss ? track : undefined);
	let seller = $state.raw<{ did: string; artist: Artist }>();
	$effect(() => {
		const did = track.artist.did;
		let live = true;
		void sellers.load(did).then(artist => { if (live) seller = { did, artist }; }, () => {});
		return () => { live = false; };
	});
	const sellerArtist = $derived(seller?.did === track.artist.did ? seller.artist : sellers.peek(track.artist.did));
	const offer = $derived(offerFor(sellerArtist, [track.record.uri, album.current?.uri]));
	const support = $derived(supportLink(sellerArtist));
	let waysAdmitted = $state(false);
	let waysRules = $state.raw<OwnershipEvidence['rules']>();
	// a buyer (or the artist) is never offered what they already have
	const owned = ownership(() => track, () => waysRules);
	const closedToMe = $derived(!isPrivateTrack(track) && !isOpen(track) && !!track.access.space_uri && account.did !== track.artist.did);
	const chapterList = $derived(parseChapters(track.metadata.description ?? '', track.metadata.duration_seconds ?? undefined));

	function play() {
		const timestamp = page.url.searchParams.get('t');
		const address = page.url.href;
		if (canDiscuss && !pause && address !== openedAt && timestamp && /^\d{1,8}$/.test(timestamp) && player.canPlayFrom(track)) {
			openedAt = address;
			playFrom(Number(timestamp));
		} else pressContext(context, () => playTrack(track));
	}

	function playFrom(seconds: number) {
		player.playFrom(track, seconds);
	}

	async function share(seconds?: number) {
		const url = new URL(trackHref(track), location.origin);
		if (seconds !== undefined) url.searchParams.set('t', String(Math.floor(seconds)));
		const id = track.id;
		if (await shareLink(track.metadata.title, url) === 'copied') sharedTrack = id;
	}
</script>

<svelte:head><title>{track.metadata.title} · plyr.fm</title></svelte:head>

<header class="mobile-header">
	<a href={resolve('/')} aria-label="plyr.fm home"><span aria-hidden="true">✻</span> plyr.fm</a>
	<a class="icon-button" href={resolve('/(app)/search')} aria-label="Search"><Icon name="search" /></a>
</header>

{#snippet transport()}
	<button class="primary-button play" type="button" data-play-state={playState} aria-label={pause ? 'Pause' : 'Play'} onclick={play}><Icon name={pause ? 'pause' : 'play'} size={30} /></button>
	{#if canDiscuss}<button class="icon-button" type="button" aria-label="Add to queue" disabled={!player.canEditPublicQueue} title={!player.canEditPublicQueue ? "play a public track to change queues" : undefined} onclick={() => player.enqueue(track)}><Icon name="add_to_queue" /></button>{/if}
{/snippet}

{#snippet purchase()}
	{#if owned.current}<OwnedLine owned={owned.current} />
	{:else if offer && (!closedToMe || waysAdmitted)}<a class="buy" href={offer.url} target="_blank" rel="noopener noreferrer" aria-label={`Buy ${track.metadata.title}, ${offerLabel(offer)} (opens in a new tab)`}><Icon name="external" size={16} /> <span>buy · {offerLabel(offer)}</span></a>{/if}
{/snippet}

{#key track.id}
	<article class="page-content detail" class:alone={!canDiscuss}>
		<section class="stage">
			<div class="cover"><Artwork src={trackArtwork(track)} eager /></div>
			<h1 class:long={track.metadata.title.length > 60}>{track.metadata.title}{#if isExplicit(track)}<ExplicitMark large />{/if}</h1>
			<div class="credits">
				<a class="artist" href={resolve('/(app)/u/[actor]', { actor: track.artist.did })}>{artistName(track)}</a>
				{#if track.metadata.features?.length}<span>feat. {#each track.metadata.features as guest, index (guest.did)}{index ? ', ' : ''}<a href={resolve('/(app)/u/[actor]', { actor: guest.handle || guest.did })}>{guest.display_name || guest.handle}</a>{/each}</span>{/if}
				{#if account.did === track.artist.did && canDiscuss && !isOpen(track)}<span aria-hidden="true">·</span><span>{accessLabel(track, authConfig.AUDIO_SPACE_TYPE)}</span>{/if}
				{#if track.metadata.album}
					<span aria-hidden="true">·</span>
					{#if album.current}<a data-testid="track-album" href={resolve('/(app)/album/[id]', { id: album.current.id })}>{track.metadata.album}</a>
					{:else}<span>{track.metadata.album}</span>{/if}
				{/if}
			</div>
			{#if canDiscuss}<TrackCollections {track} {transport} {purchase} />{:else}<div class="actions">{@render transport()}</div>{/if}
			{#if active && player.error && listenBlock(player.error)}<p class="state" role="status"><PlaybackProblem message={player.error} {track} /></p>{:else if active && player.preparing}<p class="state" role="status">preparing…</p>{/if}
			{#if closedToMe && !owned.current}<WaysIn {track} {offer} {support} bind:admitted={waysAdmitted} bind:rules={waysRules} />{/if}
			{#if track.metadata.tags?.length}
				<nav class="tags" aria-label="Tags" data-testid="track-tags">
					{#each track.metadata.tags as tag (tag)}
						<a class="tag-pill" href={resolve(`/?${new URLSearchParams({ tag })}`)}>{tag}</a>
					{/each}
				</nav>
			{/if}
			<p class="stats">
				{#if canDiscuss}<span>{compactCount(track.metrics.play_count)} {track.metrics.play_count === 1 ? 'listen' : 'listens'}</span>{:else}<span>{accessLabel(track, authConfig.AUDIO_SPACE_TYPE)}</span>{/if}
				{#if track.metadata.duration_seconds}<span aria-hidden="true">·</span><span>{clock(track.metadata.duration_seconds)}</span>{/if}
				<span aria-hidden="true">·</span><time datetime={track.metadata.created_at}>{postedAt(track.metadata.created_at)}</time>
			</p>
			{#if canDiscuss}<TrackMentions id={track.id} />{/if}
			{#if canDiscuss}
				<div class="actions utilities">
					<button class="icon-button" type="button" aria-label="Share track" onclick={() => share()}><Icon name="share" size={20} /></button>
					{#if active && player.position >= 1}<button class="text-button" type="button" onclick={() => share(player.position)}>share at {clock(player.position)}</button>{/if}
					{#if reportable}<button bind:this={reportButton} class="icon-button" type="button" aria-label="Report this track" aria-haspopup="dialog" onclick={async () => { reporting = true; await tick(); reporter?.show(); }}><Icon name="report" size={19} /></button>{/if}
				</div>
				{#if reporting}<ReportSheet bind:this={reporter} subject={track.record.uri} name={track.metadata.title} owner={artistName(track)} returnTo={trackHref(track)} onclose={() => { reporting = false; reportButton?.focus(); }} />{/if}
			{:else if ownerActions}
				{@render ownerActions()}
			{/if}
			{#if sharedTrack === track.id}<p role="status">link copied</p>{/if}
		</section>

		{#if (canDiscuss && likedBy.people.length) || track.metadata.description || (canDiscuss && commentsEnabled)}
			<div class="column">
				{#if canDiscuss && likedBy.people.length}
					{@const first = likedBy.people[0]}
					{@const rest = Math.max(likeCount, likedBy.people.length) - 1}
					<p class="liked">
						<span class="faces" aria-hidden="true">{#each likedBy.people.slice(0, 5) as liker (liker.did)}<Artwork src={liker.profile?.avatar_url ?? undefined} fallbackIcon="user" />{/each}</span>
						<span>liked by <b>{first.profile?.display_name || first.profile?.handle || 'someone'}</b>{#if rest > 0}{` and ${rest} ${rest === 1 ? 'other' : 'others'}`}{/if}</span>
					</p>
				{/if}
				{#if track.metadata.description}
					<section class="block" aria-labelledby="track-notes" data-testid="track-notes">
						<h2 id="track-notes">notes</h2>
						{#if chapterList.prose}<p class="description"><LinkedText text={chapterList.prose} /></p>{/if}
						{#if chapterList.chapters.length}
							<ol class="chapters" aria-label="Tracklist">
								{#each chapterList.chapters as chapter (chapter.start)}
									<li>
										{#if canDiscuss}<button type="button" class="text-button" onclick={() => playFrom(chapter.start)} disabled={!player.canPlayFrom(track)}><span>{clock(chapter.start)}</span>{chapter.artist ? chapter.artist + ' — ' : ''}{chapter.title}</button>
										{:else}<span class="chapter"><span>{clock(chapter.start)}</span>{chapter.artist ? chapter.artist + ' — ' : ''}{chapter.title}</span>{/if}
									</li>
								{/each}
							</ol>
						{/if}
					</section>
				{/if}
				{#if canDiscuss && commentsEnabled}
					<section class="block comments" aria-labelledby="track-comments">
						<h2 id="track-comments">comments{#if commentCount}<span class="count" aria-hidden="true">{commentCount}</span>{/if}</h2>
						{#await import('$lib/catalog/TrackComments.svelte')}
							<Loading label="loading comments" />
						{:then component}
							{#key track.id}<component.default {track} playFrom={player.canPlayFrom(track) ? playFrom : undefined} />{/key}
						{:catch}
							<p role="alert" class="state">could not open comments.</p>
						{/await}
					</section>
				{/if}
			</div>
		{/if}

		{#if shown && (shown.more.length || shown.similar.length)}
			<div class="related" data-testid="track-related">
				{#if shown.more.length}
					<section class="block" aria-labelledby="track-more">
						<header><h2 id="track-more">more from {artistName(track)}</h2><a href={resolve('/(app)/u/[actor]', { actor: track.artist.did })}>all</a></header>
						<div>{#each shown.more as other (other.id)}<TrackRow track={other} collection={shown.more} label={`more from ${artistName(track)}`} />{/each}</div>
					</section>
				{/if}
				{#if shown.similar.length}
					<section class="block" aria-labelledby="track-similar">
						<header><h2 id="track-similar">sounds like this</h2></header>
						<div>{#each shown.similar as other (other.id)}<TrackRow track={other} collection={shown.similar} label="sounds like this" />{/each}</div>
					</section>
				{/if}
			</div>
		{/if}
	</article>
{/key}

<style>
	.mobile-header { display: none; }
	@media (max-width: 720px) { .mobile-header { padding: 0.35rem 0.85rem; display: flex; align-items: center; justify-content: space-between; font-weight: 700; border-bottom: 1px solid var(--line); background: var(--surface); } .mobile-header span { color: var(--accent); } }
	/* the iOS track page, centred over the cover's blurred art; notes and comments in a column, related tracks side by side */
	.detail { max-width: none; display: grid; grid-template-columns: minmax(0, 1fr); gap: 2.5rem; padding-top: clamp(1rem, 4vh, 3rem); }
	.stage { display: grid; grid-template-columns: minmax(0, 1fr); justify-items: center; text-align: center; gap: 0.6rem; }
	.cover { width: min(24rem, 42vh, 100%); border-radius: 0.65rem; overflow: hidden; box-shadow: 0 1.5rem 4rem rgb(0 0 0 / 0.3); margin-bottom: 0.6rem; }
	h1 { font-size: clamp(1.75rem, 3.4vw, 3.1rem); line-height: 1.1; overflow-wrap: anywhere; letter-spacing: -0.04em; }
	/* a title this long at full size pushes play off the screen */
	h1.long { font-size: clamp(1.2rem, 2vw, 1.7rem); letter-spacing: -0.02em; }
	.credits { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.35rem; font-size: var(--t-16-8); }
	.credits, .stats { color: var(--muted); }
	.credits a:hover { text-decoration: underline; }
	.actions, .tags { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 0.4rem; }
	.tags { margin: 0.2rem 0; }
	.tags a { display: grid; align-items: center; min-height: 2.75rem; padding-inline: 0.65rem; max-width: 100%; overflow-wrap: anywhere; border-radius: 0.6rem; color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, var(--surface)); font-size: var(--t-13-6); font-weight: 650; }
	@media (hover: hover) { .tags a:hover { background: color-mix(in srgb, var(--accent) 20%, var(--surface)); } }
	.play { width: min(4.5rem, 20vw); height: auto; aspect-ratio: 1; margin-inline: min(0.6rem, 2vw); box-shadow: 0 0 2.5rem color-mix(in srgb, var(--accent) 40%, transparent); }
	.buy { display: inline-flex; align-items: center; gap: 0.45rem; height: 2.75rem; padding: 0 1.1rem; border: 1.5px solid var(--accent); border-radius: 999px; color: var(--accent); font-weight: 700; max-width: 100%; }
	.buy span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.buy:hover { text-decoration: none; background: color-mix(in srgb, var(--accent) 10%, transparent); }
	.stats { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.4rem; margin: 0; font-size: var(--t-14); font-variant-numeric: tabular-nums; }
	.utilities { color: var(--muted); }
	.column { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2rem; width: min(40rem, 100%); margin: 0 auto; }
	.related { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(22rem, 100%), 1fr)); gap: 2.5rem; width: min(72rem, 100%); margin: 0 auto; align-items: start; }
	.block { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.65rem; min-width: 0; }
	.block header { display: flex; justify-content: space-between; align-items: baseline; gap: 0.65rem; }
	.block header a { color: var(--muted); font-size: var(--t-12-8); }
	h2 { font-size: var(--t-16-8); }
	h2 .count { margin-left: 0.35rem; color: var(--faint); font-weight: 400; }
	.liked { display: flex; align-items: center; justify-content: center; gap: 0.6rem; margin: 0; color: var(--muted); font-size: var(--t-14); }
	.liked > span:last-child { min-width: 0; overflow-wrap: anywhere; }
	.liked b { color: var(--text); font-weight: 650; }
	.faces { display: flex; }
	.faces > :global(*) { width: 1.75rem; border-radius: 50%; overflow: hidden; margin-left: -0.45rem; box-shadow: 0 0 0 2px var(--bg, var(--surface)); }
	.faces > :global(*:first-child) { margin-left: 0; }
	.description { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--muted); line-height: 1.6; }
	.chapters { list-style: none; margin: 0; padding: 0; }
	.chapters button, .chapter { display: flex; gap: 0.75rem; width: 100%; min-height: 2.5rem; align-items: center; padding-inline: 0.5rem; margin-inline: -0.5rem; text-align: start; border-radius: 0.5rem; }
	.chapters button span, .chapter span { color: var(--accent); font-variant-numeric: tabular-nums; min-width: 2.6rem; }
	/* only-you and people-you-choose tracks never grow shelves below, so the stage sits mid-screen where their loader was */
	@media (min-width: 721px) { .detail.alone { min-height: calc(100dvh - var(--chrome-bottom, 0px)); align-content: center; } }
	@media (max-width: 720px) {
		.detail { gap: 2rem; padding-top: 1rem; }
		.cover { width: min(16rem, 64vw); }
	}
</style>
