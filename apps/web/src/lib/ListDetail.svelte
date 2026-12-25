<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { onMount, untrack } from 'svelte';
	import type { AwaitStatus, ListDetail, Track } from '@plyr/next-core/api';
	import type { CollectionRevision } from '@plyr/next-core/collections/collection-order';
	import { applyCollectionRevision } from '@plyr/next-core/collections/projected-collection';
	import { trackArtwork } from '@plyr/next-core/artwork';
	import { auth } from './auth';
	import { player } from './player.svelte';
	import { tracksContext } from '@plyr/next-core/play-context';
	import PlayButton from './ui/PlayButton.svelte';
	import Artwork from './ui/Artwork.svelte';
	import CollectionArtwork from './collections/CollectionArtwork.svelte';
	import Icon from './ui/Icon.svelte';
	import Loading from './ui/Loading.svelte';
	import TrackRow from './TrackRow.svelte';
	import ImmersiveWash from './ui/ImmersiveWash.svelte';
	import { catalogRuntime } from '@plyr/next-core/catalog/runtime';
	import { compactCount } from './listening/format';
	import { api } from './api';
	import { offerFor, offerLabel, supportLink, type Offer } from '@plyr/next-core/selling';
	import { releaseOwned } from '$lib/ownership.svelte';
	import { page } from '$app/state';
	import { withAdded } from '@plyr/next-core/collections/playlist-making';
	import PlaylistAdd from './collections/PlaylistAdd.svelte';
	import { addingTo, doneAdding, live } from './collections/playlist-making';
	import { closedRelease } from '@plyr/next-core/access/policy';
	import { authConfig } from '$lib/auth-config';
	import WaysIn from '$lib/access/WaysIn.svelte';
	import OwnedLine from '$lib/access/OwnedLine.svelte';
	import { shareLink } from '$lib/share';

	// onlyYou: read from the owner's own space; no share, no buy link, its own editor
	let { list: indexed, onlyYou = false, reload }: { list: ListDetail; onlyYou?: boolean; reload?: () => Promise<void> } = $props();
	let account = $state.raw(auth.getAuth());
	let editing = $state(!!page.state.editPlaylist);
	let copied = $state(false);
	let queueRequest = $state<string>();
	let pending = $state.raw<{ revision: CollectionRevision; baseline: string; tracks: Track[]; status: AwaitStatus; rpc: typeof account.rpc }>();
	const owned = $derived(account.did === indexed.owner.did && !!account.rpc);
	const accepted = $derived(pending?.rpc === account.rpc && pending.revision.uri === indexed.record.uri ? pending : undefined);
	const known = $derived(accepted ? applyCollectionRevision(indexed, accepted.revision, accepted.tracks) : indexed);
	let edits = $state(0);
	// what the owner adds here (or on the atlas) shows at once, and stays until the catalog has it too
	const maker = $derived.by(() => { void edits; return owned && indexed.object === 'playlist' ? addingTo(indexed, onlyYou) : undefined; });
	const adding = $derived(maker && live(maker));
	const list = $derived(withAdded(known, adding?.current.tracks ?? []));
	const saving = $derived(!!adding?.current.saving);
	let reread: readonly Track[] | undefined;
	$effect(() => {
		// once per change: a catalog that is slow to catch up isn't asked over and over
		if (saving || list === known || reread === adding?.current.tracks) return;
		reread = adding?.current.tracks;
		untrack(() => { void (onlyYou ? reload?.() : invalidateAll()); });
	});
	let offer = $state.raw<Offer>();
	let support = $state<string>();
	// a receipt for this release (or being its artist) replaces the buy link with "you bought this"
	const bought = releaseOwned(() => onlyYou ? undefined : { uri: indexed.record.uri, artist: indexed.owner.did, track: tracks[0]?.id });
	onMount(() => {
		if (onlyYou) return;
		const controller = new AbortController();
		api.artist(indexed.owner.did, controller.signal).then(artist => { offer = offerFor(artist, [indexed.record.uri]); support = supportLink(artist); }).catch(() => {});
		return () => controller.abort();
	});
	onMount(() => auth.subscribe(() => {
		if (account.rpc !== auth.getAuth().rpc) { editing = false; pending = undefined; }
		account = auth.getAuth();
	}));
	$effect(() => {
		const edit = accepted, latest = indexed.record;
		if (!edit) return;
		if (latest.cid === edit.revision.cid) { pending = undefined; return; }
		if (latest.cid === edit.baseline || !owned) return;
		const session = untrack(() => account);
		let current = true;
		void import('./pds').then(async ({ createPds }) => {
			if (!current) return;
			const revision = await createPds(session).collectionOrder(indexed.object).read(latest.uri);
			if (current && pending === edit && revision.cid === latest.cid) pending = undefined;
		}).catch(() => {});
		return () => { current = false; };
	});
	function saved(revision: CollectionRevision, status: AwaitStatus, tracks: Track[]) {
		pending = { revision, baseline: indexed.record.cid, tracks, rpc: account.rpc, status };
		editing = false;
		doneAdding(indexed.record.uri);
		edits++;
		if (status === 'indexed') void invalidateAll();
	}
	const title = $derived(list.metadata.name || (list.object === 'album' ? 'untitled album' : 'untitled playlist'));
	// the play label goes to plyr.fm's queue service, so an only-you playlist's name never does
	const playLabel = $derived(onlyYou ? 'playlist' : title);
	const tracks = $derived(list.members.flatMap(member => member.track ? [member.track] : []));
	// an album closed to this listener says how to get in, as its tracks' own pages do; that covers the buy link too
	const closed = $derived(!onlyYou && list.object === 'album' && account.did !== list.owner.did ? closedRelease(tracks, authConfig.AUDIO_SPACE_TYPE) : undefined);
	let admitted = $state(false);
	const seconds = $derived(tracks.reduce((total, track) => total + (track.metadata.duration_seconds ?? 0), 0));
	const year = $derived(list.object === 'album' ? new Date(list.metadata.created_at).getFullYear() : NaN);
	const owner = $derived(list.owner.profile);
	const covers = $derived([...new Set(tracks.flatMap(track => {
		const artwork = trackArtwork(track);
		return artwork ? [artwork] : [];
	}))].slice(0, 4));
	const collage = $derived(list.object === 'playlist' && !list.metadata.cover_blob_cid && covers.length === 4);
	async function share() { copied = await shareLink(title, location.href) === 'copied'; }
	function shuffle() {
		const order = [...tracks];
		for (let i = order.length - 1; i > 0; i--) {
			const j = Math.floor(Math.random() * (i + 1));
			[order[i], order[j]] = [order[j], order[i]];
		}
		if (order[0]) player.play(order[0], order, playLabel);
	}
	function addToQueue() {
		queueRequest = list.record.uri;
		player.enqueueCollection(tracks);
	}
