<script lang="ts">
  import CollectionArtwork from '$lib/collections/CollectionArtwork.svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { onMount, tick, untrack } from 'svelte';
	import { subscribeCatalogChanges } from '@plyr/next-core/catalog/changes';
	import { tabForKey } from '@plyr/next-core/catalog/tabs';
	import { PROFILE_SECTIONS, profileSections, sectionPage, type ProfileSection } from '@plyr/next-core/catalog/profile-sections';
	import type { Artist, ArtistMetrics, ListSummary } from '@plyr/next-core/api';
	import { api } from '$lib/api';
	import { auth } from '$lib/auth';
	import { profileApp, profileLink } from '$lib/profile-link';
	import { player } from '$lib/player.svelte';
	import { artistContext } from '@plyr/next-core/play-context';
	import PlayButton from '$lib/ui/PlayButton.svelte';
	import TrackRow from '$lib/TrackRow.svelte';
	import Artwork from '$lib/ui/Artwork.svelte';
	import { trackArtwork } from '@plyr/next-core/artwork';
	import Icon from '$lib/ui/Icon.svelte';
	import ImmersiveWash from '$lib/ui/ImmersiveWash.svelte';
	import Loading from '$lib/ui/Loading.svelte';
	import LoadMore from '$lib/ui/LoadMore.svelte';
	import ReportSheet from '$lib/moderation/ReportSheet.svelte';
	import { artistCatalogFor } from './artist-catalog';
	import ListeningNow from './ListeningNow.svelte';
	import ArtistMenu from '$lib/moderation/ArtistMenu.svelte';
	import BlockedNotice from '$lib/moderation/BlockedNotice.svelte';
	import { blocks } from '$lib/blocks.svelte';
	import { catalogRuntime } from '@plyr/next-core/catalog/runtime';
	import { compactCount } from '$lib/listening/format';
	import { trackHref } from '$lib/tracks';
	import { linkName, readBackdrop, readLinks } from '@plyr/next-core/artist-page';
	import { onlyYou, spacePlaylists } from '$lib/collections/only-you';
	import LinkedText from '$lib/ui/LinkedText.svelte';
	import { shareLink } from '$lib/share';

	type Metrics = ArtistMetrics | null;
	let { artist, metrics }: { artist: Artist; metrics: Promise<Metrics> } = $props();
	type Tab = ProfileSection;
	const catalog = untrack(() => artistCatalogFor(artist.did));
	const readCatalog = () => ({
		tracks: catalog.tracks.snapshot(),
		albums: catalog.albums.snapshot(),
		playlists: catalog.playlists.snapshot(),
		likes: catalog.likes.snapshot()
	});
	const id = $props.id();
	const buttons: Partial<Record<Tab, HTMLButtonElement>> = {};
	let views = $state.raw(readCatalog());
	let account = $state.raw(auth.getAuth());
	let active = $state(false);
	let asVisitor = $state(false);
	// your only-you playlists, on your own page for you alone; never part of what visitors see or count
	let hidden = $state.raw(onlyYou.snapshot(auth.getAuth().did, auth.getAuth().playlistSpaces));
	let copied = $state(false);
	let retriedMetrics = $state.raw<Promise<Metrics>>();
	const name = $derived(artist.display_name?.trim() || artist.handle || artist.did);
	const owner = $derived(account.did === artist.did);
	const reportable = $derived(!!account.agent && !owner);
	let reporting = $state(false);
	let reporter = $state<ReportSheet>();
	let reportButton = $state<HTMLButtonElement>();
	const open = (entry: ListSummary) => entry.metrics.available_count > 0;
	const shown = $derived(profileSections({
		authReady: account.ready, owner, asVisitor, showLikes: artist.show_liked_on_profile === true,
		pages: { tracks: sectionPage(views.tracks), albums: sectionPage(views.albums, open), playlists: sectionPage(views.playlists, open), likes: sectionPage(views.likes) },
		requested: page.url.searchParams.get('tab')
	}));
	const tabs = $derived(shown.sections);
	const tab = $derived(shown.selected);
	const visibleMetrics = $derived(retriedMetrics ?? metrics);
	const supportLabel = (url: string) => url.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '');
	const links = $derived(readLinks(artist.links));
	const backdrop = $derived(readBackdrop(artist.backdrop));
	const support = $derived(artist.support_url && /^https?:\/\/[^\s]+$/i.test(artist.support_url) ? artist.support_url : null);
	const profilePath = $derived(resolve('/(app)/u/[actor]', { actor: artist.handle || artist.did }));

	onMount(() => {
		const stopAuth = auth.subscribe(() => { account = auth.getAuth(); hidden = onlyYou.snapshot(account.did, account.playlistSpaces); });
		const stopHidden = onlyYou.subscribe(() => { hidden = onlyYou.snapshot(auth.getAuth().did, auth.getAuth().playlistSpaces); });
		const stopCatalog = PROFILE_SECTIONS.map(item => {
			const section = catalog[item];
			section.connect();
			return section.subscribe(() => { views = readCatalog(); });
		});
		const stopChanges = subscribeCatalogChanges(artist.did, () => activateCatalog(shown.fetch));
		active = true;
		return () => {
			stopAuth();
			stopHidden();
			stopChanges();
			for (const stop of stopCatalog) stop();
			for (const item of PROFILE_SECTIONS) catalog[item].disconnect();
		};
	});

	$effect(() => {
		if (owner && account.playlistSpaces && account.did) void onlyYou.open(account.did);
	});

	// first pages decide which tabs a visitor gets, so every section this viewer may see loads
	function activateCatalog(fetch: readonly Tab[]) {
		for (const item of PROFILE_SECTIONS) catalog[item].activate(fetch.includes(item));
	}

	// keyed by name: a fresh array on every catalog change must not re-request a failed page
	const fetchKey = $derived(shown.fetch.join(' '));
	$effect(() => {
		if (!active) return;
		const fetch = fetchKey.split(' ') as Tab[];
		untrack(() => activateCatalog(fetch));
	});

	function select(next: Tab) {
		if (next === tab) return;
		const url = new URL(page.url);
		if (next === tabs[0]) url.searchParams.delete('tab');
		else url.searchParams.set('tab', next);
		buttons[next]?.focus({ preventScroll: true });
		void goto(url, { replaceState: true, noScroll: true, keepFocus: true });
	}

	function tabKey(event: KeyboardEvent, current: Tab) {
		const next = tabForKey(tabs, current, event.key);
		if (!next) return;
		event.preventDefault();
		select(next);
	}

	function retryMetrics() {
		retriedMetrics = api.artistMetrics(artist.did).catch(() => null);
	}

	function shuffle() {
		const order = [...views.tracks.data];
		for (let i = order.length - 1; i > 0; i--) {
			const j = Math.floor(Math.random() * (i + 1));
			[order[i], order[j]] = [order[j], order[i]];
		}
		if (order[0]) player.play(order[0], order, name);
	}

	async function share() { copied = await shareLink(name, profilePath) === 'copied'; }
