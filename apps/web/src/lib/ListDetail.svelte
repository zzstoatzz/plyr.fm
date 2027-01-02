<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { onMount, tick, untrack } from 'svelte';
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
	import CollectionRows from './collections/CollectionRows.svelte';
	import type { CollectionEdit } from './collections/collection-edit.svelte';
	import LeaveGuard from './ui/LeaveGuard.svelte';
	import { toast } from './toast.svelte';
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
	import PageTitle from '$lib/ui/PageTitle.svelte';

	// onlyYou: read from the owner's own space; no share, no buy link
	let { list: indexed, onlyYou = false, reload }: { list: ListDetail; onlyYou?: boolean; reload?: () => Promise<void> } = $props();
	let account = $state.raw(auth.getAuth());
	// editing happens on this page: the name, the cover and the rows below turn into the draft of themselves
	let edit = $state.raw<CollectionEdit>();
	let opening = $state(false);
	let guard: LeaveGuard | undefined = $state();
	let article: HTMLElement;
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
		if (account.rpc !== auth.getAuth().rpc) { stopEditing(); pending = undefined; }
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
	async function startEditing() {
		if (edit || opening || !owned) return;
		opening = true;
		const session = account;
		try {
			const { editCollection } = await import('./collections/collection-edit.svelte');
			if (account.rpc !== session.rpc) return;
			edit = editCollection({ account, list, hidden: onlyYou, saved });
			await tick();
			focusOn('.cancel');
		} catch { toast.error('could not open the editor. try again.'); }
		finally { opening = false; }
	}
	function stopEditing() {
		edit?.stop();
		edit = undefined;
	}
	async function doneEditing() {
		stopEditing();
		await tick();
		focusOn('.edit');
	}
	/** Whichever of these is on screen: the narrow page keeps save and cancel at the bottom, the wide one beside the cover. */
	const focusOn = (selector: string) => [...article.querySelectorAll<HTMLElement>(selector)].find(node => node.offsetParent)?.focus({ preventScroll: true });
	onMount(() => {
		if (page.state.editPlaylist) void startEditing();
		return stopEditing;
	});
	async function saved(now?: { revision: CollectionRevision; status: AwaitStatus; tracks: Track[] }) {
		if (now) pending = { ...now, baseline: indexed.record.cid, rpc: account.rpc };
		else await reload?.();
		doneAdding(indexed.record.uri);
		edits++;
		if (now?.status === 'indexed') void invalidateAll();
		await doneEditing();
	}
	const title = $derived(list.metadata.name || (list.object === 'album' ? 'untitled album' : 'untitled playlist'));
	// the play label goes to plyr.fm's queue service, so an only-you playlist's name never does
	const playLabel = $derived(onlyYou ? 'playlist' : title);
	const savedRows = $derived.by(() => {
		const seen = new Map<string, number>();
		return list.members.map(({ subject, track }) => {
			const at = seen.get(subject.uri) ?? 0;
			seen.set(subject.uri, at + 1);
			return { key: `${subject.uri}#${at}`, track };
		});
	});
	const rows = $derived(edit?.rows ?? savedRows);
	const tracks = $derived(rows.flatMap(row => row.track ? [row.track] : []));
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
	const share = () => shareLink(title, location.href);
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
		player.enqueueCollection(tracks, title);
	}
</script>

<PageTitle name={title} />

