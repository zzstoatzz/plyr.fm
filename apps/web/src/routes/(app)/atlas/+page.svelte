<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { onMount, tick } from 'svelte';
	import { atlasSummary, loadAtlas } from '$lib/atlas/catalog';
	import { mountAtlas } from '$lib/atlas/canvas';
	import type { AtlasData, AtlasPoint } from '@plyr/next-core/atlas/types';
	import { api } from '$lib/api';
	import { player } from '$lib/player.svelte';
	import { auth } from '$lib/auth';
	import { live, playlistFor } from '$lib/collections/playlist-making';
	import type { PlaylistMaker } from '@plyr/next-core/collections/playlist-maker';
	import { tracksContext } from '@plyr/next-core/play-context';
	import type { Track } from '@plyr/next-core/api';
	import Artwork from '$lib/ui/Artwork.svelte';
	import PlayButton from '$lib/ui/PlayButton.svelte';
	import Icon from '$lib/ui/Icon.svelte';
	import Loading from '$lib/ui/Loading.svelte';
	import PageTitle from '$lib/ui/PageTitle.svelte';

	// opened from a playlist, the map is for picking: choosing a track shows it in the bar, and only the bar's + adds
	const to = $derived(page.url.searchParams.get('to'));
	let account = $state.raw(auth.getAuth());
	onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
	let maker = $state.raw<PlaylistMaker>();
	const playlist = $derived(maker && live(maker));
	let chosen = $state.raw<AtlasPoint>();
	let bar = $state(0);
	let track = $state.raw<Track>();
	const inside = $derived(!!track && !!playlist?.current.tracks.some(item => item.record.uri === track!.record.uri));
	$effect(() => {
		const point = chosen;
		track = undefined;
		if (!point) return;
		let wanted = true;
		playbackError = '';
		api.track(String(point.id)).then(found => { if (wanted) track = found; },
			() => { if (wanted) playbackError = 'could not load this track. try another.'; });
		return () => { wanted = false; };
	});
	$effect(() => {
		const id = to;
		maker = undefined;
		if (!id || !account.rpc) return;
		let wanted = true;
		playlistFor(id).then(found => { if (wanted) maker = found; }, () => {});
		return () => { wanted = false; };
	});

	let canvas: HTMLCanvasElement;
	let map: ReturnType<typeof mountAtlas> | undefined;
	let retry = $state<HTMLButtonElement>();
	let data = $state.raw<AtlasData>();
	let error = $state('');
	let loading = $state(false);
	let starting = $state('');
	let playbackError = $state('');
	let tooltip = $state<{ x: number; y: number; name: string; detail: string }>();
	let stage = $state({ width: 0, height: 0 });
	let header = $state({ width: 0, height: 0 });
	let about = $state(0);
	// the words step aside once someone starts looking around
	let moved = $state(false);
	let controls = $state({ width: 0, height: 0 });
	let underChrome = $state(0);
	let pending: AbortController | undefined;
	const summary = $derived(data ? atlasSummary(data) : '');
	const ZOOM_STEP = 1.8;
	const moves = new Map<string, [number, number]>([
		['ArrowLeft', [60, 0]], ['ArrowRight', [-60, 0]], ['ArrowUp', [0, 60]], ['ArrowDown', [0, -60]]
	]);

	$effect(() => {
		if (!data) return;
		map?.renderer.setOverlays({
			bottom: underChrome + bar,
			keepOut: [
				{ x: 0, y: 0, w: header.width, h: header.height - (moved ? about : 0) },
				{ x: stage.width - controls.width, y: stage.height - underChrome - bar - controls.height, w: controls.width, h: controls.height }
			]
		});
	});

	onMount(() => {
		void refresh();
		return () => {
			pending?.abort();
			map?.destroy();
			active = false;
		};
	});

	let active = true;
	async function refresh() {
		if (loading) return;
		loading = true;
		try {
			const atlas = await loadAtlas();
			if (!active) return;
			map ??= mountAtlas(canvas, {
				onHover: (point, x, y) => { if (maker && point && matchMedia('(pointer: coarse)').matches) { chosen = point; tooltip = undefined; return; } tooltip = point ? place(x, y, point.title, `${point.artist} · ${point.plays} ${point.plays === 1 ? 'play' : 'plays'}`) : undefined; },
				onHoverArtist: (artist, x, y) => { tooltip = artist ? place(x, y, artist.name, `@${artist.handle} · ${artist.count} ${artist.count === 1 ? 'track' : 'tracks'}`) : undefined; },
				onActivate: point => { if (maker) chosen = point; else void play(point.id, point.title); },
				onMove: () => { moved = true; },
				onActivateArtist: artist => { void goto(resolve('/(app)/u/[actor]', { actor: artist.handle || artist.did })); }
			});
			map.renderer.setData(atlas);
			const focusedRetry = document.activeElement === retry;
			data = atlas;
			error = '';
			if (focusedRetry) {
				await tick();
				if (active && document.activeElement === document.body) canvas.focus({ preventScroll: true });
			}
		} catch {
			if (active) error = 'could not load the atlas.';
		} finally {
			loading = false;
		}
	}

	function place(x: number, y: number, name: string, detail: string) {
		return { x: Math.max(8, Math.min(canvas.clientWidth - 252, x + 16)), y: Math.max(8, y - 60), name, detail };
	}

	async function play(id: string | number, title: string) {
		pending?.abort();
		const request = new AbortController();
		pending = request;
		starting = title;
		playbackError = '';
		const timeout = setTimeout(() => {
			if (!active || pending !== request) return;
			request.abort();
			pending = undefined;
			starting = '';
			playbackError = 'could not play this track from the atlas. select it to try again.';
		}, 10_000);
		try {
			const track = await api.track(String(id));
			if (!request.signal.aborted) player.play(track);
		} catch {
			if (!request.signal.aborted) playbackError = 'could not play this track from the atlas.';
		} finally {
			clearTimeout(timeout);
			if (pending === request) { pending = undefined; starting = ''; }
		}
	}

	function keys(event: KeyboardEvent) {
		const move = moves.get(event.key);
		if (move) map?.renderer.panBy(...move);
		else if (event.key === '+' || event.key === '=') map?.renderer.zoomBy(ZOOM_STEP);
		else if (event.key === '-') map?.renderer.zoomBy(1 / ZOOM_STEP);
		else if (event.key === '0') map?.renderer.showWhole();
		else return;
		event.preventDefault();
	}
