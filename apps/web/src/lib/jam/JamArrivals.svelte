<script lang="ts">
	import { jamArrivals, noteStays, peopleShown } from '@plyr/next-core/jam-arrivals';
	import { untrack } from 'svelte';
	import { page } from '$app/state';
	import { auth } from '$lib/auth';
	import { faces, lookUp } from '$lib/account/faces.svelte';
	import { jamRoomPath } from '$lib/jam-room';
	import { fade, fly } from '$lib/motion';
	import { player } from '$lib/player.svelte';
	import Artwork from '$lib/ui/Artwork.svelte';

	// someone joining shows up on the jam's page; anywhere else their face drops in at the top for a moment
	let arrived = $state.raw<string[]>([]);
	let pill = $state<HTMLElement>();
	let room = '', since = 0, watch = jamArrivals();
	let going: ReturnType<typeof setTimeout> | undefined;
	const jam = $derived(player.jam);
	const names = $derived(arrived.map(did => faces[did]?.name));
	const said = $derived(`${names[0] ?? 'someone'}${arrived.length > 1 ? ` and ${arrived.length - 1} more` : ''} joined ${jam?.host === auth.getAuth().did ? 'your' : 'the'} jam`);

	$effect(() => {
		const key = jam ? jam.host + '~' + jam.key : '';
		if (key !== room) { room = key; watch = jamArrivals(); arrived = []; }
		if (!jam?.here) return;
		const fresh = watch(jam.here.people, auth.getAuth().did);
		if (!fresh.length || peopleShown.any) return;
		for (const did of fresh) lookUp(did);
		untrack(() => { if (!arrived.length) since = Date.now(); arrived = [...fresh, ...arrived]; });
		clearTimeout(going);
		going = setTimeout(() => { arrived = []; }, noteStays(since, Date.now()));
	});
	// now playing and the sheets are modal: nothing outside them can be pressed, so the note goes inside the top one
	$effect(() => {
		if (!pill || !arrived.length) return;
		if (pill.matches(':popover-open')) pill.hidePopover();
		([...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body).append(pill);
		pill.showPopover();
	});
	$effect(() => { if (page.route.id?.endsWith('/jam/[room]')) arrived = []; });
</script>

<div class="visually-hidden" role="status">{arrived.length ? said : ''}</div>
{#if arrived.length && jam}
	<a bind:this={pill} popover="manual" class="arrival" href={jamRoomPath(jam.host, jam.key)} onclick={() => { arrived = []; }} in:fly={{ y: -48, spring: 'settle' }} out:fade={{ fade: 'slow' }}>
		<span class="faces">{#each arrived.slice(0, 3) as did (did)}<span class="face"><Artwork src={faces[did]?.avatar} fallbackIcon="user" eager /></span>{/each}</span>
		<span class="said">{said}</span>
	</a>
{/if}

<style>
	.arrival { position: fixed; inset: calc(env(safe-area-inset-top) + 0.75rem) auto auto 50%; translate: -50% 0; margin: 0; display: flex; align-items: center; gap: 0.7rem; width: max-content; max-width: min(calc(100vw - 1.5rem), 26rem);
		padding: 0.4rem 1.1rem 0.4rem 0.4rem; border: 1px solid var(--line); border-radius: 999px; background: color-mix(in srgb, var(--surface) 88%, transparent); -webkit-backdrop-filter: blur(18px) saturate(1.5); backdrop-filter: blur(18px) saturate(1.5);
		box-shadow: 0 0.8rem 2.2rem rgb(0 0 0 / 0.28); color: var(--text); font-weight: 650; }
	.arrival:hover { text-decoration: none; }
	.faces { display: flex; flex: none; }
	.face { width: 3rem; height: 3rem; border-radius: 50%; overflow: hidden; animation: pop var(--spring-settle-ms) var(--spring-settle) 90ms backwards; }
	.face + .face { margin-inline-start: -1.2rem; }
	@keyframes pop { from { scale: 0.2; } }
	.said { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
</style>