</script>

<svelte:head><title>{title} · plyr.fm</title></svelte:head>

<article class="page-content immersive" class:playlist={list.object === 'playlist'} class:album={list.object === 'album'}>
	{#if covers[0] || list.media?.artwork}<ImmersiveWash src={list.media?.artwork?.url ?? covers[0]} />{/if}
	<div class="fit"><div class="layout">
	<header>
		<div class="cover" class:collage>
			{#if collage}
				{#each covers as cover (cover)}<Artwork src={cover} eager />{/each}
			{:else}
				<CollectionArtwork {list} eager />
			{/if}
		</div>
		<div class="copy">
			<p class="kind">{list.object}</p>
			<h1>{title}</h1>
			<div class="meta">
				{#if onlyYou}<span class="hero-chip"><Icon name="lock" size={14} /> only you</span>{/if}
				{#if owner}<a class="owner" href={`/u/${list.owner.did}`}><Artwork src={owner.avatar_url ?? undefined} fallbackIcon="user" />{owner.display_name || owner.handle}</a>{/if}
				<span class="hero-chip"><b>{tracks.length.toLocaleString()}</b> {tracks.length === 1 ? 'track' : 'tracks'}</span>
				{#if seconds > 0}<span class="hero-chip"><b>{catalogRuntime(seconds)}</b></span>{/if}
				{#if list.metrics.total_plays > 0}<span class="hero-chip"><b>{compactCount(list.metrics.total_plays)}</b> {list.metrics.total_plays === 1 ? 'play' : 'plays'}</span>{/if}
				{#if Number.isFinite(year)}<span class="hero-chip"><b>{year}</b></span>{/if}
				{#if list.metrics.member_count > tracks.length}<span class="hero-chip">{list.metrics.member_count - tracks.length} unavailable</span>{/if}
			</div>
			<div class="actions">
				<PlayButton class="hero-pill primary" text name={title} context={tracksContext(tracks)} disabled={!tracks.length} start={() => player.play(tracks[0], tracks, playLabel)} />
				{#if bought.current}<OwnedLine owned={bought.current} />
				{:else if offer && (!closed || admitted)}<a class="hero-pill buy" href={offer.url} target="_blank" rel="noopener noreferrer" aria-label={`Buy ${title}, ${offerLabel(offer)} (opens in a new tab)`}><Icon name="external" /> <span>buy · {offerLabel(offer)}</span></a>{/if}
				<button type="button" class="hero-pill" aria-label={`Add ${title} to queue`} disabled={!tracks.length || !player.canEditPublicQueue} title={!player.canEditPublicQueue ? "play a public track to change queues" : undefined} onclick={addToQueue}><Icon name="add_to_queue" /> <span class="long">Add to queue</span><span class="short">Queue</span></button>
				{#if tracks.length > 1}<button type="button" class="hero-round" aria-label={`Shuffle ${title}`} onclick={shuffle}><Icon name="shuffle" /></button>{/if}
				{#if !onlyYou}<button type="button" class="hero-round" aria-label={`Share ${title}`} onclick={share}><Icon name="share" /></button>{/if}
			</div>
			{#if closed && !bought.current}<WaysIn track={closed} {offer} {support} bind:admitted />{/if}
			{#if owned && !editing}<button type="button" class="text-button edit" disabled={saving} onclick={() => { editing = true; }}>edit {list.object}</button>{/if}
			{#if copied}<p role="status" class="subtle">link copied</p>{/if}
			{#if queueRequest === list.record.uri && player.snapshot.queueError}<p role="status" class="state">{player.snapshot.queueError}</p>{/if}
		</div>
	</header>
	<div class="body">
	{#if accepted}
		<p class="state" role="status">{accepted.status === 'rejected' ? 'saved to your account. the catalog could not apply it.' : 'saved to your account. the catalog is catching up.'}</p>
	{/if}
	{#if editing && owned && onlyYou}
		{#key account.rpc}
			{#await import('./collections/OnlyYouEditor.svelte')}
				<Loading label="loading editor" inline />
			{:then editor}
				<editor.default {account} {list} saved={async () => { editing = false; doneAdding(indexed.record.uri); await reload?.(); edits++; }} close={() => { editing = false; }} />
			{:catch}
				<p role="alert" class="state">could not open the editor.</p>
				<button type="button" class="text-button" onclick={() => { editing = false; }}>close editor</button>
			{/await}
		{/key}
	{:else if editing && owned}
		{#key account.rpc}
			{#await import('./collections/CollectionEditor.svelte')}
				<Loading label="loading editor" inline />
			{:then editor}
				<editor.default {account} {list} {saved} close={() => { editing = false; }} />
			{:catch}
				<p role="alert" class="state">could not open the editor.</p>
				<button type="button" class="text-button" onclick={() => { editing = false; }}>close editor</button>
			{/await}
		{/key}
	{:else}
		<section class="members one-line-rows" aria-label={`${title} tracks`}>
			{#each list.members as member, index (member.position)}
				{#if member.track}<TrackRow track={member.track} collection={tracks} label={playLabel} number={list.object === 'album' ? index + 1 : undefined} />
				{:else}<p class="state unavailable">{#if list.object === 'album'}<span class="number">{index + 1}</span>{/if}<span>track unavailable</span></p>{/if}
			{:else}
				{#if !maker}<p class="state">no tracks yet.</p>{/if}
			{/each}
		</section>
		{#if maker}
			{#key maker}<PlaylistAdd did={indexed.owner.did} {tracks} name={title} {onlyYou} id={list.id} add={maker.add} />{/key}
		{/if}
	{/if}
	</div>
	</div></div>
</article>

<style>
	article { position: relative; isolation: isolate; max-width: none; }
	header { display: flex; align-items: flex-end; gap: 2rem; padding-block: 1.25rem 2rem; }
	.cover { width: min(14.5rem, 38vw); flex: none; border-radius: 0.75rem; overflow: hidden; box-shadow: 0 1.1rem 2.5rem rgb(0 0 0 / 0.3); }
	.collage { display: grid; grid-template-columns: 1fr 1fr; aspect-ratio: 1; }
	.collage :global(.artwork) { border-radius: 0; }
	.copy { min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr); justify-items: start; }
	.kind { color: var(--faint); font-size: var(--t-12); font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }
	h1 { overflow-wrap: anywhere; line-height: 1.08; font-size: clamp(1.6rem, 4.5vw, 3.25rem); letter-spacing: -0.03em; margin-top: 0.3rem; }
	.meta { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin-top: 0.85rem; color: var(--muted); font-size: var(--t-14); }
	.owner { display: inline-flex; align-items: center; gap: 0.45rem; min-height: 2rem; margin-right: 0.25rem; color: var(--text); font-weight: 600; font-size: var(--t-16); }
	.owner :global(.artwork) { width: 1.375rem; border-radius: 50%; }
	.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.6rem; max-width: 100%; margin-top: 1.25rem; }
	.short { display: none; }
	.buy { border: 1.5px solid var(--accent); background: transparent; color: var(--accent); min-width: 0; }
	.buy span { overflow: hidden; text-overflow: ellipsis; }
	.buy:hover { text-decoration: none; }
	.edit { margin-top: 0.5rem; margin-left: -0.5rem; color: var(--accent); }
	.body { min-width: 0; }
	.members { display: grid; }
	/* rows sit straight on the page, as on home and artist pages */
	.playlist .members { gap: 0.15rem; }
	.playlist .unavailable { min-height: 4.65rem; display: flex; align-items: center; margin: 0; }
	/* a straight hairline inside the row's padding, not a border that curls up at the rounded hover corners */
	.album .members :global(.track:not(:last-child))::after { content: ''; position: absolute; inset: auto 0.75rem 0; height: 1px; background: var(--line); pointer-events: none; }
	.album .unavailable { display: flex; align-items: center; gap: 0.75rem; min-height: 3.5rem; margin: 0 -0.5rem; padding-inline: 0.5rem; border-bottom: 1px solid var(--line); }
	.album .number { width: 2.25rem; text-align: center; color: var(--faint); font-variant-numeric: tabular-nums; }
	/* stacked, or in the narrow column: the controls fill the width, wrapping when they have to */
	@container page (max-width: 44rem) or (min-width: 51rem) {
		.actions { gap: 0.5rem; width: 100%; justify-content: center; }
		.actions :global(.hero-pill) { flex: 1 1 auto; padding-inline: 0.75rem; }
		.actions .buy, .actions :global(.owned) { flex-basis: 100%; order: 1; justify-content: center; }
		.long { display: none; }
		.short { display: inline; }
	}
	@container page (min-width: 51rem) {
		/* desktop: cover, title and controls in a left column that stays put; the tracks take the rest */
		.layout { display: grid; grid-template-columns: clamp(19rem, 24%, 24rem) minmax(0, 1fr); column-gap: 3rem; align-items: start; }
		header { flex-direction: column; align-items: start; gap: 1.5rem; padding-block: 1rem 0; }
		@media (min-height: 760px) { header { position: sticky; top: clamp(1rem, 3vw, 2.25rem); } }
		.cover { width: 100%; max-width: 16rem; }
		.body { padding-top: 1rem; }
	}
	@container page (max-width: 44rem) {
		header { flex-direction: column; align-items: center; text-align: center; gap: 1.1rem; padding-top: 0.5rem; }
		.cover { width: min(13rem, 56vw); }
		.copy { width: 100%; justify-items: center; }
		.kind { display: none; }
		h1 { font-size: 1.65rem; margin-top: 0; }
		.meta { justify-content: center; }
		.owner { flex-basis: 100%; justify-content: center; margin: 0 0 0.25rem; }
		.edit { margin-left: 0; }
	}
</style>