</script>

<PageTitle name="atlas" />

<section class="atlas" style:--bar={bar + 'px'}>
	<div class="under" aria-hidden="true" bind:clientHeight={underChrome}></div>
	<div class="stage" bind:clientWidth={stage.width} bind:clientHeight={stage.height}>
		<canvas bind:this={canvas} tabindex={data ? 0 : -1} aria-label="Catalog atlas" aria-describedby="atlas-help" onkeydown={keys}></canvas>
		{#if !data}
			<div class="notice">
				{#if error}
					{#if !loading}<p role="alert">{error}</p>{/if}
					<button class="text-button" type="button" bind:this={retry} aria-disabled={loading} onclick={refresh}>{loading ? 'loading the atlas…' : 'try again'}</button>
				{:else}<Loading label="loading the atlas" />{/if}
			</div>
		{:else}
			<div class="corner" bind:clientWidth={controls.width} bind:clientHeight={controls.height}><div class="zoom">
				<button class="icon-button" type="button" aria-label="Zoom in" onclick={() => map?.renderer.zoomBy(ZOOM_STEP)}>+</button>
				<button class="icon-button" type="button" aria-label="Zoom out" onclick={() => map?.renderer.zoomBy(1 / ZOOM_STEP)}>−</button>
				<button class="icon-button" type="button" aria-label="Show the whole map" title="show the whole map" onclick={() => map?.renderer.showWhole()}><Icon name="fit" size={18} /></button>
			</div></div>
		{/if}
		{#if tooltip}<div class="tooltip" style:left={tooltip.x + 'px'} style:top={tooltip.y + 'px'}><strong>{tooltip.name}</strong><p>{tooltip.detail}</p></div>{/if}
		{#if starting || playbackError}<p class="playback-status" role="status">{starting ? `starting ${starting}…` : playbackError}</p>{/if}
	</div>
	{#if playlist && data}
		<div class="picked" bind:clientHeight={bar}>
			<div class="bar">
				{#if chosen}
					{@const point = chosen}
					<span class="art"><Artwork src={point.thumb || undefined} /></span>
					<span class="text"><strong class="truncate">{point.title}</strong><span class="truncate">{point.artist}</span></span>
					<PlayButton class="round" name={point.title} size={18} disabled={!track} context={tracksContext(track ? [track] : [])} start={() => { if (track) player.play(track); }} />
					<button type="button" class="round add" aria-label={inside ? `${point.title} is in this playlist` : `Add ${point.title}`} disabled={!track || inside} onclick={() => { if (track) maker?.add(track); }}><Icon name={inside ? 'done' : 'add'} size={20} /></button>
				{:else}<span class="text">choose a track to hear it or add it</span>{/if}
			</div>
		</div>
	{/if}
	<header class:moved bind:clientWidth={header.width} bind:clientHeight={header.height}>
		{#if playlist}
			<a class="back" href={'/playlist/' + (playlist.current.made ? encodeURIComponent(playlist.current.made.id) : 'new')}><Icon name="back" size={18} /> <span class="truncate">{playlist.current.name.trim() || 'new playlist'}</span></a>
			<div class="about" bind:clientHeight={about}><p id="atlas-help">zoom in and choose a track to hear it or add it.</p></div>
		{:else}
			<h1>atlas</h1>
			<div class="about" bind:clientHeight={about}>
				<p id="atlas-help">the catalog, mapped by sound. zoom in and select a track to play it.</p>
				{#if summary}<p class="summary">{summary}</p>{/if}
			</div>
		{/if}
	</header>
</section>

<style>
	/* fills everything between the nav and the player; on phones it runs under the floating tabs and dock, so overlays lift by --under */
	.atlas { --pad: clamp(1rem, 3vw, 2.25rem); --under: 0px; position: relative; height: calc(100dvh - var(--chrome-bottom, 0px)); overflow: hidden; background: var(--bg); }
	.stage { position: absolute; inset: 0; }
	.under { position: absolute; bottom: 0; height: var(--under); width: 1px; visibility: hidden; }
	canvas { position: absolute; inset: 0; display: block; touch-action: none; }
	canvas:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
	header { position: absolute; top: 0; left: 0; display: grid; gap: 0.25rem; max-width: min(36rem, 100%); padding: max(var(--pad), env(safe-area-inset-top)) var(--pad) var(--pad); pointer-events: none; text-shadow: 0 0 0.5rem var(--bg), 0 0 1rem var(--bg), 0 0 1.5rem var(--bg); }
	header p, .tooltip p { color: var(--muted); }
	.about { display: grid; gap: 0.25rem; transition: opacity 0.35s; }
	.moved .about { opacity: 0; }
	.summary { font-size: var(--t-14); }
	.back { display: inline-flex; align-items: center; gap: 0.3rem; min-height: 2.75rem; min-width: 0; color: var(--text); font-size: 1.2rem; font-weight: 700; pointer-events: auto; }
	.picked { position: absolute; left: 0; bottom: var(--under); width: min(100%, 30rem); padding: 0 var(--pad) var(--pad); }
	.bar { display: flex; align-items: center; gap: 0.7rem; min-height: 4.2rem; padding: 0.55rem 0.7rem; border: 1px solid var(--line); border-radius: 0.9rem; background: var(--surface); }
	.art { flex: none; width: 3rem; border-radius: 0.42rem; overflow: hidden; }
	.text { flex: 1; display: grid; min-width: 0; color: var(--muted); }
	.text strong { color: var(--text); }
	.bar :global(.round) { flex: none; display: grid; place-items: center; width: 2.75rem; height: 2.75rem; border: 1.5px solid var(--line); border-radius: 50%; background: none; color: var(--text); }
	.bar .round.add { border-color: var(--accent); background: var(--accent); color: var(--on-accent); }
	.corner { position: absolute; right: 0; bottom: calc(var(--under) + var(--bar, 0px)); padding: var(--pad); pointer-events: none; }
	.zoom { display: flex; gap: 0.15rem; pointer-events: auto; }
	.zoom, .tooltip, .playback-status { border: 1px solid var(--line); border-radius: 0.65rem; background: color-mix(in srgb, var(--surface) 82%, transparent); -webkit-backdrop-filter: blur(16px); backdrop-filter: blur(16px); }
	.zoom button { font-size: 1.35rem; }
	.notice { position: absolute; inset: 0; display: grid; place-content: center; justify-items: center; }
	.tooltip { position: absolute; width: min(244px, calc(100% - 16px)); padding: 0.55rem 0.65rem; overflow-wrap: anywhere; pointer-events: none; }
	.playback-status { position: absolute; left: var(--pad); bottom: calc(var(--under) + var(--bar, 0px) + var(--pad)); max-width: calc(100% - 11rem - 2 * var(--pad)); padding: 0.4rem 0.65rem; pointer-events: none; }
	@media (prefers-reduced-motion: reduce) { .about { transition: none; } }
	@media (max-width: 720px) {
		.atlas { --under: var(--chrome-bottom, 0px); height: 100dvh; margin-bottom: calc(-1 * var(--chrome-bottom, 0px)); }
	}
</style>
