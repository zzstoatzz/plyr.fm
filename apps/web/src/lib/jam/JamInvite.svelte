<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { JamPeople } from '@plyr/next-core/jam-connection';
	import type { Track } from '@plyr/next-core/api';
	import { trackArtwork } from '@plyr/next-core/artwork';
	import { faces, lookUp } from '$lib/account/faces.svelte';
	import { artistName } from '$lib/tracks';
	import Artwork from '$lib/ui/Artwork.svelte';
	import ImmersiveWash from '$lib/ui/ImmersiveWash.svelte';
	import JamFaces from './JamFaces.svelte';

	// a jam's door: whose it is, and, once you're let in, who's there and what's on
	let { host, mine = false, here, now, over = false, line, children }: { host: string; mine?: boolean; here?: JamPeople; now?: Track; over?: boolean; line: string; children: Snippet } = $props();
	const face = $derived(faces[host]);
	const people = $derived(here?.count && !over ? here : { people: [host], count: 1 });
	$effect(() => { lookUp(host); });
</script>

<section class="invite immersive" class:over>
	<ImmersiveWash src={now ? trackArtwork(now) : face?.avatar} />
	<div class="room"><JamFaces here={people} me={mine ? host : undefined} {host} bare={people.count === 1} /></div>
	<div class="words">
		<h1>{over ? 'this jam is over' : mine ? 'your jam' : face?.name ? `${face.name}’s jam` : 'a jam'}</h1>
		<p>{line}</p>
	</div>
	{#if now && !over}
		<div class="now">
			<span class="thumb"><Artwork src={trackArtwork(now)} eager /></span>
			<span class="track"><small>playing now</small><b class="truncate">{now.metadata.title}</b><span class="truncate by">{artistName(now)}</span></span>
		</div>
	{/if}
	<div class="acts">{@render children()}</div>
</section>

<style>
	.invite { position: relative; isolation: isolate; overflow: clip; display: grid; grid-template-rows: minmax(0, 1fr) auto auto auto; justify-items: center; gap: 1.1rem; min-height: 26rem;
		height: calc(100dvh - var(--chrome-bottom, 0px)); padding: max(1.25rem, env(safe-area-inset-top)) 1rem 1.25rem; text-align: center; }
	.room { width: min(100%, 60rem); min-height: 0; }
	.over .room { filter: grayscale(1); opacity: 0.55; }
	h1 { font-size: clamp(1.75rem, 6vw, 2.5rem); font-weight: 800; letter-spacing: -0.03em; line-height: 1.1; overflow-wrap: anywhere; }
	p { margin-top: 0.4rem; color: var(--muted); text-wrap: balance; }
	.now { display: flex; align-items: center; gap: 0.75rem; max-width: min(100%, 26rem); text-align: start; }
	.thumb { flex: none; width: 3.25rem; height: 3.25rem; border-radius: 0.6rem; overflow: hidden; }
	.track { min-width: 0; display: grid; line-height: 1.3; }
	small, .by { color: var(--muted); font-size: var(--t-14); }
	small { font-size: var(--t-12); }
	.truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.acts { display: grid; gap: 0.6rem; width: min(100%, 22rem); }
	.acts :global(.hero-pill) { width: 100%; height: 3.25rem; font-size: var(--t-16-8); }
	.acts :global([role='alert']) { margin: 0; color: var(--text); }
</style>
