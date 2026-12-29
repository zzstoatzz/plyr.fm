<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { artworkSources } from '@plyr/next-core/artwork';
	import { JamBowl } from '@plyr/next-core/jam-bowl';
	import type { JamPeople } from '@plyr/next-core/jam-connection';
	import { peopleShown } from '@plyr/next-core/jam-arrivals';
	import { colorOf } from '@plyr/next-core/jam-faces';
	import { faces, lookUp } from '$lib/account/faces.svelte';
	import { reducedMotion } from '$lib/motion';
	import { player } from '$lib/player.svelte';
	import Artwork from '$lib/ui/Artwork.svelte';
	import { drawName, drawPicture } from './marble-skins';
	import { MarbleView, RIM } from './marbles';

	// `before`: who was here when this came on screen, so the second person to join bursts in too
	let { here, me, before }: { here: JamPeople; me: string | null | undefined; before?: string[] } = $props();
	/** the canvas reaches past the bowl, for marbles on their way in and those leaning over the rim */
	const OVER = { top: 72, side: 24, bottom: 16 };
	const world = new JamBowl();
	const seen = untrack(() => before);
	let canvas: HTMLCanvasElement, width = $state(0), height = $state(0);
	let view = $state.raw<MarbleView>(), plain = $state(false);
	let frame = 0, last = 0, slow = 0, drawn = 0;
	/** where the lamp hangs, and where it's heading */
	let lamp = [-0.5, -0.6], aim = [-0.5, -0.6];
	const nameOf = (did: string) => did === me ? 'you' : faces[did]?.name ?? '';

	onMount(() => {
		const release = peopleShown.mount();
		view = MarbleView.on(canvas);
		plain = !view;
		const lost = (event: Event) => { event.preventDefault(); view = undefined; plain = true; };
		canvas.addEventListener('webglcontextlost', lost);
		return () => { release(); cancelAnimationFrame(frame); canvas.removeEventListener('webglcontextlost', lost); view?.destroy(); view = undefined; };
	});

	function size() {
		if (!view || !width || !height) return;
		view.resize(width + OVER.side * 2, height + OVER.top + OVER.bottom, OVER.side + width / 2, OVER.top + height / 2);
	}
	$effect(() => {
		if (!view || !width || !height) return;
		view.scale = Math.min(devicePixelRatio || 1, 2);
		world.resize(width - RIM * 2, height - RIM * 2);
		size(); wake();
	});
	$effect(() => {
		if (!view || !width || !height) return;
		const people = here.people;
		untrack(() => { world.people(people, did => did !== me && (started ? true : !!seen && !seen.includes(did))); started = true; wake(); });
	});
	let started = false;
	$effect(() => { for (const did of here.people) { lookUp(did); if (view) skin(view, did); } });

	const worn = new Map<string, string>();
	function skin(on: MarbleView, did: string) {
		const face = faces[did], name = nameOf(did), wears = `${face?.avatar ?? ''} ${name}`;
		if (worn.get(did) === wears) return;
		worn.set(did, wears);
		const plainly = () => { on.skin(did, ...drawPicture([...name.replace(/^@/, '')][0] ?? '', colorOf(did))); label(); };
		const label = () => { if (name) on.name(did, widest => drawName(name, widest)); wake(); };
		if (!on.has(did)) plainly();
		if (!face?.avatar) return;
		const sources = artworkSources(face.avatar, 320, 1);
		const load = (at: number) => {
			if (at >= sources.length) return;
			const image = new Image();
			image.crossOrigin = 'anonymous';
			image.onload = () => { if (view !== on || worn.get(did) !== wears) return; try { on.skin(did, ...drawPicture(image, colorOf(did))); label(); } catch { load(at + 1); } };
			image.onerror = () => load(at + 1);
			image.src = sources[at];
		};
		load(0);
	}

	/** Draws until everyone has come to rest. After that nothing runs, or only the light, slowly, while music plays. */
	function wake() { if (!frame && view) { last = 0; frame = requestAnimationFrame(tick); } }
	$effect(() => { if (player.playing) wake(); });
	function tick(now: number) {
		frame = 0;
		if (!view) return;
		const still = reducedMotion(), took = last ? now - last : 16;
		if (still) world.finish();
		const moving = !still && (world.step(Math.min(took, 100) / 1000) || Math.hypot(aim[0] - lamp[0], aim[1] - lamp[1]) > 0.004);
		const swaying = !still && player.playing;
		if (!moving && swaying && now - drawn < 32) { last = now; frame = requestAnimationFrame(tick); return; }
		const ease = 1 - Math.exp(-took / 180);
		lamp = [lamp[0] + (aim[0] - lamp[0]) * ease, lamp[1] + (aim[1] - lamp[1]) * ease];
		// a device that can't keep up draws fewer pixels
		if (moving && last) {
			slow = took > 24 ? slow + 1 : Math.max(0, slow - 0.5);
			if (slow > 12 && view.scale > 1) { view.scale = Math.max(1, view.scale * 0.75); slow = 0; size(); }
		}
		last = now; drawn = now;
		const x = lamp[0] + (swaying ? Math.sin(now / 2600) * 0.07 : 0), z = lamp[1] + (swaying ? Math.cos(now / 3400) * 0.05 : 0), long = Math.hypot(x, 0.62, z);
		view.draw(world, [x / long, 0.62 / long, z / long]);
		if (moving || swaying) frame = requestAnimationFrame(tick);
	}
	/** the lamp leans towards the pointer */
	function follow(event: PointerEvent) {
		if (event.pointerType !== 'mouse' || reducedMotion()) return;
		aim = [(event.clientX / innerWidth - 0.5) * 1.1 - 0.1, (event.clientY / innerHeight - 0.5) * 0.35 - 0.6];
		wake();
	}
</script>

<svelte:window onpointermove={follow} />
<div class="bowl" bind:clientWidth={width} bind:clientHeight={height}>
	<canvas bind:this={canvas} aria-hidden="true" class:hidden={plain}
		style:top="-{OVER.top}px" style:left="-{OVER.side}px" style:width="{width + OVER.side * 2}px" style:height="{height + OVER.top + OVER.bottom}px"></canvas>
	<ul class:visually-hidden={!plain} class="faces" aria-label="{here.count} in this jam">
		{#each here.people as did (did)}
			<li>{#if plain}<span class="face"><Artwork src={faces[did]?.avatar} fallbackIcon="user" eager /></span>{/if}<span class="truncate">{nameOf(did) || 'someone'}</span></li>
		{/each}
	</ul>
	{#if here.count > here.people.length}<span class="more">+{here.count - here.people.length}</span>{/if}
</div>

<style>
	.bowl { position: relative; width: 100%; height: 100%; }
	canvas { position: absolute; pointer-events: none; }
	.hidden { display: none; }
	.faces { list-style: none; margin: 0; padding: 0; }
	.faces:not(.visually-hidden) { height: 100%; overflow-y: auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(6rem, 1fr)); align-content: center; gap: 1rem; text-align: center; }
	li { min-width: 0; display: grid; gap: 0.4rem; justify-items: center; font-size: var(--t-14); }
	.face { width: 100%; border-radius: 50%; overflow: hidden; }
	.truncate { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
	.more { position: absolute; right: 0.75rem; bottom: 0.5rem; padding: 0.2rem 0.6rem; border-radius: 1rem; background: rgb(0 0 0 / 0.55); color: #fff; font-size: var(--t-14); font-weight: 650; }
</style>