{#if edit}<LeaveGuard bind:this={guard} when={edit.changed && !edit.busy && !edit.gone} />{/if}

{#snippet finish(draft: CollectionEdit)}
	<button type="button" class="hero-pill cancel" disabled={!!draft.busy} onclick={() => guard?.ask(doneEditing)}>cancel</button>
	<button type="button" class="hero-pill primary" disabled={!draft.canSave} onclick={draft.save}>{draft.busy === 'saving' ? 'saving…' : 'save'}</button>
{/snippet}

<article class="page-content immersive" class:playlist={list.object === 'playlist'} class:album={list.object === 'album'} class:editing={!!edit} bind:this={article}>
	{#if covers[0] || list.media?.artwork}<ImmersiveWash glow src={list.media?.artwork?.url ?? covers[0]} />{/if}
	<div class="fit"><div class="layout">
	<header>
		<div class="cover" class:collage>
			{#if collage}
				{#each covers as cover (cover)}<Artwork src={cover} eager />{/each}
			{:else if edit && list.object === 'album'}
				{#await import('./collections/AlbumCoverPicker.svelte')}<CollectionArtwork {list} eager />
				{:then picker}<picker.default bind:file={edit.cover} bind:pending={edit.coverPending} disabled={edit.locked}>{#snippet current()}<CollectionArtwork {list} eager />{/snippet}</picker.default>{/await}
			{:else}
				<CollectionArtwork {list} eager />
			{/if}
		</div>
		<div class="copy">
			<p class="kind">{list.object}</p>
			{#if edit}
				{@const draft = edit}
				<!-- the title itself, typed into: the copy beside it makes it as tall as its words -->
				<h1 class="naming"><span aria-hidden="true">{draft.name || ' '}</span><textarea rows="1" maxlength="64" aria-label={`${list.object} name`} placeholder={`name this ${list.object}`} enterkeyhint="done" autocomplete="off"
					bind:value={draft.name} disabled={!!draft.busy} onkeydown={event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); event.currentTarget.blur(); } }}></textarea></h1>
			{:else}<h1>{title}</h1>{/if}
			<div class="meta">
				{#if onlyYou}<span class="hero-chip"><Icon name="lock" size={14} /> only you</span>{/if}
				{#if owner}<a class="owner" href={`/u/${list.owner.did}`}><Artwork src={owner.avatar_url ?? undefined} fallbackIcon="user" />{owner.display_name || owner.handle}</a>{/if}
				<span class="hero-chip"><b>{tracks.length.toLocaleString()}</b> {tracks.length === 1 ? 'track' : 'tracks'}</span>
				{#if seconds > 0}<span class="hero-chip"><b>{catalogRuntime(seconds)}</b></span>{/if}
				{#if list.metrics.total_plays > 0}<span class="hero-chip"><b>{compactCount(list.metrics.total_plays)}</b> {list.metrics.total_plays === 1 ? 'play' : 'plays'}</span>{/if}
				{#if Number.isFinite(year)}<span class="hero-chip"><b>{year}</b></span>{/if}
				{#if rows.length > tracks.length}<span class="hero-chip">{rows.length - tracks.length} unavailable</span>{/if}
			</div>
			{#if edit}
				{@const draft = edit}
				<div class="actions finish">{@render finish(draft)}</div>
				{#if draft.confirming}
					<p class="sure">delete this {list.object}? {list.object === 'album' ? 'its tracks stay published.' : 'the tracks in it stay where they are.'}</p>
					<div class="actions deleting">
						<button type="button" class="hero-pill danger" disabled={!draft.ready || !!draft.busy} onclick={draft.delete}>{draft.busy === 'deleting' ? 'deleting…' : 'delete it'}</button>
						<button type="button" class="hero-pill keep" disabled={!!draft.busy} onclick={async () => { draft.confirming = false; await tick(); focusOn('.delete'); }}>keep {list.object}</button>
					</div>
				{:else}<button type="button" class="text-button edit delete" disabled={draft.locked} onclick={async () => { draft.confirming = true; await tick(); focusOn('.keep'); }}>delete {list.object}</button>{/if}
			{:else}
			<div class="actions">
				<PlayButton class="hero-pill primary" text name={title} context={tracksContext(tracks)} disabled={!tracks.length} start={() => player.play(tracks[0], tracks, playLabel)} />
				{#if bought.current}<OwnedLine owned={bought.current} />
				{:else if offer && (!closed || admitted)}<a class="hero-pill buy" href={offer.url} target="_blank" rel="noopener noreferrer" aria-label={`Buy ${title}, ${offerLabel(offer)} (opens in a new tab)`}><Icon name="external" /> <span>buy · {offerLabel(offer)}</span></a>{/if}
				{#if !player.jam}<button type="button" class="hero-pill" aria-label={`Add ${title} to queue`} disabled={!tracks.length || !player.canEditPublicQueue} title={!player.canEditPublicQueue ? "play a public track to change queues" : undefined} onclick={addToQueue}><Icon name="add_to_queue" /> <span class="long">add to queue</span><span class="short">queue</span></button>{/if}
				{#if tracks.length > 1 && !player.jam}<button type="button" class="hero-round" aria-label={`Shuffle ${title}`} onclick={shuffle}><Icon name="shuffle" /></button>{/if}
				{#if !onlyYou}<button type="button" class="hero-round" aria-label={`Share ${title}`} onclick={share}><Icon name="share" /></button>{/if}
			</div>
			{#if closed && !bought.current}<WaysIn track={closed} {offer} {support} bind:admitted />{/if}
			{#if owned}<button type="button" class="text-button edit" disabled={saving || opening} onclick={startEditing}>edit {list.object}</button>{/if}
			{/if}
			{#if queueRequest === list.record.uri && player.snapshot.queueError}<p role="status" class="state">{player.snapshot.queueError}</p>{/if}
		</div>
	</header>
	<div class="body">
	{#if accepted && accepted.status !== 'indexed'}
		<p class="state" role="status">{accepted.status === 'rejected' ? 'saved to your account. the catalog could not apply it.' : 'saved to your account. the catalog is catching up.'}</p>
	{/if}
	{#if edit?.problem}<p class="state" role="alert" {@attach node => node.scrollIntoView({ block: 'nearest' })}>{edit.problem} <button type="button" class="text-button" onclick={edit.restart}>{edit.changed ? 'drop your changes and reload' : 'try again'}</button></p>{/if}
	<CollectionRows {rows} name={title} label={playLabel} numbered={list.object === 'album'} edit={edit} />
	{#if !rows.length && !maker}<p class="state">no tracks yet.</p>{/if}
	{#if maker}
		{#key maker}<PlaylistAdd did={indexed.owner.did} {tracks} name={title} {onlyYou} id={list.id} disabled={edit && (edit.locked || edit.full)} add={edit?.add ?? maker.add} />{/key}
	{:else if edit && account.did}
		{@const draft = edit}
		{@const did = account.did}
		{#await import('./collections/AlbumTrackPicker.svelte') then picker}<picker.default {did} selected={draft.uris} disabled={draft.locked || draft.full} add={draft.add} />{/await}
	{/if}
	{#if edit}<div class="bar">{@render finish(edit)}</div>{/if}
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
	.kind { color: var(--muted); font-size: var(--t-12); font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }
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
	.naming { display: grid; width: 100%; }
	.naming > * { grid-area: 1 / 1; min-width: 0; padding-bottom: 0.1em; white-space: pre-wrap; overflow-wrap: anywhere; }
	.naming span { visibility: hidden; }
	.naming textarea { width: 100%; height: 100%; margin: 0; padding: 0 0 0.1em; border: 0; border-radius: 0; outline: 0; resize: none; overflow: hidden; background: none; box-shadow: 0 1.5px 0 var(--line); color: inherit; font: inherit; letter-spacing: inherit; line-height: inherit; text-align: inherit; }
	.naming textarea:focus { box-shadow: 0 1.5px 0 var(--accent); }
	.naming textarea::placeholder { color: var(--faint); }
	.delete { color: var(--danger); }
	.danger { background: var(--danger); color: var(--bg); }
	.sure { margin-top: 1rem; color: var(--muted); font-size: var(--t-14); }
	.deleting { margin-top: 0.6rem; }
	/* narrow, the list is under the cover: save and cancel stay in reach at the bottom instead,
	   on the left, as they float over the rows and everything to press in a row is on its right */
	.bar { display: none; }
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
	@container page (max-width: 50.99rem) {
		.finish { display: none; }
		.bar { position: sticky; bottom: calc(1rem + var(--bar-offset, 0px)); z-index: 3; display: flex; gap: 0.5rem; width: fit-content; margin: 1rem 0 0; padding: 0.4rem; border: 1px solid var(--line); border-radius: 999px; background: light-dark(rgb(255 255 255 / 0.72), rgb(20 20 20 / 0.66)); backdrop-filter: blur(18px); box-shadow: 0 0.6rem 2rem rgb(0 0 0 / 0.14); }
		.bar :global(.cancel) { background: none; color: var(--muted); }
	}
	:global(.frame.hasPlayer) article { --bar-offset: var(--dock); }
	@media (max-width: 720px) {
		article { --bar-offset: var(--tabs); }
		:global(.frame.hasPlayer) article { --bar-offset: calc(var(--tabs) + var(--dock)); }
	}
</style>