</script>

{#snippet lists(entries: ListSummary[])}
	{#each entries as entry (entry.id)}
		<a class="collection" href={entry.object === 'album' ? resolve('/(app)/album/[id]', { id: entry.id }) : resolve('/(app)/playlist/[id]', { id: entry.id })}>
			<div class="art"><CollectionArtwork list={entry} /></div>
			<span><strong>{#if spacePlaylists.isOnlyYou(entry)}<span class="lock" role="img" aria-label="only you"><Icon name="lock" size={13} /></span>{/if}{entry.metadata.name || ('untitled ' + entry.object)}</strong><small>{entry.metrics.member_count} {entry.metrics.member_count === 1 ? 'track' : 'tracks'}</small></span>
			<Icon name="chevron" size={18} />
		</a>
	{/each}
{/snippet}

<article class="page-content artist immersive">
	{#if backdrop.kind === 'image'}<ImmersiveWash mode="image" src={backdrop.image} />
	{:else if backdrop.kind === 'color'}<ImmersiveWash mode="color" color={backdrop.color} />
	{:else if backdrop.kind === 'photo' && artist.avatar_url}<ImmersiveWash src={artist.avatar_url} />{/if}
	<div class="fit"><div class="layout">
	<div class="profile">
	<header>
		<div class="avatar"><Artwork src={artist.avatar_url ?? undefined} eager /></div>
		<div class="identity">
			<h1>{name}</h1>
			{#if artist.handle}<a class="handle" href={profileLink(artist.handle)} target="_blank" rel="noopener noreferrer" aria-label={`@${artist.handle} on ${profileApp()}`}>@{artist.handle}</a>{/if}
			<ListeningNow did={artist.did} {name} />
			{#if artist.bio}<p class="bio"><LinkedText text={artist.bio} /></p>{/if}
			{#if links.length}
				<ul class="links" data-testid="artist-links" aria-label={`${name} elsewhere`}>
					{#each links as link (link.url)}
						<li><a class="hero-chip link" href={link.url} target="_blank" rel="noopener noreferrer"><Icon name="external" size={14} />{linkName(link)}</a></li>
					{/each}
				</ul>
			{/if}
			{#await visibleMetrics then result}
				{#if !result}
					<p class="subtle">couldn’t load totals. <button type="button" class="text-button" onclick={retryMetrics}>retry totals</button></p>
				{:else if result.totals.tracks > 0}
					<div class="chips">
						<span class="hero-chip"><b>{result.totals.plays.toLocaleString()}</b> {result.totals.plays === 1 ? 'play' : 'plays'}</span>
						<span class="hero-chip"><b>{result.totals.tracks.toLocaleString()}</b> {result.totals.tracks === 1 ? 'track' : 'tracks'}</span>
						{#if result.totals.duration_seconds > 0}<span class="hero-chip"><b>{catalogRuntime(result.totals.duration_seconds)}</b> of audio</span>{/if}
					</div>
				{/if}
			{/await}
			<div class="actions">
				{#if views.tracks.data[0]}
					<PlayButton class="hero-pill primary" text {name} context={artistContext(artist.did)} start={() => player.play(views.tracks.data[0], views.tracks.data, name)} />
					{#if views.tracks.data.length > 1}<button class="hero-pill" type="button" aria-label={`Shuffle ${name}`} onclick={shuffle}><Icon name="shuffle" /> Shuffle</button>{/if}
				{/if}
				{#if owner}<a class="hero-round" href={resolve('/(app)/edit-profile')} aria-label="edit profile"><Icon name="edit" /></a>{/if}
				<button class="hero-round" type="button" aria-label="Share artist" onclick={share}><Icon name="share" /></button>
				{#if reportable}<ArtistMenu did={artist.did} {name} report={async trigger => { reportButton = trigger; reporting = true; await tick(); reporter?.show(); }} />{/if}
			</div>
			{#if reporting}<ReportSheet bind:this={reporter} subject={artist.did} kind="artist" {name} owner={name} returnTo={profilePath} onclose={() => { reporting = false; reportButton?.focus(); }} />{/if}
			{#if copied}<p role="status" class="subtle">link copied</p>{/if}
		</div>
	</header>
	{#await visibleMetrics then result}
		{@const topTrack = blocks.has(artist.did) ? undefined : result?.top_track}
		{#if support || topTrack}
			<div class="cards" class:pair={support && topTrack}>
				{#if support}
					<a class="card" href={support} target="_blank" rel="noopener noreferrer" aria-label={`Support ${name} at ${supportLabel(support)}`}>
						<span class="lead heart"><Icon name="like" size={20} /></span>
						<span class="card-copy"><small>support {name}</small><strong class="truncate">{supportLabel(support)}</strong></span>
						<Icon name="chevron" size={16} />
					</a>
				{/if}
				{#if topTrack}
					{@const top = topTrack}
					{@const art = views.tracks.data.find(track => track.id === top.id)}
					<a class="card" href={trackHref({ id: top.id })} aria-label={`Most played: ${top.title}`}>
						<span class="lead"><Artwork src={art ? trackArtwork(art) : undefined} /></span>
						<span class="card-copy"><small>most played</small><strong class="truncate">{top.title}</strong></span>
						<span class="meta">{compactCount(top.play_count)} {top.play_count === 1 ? 'play' : 'plays'}</span>
						<Icon name="chevron" size={16} />
					</a>
				{/if}
			</div>
		{/if}
	{/await}
	</div>
	{#if blocks.has(artist.did)}<BlockedNotice did={artist.did} {name} />{:else}
	<div class="catalog">
	{#if owner && account.ready}
		<div class="viewing" role="group" aria-label="see your page as">
			<button type="button" aria-pressed={!asVisitor} onclick={() => { asVisitor = false; }}>you</button>
			<button type="button" aria-pressed={asVisitor} onclick={() => { asVisitor = true; }}>visitors</button>
		</div>
	{/if}
	{#if shown.invite}
		<a class="card invite" href={resolve('/(app)/edit-profile')}>
			<span class="card-copy">
				<strong>{shown.invite.kind === 'nothing' ? 'visitors see your profile, nothing else yet.' : 'only you see your likes here.'}</strong>
				<small class="plain">{shown.invite.hasLikes ? 'show your likes on your page' : 'choose what your page shows'}</small>
			</span>
			<Icon name="chevron" size={16} />
		</a>
	{/if}
	{#if !shown.ready}
		<Loading label="loading catalog" inline />
	{:else if tab}
	<div class="tabs" role="tablist" aria-label="Artist catalog">
		{#each tabs as item (item)}
			<button type="button" id={`${id}-tab-${item}`} role="tab" bind:this={buttons[item]} aria-controls={`${id}-panel-${item}`}
				aria-selected={tab === item} tabindex={tab === item ? 0 : -1} onclick={() => select(item)} onkeydown={event => tabKey(event, item)}>{item}</button>
		{/each}
	</div>
	{#each tabs as item (item)}
		<div class="panel one-line-rows" class:own={item === 'tracks'} id={`${id}-panel-${item}`} role="tabpanel" aria-labelledby={`${id}-tab-${item}`} hidden={item !== tab} tabindex="0">
			{#if item === tab}
				{@const view = views[item]}
				{@const ownerView = owner && !asVisitor}
				{@const listed = item === 'albums' || item === 'playlists' ? views[item].data.filter(entry => ownerView || open(entry)) : []}
				{@const collections = item === 'playlists' && ownerView ? [...hidden.data, ...listed] : listed}
				{@const tracks = item === 'tracks' || item === 'likes' ? views[item].data : []}
				{#if item === 'albums' && ownerView}<a class="text-button" href={resolve('/(app)/create-album')}>new album</a>{/if}
				{#each tracks as track (track.id)}
					<TrackRow {track} collection={tracks} label={item === 'likes' ? `liked by ${name}` : name} />
				{/each}
				{@render lists(collections)}
				{#if view.data.length}
					<LoadMore cursor={view.cursor} loading={view.loading} error={view.error} label={item} load={catalog[item].more} retry={catalog[item].retry} />
					{#if !tracks.length && !collections.length && !view.cursor && !view.loading && !view.error}<p class="state">no {item} yet.</p>{/if}
				{:else if view.error}
					<p class="state" role="alert">{view.error}</p>
					<button type="button" class="text-button" onclick={catalog[item].retry}>retry</button>
				{:else if view.loading}
					<Loading label={`loading ${item}`} inline />
				{:else if !collections.length}
					<p class="state">no {item} yet.</p>
				{/if}
			{/if}
		</div>
	{/each}
	{/if}
	</div>
	{/if}
	</div></div>
</article>

<style>
	/* the avatar washes the whole content area (ImmersiveWash), not just the header */
	.artist { --pad: clamp(1rem, 3vw, 2.25rem); position: relative; isolation: isolate; max-width: none; }
	.layout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.25rem; }
	.profile { display: grid; gap: 1.25rem; min-width: 0; }
	header { display: flex; align-items: center; gap: 2.25rem; padding-block: 1.25rem 0.75rem; }
	.avatar { width: clamp(11rem, 14vw, 15rem); flex: none; border-radius: 50%; overflow: hidden; box-shadow: 0 0.7rem 2rem rgb(0 0 0 / 0.3); }
	.identity { min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr); justify-items: start; gap: 0.35rem; overflow-wrap: anywhere; }
	h1 { font-size: clamp(1.75rem, 5vw, 4rem); line-height: 1.05; letter-spacing: -0.035em; }
	.handle { color: var(--muted); text-decoration: none; }
	.handle:hover { color: var(--text); text-decoration: underline; }
	.bio { color: var(--muted); white-space: pre-wrap; overflow-wrap: anywhere; max-width: 44rem; margin-top: 0.35rem; }
	.links { display: flex; flex-wrap: wrap; gap: 0.4rem; margin: 0.6rem 0 0; padding: 0; list-style: none; }
	/* links read as links, not as the stat chips below them: outlined, no fill */
	.links .link { display: inline-flex; align-items: center; gap: 0.35rem; border: 1px solid color-mix(in srgb, var(--text) 22%, transparent); background: none; color: var(--text); font-weight: 600; text-decoration: none; }
	.links .link:hover { background: var(--hover); }
	.links .link :global(svg) { color: var(--muted); }
	.chips { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.6rem; }
	.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.6rem; margin-top: 1rem; }
	.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(18rem, 100%), 1fr)); gap: 0.6rem; align-content: center; }
	.card { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; min-height: 3.75rem; padding: 0.6rem 0.75rem; border-radius: 0.75rem; background: color-mix(in srgb, var(--raised) 82%, transparent); color: var(--text); text-decoration: none; -webkit-backdrop-filter: blur(16px); backdrop-filter: blur(16px); }
	.card:hover { background: var(--hover); }
	.card > :global(svg) { color: var(--faint); flex: none; }
	.lead { width: 2.5rem; height: 2.5rem; flex: none; border-radius: 0.4rem; overflow: hidden; display: grid; place-items: center; }
	.lead.heart { border-radius: 50%; background: color-mix(in srgb, var(--accent) 15%, transparent); color: var(--accent); }
	.card-copy { flex: 1 1 8rem; min-width: 0; display: grid; overflow-wrap: anywhere; }
	.card-copy small { color: var(--faint); font-size: var(--t-11-2); font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }
	.card-copy strong { font-weight: 600; }
	.card .meta { color: var(--muted); font-size: var(--t-13-6); font-variant-numeric: tabular-nums; white-space: nowrap; }
	.catalog { display: grid; gap: 0.75rem; min-width: 0; }
	.viewing { justify-self: start; display: inline-flex; gap: 0.15rem; padding: 0.2rem; border: 1px solid var(--line); border-radius: 999px; }
	.viewing button { min-height: 2.25rem; padding-inline: 0.9rem; border: 0; border-radius: 999px; background: none; color: var(--muted); }
	.viewing [aria-pressed="true"] { background: var(--text); color: var(--bg); font-weight: 700; }
	.invite .plain { text-transform: none; letter-spacing: 0; font-size: var(--t-13-6); color: var(--muted); }
	.tabs { display: flex; flex-wrap: wrap; gap: clamp(0.3rem, 2.5vw, 1.25rem); border-bottom: 1px solid var(--line); }
	.tabs button { min-height: 2.75rem; border: 0; border-bottom: 2px solid transparent; padding-inline: 0.55rem; background: none; color: var(--muted); }
	.tabs [aria-selected="true"] { color: var(--text); font-weight: 700; border-bottom-color: var(--accent); }
	/* rows sit straight on the page like the home page's latest list, no boxes */
	.panel { display: grid; gap: 0.15rem; min-width: 0; }
	.panel[hidden] { display: none; }
	/* every row on the tracks tab is this artist's, so the name under each title says nothing */
	.panel.own :global(.name > .artist) { display: none; }
	.lock { display: inline-flex; vertical-align: -0.1em; margin-right: 0.3rem; color: var(--faint); }
	.collection { display: grid; grid-template-columns: min(3.25rem, 16vw) minmax(0, 1fr) auto; align-items: center; gap: 0.75rem; min-height: 4.65rem; padding-inline: 0.75rem; margin-inline: -0.75rem; border-radius: 0.6rem; color: var(--text); overflow-wrap: anywhere; }
	.collection:hover { background: var(--hover); text-decoration: none; }
	.collection > :global(svg) { color: var(--faint); }
	@container page (min-width: 51rem) {
		/* desktop: a profile column on the left; the catalog takes the rest */
		.layout { grid-template-columns: clamp(19rem, 24%, 24rem) minmax(0, 1fr); column-gap: 3rem; align-items: start; }
		/* the profile stays in view while the catalog scrolls, so its column never runs empty */
		@media (min-height: 760px) { .profile { position: sticky; top: var(--pad); } }
		header { flex-direction: column; align-items: start; gap: 1.5rem; padding-top: 1rem; }
		.avatar { width: 100%; max-width: 16rem; }
		.cards { grid-template-columns: minmax(0, 1fr); }
		.catalog { padding-top: 1rem; }
	}
	@container page (max-width: 44rem) {
		header { flex-direction: column; text-align: center; gap: 1rem; padding-top: 0.5rem; }
		.avatar { width: min(7.25rem, 36vw); }
		.identity { width: 100%; justify-items: center; }
		h1 { font-size: 1.85rem; }
		.chips, .links { justify-content: center; }
		.actions { width: 100%; justify-content: center; }
		.actions :global(.hero-pill) { flex: 1 1 auto; }
		.cards { grid-template-columns: minmax(0, 1fr); }
	}
	@media (max-width: 520px) {
		.panel :global(.track) { grid-template-columns: min(3.25rem, 16vw) minmax(0, 1fr) auto; }
	}
	.art { border-radius: 0.44rem; }
	small { display: block; }
</style>
