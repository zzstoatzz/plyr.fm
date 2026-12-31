<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { trackArtwork } from '@plyr/next-core/artwork';
	import { peopleShown } from '@plyr/next-core/jam-arrivals';
	import { whoCanJoin } from '@plyr/next-core/jam-hosting';
	import { JAM_NEEDS } from '@plyr/next-core/jam-records';
	import { auth } from '$lib/auth';
	import { faces, lookUp } from '$lib/account/faces.svelte';
	import { jamRoomPath } from '$lib/jam-room';
	import { player } from '$lib/player.svelte';
	import { shareLink, sharesWithSheet } from '$lib/share';
	import { artistName, trackHref } from '$lib/tracks';
	import Artwork from '$lib/ui/Artwork.svelte';
	import CopyLink from '$lib/ui/CopyLink.svelte';
	import Icon from '$lib/ui/Icon.svelte';
	import ImmersiveWash from '$lib/ui/ImmersiveWash.svelte';
	import { hostedJam } from './hosting.svelte';
	import { meetNeed } from './needs';
	import JamBowl from './JamBowl.svelte';
	import JamFaces from './JamFaces.svelte';
	import JamSheet from './JamSheet.svelte';

	let { jam }: { jam: NonNullable<typeof player.jam> } = $props();
	let me = $state(auth.getAuth().did);
	let sheet: JamSheet;
	const hosting = $derived(jam.host === me);
	const link = $derived(new URL(jamRoomPath(jam.host, jam.key), location.origin).href);
	const mine = $derived(hosting ? hostedJam(jam) : undefined);
	const crowd = $derived(jam.here && jam.here.count > 1 ? jam.here : undefined);
	// the host picks for everyone; a coordinator that doesn't say yet can't be asked either
	const look = $derived(jam.here?.look);
	const other = $derived(look === 'marbles' ? 'show everyone as faces' : 'show everyone as marbles');
	const now = $derived(player.current);
	const next = $derived(player.queue[player.index + 1]);
	const status = $derived(jam.error ?? (jam.phase === 'reconnecting' ? 'reconnecting…' : !jam.state ? 'joining the jam…'
		: mine ? whoCanJoin(mine) : `${faces[jam.host]?.name ?? 'the host'} is hosting`));
	// waiting for someone: the first to come bursts in like everyone after them
	let alone = $state.raw<string[]>();
	$effect(() => { if (jam.here && !crowd) alone = jam.here.people; });
	$effect(() => { if (!hosting) lookUp(jam.host); });
	onMount(() => peopleShown.mount());
	onMount(() => auth.subscribe(() => { me = auth.getAuth().did; }));

	function showQueue() {
		if (matchMedia('(max-width: 720px)').matches) void goto(resolve('/queue'));
		else player.queueOpen = true;
	}
</script>

