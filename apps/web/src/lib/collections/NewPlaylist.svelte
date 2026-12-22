<script lang="ts">
	import { goto, replaceState } from '$app/navigation';
	import { onMount, untrack } from 'svelte';
	import { trackArtwork } from '@plyr/next-core/artwork';
	import { catalogRuntime } from '@plyr/next-core/catalog/runtime';
	import { UNTITLED_PLAYLIST } from '@plyr/next-core/collections/playlist-maker';
	import { tracksContext } from '@plyr/next-core/play-context';
	import { auth } from '$lib/auth';
	import { createPds } from '$lib/pds';
	import { player } from '$lib/player.svelte';
	import { toast } from '$lib/toast.svelte';
	import TrackRow from '$lib/TrackRow.svelte';
	import Artwork from '$lib/ui/Artwork.svelte';
	import Icon from '$lib/ui/Icon.svelte';
	import ImmersiveWash from '$lib/ui/ImmersiveWash.svelte';
	import PlayButton from '$lib/ui/PlayButton.svelte';
	import CollectionJournal from './CollectionJournal.svelte';
	import { collectionJournal } from './CollectionJournal.svelte.ts';
	import PlaylistAdd from './PlaylistAdd.svelte';
	import { live, newPlaylist } from './playlist-making';

	// the playlist's own page from the start: name it, or just add a track, and it's made
	let { account, did }: { account: ReturnType<typeof auth.getAuth>; did: string } = $props();
	const maker = newPlaylist();
	const view = live(maker);
	const list = $derived(view.current);
	const tracks = $derived([...list.tracks]);
	const title = $derived(list.name.trim() || UNTITLED_PLAYLIST);
	// an only-you playlist's name never goes to the queue service
	const playLabel = $derived(list.onlyYou ? 'playlist' : title);
	const covers = $derived([...new Set(tracks.flatMap(track => trackArtwork(track) ?? []))].slice(0, 4));
	const seconds = $derived(tracks.reduce((total, track) => total + (track.metadata.duration_seconds ?? 0), 0));

	const pds = untrack(() => createPds(account));
	let alive = false;
	const journal = collectionJournal(pds, () => alive && auth.getAuth().rpc === account.rpc);
	const unconfirmed = $derived(list.made || list.saving ? [] : journal.view.operations.filter(operation => !operation.archived && !operation.cid));
	onMount(() => {
		alive = true;
		return () => { alive = false; maker.keepName(); };
	});
	// a playlist that couldn't be confirmed says so here, on the way in and after a failed first track
	$effect(() => { if (!list.saving && !list.made) void journal.refresh(); });
	// from here on it's a playlist like any other: a reload or a shared link opens it
	$effect(() => {
		if (list.made && !list.saving) untrack(() => replaceState('/playlist/' + encodeURIComponent(list.made!.id), {}));
	});

	async function share() {
		const url = new URL('/playlist/' + list.made!.id, location.href).href;
		try {
			if (navigator.share) await navigator.share({ title, url });
			else { await navigator.clipboard.writeText(url); toast.success('link copied'); }
		} catch {}
	}
	function shuffle() {
		const order = tracks.map(track => ({ track, at: Math.random() })).sort((a, b) => a.at - b.at).map(item => item.track);
		player.play(order[0], order, playLabel);
	}
</script>

