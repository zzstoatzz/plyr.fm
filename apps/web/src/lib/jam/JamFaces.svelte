<script lang="ts">
	import type { JamPeople } from '@plyr/next-core/jam-connection';
	import { faceSpots, faceTint } from '@plyr/next-core/jam-faces';
	import { faces, lookUp } from '$lib/account/faces.svelte';
	import Artwork from '$lib/ui/Artwork.svelte';

	// everyone in the jam as a round picture, all the same size and as big as the room allows
	// `bare`: no names, for a page that already says whose face it is
	let { here, me, host, bare = false }: { here: JamPeople; me: string | null | undefined; host: string; bare?: boolean } = $props();
	let width = $state(0), height = $state(0);
	const people = $derived(here.people);
	const more = $derived(here.count - people.length);
	const shape = $derived(faceSpots(people.length + (more > 0 ? 1 : 0), width, height));
	const isAway = (did: string) => !!here.away?.includes(did);
	const nameOf = (did: string) => did === me ? 'you' : faces[did]?.name ?? '';
	$effect(() => { for (const did of people) lookUp(did); });
</script>

<ul bind:clientWidth={width} bind:clientHeight={height} style:--size="{shape.size}px" aria-label="{here.count} in this jam">
	{#if shape.size > 0}
		{#each people as did, at (did)}
			{@const spot = shape.spots[at]}
			<li style:transform="translate({spot.x}px, {spot.y}px) translate(-50%, -50%)">
				<div class="person" class:big={shape.size > 220} class:away={isAway(did)}>
					{#if faces[did]?.avatar}<span class="glow" aria-hidden="true"><Artwork src={faces[did].avatar} fallbackIcon="user" eager /></span>{/if}
					<span class="face" style:--tint={faceTint(did).join(' ')}>
						{#if faces[did]?.avatar}<Artwork src={faces[did].avatar} fallbackIcon="user" eager />{:else}<span class="letter" style:font-size="{shape.size * 0.42}px" aria-hidden="true">{[...(faces[did]?.name ?? nameOf(did)).replace(/^@/, '')][0] ?? ''}</span>{/if}
					</span>
					<span class="name" class:gone={bare}><span class="truncate">{nameOf(did) || 'someone'}</span>{#if isAway(did)}<small>away</small>{:else if did === host && shape.size > 110}<small>host</small>{/if}</span>
				</div>
			</li>
		{/each}
		{#if more > 0}{@const spot = shape.spots[people.length]}<li style:transform="translate({spot.x}px, {spot.y}px) translate(-50%, -50%)"><div class="person"><span class="face rest" style:font-size="{shape.size * 0.26}px">+{more}</span><span class="name"></span></div></li>{/if}
	{/if}
</ul>

<style>
	ul { position: relative; width: 100%; height: 100%; margin: 0; padding: 0; list-style: none; }
	li { position: absolute; left: 0; top: 0; transition: transform var(--spring-soft-ms) var(--spring-soft); }
	.person { position: relative; width: var(--size); display: grid; grid-template-columns: 100%; justify-items: center; animation: arrive var(--spring-settle-ms) var(--spring-settle) backwards; }
	@keyframes arrive { from { opacity: 0; scale: 0.6; } }
	.face, .glow { width: var(--size); height: var(--size); border-radius: 50%; overflow: hidden; transition: width var(--spring-soft-ms) var(--spring-soft), height var(--spring-soft-ms) var(--spring-soft); }
	.face { position: relative; display: grid; background: rgb(var(--tint, 128 128 128)); box-shadow: 0 0.6rem 1.8rem rgb(0 0 0 / 0.22); }
	/* a thin bright edge, so a dark picture stands off a dark page and a pale one off a pale page */
	.face::after { content: ''; position: absolute; inset: 0; border-radius: 50%; box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.22), inset 0 0 0 1px rgb(0 0 0 / 0.08); }
	/* their own colors, spilling onto the page */
	.glow { position: absolute; top: calc(var(--size) * 0.07); filter: blur(calc(var(--size) * 0.12)) saturate(1.5); opacity: 0.55; }
	/* their app isn't connected, like a phone that's asleep */
	.away .face { filter: saturate(0.25); opacity: 0.45; box-shadow: none; }
	.away .glow { display: none; }
	.letter { place-self: center; color: #fff; font-weight: 700; line-height: 1; }
	.rest { place-content: center; background: var(--raised); color: var(--text); font-weight: 700; }
	.name { position: relative; display: flex; align-items: baseline; justify-content: center; gap: 0.35rem; max-width: 100%; height: 1.9rem; padding-top: 0.5rem; font-size: var(--t-14); font-weight: 650; line-height: 1.2; }
	.big .name { font-size: var(--t-17-6); }
	.gone { visibility: hidden; }
	small { color: var(--muted); font-size: var(--t-12-8); font-weight: 500; }
	.truncate { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