<section class="jam immersive" class:alone={!crowd}>
	{#if now}<ImmersiveWash src={trackArtwork(now)} />{/if}
	<header>
		<div class="heading"><h1>jam</h1><p role="status" class="truncate">{status}</p></div>
		{#if hosting && crowd && look}
			<button class="icon-button" type="button" aria-label={other} title={other} onclick={() => player.pickJamLook(look === 'marbles' ? 'faces' : 'marbles')}><Icon name={look === 'marbles' ? 'faces' : 'bowl'} size={22} /></button>
		{/if}
		<button class="text-button" type="button" onclick={() => player.leaveJam()}>leave jam</button>
	</header>

	{#if crowd}
		<div class="room">{#if look === 'marbles'}<JamBowl here={crowd} {me} before={alone} />{:else}<JamFaces here={crowd} {me} host={jam.host} />{/if}</div>
	{:else}
		<div class="room solo">
			{#if now}
				<a class="cover" href={trackHref(now)} aria-label={now.metadata.title}><Artwork src={trackArtwork(now)} eager /></a>
				<div class="about">
					<p class="title">{now.metadata.title}</p>
					<p class="artist truncate">{artistName(now)}</p>
					<p class="wait">{jam.here ? 'nobody else is here yet.' : ''}</p>
				</div>
			{/if}
		</div>
	{/if}

	<footer>
		{#if jam.state?.playing && !jam.pausing && !player.playing && !player.loading}
			<button class="hero-pill primary wide" type="button" onclick={() => player.jamCommand({ action: 'play' })}>play audio on this device</button>
		{/if}
		{#if jam.needs}
			<div class="needs"><p>{JAM_NEEDS[jam.needs].words}</p><button class="hero-pill primary" type="button" onclick={() => meetNeed(jam, jam.needs!)}>{JAM_NEEDS[jam.needs].action}</button></div>
		{/if}
		<button class="next" type="button" aria-label={next ? `Up next: ${next.metadata.title}. Open the jam’s queue` : 'Nothing up next. Open the jam’s queue'} onclick={showQueue}>
			{#if next}<span class="thumb"><Artwork src={trackArtwork(next)} eager /></span>{:else}<span class="thumb plus"><Icon name="add" size={20} /></span>{/if}
			<span class="words"><small>{next ? 'up next' : 'nothing up next'}</small><span class="truncate">{next?.metadata.title ?? 'add songs'}</span></span>
		</button>
		<button class="hero-round" type="button" aria-label="the jam’s queue" title="the jam’s queue" onclick={showQueue}><Icon name="queue" size={20} /></button>
		{#if hosting}<div class="acts">
			<button class="hero-pill" class:primary={!!crowd} type="button" onclick={() => sheet.show()}>invite</button>
			{#if !crowd}
				{#if sharesWithSheet()}<button class="hero-pill primary" type="button" onclick={() => shareLink('jam on plyr.fm', link)}><Icon name="share" size={18} />send the link</button>
				{:else}<CopyLink url={link} primary onresult={worked => { if (!worked) sheet.show(); }} />{/if}
			{/if}
		</div>{/if}
	</footer>
</section>
<JamSheet bind:this={sheet} />

<style>
	.jam { position: relative; isolation: isolate; overflow: clip; display: grid; grid-template: auto minmax(0, 1fr) auto / minmax(0, 1fr); gap: 0.6rem; min-height: 24rem;
		height: calc(100dvh - var(--chrome-bottom, 0px)); padding: max(0.5rem, env(safe-area-inset-top)) 0.6rem 0.6rem; }
	header { display: flex; align-items: center; gap: 0.6rem; padding-inline: 0.5rem 0; }
	h1 { font-size: 1.25rem; letter-spacing: -0.02em; }
	.heading { flex: 1; min-width: 0; display: flex; align-items: baseline; gap: 0.6rem; }
	header p { min-width: 0; color: var(--muted); font-size: var(--t-14); }
	.room { min-height: 0; min-width: 0; padding: 0.35rem; }
	.solo { container: solo / size; display: grid; place-content: center; justify-items: center; gap: 1rem; text-align: center; }
	.cover { width: min(100cqw - 1rem, 100cqh - 8rem); border-radius: 1rem; overflow: hidden; box-shadow: 0 1.2rem 3rem rgb(0 0 0 / 0.35); }
	.about { max-width: min(100cqw - 1rem, 34rem); }
	.title { font-size: 1.5rem; font-weight: 750; line-height: 1.15; letter-spacing: -0.02em; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
	.artist, .wait { color: var(--muted); }
	.wait { min-height: 1.5em; margin-top: 0.35rem; font-size: var(--t-14); }
	.needs { flex-basis: 100%; display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 0.6rem 1rem; color: var(--muted); font-size: var(--t-14); text-align: center; }
	footer { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
	.acts { display: flex; gap: 0.5rem; }
	.wide { flex: 1 0 100%; }
	.next { flex: 1 1 0; min-width: 8rem; display: flex; align-items: center; gap: 0.65rem; padding: 0.35rem; border: 0; border-radius: 0.8rem; background: none; color: var(--text); font: inherit; text-align: start; cursor: pointer; }
	.next:hover { background: var(--hover); text-decoration: none; }
	.thumb { flex: none; width: 2.5rem; height: 2.5rem; border-radius: 0.5rem; overflow: hidden; }
	.plus { display: grid; place-items: center; background: var(--hover); }
	.words { min-width: 0; display: grid; line-height: 1.25; font-weight: 600; }
	small { color: var(--muted); font-size: var(--t-12); font-weight: 500; }
	.truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	@media (max-width: 720px) {
		.heading { display: grid; gap: 0; line-height: 1.25; }
		.alone .acts { flex: 1 0 100%; }
		.alone .acts .hero-pill { flex: 1; }
	}
	@media (min-width: 721px) {
		.jam { padding: 1rem 1.25rem; gap: 0.9rem; }
		h1 { font-size: 1.45rem; }
		.next { flex: 0 1 auto; max-width: 24rem; }
		.acts { margin-inline-start: auto; }
	}
</style>