<article class="page-content immersive" class:empty={!tracks.length}>
	{#if covers[0]}<ImmersiveWash src={covers[0]} />{/if}
	<header>
		<div class="cover" class:collage={covers.length === 4} class:blank={!covers.length}>
			{#if covers.length === 4}{#each covers as cover (cover)}<Artwork src={cover} eager />{/each}
			{:else if covers[0]}<Artwork src={covers[0]} eager />
			{:else}<Icon name="music" size={30} />{/if}
		</div>
		<div class="copy">
			<input class="title" value={list.name} placeholder="name your playlist" aria-label="playlist name" maxlength="64" autocomplete="off" enterkeyhint="done"
				oninput={event => maker.rename(event.currentTarget.value)} onchange={maker.keepName}
				onkeydown={event => { if (event.key === 'Enter' && !event.isComposing) event.currentTarget.blur(); }} />
			<div class="meta">
				{#if tracks.length}
					<span class="hero-chip who"><Icon name={list.onlyYou ? 'lock' : 'globe'} size={14} /> {list.onlyYou ? 'only you' : 'everyone'}</span>
					<span class="hero-chip"><b>{tracks.length}</b> {tracks.length === 1 ? 'track' : 'tracks'}</span>
					{#if seconds > 0}<span class="hero-chip long"><b>{catalogRuntime(seconds)}</b></span>{/if}
				{:else}
					<label class="hero-chip who choice"><Icon name={list.onlyYou ? 'lock' : 'globe'} size={14} />
						<select aria-label="who can see it" value={list.onlyYou ? 'you' : 'everyone'} onchange={event => maker.choose(event.currentTarget.value === 'you')}>
							<option value="everyone">everyone</option>
							<option value="you" disabled={!account.playlistSpaces}>only you</option>
						</select>
						<Icon name="down" size={13} /></label>
					{#if !account.playlistSpaces}<span class="again">sign in again to make one only you can see.</span>{/if}
				{/if}
			</div>
		</div>
		{#if tracks.length}
			<div class="actions">
				<PlayButton class="hero-pill primary" text name={title} context={tracksContext(tracks)} start={() => player.play(tracks[0], tracks, playLabel)} />
				{#if tracks.length > 1}<button type="button" class="hero-round" aria-label={`Shuffle ${title}`} onclick={shuffle}><Icon name="shuffle" /></button>{/if}
				{#if list.made && !list.onlyYou}<button type="button" class="hero-round" aria-label={`Share ${title}`} onclick={share}><Icon name="share" /></button>{/if}
				{#if list.made}<button type="button" class="hero-round" aria-label="edit playlist" disabled={list.saving} onclick={() => goto('/playlist/' + encodeURIComponent(list.made!.id), { state: { editPlaylist: true } })}><Icon name="edit" /></button>{/if}
			</div>
		{/if}
	</header>

	<div class="body">
		{#if tracks.length}
			<section class="members one-line-rows" aria-label={`${title} tracks`}>{#each tracks as track (track.id)}<TrackRow {track} collection={tracks} label={playLabel} />{/each}</section>
		{/if}
		{#if unconfirmed.length || journal.view.error}
			<CollectionJournal operations={unconfirmed} error={journal.view.error} loading={false} {pds} refresh={journal.refresh} />
		{:else}
			<PlaylistAdd {did} {tracks} name={list.name} onlyYou={list.onlyYou} id={list.made?.id} add={maker.add} />
		{/if}
	</div>
</article>

<style>
	article { position: relative; isolation: isolate; max-width: none; }
	header { display: flex; flex-wrap: wrap; align-items: center; gap: 1rem; padding-block: 0.75rem 1rem; }
	.cover { flex: none; width: 8rem; aspect-ratio: 1; border-radius: 0.75rem; overflow: hidden; box-shadow: 0 1rem 2.2rem rgb(0 0 0 / 0.28); }
	.blank { display: grid; place-items: center; width: 5.5rem; border: 1.5px dashed var(--line); box-shadow: none; color: var(--faint); }
	.collage { display: grid; grid-template-columns: 1fr 1fr; }
	.collage :global(.artwork) { border-radius: 0; }
	.copy { flex: 1; display: grid; grid-template-columns: minmax(0, 1fr); justify-items: start; gap: 0.7rem; min-width: 0; }
	.title { width: 100%; padding: 0.1rem 0; border: 0; border-bottom: 1.5px solid transparent; outline: 0; background: none; color: var(--text); font: inherit; font-size: 1.65rem; font-weight: 750; letter-spacing: -0.02em; text-overflow: ellipsis; }
	.title::placeholder { color: var(--faint); }
	.title:focus, .empty .title { border-color: var(--accent); }
	.meta { display: flex; flex-wrap: wrap; gap: 0.45rem; }
	.who { display: inline-flex; align-items: center; gap: 0.35rem; }
	.again { align-self: center; color: var(--faint); font-size: var(--t-12-8); }
	.choice { position: relative; min-height: 2.75rem; }
	.choice:focus-within { outline: 2px solid var(--accent); }
	select { appearance: none; margin: 0 -1.5rem 0 -1.5rem; padding: 0.3rem 1.7rem; border: 0; outline: 0; background: none; color: inherit; font: inherit; font-size: var(--t-16); cursor: pointer; }
	.choice :global(svg) { pointer-events: none; }
	option { background: var(--surface); color: var(--text); }
	.actions { display: flex; gap: 0.6rem; width: 100%; }
	.actions :global(.primary) { flex: 1; min-width: 6.5rem; }
	.members { display: grid; gap: 0.15rem; }
	@media (max-width: 720px) { .long { display: none; } article:not(.empty) .title { font-size: 1.4rem; } }
	@media (min-width: 1100px) {
		article { display: grid; grid-template-columns: clamp(19rem, 24%, 24rem) minmax(0, 1fr); column-gap: 3rem; align-items: start; }
		header { flex-direction: column; align-items: start; gap: 1.5rem; padding-block: 1rem 0; }
		@media (min-height: 760px) { header { position: sticky; top: clamp(1rem, 3vw, 2.25rem); } }
		.cover { width: 100%; max-width: 16rem; }
		.copy { flex: none; width: 100%; }
		.title { font-size: 2.2rem; }
		.body { padding-top: 1rem; }
	}
</style>
