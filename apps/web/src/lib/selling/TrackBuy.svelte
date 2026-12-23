<script lang="ts">
	import { resolve } from '$app/paths';
	import { sellers, trackBuyers } from '$lib/track-extras';
	import { trackAlbum } from '$lib/catalog/track-album.svelte';
	import Icon from '$lib/ui/Icon.svelte';
	import OwnedLine from '$lib/access/OwnedLine.svelte';
	import { ownership } from '$lib/ownership.svelte';
	import Artwork from '$lib/ui/Artwork.svelte';
	import { placePopover } from '$lib/listening/popover';
	import { offerFor, offerLabel } from '@plyr/next-core/selling';
	import { boughtCount, boughtLine, buyerName, storeCheckout, type TrackBuyers } from '@plyr/next-core/track-buyers';
	import type { Artist, Track } from '@plyr/next-core/api';

	let { track }: { track: Track } = $props();
	// Cached for the session, so reopening now playing shows the link at once instead of popping it in.
	let seller = $state.raw<{ did: string; artist: Artist }>();
	let bought = $state.raw<{ id: string; buyers: TrackBuyers }>();
	$effect(() => {
		const did = track.artist.did;
		const id = track.id;
		let live = true;
		void sellers.load(did).then(artist => { if (live) seller = { did, artist }; }, () => {});
		// quiet on failure: who bought it is a nicety, never an error
		void trackBuyers.load(id).then(buyers => { if (live) bought = { id, buyers }; }, () => {});
		return () => { live = false; };
	});
	// A track without its own link falls back to its album's, then to the store its receipt rule names.
	const album = trackAlbum(() => track);
	const sellerArtist = $derived(seller?.did === track.artist.did ? seller.artist : sellers.peek(track.artist.did));
	const offer = $derived(offerFor(sellerArtist, [track.record.uri, album.current?.uri]));
	const buyers = $derived(bought?.id === track.id ? bought.buyers : trackBuyers.peek(track.id));
	const checkout = $derived(offer ? { url: offer.url, label: offerLabel(offer) } : (() => {
		const store = storeCheckout(buyers?.goods ?? []);
		return store ? { url: store.url, label: `on ${store.store}` } : undefined;
	})());
	const people = $derived(buyers?.data ?? []);
	// a buyer (or the artist) sees that they own it, never a link to buy it again
	const owned = ownership(() => track);

	let panel = $state<HTMLDivElement>();
	let trigger = $state<HTMLButtonElement>();
	let open = $state(false);
	const id = $props.id();
	// the now playing pane scrolls under a fixed popover, so it follows its button
	$effect(() => {
		if (!open) return;
		const position = () => { if (panel && trigger) placePopover(panel, trigger); };
		document.addEventListener('scroll', position, true);
		window.addEventListener('resize', position);
		return () => { document.removeEventListener('scroll', position, true); window.removeEventListener('resize', position); };
	});
	function toggle() {
		if (!panel || !trigger) return;
		if (open) { panel.hidePopover(); return; }
		panel.showPopover();
		placePopover(panel, trigger);
	}
</script>

{#if owned.current?.kind === 'bought' || !owned.current && checkout || people.length}
	<div class="buyline">
		{#if owned.current}<OwnedLine owned={owned.current} />
		{:else if checkout}<a class="buy" href={checkout.url} target="_blank" rel="noopener noreferrer" aria-label={`Buy ${track.metadata.title}, ${checkout.label} (opens in a new tab)`}><Icon name="external" size={16} /> <span>buy · {checkout.label}</span></a>{/if}
		{#if people.length}
			<button bind:this={trigger} class="bought" type="button" data-testid="now-playing-bought" aria-expanded={open} aria-controls={id} aria-label={`${boughtLine(people.length)}: see who`} onclick={toggle}>
				<span class="faces" aria-hidden="true">{#each people.slice(0, 3) as person (person.did)}<span class="face"><Artwork src={person.profile?.avatar_url ?? undefined} fallbackIcon="user" /></span>{/each}</span>
				<span><strong>{boughtCount(people.length)}</strong> bought this</span>
			</button>
			<div bind:this={panel} {id} popover="auto" data-player-no-pull role="group" aria-label="People who bought this track" class="people" ontoggle={(event: ToggleEvent) => { open = event.newState === 'open'; }}>
				<header><strong>bought by</strong><button class="icon-button" type="button" aria-label="Close buyers" onclick={() => panel?.hidePopover()}><Icon name="close" size={16} /></button></header>
				{#each people as person (person.did)}
					<a href={resolve('/(app)/u/[actor]', { actor: person.profile?.handle || person.did })}><span class="avatar"><Artwork src={person.profile?.avatar_url ?? undefined} fallbackIcon="user" /></span><span class="who"><span>{buyerName(person)}</span>{#if person.profile?.handle}<small>@{person.profile.handle}</small>{/if}</span></a>
				{/each}
			</div>
		{/if}
	</div>
{/if}

<style>
	.buyline { display: flex; align-items: center; gap: 0.9rem; flex-wrap: wrap; max-width: 100%; }
	.buy { display: inline-flex; align-items: center; gap: 0.45rem; height: 2.75rem; padding: 0 1.1rem; border: 1.5px solid var(--accent); border-radius: 999px; color: var(--accent); font-weight: 700; max-width: 100%; }
	.buy span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.buy:hover { text-decoration: none; background: color-mix(in srgb, var(--accent) 10%, transparent); }
	.bought { display: inline-flex; align-items: center; gap: 0.5rem; min-height: 2.75rem; padding: 0 0.25rem; background: none; border: 0; color: var(--muted); font: inherit; font-size: var(--t-14); cursor: pointer; }
	.bought strong { color: var(--text); font-variant-numeric: tabular-nums; }
	.bought:hover span:last-child { text-decoration: underline; }
	.faces { display: inline-flex; }
	.face { width: 1.5rem; height: 1.5rem; border-radius: 50%; overflow: hidden; border: 2px solid var(--bg); flex: none; }
	.face + .face { margin-left: -0.5rem; }
	.people { position: fixed; inset: auto; margin: 0; width: min(17rem, calc(100vw - 1rem)); max-height: min(25rem, calc(100dvh - 1rem)); overflow-y: auto; background: var(--surface); color: var(--text); border: 1px solid var(--line); border-radius: 0.8rem; padding: 0.6rem; box-shadow: 0 0.4rem 1.4rem rgb(0 0 0 / 0.13); }
	header, .people a { display: flex; align-items: center; justify-content: space-between; }
	header { padding-left: 0.4rem; font-size: var(--t-14); }
	.people a { justify-content: start; gap: 0.6rem; min-height: 2.75rem; border-radius: 0.5rem; padding: 0.35rem; }
	.people a:hover { background: var(--raised); text-decoration: none; }
	.avatar { width: 2rem; border-radius: 50%; flex: none; overflow: hidden; }
	.who { display: grid; min-width: 0; }
	.who small { color: var(--muted); font-size: var(--t-13-6); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
