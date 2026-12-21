<script lang="ts">
	import type { Artist, Track } from '@plyr/next-core/api';
	import { offerFor, supportLink } from '@plyr/next-core/selling';
	import { sellers } from '$lib/track-extras';
	import { trackAlbum } from '$lib/catalog/track-album.svelte';
	import WaysIn from './WaysIn.svelte';

	// a play the artist's rules refused: every way in, as the track page shows them, or the refusal when the rules say they're in
	let { track, message }: { track: Track; message: string } = $props();
	let seller = $state.raw<{ did: string; artist: Artist }>();
	$effect(() => {
		const did = track.artist.did;
		let live = true;
		void sellers.load(did).then(artist => { if (live) seller = { did, artist }; }, () => {});
		return () => { live = false; };
	});
	const album = trackAlbum(() => track);
	const sellerArtist = $derived(seller?.did === track.artist.did ? seller.artist : sellers.peek(track.artist.did));
	const offer = $derived(offerFor(sellerArtist, [track.record.uri, album.current?.uri]));
	const support = $derived(supportLink(sellerArtist));
	let admitted = $state(false);
</script>

<WaysIn {track} {offer} {support} bind:admitted />
{#if admitted}<p class="state" role="status">{message}</p>{/if}
